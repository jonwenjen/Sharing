# 交接筆記（給接手這個 repo 的新 Claude session）

任何一個新開的 session，只要 clone 了這個 repo，就會看到這份文件——不用依賴任何 Project 或記憶功能。

_最後更新：2026-12-01（v1.19）_

## 這是什麼專案
LINE 群組記帳／分帳工具（類似 Splitwise / Lightsplit），前端是 LIFF 網頁（`web/`），後端是 Cloudflare Worker（`worker/`）+ D1。詳細規格看 `DESIGN.md`，開發規則看 `README.md`。

## 開發模式（重要，跑測試前一定要看）
`web/js/config.js` 的 `LIFF_ID`／`API_BASE` 若留空，會自動切換成「示範模式」（資料存在瀏覽器 localStorage，不連真的後端）。**任何 Playwright/E2E 測試都要在示範模式下跑**：
```bash
# 跑測試前
sed -i "s/LIFF_ID: '[^']*'/LIFF_ID: ''/; s/API_BASE: '[^']*'/API_BASE: ''/" web/js/config.js
npm run build:demo   # 重新打包 dist/demo.html（示範模式）
python3 tests/e2e_xxx.py /tmp/shots
npm test             # 單元測試

# 跑完一定要還原，不然會把清空的 config 提交上去：
git checkout -- web/js/config.js
npm run build:demo   # 用正式 config 重新打包一次
```

## 版本歷史（v1.8 → v1.19）
- **v1.8**：記帳小技巧（金額可輸入算式、依項目名稱自動分類、記住上次付款人/幣別/分攤、複製成新一筆）、合併重複成員、吃什麼轉盤（單層 40 個候選）
- **v1.9**：吃什麼轉盤改成四大項（餐點／小吃／飲料／甜點），各自分區顯示（例如餐點分「正餐料理／速食連鎖／超商」）；飲料加入南部起家品牌（50嵐、清心福全、迷客夏、茶の魔手、翰林茶館、雙全紅茶、樺達奶茶）；轉完回到轉盤主畫面而非直接關閉
- **v1.10**：
  - 「存入公費」的「誰存入」改成可複選（預設全員勾選，可全選/全部取消）；勾多人時金額平分成多筆各自的單人存入紀錄，跟舊資料格式相容、後端沒動
  - 甜點新增「連鎖甜點」「連鎖咖啡店（甜點）」兩個分區

- **v1.11**：
  - 吃什麼轉盤「轉XX！」按鈕移到細項清單上方（品項多時不用滑到底）
  - 帳本標題列：爬梯子右邊新增「手指抽籤」；使用說明、設定移到標題下方靠右
  - 手指抽籤（`web/js/fingerui.js`）：每人一根手指放上螢幕 → 第一根放上後 3 秒鎖定 → 5 秒內揭曉；模式同爬梯子（命運／配對／優先權），抽籤邏輯是 `ladder.js` 的 `fingerDraw()`（純函式、有單元測試）；沒觸控時可用滑鼠點

- **v1.12**：爬梯子、手指抽籤、吃什麼轉盤加上熱血音效與震動（`web/js/sfx.js`）。音效用 Web Audio 即時合成、不用音檔；Android 用 `navigator.vibrate`，iPhone 用 iOS 18 切換開關的觸覺回饋。遊戲畫面右上角可關音效（記在 localStorage）。`tests/e2e_sfx.py` 攔截振盪器與 vibrate 驗證

- **v1.13**：
  - iPhone 靜音模式下遊戲沒聲音 → 進遊戲時把 `navigator.audioSession.type` 設成 `playback`（iOS 17+），舊版 iOS 先播一段無聲 `<audio>`；離開遊戲還原成 `auto`
  - LINE 群組裡只打 `+1`～`+5`（沒寫幣別的 1～5 整數）不記帳（`parse.js`）
  - `worker.yml` 的部署路徑加上 worker 會 import 的 `parse.js`、`messages.js`、`ladder.js`（之前改這些檔案不會重新部署機器人）

- **v1.14**：
  - 記一筆的每人金額（自訂金額／平分／依份數）改用輸入的幣別顯示，不再一律顯示帳本幣別
  - 防重複記帳：按下「記下這筆」後按鈕鎖住（儲存中…）；每開一次記一筆產生一個 16 碼編號送到後端，後端 `insertRecord` 用 `INSERT OR IGNORE`，同編號重送只回傳第一筆（`tests/api.test.mjs`、`tests/e2e_save.py`）

- **v1.15**：各幣別分開結算的帳本，外幣紀錄以前存的匯率是 1，明細的「≈ 台幣」等於沒換算。明細改用參考匯率（帳本固定匯率，或消費日匯率，背景載入後補上，`refRate()`／`convText()`）；「你 ±」改用紀錄本身的幣別；新記的外幣紀錄在分開結算時也存真實匯率（編輯舊紀錄再存也會補上）。`tests/e2e_conv.py`

- **v1.16**：修正「改成合併結算後，日幣直接當台幣相加」：後端 `loadLedger` 先跑 `repairRates`，把外幣但匯率 = 1 的紀錄補上真實匯率（帳本固定匯率優先，否則消費日匯率），網頁、LINE 結算、匯出都一致；取不到匯率的下次載入再補

- **v1.17**：明細搜尋（`listTab` 的 `searchText()`：項目、備註、分類、人名、金額、幣別、日期；多個字 AND；全形半形不分；打字時只重畫結果，輸入框不重建以免手機鍵盤收起）。`tests/e2e_search.py`

- **v1.18**（整體 review 後的修正）：
  - 公費沒有保管人時，「公費」當成一方算轉帳（原本整個算不出來，LINE 還會誤回「已經結清」）
  - 合併成員遇到自訂金額（有人留空）時，其他人的份額會被改變 → 先算出實際金額再寫成固定金額
  - LINE 快速記帳全形標點／字母（，．ＪＰＹ＄）先轉半形；「+1 lol」不再被當成幣別而記帳
  - CSV／表格匯出：開頭是 = + - @ 的文字前加 ' ，避免在 Excel／Google 試算表變成公式
  - 後端：復原紀錄前檢查成員還在；repairRates 不動封存帳本、不看已刪除、每次最多查 6 天、取不到就停；LINE「取消這筆」擋封存帳本；webhook 重送用 webhookEventId 去重；公費保管人必須是成員；邀請碼只給建立者／綁定成員／管理員；worker 部署加 concurrency；001 migration 改成 no-op

- **v1.19**：LINE 快速記帳的單獨 `$` 改成帳本幣別（台灣人寫 $ 多半指台幣），美金要寫 `USD`／`US$`／「美金」

相關檔案：`web/js/foodwheel.js`（轉盤）、`web/js/app.js`（記帳編輯器、公費）、`web/js/money.js`（分帳邏輯、自動分類）。

## 推送
- 雲端 session 已經可以直接 `git push`。使用者要求：**commit 後直接 push 到 `main`，不用開分支或 PR**。
- 推到 `main` 且改到 `web/**` 時，GitHub Actions（`pages.yml`）會自動部署到 GitHub Pages；手機上看到舊版通常是 LINE 內建瀏覽器快取，關掉重開即可。
- 雲端 session 的 git proxy 不允許刪除遠端分支（403），要刪請使用者自己在 GitHub 上刪。

## 開發慣例
- 商業邏輯（分帳、結算、猜分類）在 `web/js/money.js`，純函式、有單元測試（`tests/money.test.mjs`）
- 每個功能都有對應的 Playwright E2E（`tests/e2e*.py`），檔名對應功能（`e2e_food.py`＝轉盤、`e2e_fundin.py`＝公費複選、`e2e_ladder.py`＝爬梯子、`e2e_finger.py`＝手指抽籤（用 CDP 模擬多點觸控）…）
- 雲端容器裡 pip 裝的 Playwright 版本跟預裝的 Chromium 對不上時，用 `launch(executable_path=<`/opt/pw-browsers/chromium-*/chrome-linux*/chrome` 找到的那個>)` 跑（不要改測試檔提交）
- 示範版是把所有模組串成一個檔（`scripts/build-demo.mjs`），**各模組的頂層變數名稱不能重複**；新增模組要加進它的 `order`
- commit message 慣例：`vX.Y: 功能摘要（前端／後端）`，中文
- `dist/` 是 gitignore 的，`npm run build:demo` 本地產生即可，不用進版控
