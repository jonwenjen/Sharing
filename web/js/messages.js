// LINE 訊息（Flex Message）與 CSV 匯出
import { formatMoney, formatMinor, fromMinor, recordShares, categoryOf, FUND_ID, stats, currencyGroups, settlementBalances } from './money.js';
import { minTransfers } from './settle.js';

const nameOf = (members, id) => (id === FUND_ID ? '公費' : (members.find((m) => m.id === id) || {}).name || '已移除成員');
const BRAND = '#2F54EB';
const ACTION = { create: '新增', update: '修改', delete: '刪除' };

export function describeRecord(rec, members) {
  const payer = nameOf(members, rec.payerId);
  const ids = Object.keys(rec.split.parts || {});
  if (rec.type === 'transfer') return `${payer} 轉給 ${nameOf(members, ids[0])}`;
  if (rec.type === 'fund_in') return `${payer} 存入公費`;
  return `${payer} 先付，${ids.length} 人分攤`;
}

export function recordFlex(action, rec, ledger, members, url) {
  const amt = formatMoney(Number(rec.amount), rec.currency);
  const base = rec.currency !== ledger.baseCurrency ? formatMinor(recordShares(rec, ledger.baseCurrency).total, ledger.baseCurrency) : '';
  const title = rec.type === 'expense' ? `${categoryOf(rec.category).icon} ${rec.title || categoryOf(rec.category).name}` : rec.title || describeRecord(rec, members);
  const del = action === 'delete';
  // 視覺呼應網頁的「車票」：品牌色頂條＋大字金額＋虛線分隔
  return {
    type: 'flex',
    altText: `【${ledger.name}】${ACTION[action]}：${rec.title || ''} ${amt}`,
    contents: {
      type: 'bubble', size: 'kilo',
      header: {
        type: 'box', layout: 'horizontal', paddingAll: '12px', backgroundColor: del ? '#8A94A6' : BRAND,
        contents: [
          { type: 'text', text: ledger.name, size: 'xs', color: '#FFFFFF', weight: 'bold', flex: 1, wrap: false },
          { type: 'text', text: `${ACTION[action]}紀錄`, size: 'xs', color: '#FFFFFFCC', align: 'end', flex: 0 },
        ],
      },
      body: {
        type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '16px', contents: [
          { type: 'text', text: title, weight: 'bold', size: 'md', wrap: true, color: '#18223A', decoration: del ? 'line-through' : 'none' },
          { type: 'text', text: amt, size: 'xxl', weight: 'bold', color: del ? '#8A94A6' : '#18223A', decoration: del ? 'line-through' : 'none' },
          base ? { type: 'text', text: `約 ${base}`, size: 'xs', color: '#5E6882' } : { type: 'filler' },
          { type: 'separator', margin: 'md', color: '#DDE2EB' },
          { type: 'text', text: describeRecord(rec, members), size: 'sm', color: '#5E6882', wrap: true, margin: 'md' },
        ],
      },
      footer: { type: 'box', layout: 'vertical', paddingAll: '8px', contents: [{ type: 'button', style: 'link', color: BRAND, height: 'sm', action: { type: 'uri', label: '開啟帳本', uri: url } }] },
    },
  };
}

export function inviteFlex(ledger, url) {
  return {
    type: 'flex', altText: `一起記帳：${ledger.name}`,
    contents: {
      type: 'bubble', size: 'kilo',
      header: { type: 'box', layout: 'vertical', paddingAll: '12px', backgroundColor: BRAND, contents: [{ type: 'text', text: '🎟️ 一起分帳', size: 'xs', color: '#FFFFFF', weight: 'bold' }] },
      body: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [
        { type: 'text', text: ledger.name, weight: 'bold', size: 'lg', wrap: true },
        { type: 'text', text: '點開後選擇你是哪一位成員，就能一起記帳。', size: 'sm', color: '#5B6475', wrap: true },
      ] },
      footer: { type: 'box', layout: 'vertical', contents: [{ type: 'button', style: 'primary', color: '#2F54EB', height: 'sm', action: { type: 'uri', label: '加入帳本', uri: url } }] },
    },
  };
}

/** 整本帳本的結算文字：合併結算時一段，分幣別結算時每個幣別一段 */
export function settleAllText(ledger, members, records, fmtFor) {
  const groups = currencyGroups(records, ledger);
  const blocks = [];
  const failed = [];
  let count = 0;
  for (const g of groups) {
    const { net } = settlementBalances(g.records, g.currency, ledger.fundEnabled ? ledger.fundCustodian : null);
    let tx = [];
    try { tx = minTransfers(net); } catch (e) { failed.push(`${g.currency}：${e.message}`); continue; }
    if (!tx.length) continue;
    count += tx.length;
    const fmt = (fmtFor && fmtFor(g)) || ((v) => formatMinor(v, g.currency));
    blocks.push((groups.length > 1 ? `【${g.currency}】\n` : '') + tx.map((t) => `・${nameOf(members, t.from)} → ${nameOf(members, t.to)}　${fmt(t.amount)}`).join('\n'));
  }
  if (failed.length) blocks.push(`⚠️ 以下幣別無法計算，請到網頁查看：\n${failed.join('\n')}`);
  if (!count && !failed.length) return `【${ledger.name}】目前已經結清，不需要轉帳。`;
  if (!count) return [`【${ledger.name}】`, ...blocks].join('\n');
  return [`【${ledger.name}】最少 ${count} 筆轉帳即可結清：`, ...blocks].join('\n');
}

export function settleText(ledger, members, transfers, fmt = (v) => formatMinor(v, ledger.baseCurrency)) {
  if (!transfers.length) return `【${ledger.name}】目前已經結清，不需要轉帳。`;
  return [`【${ledger.name}】最少 ${transfers.length} 筆轉帳即可結清：`,
    ...transfers.map((t) => `・${nameOf(members, t.from)} → ${nameOf(members, t.to)}　${fmt(t.amount)}`)].join('\n');
}

// 項目、備註、成員名稱可能是任何人打的：開頭是 = + - @ 會被 Excel／Google 試算表當成公式執行，前面加 ' 變成純文字
const noFormula = (v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
const csvCell = (v) => { const s = String(noFormula(v) ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
const TYPE = { expense: '支出', transfer: '轉帳', fund_in: '存入公費' };

export function recordsCsv(ledger, members, records, sep = ',') {
  const base = ledger.baseCurrency;
  const active = members.map((m) => m.id);
  const head = ['日期', '類型', '項目', '分類', '金額', '幣別', '匯率', `換算${base}`, '付款人', ...members.map((m) => `${m.name} 分攤`), '備註'];
  const f = (v) => fromMinor(v, base);
  const rows = [...records].sort((a, b) => (a.date < b.date ? -1 : 1)).map((r) => {
    const { total, shares } = recordShares(r, base);
    return [r.date, TYPE[r.type], r.title, r.type === 'expense' ? categoryOf(r.category).name : '', r.amount, r.currency, r.currency === base ? 1 : r.rate, f(total), nameOf(members, r.payerId), ...active.map((id) => (shares[id] ? f(shares[id]) : '')), r.note || ''];
  });
  return sep === ',' ? csv([head, ...rows]) : [head, ...rows].map((r) => r.map((v) => String(noFormula(v) ?? '').replace(/[\t\r\n]/g, ' ')).join('\t')).join('\n');
}

export function summaryCsv(ledger, members, records) {
  const out = [[ledger.name]];
  for (const g of currencyGroups(records, ledger)) {
    const cur = g.currency;
    const s = stats(g.records, cur);
    const { net } = settlementBalances(g.records, cur, ledger.fundEnabled ? ledger.fundCustodian : null);
    const f = (v) => fromMinor(v, cur);
    const rows = members.map((m) => { const p = s.people[m.id] || { paid: 0, share: 0, fundIn: 0 }; return [m.name, f(p.paid), f(p.share), f(p.fundIn), f(net[m.id] || 0)]; });
    const cats = Object.entries(s.byCategory).map(([c, v]) => [categoryOf(c).name, f(v)]);
    out.push([], [g.merged ? `全部（換算成 ${cur}）` : `${cur} 分開結算`], ['成員', '代墊支出', '應分攤', '存入公費', '結算淨額(正=應收)'], ...rows, [], ['分類', '金額'], ...cats, ['合計', f(s.total)]);
  }
  return csv(out);
}
