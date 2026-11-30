# QA：明細搜尋（示範模式、手機尺寸）
import sys, os, re, http.server, threading, functools
from playwright.sync_api import sync_playwright, expect
ROOT = os.path.join(os.path.dirname(__file__), '..', 'web')
SHOTS = sys.argv[1] if len(sys.argv) > 1 else '/tmp/shots'
os.makedirs(SHOTS, exist_ok=True)
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8779), functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
errors = []
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True, locale='zh-TW')
    ctx.route('**/*', lambda r: r.abort() if not r.request.url.startswith('http://127.0.0.1') else r.continue_())
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
    shot = lambda n: pg.screenshot(path=f'{SHOTS}/{n}.png')
    pg.goto('http://127.0.0.1:8779/index.html'); pg.get_by_text('東京五日遊').click()
    pg.get_by_role('dialog').get_by_text('小安', exact=True).click(); pg.wait_for_timeout(400)
    box = pg.get_by_label('搜尋明細')
    recs = pg.locator('.rec')
    total = recs.count()
    assert total >= 5, total
    expect(pg.get_by_role('button', name='清除搜尋')).to_be_hidden()

    # 一個字一個字打：每次都只更新結果，輸入框不會失去焦點（手機鍵盤不會收起來）
    box.click(); box.press_sequentially('拉麵', delay=60)
    assert pg.evaluate("document.activeElement && document.activeElement.getAttribute('aria-label')") == '搜尋明細'
    expect(recs).to_have_count(1); expect(recs.first).to_contain_text('一蘭拉麵')
    expect(pg.locator('.search-count')).to_have_text('找到 1 筆')
    shot('80-search')
    # 金額：有沒有逗號、帶不帶符號都找得到
    for q in ['15200', '15,200', '¥15200']:
        box.fill(q); expect(recs).to_have_count(1); expect(recs.first).to_contain_text('teamLab')
    # 人名：付款人或分攤的人
    box.fill('米米'); n = recs.count(); assert 1 < n < total, n
    # 多個字＝全部都要符合
    box.fill('米米 拉麵'); expect(recs).to_have_count(1)
    # 全形數字、日期
    box.fill('１２/２'); expect(recs.first).to_be_visible()
    expect(pg.locator('.day-head')).to_have_count(1); expect(pg.locator('.day-head')).to_contain_text('12 月 2 日')
    box.fill('12月3日'); expect(pg.locator('.day-head')).to_contain_text('12 月 3 日')
    # 分類名稱
    box.fill('交通'); expect(recs.first).to_contain_text('成田特快')
    # 找不到 → 提示，可一鍵清除
    box.fill('zzz不存在'); expect(recs).to_have_count(0)
    expect(pg.get_by_text('找不到「zzz不存在」')).to_be_visible()
    pg.get_by_role('button', name='清除搜尋和篩選').click()
    expect(recs).to_have_count(total); expect(box).to_have_value('')
    # 搭配篩選：搜尋字保留，篩選一起生效
    box.fill('拉麵'); pg.locator('.chips.filters').get_by_role('button', name=re.compile('交通')).click()
    expect(pg.get_by_label('搜尋明細')).to_have_value('拉麵')
    expect(recs).to_have_count(0); expect(pg.get_by_text('（含上面的篩選）')).to_be_visible()
    pg.locator('.chips.filters').get_by_role('button', name='全部').click()
    expect(recs).to_have_count(1)
    # 切到別的分頁再回來，搜尋還在
    pg.get_by_role('tab', name='結算').click(); pg.get_by_role('tab', name='明細').click()
    expect(pg.get_by_label('搜尋明細')).to_have_value('拉麵'); expect(recs).to_have_count(1)
    # 清除鈕
    pg.get_by_role('button', name='清除搜尋').click()
    expect(recs).to_have_count(total); expect(pg.get_by_role('button', name='清除搜尋')).to_be_hidden()
    assert pg.evaluate("document.activeElement.getAttribute('aria-label')") == '搜尋明細'
    # 新增一筆後還是能搜到
    pg.get_by_role('button', name='記一筆').click()
    dlg = pg.get_by_role('dialog'); dlg.get_by_label('金額').fill('777'); dlg.get_by_placeholder('項目名稱，例如：晚餐').fill('伴手禮餅乾')
    dlg.get_by_role('button', name='記下這筆').click(); pg.wait_for_timeout(500)
    pg.get_by_label('搜尋明細').fill('伴手禮'); expect(recs).to_have_count(1); expect(recs.first).to_contain_text('777')
    b.close()
srv.shutdown()
print('SEARCH E2E OK' if not errors else 'ERRORS ' + '\n'.join(errors)); sys.exit(1 if errors else 0)
