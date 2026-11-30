# QA：記一筆的自訂金額跟著輸入幣別顯示；網路慢被連按時只記一筆（示範模式、手機尺寸）
import sys, os, re, http.server, threading, functools
from playwright.sync_api import sync_playwright, expect
ROOT = os.path.join(os.path.dirname(__file__), '..', 'web')
SHOTS = sys.argv[1] if len(sys.argv) > 1 else '/tmp/shots'
os.makedirs(SHOTS, exist_ok=True)
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8777), functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
errors = []
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True, locale='zh-TW')
    ctx.route('**/*', lambda r: r.abort() if not r.request.url.startswith('http://127.0.0.1') else r.continue_())
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
    shot = lambda n: pg.screenshot(path=f'{SHOTS}/{n}.png')
    pg.goto('http://127.0.0.1:8777/index.html'); pg.get_by_text('東京五日遊').click()
    pg.get_by_role('dialog').get_by_text('小安', exact=True).click(); pg.wait_for_timeout(400)

    # ---- 自訂金額：輸入 JPY，每人金額就顯示 ¥（不是 NT$）
    pg.get_by_role('button', name='記一筆').click()
    dlg = pg.get_by_role('dialog')
    dlg.get_by_label('幣別').select_option('JPY')
    dlg.get_by_label('金額').fill('500')
    dlg.get_by_role('button', name='自訂金額').click()
    pv = dlg.locator('.split-pv')
    expect(pv.first).to_have_text('¥125')                      # 4 人平均
    for t in pv.all_text_contents(): assert t.startswith('¥'), t
    dlg.get_by_label('小安 金額').fill('200')
    expect(dlg.locator('.split-pv[data-id]').first).to_have_text(re.compile(r'^¥'))
    assert all(t.startswith('¥') for t in pv.all_text_contents() if t), pv.all_text_contents()
    shot('60-custom-amount-jpy')
    # 依份數、平分也一樣
    dlg.get_by_role('button', name='依份數').click()
    for t in pv.all_text_contents(): assert t == '' or t.startswith('¥'), t
    # 換成台幣就顯示 NT$
    dlg.get_by_label('幣別').select_option('TWD')
    expect(pv.first).to_have_text(re.compile(r'^NT\$'))

    # ---- 連按「記下這筆」：只記一筆，按鈕變成「儲存中…」
    dlg.get_by_label('幣別').select_option('JPY')
    dlg.get_by_role('button', name='平分').click()
    dlg.get_by_placeholder('項目名稱，例如：晚餐').fill('連按測試')
    before = pg.locator('.rec', has_text='連按測試').count()
    pg.evaluate("""() => { const b = [...document.querySelectorAll('.sheet button')].find((x) => x.textContent === '記下這筆');
      b.click(); window.__txt = b.textContent; window.__dis = b.disabled; b.click(); b.click(); b.dispatchEvent(new MouseEvent('click', { bubbles: true })); }""")
    assert pg.evaluate('window.__txt') == '儲存中…' and pg.evaluate('window.__dis') is True
    expect(pg.locator('.rec', has_text='連按測試')).to_have_count(before + 1)
    pg.wait_for_timeout(800)
    expect(pg.locator('.rec', has_text='連按測試')).to_have_count(before + 1)
    shot('61-no-duplicate')

    b.close()
srv.shutdown()
print('SAVE E2E OK' if not errors else 'ERRORS ' + '\n'.join(errors)); sys.exit(1 if errors else 0)
