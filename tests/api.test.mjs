import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createD1 } from './d1-shim.mjs';
import worker from '../worker/src/index.js';

const env = { DB: createD1(new URL('../worker/schema.sql', import.meta.url)), DEV_MODE: '1', ALLOWED_ORIGINS: '*', ADMIN_USER_IDS: 'boss', LIFF_ID: '2001234567-AbCd', LINE_LOGIN_CHANNEL_ID: '2001234567', LINE_CHANNEL_SECRET: 'secret', LINE_CHANNEL_ACCESS_TOKEN: 'tok' };
const sent = [];
const GROUP = new Set(['robin', 'zhe', 'mimi']);
const rateCalls = [];
globalThis.caches = { default: { match: async () => null, put: async () => {} } };
globalThis.fetch = async (url, opt) => {
  if (String(url).endsWith('/v2/bot/info')) return new Response(JSON.stringify({ displayName: '記帳小幫手', basicId: '@abc' }));
  if (String(url).endsWith('/webhook/endpoint')) return new Response(JSON.stringify({ endpoint: 'https://api.test/webhook', active: true }));
  const gm = String(url).match(/\/v2\/bot\/group\/([^/]+)\/member\/([^/?]+)/);
  if (gm) return new Response('{}', { status: GROUP.has(decodeURIComponent(gm[2])) ? 200 : 404 });
  if (/\/v2\/bot\/group\/[^/]+\/summary/.test(String(url))) return new Response(JSON.stringify({ groupName: '東京旅遊團' }));
  if (String(url).includes('api.line.me/v2/bot')) { sent.push({ url: String(url), body: JSON.parse(opt.body) }); return new Response('{}'); }
  if (String(url).includes('currency-api')) {
    const m = String(url).match(/currency-api@([\w-]+)/);
    rateCalls.push(m ? m[1] : url);
    return new Response(JSON.stringify({ date: m && m[1] !== 'latest' ? m[1] : '2026-09-18', twd: { jpy: m && m[1] === '2026-01-05' ? 5 : 4.7, usd: 0.031 } }));
  }
  throw new Error('unexpected fetch ' + url);
};
async function call(user, method, path, body) {
  const res = await worker.fetch(new Request('https://api.test' + path, { method, headers: { Authorization: user ? `Bearer dev:${user}:${user}` : '', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env);
  return { status: res.status, data: await res.json() };
}

let L, M;
test('建立帳本並自動綁定建立者', async () => {
  const r = await call('robin', 'POST', '/api/ledgers', { name: '東京', baseCurrency: 'TWD', groupId: 'Cgroup1', members: ['Robin', '阿哲', '米米'], claimFirst: true });
  assert.equal(r.status, 200);
  L = r.data.id;
  const g = await call('robin', 'GET', `/api/ledgers/${L}`);
  M = Object.fromEntries(g.data.members.map((m) => [m.name, m]));
  assert.equal(M.Robin.lineUserId, 'robin');
  assert.equal(g.data.members.length, 3);
});

test('未登入被拒', async () => {
  const r = await call(null, 'GET', `/api/ledgers/${L}`);
  assert.equal(r.status, 401);
});

test('朋友認領成員、不能搶別人已認領的', async () => {
  assert.equal((await call('zhe', 'POST', `/api/members/${M['阿哲'].id}/claim`)).status, 200);
  assert.equal((await call('mimi', 'POST', `/api/members/${M['阿哲'].id}/claim`)).status, 409);
  const list = await call('zhe', 'GET', '/api/me/ledgers');
  assert.equal(list.data[0].myMemberId, M['阿哲'].id);
});

test('匯款資訊只能本人修改', async () => {
  assert.equal((await call('robin', 'PATCH', `/api/members/${M['阿哲'].id}`, { payInfo: { account: '999' } })).status, 403);
  const ok = await call('zhe', 'PATCH', `/api/members/${M['阿哲'].id}`, { payInfo: { bank: '國泰', account: '0123' } });
  assert.equal(ok.data.payInfo.account, '0123');
});

let R;
test('新增、修改、驗證紀錄', async () => {
  const bad = await call('robin', 'POST', `/api/ledgers/${L}/records`, { type: 'expense', amount: -1, currency: 'TWD', payerId: M.Robin.id, split: { mode: 'equal', parts: { [M.Robin.id]: true } }, date: '2026-12-01' });
  assert.equal(bad.status, 400);
  const outsider = await call('robin', 'POST', `/api/ledgers/${L}/records`, { type: 'expense', amount: 100, currency: 'TWD', payerId: 'hacker', split: { mode: 'equal', parts: { hacker: true } }, date: '2026-12-01' });
  assert.equal(outsider.status, 400);
  const r = await call('robin', 'POST', `/api/ledgers/${L}/records`, { type: 'expense', title: '拉麵', category: 'food', amount: 3000, currency: 'JPY', rate: 0.2, payerId: M.Robin.id, split: { mode: 'equal', parts: { [M.Robin.id]: true, [M['阿哲'].id]: true, [M['米米'].id]: true } }, date: '2026-12-01' });
  assert.equal(r.status, 200);
  R = r.data;
  const up = await call('zhe', 'PATCH', `/api/records/${R.id}`, { amount: 6000 });
  assert.equal(up.data.amount, 6000);
});

test('有紀錄後不能改結算幣別；成員移除變停用', async () => {
  assert.equal((await call('robin', 'PATCH', `/api/ledgers/${L}`, { baseCurrency: 'USD' })).status, 409);
  const rm = await call('robin', 'DELETE', `/api/members/${M['米米'].id}`);
  assert.deepEqual(rm.data, { archived: true });
  const add = await call('robin', 'POST', `/api/ledgers/${L}/members`, { name: 'Kai' });
  const rm2 = await call('robin', 'DELETE', `/api/members/${add.data.id}`);
  assert.deepEqual(rm2.data, { removed: true });
});

test('公費：啟用、存入、由公費付款', async () => {
  await call('robin', 'PATCH', `/api/ledgers/${L}`, { fundEnabled: 1, fundCustodian: M.Robin.id });
  const fi = await call('zhe', 'POST', `/api/ledgers/${L}/records`, { type: 'fund_in', amount: 2000, currency: 'TWD', payerId: M['阿哲'].id, split: { mode: 'equal', parts: { __fund: true } }, date: '2026-12-02' });
  assert.equal(fi.status, 200);
  const ex = await call('zhe', 'POST', `/api/ledgers/${L}/records`, { type: 'expense', title: '車票', amount: 900, currency: 'TWD', payerId: '__fund', split: { mode: 'equal', parts: { [M.Robin.id]: true, [M['阿哲'].id]: true, [M['米米'].id]: true } }, date: '2026-12-02' });
  assert.equal(ex.status, 200);
});

test('封存後不能新增、刪除會軟刪除', async () => {
  await call('robin', 'PATCH', `/api/ledgers/${L}`, { archived: 1 });
  assert.equal((await call('robin', 'DELETE', `/api/records/${R.id}`)).status, 409);
  await call('robin', 'PATCH', `/api/ledgers/${L}`, { archived: 0 });
  assert.equal((await call('robin', 'DELETE', `/api/records/${R.id}`)).status, 200);
  const g = await call('robin', 'GET', `/api/ledgers/${L}`);
  assert.equal(g.data.records.length, 2);
});

test('群組帳本列表與推播通知', async () => {
  const g = await call('mimi', 'GET', '/api/groups/Cgroup1/ledgers');
  assert.equal(g.data[0].id, L);
  const n = await call('robin', 'POST', `/api/ledgers/${L}/notify`, { kind: 'settle' });
  assert.equal(n.data.ok, true);
  assert.equal(sent.at(-1).body.to, 'Cgroup1');
  assert.match(sent.at(-1).body.messages[0].text, /轉帳|結清/);
});

test('匯率 API 換算成「1 外幣 = ? 基準幣」', async () => {
  const r = await call(null, 'GET', '/api/rates?base=TWD');
  assert.ok(Math.abs(r.data.rates.JPY - 1 / 4.7) < 1e-9);
  const h = await call(null, 'GET', '/api/rates?base=TWD&date=2026-01-05');
  assert.equal(h.data.date, '2026-01-05');
  assert.ok(Math.abs(h.data.rates.JPY - 0.2) < 1e-9);
  const f = await call(null, 'GET', '/api/rates?base=TWD&date=2099-01-01');
  assert.equal(rateCalls.at(-1), 'latest', '未來日期要用最新匯率');
  void f;
});

async function hook(events, secret = 'secret') {
  const body = JSON.stringify({ events });
  const sig = createHmac('sha256', secret).update(body).digest('base64');
  return worker.fetch(new Request('https://api.test/webhook', { method: 'POST', headers: { 'x-line-signature': sig }, body }), env);
}
test('Webhook：簽章錯誤拒絕、加入群組歡迎、「結算」回覆最少轉帳', async () => {
  assert.equal((await hook([], 'wrong')).status, 401);
  await hook([{ type: 'join', replyToken: 'r1', source: { type: 'group', groupId: 'Cgroup1' } }]);
  assert.match(sent.at(-1).body.messages[0].template.actions[0].uri, /liff\.line\.me\/2001234567-AbCd\?g=Cgroup1/);
  await hook([{ type: 'message', replyToken: 'r2', message: { type: 'text', text: '結算' }, source: { type: 'group', groupId: 'Cgroup1' } }]);
  const text = sent.at(-1).body.messages[0].text;
  assert.match(text, /最少 \d 筆轉帳/);
  // 公費 2000−900=1100 在 Robin 手上；每人分攤 300 → Robin -1400、阿哲 +1700、米米 -300 → 2 筆
  assert.match(text, /最少 2 筆/);
});

test('LIFF_ID 未設定時，仍以純文字回覆（不會完全沒反應）', async () => {
  const keep = env.LIFF_ID; env.LIFF_ID = '請填入 LIFF ID';
  await hook([{ type: 'message', replyToken: 'r3', message: { type: 'text', text: '記帳' }, source: { type: 'group', groupId: 'Cgroup1' } }]);
  assert.equal(sent.at(-1).body.messages[0].type, 'text');
  assert.match(sent.at(-1).body.messages[0].text, /LIFF_ID 尚未正確設定/);
  const hc = await (await worker.fetch(new Request('https://api.test/health'), env)).json();
  assert.equal(hc.ok, false);
  assert.ok(hc.checks.find((c) => c.name.startsWith('LIFF_ID')).hint);
  env.LIFF_ID = keep;
});

test('/health 全部通過且不外洩密鑰', async () => {
  const res = await worker.fetch(new Request('https://api.test/health'), env);
  const text = await res.text();
  const hc = JSON.parse(text);
  assert.equal(hc.ok, true, text);
  assert.equal(hc.bot.basicId, '@abc');
  assert.ok(!text.includes('secret') || !text.includes(env.LINE_CHANNEL_SECRET + '"'));
  assert.ok(!text.includes(env.LINE_CHANNEL_ACCESS_TOKEN + '"'));
});

const msg = (text, userId, extra = {}) => ({ type: 'message', replyToken: 'rq', message: { type: 'text', text, ...extra }, source: { type: 'group', groupId: 'Cgroup1', userId } });
test('LINE 訊息記帳：全員平分、指定成員與幣別、未綁定者被引導', async () => {
  await hook([msg('+1200 晚餐', 'robin')]);
  let rep = sent.at(-1).body.messages[0];
  assert.equal(rep.type, 'flex');
  assert.match(rep.altText, /晚餐/);
  assert.equal(rep.contents.footer.contents[1].action.type, 'postback');
  let g = await call('robin', 'GET', `/api/ledgers/${L}`);
  let rec = g.data.records.find((r) => r.title === '晚餐');
  assert.equal(rec.category, 'dinner');
  assert.equal(rec.payerId, M.Robin.id);
  assert.equal(Object.keys(rec.split.parts).length, 2, '停用的米米不應被分攤');

  await hook([msg('+3000 JPY 拉麵 @阿哲 @我', 'robin')]);
  g = await call('robin', 'GET', `/api/ledgers/${L}`);
  rec = g.data.records.find((r) => r.title === '拉麵');
  assert.equal(rec.currency, 'JPY');
  assert.ok(Math.abs(rec.rate - 1 / 4.7) < 1e-4);
  assert.deepEqual(Object.keys(rec.split.parts).sort(), [M.Robin.id, M['阿哲'].id].sort());

  // LINE 提及（顯示名稱含空白）用 userId 對應
  await hook([msg('+500 飲料 @Zhe Chen', 'robin', { mention: { mentionees: [{ index: 8, length: 9, userId: 'zhe', type: 'user' }] } })]);
  g = await call('robin', 'GET', `/api/ledgers/${L}`);
  rec = g.data.records.find((r) => r.title === '飲料');
  assert.deepEqual(Object.keys(rec.split.parts), [M['阿哲'].id]);
  assert.equal(rec.category, 'drink');

  await hook([msg('+100 糖果 @不存在', 'robin')]);
  assert.match(sent.at(-1).body.messages[0].text, /找不到成員：不存在/);
  await hook([msg('+100 糖果', 'stranger')]);
  assert.match(JSON.stringify(sent.at(-1).body.messages[0]), /選擇/);
  await hook([msg('說明', 'robin')]);
  assert.match(sent.at(-1).body.messages[0].text, /快速記帳格式/);
});

test('LINE 訊息記帳：只有本人能按「取消這筆」', async () => {
  let g = await call('robin', 'GET', `/api/ledgers/${L}`);
  const rec = g.data.records.find((r) => r.title === '晚餐');
  const pb = (userId) => ({ type: 'postback', replyToken: 'rp', postback: { data: `undo:${rec.id}` }, source: { type: 'group', groupId: 'Cgroup1', userId } });
  await hook([pb('zhe')]);
  assert.match(sent.at(-1).body.messages[0].text, /只有記這筆帳的人/);
  await hook([pb('robin')]);
  assert.match(sent.at(-1).body.messages[0].text, /已取消/);
  g = await call('robin', 'GET', `/api/ledgers/${L}`);
  assert.ok(!g.data.records.find((r) => r.id === rec.id));
  await hook([pb('robin')]);
  assert.match(sent.at(-1).body.messages[0].text, /已經取消/);
});

test('帳本固定匯率：只接受有效幣別，並用於訊息記帳', async () => {
  const r = await call('robin', 'PATCH', `/api/ledgers/${L}`, { fixedRates: { JPY: 0.21, XXX: 3, TWD: 1, USD: -1 } });
  assert.deepEqual(r.data.fixedRates, { JPY: 0.21 });
  await hook([msg('+1000円 咖啡', 'robin')]);
  const g = await call('robin', 'GET', `/api/ledgers/${L}`);
  const rec = g.data.records.find((x) => x.title === '咖啡');
  assert.equal(rec.rate, 0.21);
  assert.equal(rec.currency, 'JPY');
});

test('舊版資料庫缺 fixed_rates 欄位時自動補上', async () => {
  const { createD1: mk } = await import('./d1-shim.mjs');
  const { ensureSchema } = await import('../worker/src/index.js');
  const { writeFileSync, readFileSync, mkdtempSync } = await import('node:fs');
  const dir = mkdtempSync('/tmp/sch');
  writeFileSync(dir + '/old.sql', readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8').replace("  fixed_rates TEXT DEFAULT '{}',\n", ''));
  const db = mk(dir + '/old.sql');
  await assert.rejects(db.prepare('SELECT fixed_rates FROM ledgers').first());
  // 模組層級旗標已被前面測試設為 true，這裡直接測「沒有欄位」的路徑
  const { ensureSchema: fresh } = await import('../worker/src/index.js?fresh=' + Date.now());
  await fresh({ DB: db });
  assert.ok((await db.prepare('SELECT fixed_rates FROM ledgers').all()).results);
  void ensureSchema;
});

test('權限：陌生人看不到帳本，邀請連結可加入並保留權限', async () => {
  const lr = await call('robin', 'POST', '/api/ledgers', { name: '私人帳本', members: ['Robin'], claimFirst: true });
  const P = lr.data.id;
  assert.ok(lr.data.inviteCode && lr.data.inviteCode.length >= 16);
  assert.equal(lr.data.creatorName, 'robin');
  const no = await call('eve', 'GET', `/api/ledgers/${P}`);
  assert.equal(no.status, 403);
  assert.equal(no.data.code, 'NO_ACCESS');
  assert.equal((await call('eve', 'GET', `/api/ledgers/${P}?join=wrongcode`)).status, 403);
  // 寫入類 API 也要擋
  assert.equal((await call('eve', 'POST', `/api/ledgers/${P}/members`, { name: 'x' })).status, 403);
  const g0 = await call('robin', 'GET', `/api/ledgers/${P}`);
  const rid = (await call('robin', 'POST', `/api/ledgers/${P}/records`, { type: 'expense', amount: 100, currency: 'TWD', payerId: g0.data.members[0].id, split: { mode: 'equal', parts: { [g0.data.members[0].id]: true } }, date: '2026-12-01' })).data.id;
  assert.equal((await call('eve', 'PATCH', `/api/records/${rid}`, { amount: 1 })).status, 403);
  assert.equal((await call('eve', 'PATCH', `/api/members/${g0.data.members[0].id}`, { name: 'hack' })).status, 403);
  assert.ok(!(await call('eve', 'GET', '/api/me/ledgers')).data.some((l) => l.id === P));
  // 用邀請連結加入
  const ok = await call('eve', 'GET', `/api/ledgers/${P}?join=${lr.data.inviteCode}`);
  assert.equal(ok.status, 200);
  assert.equal((await call('eve', 'GET', `/api/ledgers/${P}`)).status, 200, '加入後不用再帶連結');
  assert.ok((await call('eve', 'GET', '/api/me/ledgers')).data.some((l) => l.id === P));
  // 重設邀請連結：舊連結失效、已加入者不受影響；非成員不能重設
  assert.equal((await call('eve', 'POST', `/api/ledgers/${P}/invite/reset`)).status, 403);
  const reset = await call('robin', 'POST', `/api/ledgers/${P}/invite/reset`);
  assert.notEqual(reset.data.inviteCode, lr.data.inviteCode);
  const late = await call('frank', 'GET', `/api/ledgers/${P}?join=${lr.data.inviteCode}`);
  assert.equal(late.status, 403);
  assert.match(late.data.error, /失效/);
  assert.equal((await call('eve', 'GET', `/api/ledgers/${P}`)).status, 200);
});

test('權限：LINE 群組成員可進入群組帳本，非成員不行；群組列表也會擋', async () => {
  assert.equal((await call('mimi', 'GET', `/api/ledgers/${L}`)).status, 200);
  assert.equal((await call('eve', 'GET', `/api/ledgers/${L}`)).status, 403);
  assert.deepEqual((await call('eve', 'GET', '/api/groups/Cgroup1/ledgers')).data, []);
  const g = await call('zhe', 'GET', '/api/groups/Cgroup1/ledgers');
  assert.equal(g.data[0].groupName, '東京旅遊團');
  // 偽造群組 ID 建帳本不會被連結到該群組
  const fake = await call('eve', 'POST', '/api/ledgers', { name: '冒充', groupId: 'Cgroup1', members: ['Eve'] });
  assert.equal(fake.data.groupId, null);
});

test('管理員：看得到並能進入所有帳本，列表有標示', async () => {
  const me = await call('boss', 'GET', '/api/me');
  assert.equal(me.data.isAdmin, true);
  assert.equal((await call('robin', 'GET', '/api/me')).data.isAdmin, false);
  const list = await call('boss', 'GET', '/api/me/ledgers');
  assert.ok(list.data.length >= 3);
  const tokyo = list.data.find((l) => l.id === L);
  assert.equal(tokyo.viaAdmin, true);
  assert.equal(tokyo.groupName, '東京旅遊團');
  assert.equal(tokyo.creatorName, 'robin');
  // 舊帳本沒有存建立者名稱時，改用建立者綁定的成員名稱
  await env.DB.prepare('UPDATE ledgers SET creator_name = NULL WHERE id = ?').bind(L).run();
  assert.equal((await call('boss', 'GET', '/api/me/ledgers')).data.find((l) => l.id === L).creatorName, 'Robin');
  const g = await call('boss', 'GET', `/api/ledgers/${L}`);
  assert.equal(g.status, 200);
  assert.equal(g.data.viewer.isAdmin, true);
  assert.equal((await call('boss', 'GET', '/api/me/ledgers')).data.find((l) => l.id === L).viaAdmin, true, '管理員檢視不會變成一般存取');
});

test('匯款資訊記在個人：同步到所有帳本、新帳本自動帶入', async () => {
  // zhe 在東京帳本改自己的匯款資訊 → 成為個人預設
  const g = await call('zhe', 'GET', `/api/ledgers/${L}`);
  const zheM = g.data.members.find((m) => m.lineUserId === 'zhe');
  await call('zhe', 'PATCH', `/api/members/${zheM.id}`, { payInfo: { bank: '玉山', bankCode: '808', account: '1111-2222' } });
  assert.equal((await call('zhe', 'GET', '/api/me')).data.payInfo.account, '1111-2222');
  // 加入另一本帳本並認領 → 自動帶入
  const nl = await call('robin', 'POST', '/api/ledgers', { name: '記憶測試', members: ['Robin', '阿哲'], claimFirst: true });
  await call('zhe', 'GET', `/api/ledgers/${nl.data.id}?join=${nl.data.inviteCode}`);
  const members = (await call('zhe', 'GET', `/api/ledgers/${nl.data.id}`)).data.members;
  const target = members.find((m) => m.name === '阿哲');
  const claimed = await call('zhe', 'POST', `/api/members/${target.id}/claim`);
  assert.equal(claimed.data.payInfo.bank, '玉山');
  // 用「我不在名單上」加入也會帶入
  const nl2 = await call('robin', 'POST', '/api/ledgers', { name: '記憶測試2', members: ['Robin'], claimFirst: true });
  await call('zhe', 'GET', `/api/ledgers/${nl2.data.id}?join=${nl2.data.inviteCode}`);
  const self = await call('zhe', 'POST', `/api/ledgers/${nl2.data.id}/members`, { name: 'Zhe', claim: true });
  assert.equal(self.data.payInfo.account, '1111-2222');
  // 從帳號頁更新 → 所有帳本同步
  await call('zhe', 'PATCH', '/api/me', { payInfo: { linePay: '0912-000-000' } });
  for (const lid of [L, nl.data.id, nl2.data.id]) {
    const mm = (await call('zhe', 'GET', `/api/ledgers/${lid}`)).data.members.find((m) => m.lineUserId === 'zhe');
    assert.equal(mm.payInfo.linePay, '0912-000-000', lid);
  }
  // 只改這本（syncAll: false）不影響其他帳本
  await call('zhe', 'PATCH', `/api/members/${zheM.id}`, { payInfo: { account: '只給東京' }, syncAll: false });
  assert.equal((await call('zhe', 'GET', '/api/me')).data.payInfo.linePay, '0912-000-000');
  const other = (await call('zhe', 'GET', `/api/ledgers/${nl.data.id}`)).data.members.find((m) => m.lineUserId === 'zhe');
  assert.equal(other.payInfo.linePay, '0912-000-000');
  // 別人不能改我的個人資料
  assert.equal((await call('robin', 'PATCH', `/api/members/${zheM.id}`, { payInfo: { account: 'x' } })).status, 403);
});

test('連結 LINE 群組：只有群組成員能連結，通知只會推播到連結的群組', async () => {
  const nl = await call('robin', 'POST', '/api/ledgers', { name: '未連結', members: ['Robin'], claimFirst: true });
  assert.equal(nl.data.groupId, null);
  assert.equal((await call('robin', 'POST', `/api/ledgers/${nl.data.id}/notify`, { kind: 'settle' })).status, 400);
  // eve 不在群組 → 不能連；robin 在群組 → 可以
  await call('eve', 'GET', `/api/ledgers/${nl.data.id}?join=${nl.data.inviteCode}`);
  assert.equal((await call('eve', 'PATCH', `/api/ledgers/${nl.data.id}`, { groupId: 'Cgroup1' })).status, 403);
  const ok = await call('robin', 'PATCH', `/api/ledgers/${nl.data.id}`, { groupId: 'Cgroup1' });
  assert.equal(ok.data.groupId, 'Cgroup1');
  assert.equal(ok.data.groupName, '東京旅遊團');
  await call('robin', 'POST', `/api/ledgers/${nl.data.id}/notify`, { kind: 'settle' });
  assert.equal(sent.at(-1).body.to, 'Cgroup1');
  assert.match(sent.at(-1).url, /\/push$/);
});

test('推播只能由已綁定成員觸發，內容由後端產生，不接受任意訊息', async () => {
  const g = await call('robin', 'GET', `/api/ledgers/${L}`);
  const me = g.data.members.find((m) => m.lineUserId === 'robin');
  const rec = (await call('robin', 'POST', `/api/ledgers/${L}/records`, { type: 'expense', title: '推播測試', amount: 300, currency: 'TWD', payerId: me.id, split: { mode: 'equal', parts: { [me.id]: true } }, date: '2026-12-05' })).data;
  const before = sent.length;
  // 任意訊息內容一律拒絕
  assert.equal((await call('robin', 'POST', `/api/ledgers/${L}/notify`, { messages: [{ type: 'text', text: '廣告！' }] })).status, 400);
  // 用邀請連結進來、還沒綁定身分的人不能推播
  const inv = await call('robin', 'GET', `/api/ledgers/${L}`);
  await call('stranger2', 'GET', `/api/ledgers/${L}?join=${inv.data.ledger.inviteCode}`);
  assert.equal((await call('stranger2', 'POST', `/api/ledgers/${L}/notify`, { kind: 'record', action: 'create', recordId: rec.id })).status, 403);
  // 別本帳本的紀錄 id 不行
  assert.equal((await call('robin', 'POST', `/api/ledgers/${L}/notify`, { kind: 'record', action: 'create', recordId: 'nope' })).status, 404);
  // 狀態不符（未刪除卻說刪除）不行
  assert.equal((await call('robin', 'POST', `/api/ledgers/${L}/notify`, { kind: 'record', action: 'delete', recordId: rec.id })).status, 400);
  assert.equal(sent.length, before, '以上都不應送出任何訊息');
  // 正常：成員通知新增
  const ok = await call('robin', 'POST', `/api/ledgers/${L}/notify`, { kind: 'record', action: 'create', recordId: rec.id });
  assert.equal(ok.data.ok, true);
  assert.equal(sent.at(-1).body.messages[0].type, 'flex');
  assert.match(sent.at(-1).body.messages[0].altText, /推播測試/);
  // 刪除後通知刪除
  await call('robin', 'DELETE', `/api/records/${rec.id}`);
  assert.equal((await call('robin', 'POST', `/api/ledgers/${L}/notify`, { kind: 'record', action: 'delete', recordId: rec.id })).status, 200);
  // 結算可指定顯示幣別
  await call('robin', 'POST', `/api/ledgers/${L}/notify`, { kind: 'settle', currency: 'JPY' });
  assert.match(sent.at(-1).body.messages[0].text, /¥|結清/);
});

test('群組身分不會永久保留：退出群組後就不能再進帳本', async () => {
  const { _resetGroupCache } = await import('../worker/src/index.js');
  GROUP.add('temp');
  _resetGroupCache();
  assert.equal((await call('temp', 'GET', `/api/ledgers/${L}`)).status, 200);
  GROUP.delete('temp');
  _resetGroupCache();
  assert.equal((await call('temp', 'GET', `/api/ledgers/${L}`)).status, 403);
  const acc = await env.DB.prepare("SELECT COUNT(*) AS n FROM ledger_access WHERE user_id = 'temp'").first();
  assert.equal(acc.n, 0);
});

test('復原刪除與首頁顯示我的淨額', async () => {
  const g = await call('robin', 'GET', `/api/ledgers/${L}`);
  const me = g.data.members.find((m) => m.lineUserId === 'robin');
  const zhe = g.data.members.find((m) => m.lineUserId === 'zhe');
  const rec = (await call('robin', 'POST', `/api/ledgers/${L}/records`, { type: 'expense', title: '復原測試', amount: 1000, currency: 'TWD', payerId: me.id, split: { mode: 'equal', parts: { [me.id]: true, [zhe.id]: true } }, date: '2026-12-06' })).data;
  const before = (await call('robin', 'GET', '/api/me/ledgers')).data.find((l) => l.id === L).myNet;
  await call('robin', 'DELETE', `/api/records/${rec.id}`);
  const afterDel = (await call('robin', 'GET', '/api/me/ledgers')).data.find((l) => l.id === L).myNet;
  assert.equal(before - afterDel, 500, 'Robin 代墊 1000、分攤 500 → 刪除後淨額少 500');
  assert.equal((await call('eve', 'POST', `/api/records/${rec.id}/restore`)).status, 403);
  const back = await call('robin', 'POST', `/api/records/${rec.id}/restore`);
  assert.equal(back.status, 200);
  assert.equal((await call('robin', 'GET', '/api/me/ledgers')).data.find((l) => l.id === L).myNet, before);
  assert.equal((await call('robin', 'POST', `/api/records/${rec.id}/restore`)).status, 404, '沒被刪除的不能再復原');
});

test('爬梯子：後端產生結果、只有成員能分享、同一次只能分享一次', async () => {
  const g = await call('robin', 'GET', `/api/ledgers/${L}`);
  const ids = g.data.members.filter((m) => m.active).map((m) => m.id);
  assert.equal((await call('robin', 'POST', `/api/ledgers/${L}/ladder`, { participants: [ids[0]], mode: 'fate' })).status, 400);
  assert.equal((await call('robin', 'POST', `/api/ledgers/${L}/ladder`, { participants: ids, mode: 'xx' })).status, 400);
  const r = await call('robin', 'POST', `/api/ledgers/${L}/ladder`, { participants: [...ids, 'hacker'], mode: 'fate', count: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.data.order.length, ids.length, '不屬於帳本的人會被排除');
  assert.equal(new Set(r.data.ends).size, ids.length);
  assert.equal((await call('eve2', 'POST', `/api/ladders/${r.data.id}/share`)).status, 403);
  const ok = await call('robin', 'POST', `/api/ladders/${r.data.id}/share`);
  assert.equal(ok.data.ok, true);
  assert.match(sent.at(-1).body.messages[0].text, /爬梯子：命運/);
  assert.equal((await call('robin', 'POST', `/api/ladders/${r.data.id}/share`)).status, 409);
});

test('網路慢被按好幾次：同一個編號只留第一筆', async () => {
  const mk = await call('robin', 'POST', '/api/ledgers', { name: '重複測試', baseCurrency: 'TWD', members: ['Robin', '小安'], claimFirst: true });
  const lid = mk.data.id;
  const ms = (await call('robin', 'GET', `/api/ledgers/${lid}`)).data.members;
  const body = (amount, id) => ({ id, type: 'expense', title: '晚餐', category: 'food', amount, currency: 'JPY', rate: 0.2, payerId: ms[0].id, split: { mode: 'equal', parts: Object.fromEntries(ms.map((m) => [m.id, true])) }, date: '2026-12-01' });
  const key = 'a1b2c3d4e5f60718';
  const first = await call('robin', 'POST', `/api/ledgers/${lid}/records`, body(500, key));
  assert.equal(first.status, 200);
  assert.equal(first.data.id, key);
  // 同一個編號再送（例如第二次點擊）：回傳第一筆，不會新增，內容也維持第一筆
  const again = await call('robin', 'POST', `/api/ledgers/${lid}/records`, body(999, key));
  assert.equal(again.status, 200);
  assert.equal(again.data.id, key);
  assert.equal(again.data.amount, 500);
  // 幾乎同時送出兩次
  const k2 = '0f0e0d0c0b0a0908';
  const [x, y] = await Promise.all([call('robin', 'POST', `/api/ledgers/${lid}/records`, body(300, k2)), call('robin', 'POST', `/api/ledgers/${lid}/records`, body(300, k2))]);
  assert.equal(x.data.id, k2); assert.equal(y.data.id, k2);
  const recs = (await call('robin', 'GET', `/api/ledgers/${lid}`)).data.records;
  assert.equal(recs.length, 2, JSON.stringify(recs.map((r) => r.id)));
  // 別本帳本已經用過的編號：不能拿來覆蓋，改給新編號
  const other = await call('robin', 'POST', `/api/ledgers/${L}/records`, { ...body(100, key), payerId: M.Robin.id, split: { mode: 'equal', parts: { [M.Robin.id]: true } } });
  assert.equal(other.status, 200);
  assert.notEqual(other.data.id, key);
  // 格式不對的編號直接忽略
  const weird = await call('robin', 'POST', `/api/ledgers/${lid}/records`, body(50, "x' OR 1=1"));
  assert.equal(weird.status, 200);
  assert.match(weird.data.id, /^[0-9a-f]{16}$/);
});

test('分開結算時存成匯率 1 的日幣紀錄：改成合併結算後要換算，不能直接相加', async () => {
  const mk = await call('robin', 'POST', '/api/ledgers', { name: '名古屋', baseCurrency: 'TWD', members: ['錢夫人', 'Shu'], claimFirst: true });
  const lid = mk.data.id;
  await call('robin', 'PATCH', `/api/ledgers/${lid}`, { mergeCurrencies: 0 });
  const ms = (await call('robin', 'GET', `/api/ledgers/${lid}`)).data.members;
  const both = { mode: 'equal', parts: Object.fromEntries(ms.map((m) => [m.id, true])) };
  const add = (o) => call('robin', 'POST', `/api/ledgers/${lid}/records`, { type: 'expense', title: 'x', category: 'food', payerId: ms[0].id, split: both, date: '2026-11-24', ...o });
  // 舊版網頁在分開結算時存的樣子：日幣匯率 = 1
  await add({ title: '五平餅', amount: 1500, currency: 'JPY', rate: 1 });
  await add({ title: '飯糰', amount: 750, currency: 'JPY', rate: 1, date: '2026-11-23' });
  await add({ title: '台幣', amount: 1000, currency: 'TWD', rate: 1 });
  // 改成合併結算
  await call('robin', 'PATCH', `/api/ledgers/${lid}`, { mergeCurrencies: 1 });
  const g = (await call('robin', 'GET', `/api/ledgers/${lid}`)).data;
  const by = Object.fromEntries(g.records.map((r) => [r.title, r]));
  assert.ok(Math.abs(by['五平餅'].rate - 1 / 4.7) < 1e-4, `日幣要補上當天匯率：${by['五平餅'].rate}`);
  assert.ok(Math.abs(by['飯糰'].rate - 1 / 4.7) < 1e-4);
  assert.equal(by['台幣'].rate, 1);
  // 合併後總額：1000 + (1500+750)/4.7 ≈ 1479，而不是 3250
  const { stats } = await import('../web/js/money.js');
  const total = stats(g.records, 'TWD').total;
  assert.ok(total > 1450 && total < 1510, `合併總額 ${total}`);
  // 帳本有固定匯率時用固定匯率
  await call('robin', 'PATCH', `/api/ledgers/${lid}`, { fixedRates: { JPY: 0.25 } });
  await add({ title: '水籤', amount: 300, currency: 'JPY', rate: 1 });
  const g2 = (await call('robin', 'GET', `/api/ledgers/${lid}`)).data;
  assert.equal(g2.records.find((r) => r.title === '水籤').rate, 0.25);
  assert.ok(Math.abs(g2.records.find((r) => r.title === '五平餅').rate - 1 / 4.7) < 1e-4, '已經補過的不再改');
});

test('後端審查修正：保管人、邀請碼、復原、封存、LINE 重送與取消', async () => {
  // 公費保管人必須是這本帳本的成員
  assert.equal((await call('robin', 'PATCH', `/api/ledgers/${L}`, { fundCustodian: 'not-a-member' })).status, 400);
  // 邀請碼只給建立者和已綁定的成員；只靠群組進來的人拿不到（退出群組後不能用邀請碼回來）
  const mk = await call('robin', 'POST', '/api/ledgers', { name: '群組帳本', baseCurrency: 'TWD', groupId: 'Cgroup1', members: ['Robin', 'Mimi'], claimFirst: true });
  const gl = mk.data.id;
  const own = await call('robin', 'GET', `/api/ledgers/${gl}`);
  assert.ok(own.data.ledger.inviteCode);
  const viaGroup = await call('mimi', 'GET', `/api/ledgers/${gl}`);
  assert.equal(viaGroup.status, 200);
  assert.equal(viaGroup.data.ledger.inviteCode, null);
  assert.ok((await call('mimi', 'GET', '/api/groups/Cgroup1/ledgers')).data.every((l) => l.inviteCode === null));
  assert.ok((await call('mimi', 'GET', '/api/me/ledgers')).data.every((l) => l.inviteCode === null));
  // 紀錄用到的成員被移除後不能復原
  const ms = Object.fromEntries(own.data.members.map((m) => [m.name, m.id]));
  const r = await call('robin', 'POST', `/api/ledgers/${gl}/records`, { type: 'expense', title: '要刪的', amount: 100, currency: 'TWD', payerId: ms.Mimi, split: { mode: 'equal', parts: { [ms.Mimi]: true, [ms.Robin]: true } }, date: '2026-12-01' });
  await call('robin', 'DELETE', `/api/records/${r.data.id}`);
  assert.equal((await call('robin', 'DELETE', `/api/members/${ms.Mimi}`)).status, 200);
  const back = await call('robin', 'POST', `/api/records/${r.data.id}/restore`);
  assert.equal(back.status, 409);
  // LINE 重送同一則訊息（同一個 webhookEventId）只記一次
  const ev = { ...msg('+321 重送測試', 'robin'), webhookEventId: '01HZZZTESTEVENT' };
  await hook([ev]); await hook([ev]);
  const cnt = await env.DB.prepare("SELECT COUNT(*) AS n FROM records WHERE title = '重送測試'").first();
  assert.equal(cnt.n, 1);
  // 封存的帳本：LINE「取消這筆」不能刪；看帳本也不會去改匯率
  const rec = await env.DB.prepare("SELECT id, ledger_id FROM records WHERE title = '重送測試'").first();
  await call('robin', 'POST', `/api/ledgers/${rec.ledger_id}/records`, { type: 'expense', title: '封存前日幣', amount: 1000, currency: 'JPY', rate: 1, payerId: ms.Robin, split: { mode: 'equal', parts: { [ms.Robin]: true } }, date: '2026-12-01' });
  await env.DB.prepare("UPDATE records SET rate = 1 WHERE title = '封存前日幣'").run();
  await call('robin', 'PATCH', `/api/ledgers/${rec.ledger_id}`, { archived: 1 });
  sent.length = 0;
  await hook([{ type: 'postback', replyToken: 'rp', postback: { data: `undo:${rec.id}` }, source: { type: 'group', groupId: 'Cgroup1', userId: 'robin' } }]);
  assert.match(sent.at(-1).body.messages[0].text, /封存/);
  assert.equal((await env.DB.prepare('SELECT deleted FROM records WHERE id = ?').bind(rec.id).first()).deleted, 0);
  await call('robin', 'GET', `/api/ledgers/${rec.ledger_id}`);
  assert.equal((await env.DB.prepare("SELECT rate FROM records WHERE title = '封存前日幣'").first()).rate, 1, '封存的帳本不要動');
  await call('robin', 'PATCH', `/api/ledgers/${rec.ledger_id}`, { archived: 0 });
});
