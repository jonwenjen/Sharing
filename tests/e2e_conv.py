# QA：各幣別分開結算的帳本，外幣紀錄的「≈ 台幣」要真的換算（示範模式、手機尺寸）
import sys, os, re, json, http.server, threading, functools
from playwright.sync_api import sync_playwright, expect
ROOT = os.path.join(os.path.dirname(__file__), '..', 'web')
SHOTS = sys.argv[1] if len(sys.argv) > 1 else '/tmp/shots'
os.makedirs(SHOTS, exist_ok=True)
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8778), functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
errors = []
nt = lambda s: int(re.sub(r'[^\d]', '', s))
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True, locale='zh-TW')
    ctx.route('**/*', lambda r: r.abort() if not r.request.url.startswith('http://127.0.0.1') else r.continue_())
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
    shot = lambda n: pg.screenshot(path=f'{SHOTS}/{n}.png')
    pg.goto('http://127.0.0.1:8778/index.html'); pg.get_by_text('東京五日遊').click()
    pg.get_by_role('dialog').get_by_text('小安', exact=True).click(); pg.wait_for_timeout(400)

    # 改成各幣別分開結算，並放一筆「以前的」日幣紀錄（匯率存成 1）
    pg.evaluate("""() => {
      const db = JSON.parse(localStorage.getItem('sharing-demo-v1'));
      const L = db.records[0].ledgerId;
      db.ledgers.find((l) => l.id === L).mergeCurrencies = 0;
      db.records.push({ id: 'legacyjpy0000001', ledgerId: L, type: 'expense', title: '中餐拉麵', category: 'food', amount: 1300, currency: 'JPY', rate: 1,
        payerId: 'm1', split: { mode: 'equal', parts: { m0: true, m1: true } }, date: '2026-12-03', note: '', createdBy: 'demo', createdAt: Date.now(), updatedAt: Date.now() });
      localStorage.setItem('sharing-demo-v1', JSON.stringify(db));
    }""")
    pg.reload(); pg.wait_for_timeout(600)
    row = pg.locator('.rec', has_text='中餐拉麵')
    expect(row).to_contain_text('¥1,300')
    conv = row.locator('.conv')
    expect(conv).to_have_text(re.compile(r'^≈ NT\$\d'))
    v = nt(conv.inner_text())
    assert 240 <= v <= 320, f'¥1,300 應該約 NT$277，結果 {conv.inner_text()}'
    expect(row).to_contain_text('你 -¥650')                     # 分開結算：用日幣顯示我的份額
    # 原本就有正確匯率的日幣紀錄照舊
    ok = pg.locator('.rec', has_text='一蘭拉麵').locator('.conv')
    expect(ok).to_have_text(re.compile(r'^≈ NT\$1,2'))
    row.scroll_into_view_if_needed(); shot('70-split-conv')

    # 新記一筆日幣：存下真實匯率，提示參考匯率
    pg.get_by_role('button', name='記一筆').click()
    dlg = pg.get_by_role('dialog')
    dlg.get_by_label('幣別').select_option('JPY')
    expect(dlg.get_by_text(re.compile(r'各幣別分開結算，JPY 不換匯。參考匯率 1 JPY ≈ 0\.2'))).to_be_visible()
    dlg.get_by_label('金額').fill('2000')
    dlg.get_by_placeholder('項目名稱，例如：晚餐').fill('扭蛋')
    dlg.get_by_role('button', name='記下這筆').click()
    new = pg.locator('.rec', has_text='扭蛋')
    expect(new.locator('.conv')).to_have_text(re.compile(r'^≈ NT\$4\d\d$'))
    rate = pg.evaluate("() => JSON.parse(localStorage.getItem('sharing-demo-v1')).records.find((r) => r.title === '扭蛋').rate")
    assert 0.2 < rate < 0.23, rate
    # 編輯舊紀錄再存：補上真實匯率
    row.click()
    dlg = pg.get_by_role('dialog')
    expect(dlg.get_by_text(re.compile(r'參考匯率 1 JPY ≈ 0\.2'))).to_be_visible()
    dlg.get_by_role('button', name='儲存修改').click(); pg.wait_for_timeout(500)
    rate = pg.evaluate("() => JSON.parse(localStorage.getItem('sharing-demo-v1')).records.find((r) => r.id === 'legacyjpy0000001').rate")
    assert 0.2 < rate < 0.23, rate
    # 結算／統計維持各幣別分開，不受匯率影響
    pg.get_by_role('tab', name='結算').click(); pg.wait_for_timeout(300)
    expect(pg.get_by_text('這本帳本各幣別分開結算，不會換匯。')).to_be_visible()
    b.close()
srv.shutdown()
print('CONV E2E OK' if not errors else 'ERRORS ' + '\n'.join(errors)); sys.exit(1 if errors else 0)
