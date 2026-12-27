# ASN 網頁

畫面預覽站（假資料；真的網頁版在 `site_webapp/`）：`app/ui` 的真畫面配冒煙測試的假後台，建成只靠靜態託管就能開的網站。

畫面只收電腦版的「整合（一個視窗）」版面，之後的畫面需求先在這裡對齊。例外是「LINE 入口」那一組：那是只在 LINE 裡開的另一頁（`app/ui/pages/liff/liff.html`），固定現代版、不跟著外觀切換；示範站把頁面的入口換成 `liff-demo.mjs`（不載 LINE SDK、不打後台，指令照 LINE 主機的指令表擋，網址歷程只在記憶體），起始網址寫在 `screens.mjs` 每一格的 `route`。目錄頁的「桌面／手機」是同一頁，只改寬度（手機＝窄到一次只顯示一欄的桌面版），不放手機版那套頁面。

- 只部署預覽站：Firebase 站台 `asnmessenger-app`，正式網址：https://demo.myasn.app/（Firebase 預設網址 https://asnmessenger-app.web.app 並存） 。官網（`site_official/`）是另一份設定，這裡的指令不會動到它。不開預覽頻道、不留第二個網址。
- 首頁（`index.html`）打開就是主程式本身：整頁換成清單頁副本，佔滿整個瀏覽器視窗、跟著視窗大小變化，不畫自畫的標題列，打開停在主清單（都和網頁版一樣），整個畫面可以自己點。網址帶 `?skin=` 指定外觀。情境設定頁 `scenario.html`（首頁不放連結，給自己人用）可把首頁切成「網頁版」：殼與主機一起換成網頁版，網頁版沒有的指令一律回「網頁版還沒有這個功能」，用來看網頁版哪裡會壞；情境只存在開這一頁的瀏覽器，不會帶到別的設備，網址帶 `?scenario=web` 也行（優先）。只模擬前端兩層（能力表、主機指令表），後台依級別的拒絕、登入狀態、真的網路錯誤沒有模擬。網頁版情境下被拒絕的指令會記下名稱與次數（群組動作連動作名，不記內容），列在情境頁，示範頁每載入一次重記，可按「清除」。固定情境的目錄在 `catalog.html`（首頁不放連結）。要改首頁的假資料改 `site_demo/lib/screens.mjs` 的 `DEMO`。
- 畫面裡除了版本號與更新記錄，全部是假資料，不連任何後台、不收集任何資料（沒有統計追蹤，也不送出任何表單）。
- 外部連結一律擋：預覽頁裡點站外連結不會導覽也不會開新分頁，`window.open` 什麼都不做；站內連結照舊。
- 不給搜尋引擎收錄：每個頁面都有 noindex，託管標頭也帶 `X-Robots-Tag`。

## 建

在要看的分支上（先在 `app` 裝好相依套件）：

```sh
node site_demo/build.mjs                     # 目前分支的畫面（只收 git 追蹤的檔，含尚未提交的修改）
node site_demo/build.mjs --with <分支>       # 目前分支的最新提交＋那支分支（不動工作樹，尚未提交的修改不算）
```

輸出在 `site_demo/dist/`（不進版控）。要加畫面或狀態改 `site_demo/lib/screens.mjs`；假資料名稱用通用示範名。版本號（關於頁、設備詳情）與設定「更新」頁的記錄建置時讀 `app/package.json` 與 `app/CHANGELOG.md`（最新 20 筆），跟著主線走，不用手動改；記錄裡的站外網址會被換成 `https://example.com`。

建置會把畫面程式與冒煙假資料原樣放進輸出，所以先做公開前的檢查：

1. 廣告資料一律清空：畫面上的廣告區塊在預覽頁已拿掉，`app/ui/lib/roster/tabs.mjs` 裡的廣告清單（`ADS`）也整段換成空陣列。找不到那個陣列（app 改了寫法）就建置失敗，不會默默讓廣告字串漏出去。規則在 `build/lib/clear-ads.mjs`。
2. 非 `vendor`（第三方程式）的文字檔裡，站外網址一律換成 `https://example.com`。
3. 再套本機換名表（見下）。
4. 最後整個輸出掃一遍：本機路徑、信箱（`example.com`、`example.org` 之外）、內網位址、站外網址只要還有，建置就失敗、不產出 `dist`。`vendor` 資料夾不處理也不掃。

規則寫在 `build/lib/scan-names.mjs`。

### 本機換名表

像真的人名、設備名、專案名只有自己的電腦才知道，不寫進版控。要擋這類字，在自己的電腦放 `site_demo/lib/names.local.mjs`（已加進 `site_demo/.gitignore`，不會被提交）。

- 沒有這個檔：建置時印一行「沒有本機換名表，只做通用檢查」，照樣建。
- 有這個檔：匯出兩個陣列。`RENAMES` 是建置時要換掉的（正規表示式與取代字串成對）；`EXTRA_FORBIDDEN` 是輸出裡不准出現的（類別名稱與正規表示式成對），在通用檢查之外再加。兩個可以只給一個。
- 形狀不對會直接丟錯，不會默默略過。載入的程式在 `site_demo/lib/local-names.mjs`。

## 檢查與本機看

```sh
node site_demo/check.mjs                     # 無頭瀏覽器逐一打開每個畫面、狀態、外觀：有錯誤或對外連線就失敗；每套外觀另驗站外連結被擋，並打開首頁確認停在主清單、主程式佔滿整頁（三種視窗大小、改大小跟著變、沒有自畫標題列），再走一遍情境設定（網頁情境下殼真的是網頁、情境頁按了存得進去）
node site_demo/serve.mjs                     # http://127.0.0.1:5050/，標頭同 site_demo/firebase.json
```

檢查之前要先建過（`site_demo/dist/` 要在）。首頁本機是 http://127.0.0.1:5050/ 。`site_demo/check.mjs` 已接進 CI（#3851，PR 動到預覽站時三套外觀各跑一份），本機改了預覽站也可自己跑一次。

## 部署（只部預覽站）

平常不用手動部署：主線合進改到預覽站範圍的改動、主線上的預覽站檢查三套外觀都過了，`.github/workflows/demo-deploy.yml` 就把檢查過的那一份部署上去（#3878）。要不要部署由 `ci/demo_deploy.mjs` 判斷：拿線上 `deployed.txt` 記的提交和這一版比，中間有改到預覽站範圍或部署流程本身才部署；線上已經是同一版或更新的就不部署。部署後兩個網址都核對 `deployed.txt` 與首頁，沒過或判斷出錯就在發版紀錄議題留一則「【demo 站部署失敗】」。demo 站部署失敗不算主線紅，不擋合併。

CI 上沒有本機換名表（`site_demo/lib/names.local.mjs`），自動部署建出來的只做通用檢查，跟沒放這個檔的本機建置一樣。

手動只在要提早看的時候用：手動部署的沒有 `deployed.txt`，下一次主線部署會當成第一次，蓋回主線那一版。版本照 `release/FIREBASE_TOOLS_VERSION`。先建好、看過、檢查通過，在 `site_demo` 資料夾裡執行：

```sh
npx firebase-tools@15.35.0 deploy --only hosting:asnmessenger-app --project asnmessenger
```
