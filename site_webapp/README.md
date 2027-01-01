# ASN 網頁版站台

網頁版本體的站台資料夾：把 `app/ui` 的清單頁（整合模式）建成只靠靜態託管就能開的網站。這裡管建置、安全政策、CI 守門與部署（#4412）。後台指令與登入的程式在 `app/ui/lib/web`。

## 和示範站（`site_demo/`）的差別

| | 示範站 `site_demo/` | 網頁版 `site_webapp/` |
|---|---|---|
| 主機 | 假後台加假主機，畫面全是假資料 | 網頁啟動模組（#4388）注入的網頁主機，不帶假主機與冒煙程式 |
| 頁面 | 目錄頁加每個狀態一份副本；根網址換到清單頁副本 | 只有 `pages/list/list.html`；根網址直接給它（改寫，不轉址，網址列留著根網址），舊的長網址照樣能開 |
| Vue | 含編譯器，安全政策帶 `unsafe-eval` | 不含編譯器，樣板在建置時預先編譯，安全政策沒有 `unsafe-eval` |
| 站外網址 | 換成 `https://example.com` | 原樣保留（後端網址、外部連結都要用真的） |
| 站台 | Firebase `asnmessenger-app` | Firebase `asn-message`（web.myasn.app） |

## 建與檢查

在要看的分支上（先在 `app` 裝好相依套件）：

```sh
node site_webapp/build.mjs                  # 目前分支（只收 git 追蹤的檔，含尚未提交的修改）
node site_webapp/build.mjs --with <分支>    # 目前分支的最新提交＋那支分支
node site_webapp/check.mjs                  # 無頭瀏覽器打開建好的頁面
node site_webapp/serve.mjs                  # 本機用站台設定的標頭開起來看，http://127.0.0.1:5070/
```

輸出在 `site_webapp/dist/`（不進版控）。

## 量一小時打幾次後台（#8823）

```sh
node site_webapp/measure-hour.mjs --browser=<無頭瀏覽器路徑> [--minutes=60]
```

- **怎麼量**：用真的瀏覽器開建好的網頁版，後台換成工具裡的假回應，常駐連線和門鈴也是假的，連線一直保持正常。瀏覽器的虛擬時間每次往前快轉一分鐘，分動作數網頁發給後台的請求。
- **要先準備**：先建好網頁版。用 root 跑時會自動加 `--no-sandbox`。
- **輸出**：開頁那幾秒的請求次數、快轉期間每個動作的次數，以及連線上送了哪些訊框。
- **限制**：假後台只回最小的形狀，所以這個數字是「沒有人動」時的量；有人發言、門鈴響的情況不在裡面。共用的暫存、換名、掃描走 `build/lib/site-build.mjs`；樣板預先編譯在 `build/lib/precompile-templates.mjs`。

## 樣板怎麼預先編譯

1. 在子行程裡載入 `app/ui/lib`、`app/ui/parts` 下寫了 `template` 的模組，把匯出的元件（含工廠函式產的、帶變數組出來的）收成一張樣板清單；程式裡每一個純字串寫法的 `template:` 都要在清單裡，少一份建置就停。
2. 清單與 `list.html` 的根畫面一起用 Vue 附的編譯器編成函式，輸出 `lib/web/web-templates.js`，用 `Vue.registerRuntimeCompiler` 接上：執行期的樣板編譯只查這張表，查不到就丟「網頁版沒有預先編譯這份畫面樣板」。
3. `pages/list/list.js` 的根元件加上 `render`，`list.html` 的 `#app` 清空。`vendor/vue.global.prod.js` 換成套件附的執行期版本。

## 分頁圖示

建置時在 `list.html` 的標題後面加上分頁圖示、加到手機主畫面的圖示與名稱（ASN）。圖示檔跟官網同一份，從 `site_official/public/` 複製，這裡不另存。

## 程式檔怎麼合起來（#7569）

`build/lib/bundle-scripts.mjs` 用 esbuild 把啟動模組和 `pages/list/list.js` 連同它們載入的模組合成 `lib/web/bundle/` 底下幾個檔，`list.html` 改載那幾個。原本的小檔照樣留在輸出裡（`check.mjs` 會單獨載來檢查），頁面不再載它們。

- `vendor/` 的第三方檔不合進來：大頭貼風格是要用才載。
- 「啟動中…」在輸出裡移到 Vue 前面，電腦寬度也顯示。
- 頁面上找不到要換的那一行就停止建置。

## 安全政策與檢查

`firebase.json` 的安全政策：`script-src 'self' 'wasm-unsafe-eval'`（後者只給轉照片的編碼器，見 `app/ui/lib/photo/webp-canvas.mjs`；沒有 `unsafe-eval`）；`connect-src` 只有後台的 `https://` 與 `wss://` 主機（取自 `shared/backend-config.mjs`）；`img-src` 只有自己、`data:`、`blob:` 與後台主機；`frame-ancestors 'none'`、`object-src 'none'`、`base-uri 'self'`。測試 `app/test/tools/site-webapp-4395.test.mjs` 逐項比對。

`check.mjs` 打開建好的頁面：安全政策違規、站外連線、沒預期的錯誤都算失敗，並確認預先編譯的元件畫得出來、沒編進表的樣板會被拒絕。沒登入時還要看到登入畫面（Google 與 GitHub 兩顆按鈕）；任何未捕捉的錯誤（包括「網頁版還沒有這個功能」）都算失敗。

沒在真的瀏覽器裡開過完整畫面；CI 的無頭瀏覽器檢查是目前唯一的實跑。

## 部署（#4412）

流程檔是 `.github/workflows/webapp-deploy.yml`（流程名稱 `webapp-deploy`），跟官網那支 `site-deploy` 分開。部署到 Firebase 專案 `asnmessenger` 的站台 `asn-message`（網址 `https://asn-message.web.app` 與 `https://web.myasn.app`）。

- **PR 只演練**：改到這支流程檔、`site_webapp/**`、`release/FIREBASE_TOOLS_VERSION` 或 `release/online_checks.mjs` 的 PR 會跑演練（範圍登記在 `ci/scope.mjs` 的 `PR_PATHS_WITHOUT_PUSH`）。演練不碰金鑰、不部署，只做三件事：`node site_webapp/deploy.mjs check`（`firebase.json` 能解析、站台是 `asn-message`、`public` 指到 `build.mjs` 的輸出資料夾、`.firebaserc` 的預設專案是 `asnmessenger`、安全政策合規、簽核清單和當下掃描一致），以及確認固定版本的 `firebase-tools` 抓得到、能執行。
- **跟發版部署**：`ASN 發版（標籤觸發）` 跑完而且成功，這支會被叫起來，取出那個標籤的提交部署。發版失敗就不演練也不部署。網頁版部署失敗不擋發版。
- **手動觸發**：在 Actions 頁對 `webapp-deploy` 按 Run workflow。只有選 `main` 才會真部署，部署的是當下 `main` 的最新提交；選別的分支只跑演練。
- **開關**：真部署另外要 repo 變數 `ASN_WEBAPP_DEPLOY` 設成 `on` 才會跑。擁有者做完母單 #4373 第 8 節（Auth 回呼網址、Edge 環境變數 `ASN_WEB_ORIGINS`、`site-deploy` 環境的核准規則）之後才打開；第一次真部署由擁有者確認後手動觸發，看過線上核對通過再交給發版自動跑。
- **真部署做什麼**：掛 GitHub 環境 `site-deploy` 取金鑰（核准規則由擁有者設），照 lock 檔裝相依、`node release/prep.mjs`、`node site_webapp/build.mjs`，在 `dist/deployed.txt` 記下這次部署的提交，跑 `node site_webapp/deploy.mjs ready`（演練那些再加上簽核清單每一處都簽完，沒簽完就紅、不部署），寫入部署憑證暫存檔，`firebase-tools deploy --only hosting:asn-message --project asnmessenger`，最後線上核對，憑證暫存檔不論成敗都刪掉。
- **線上核對**：`node site_webapp/deploy.mjs verify` 抓兩個網址的根網址與 `pages/list/list.html` 回應標頭：安全政策要等於 `firebase.json` 寫的那一條，而且 `script-src` 只有 `'self' 'wasm-unsafe-eval'`、沒有 `unsafe-eval`、`connect-src` 只有後台的 `https://` 與 `wss://` 兩個來源（後台主機取自 `shared/backend-config.mjs`）；`deployed.txt` 要等於這次部署的提交。抓取與重試用 `release/online_checks.mjs` 的零件，最多試 10 次、每次隔 6 秒。
- **失敗通知**：發版叫起或在 `main` 手動觸發、開關打開時，演練、部署或線上核對失敗（含被取消），會在發版紀錄議題（repo 變數 `ASN_RELEASE_ISSUE`）留一則，開頭固定「【網頁版部署失敗】」，只帶流程名稱、提交前 8 碼與這一輪的連結，不貼 log；留言失敗只寫進這一輪的摘要，不讓流程更紅。

## 簽核清單（`html-signoff.json`）

畫面裡把 HTML 直接塞進頁面的地方（屬性 `v-html=`、指定 `.innerHTML =`／`.outerHTML =`、呼叫 `insertAdjacentHTML(`），每一處都要由另一位審查者看過、簽過才能部署（#1751 定案 12）。掃描範圍是 `app/ui`（`vendor` 不算），只算程式真的用到的地方，整行註解（`//`、`*`、`/*` 開頭）不算。掃描與比對在 `html-signoff.mjs`。

- 清單每一處一筆：`file`（檔名）、`snippet`（那一處的寫法片段，比對靠它）、`nth`（同檔同片段的第幾個）、`line`（行號，只當參考、不比對）、`signed`（簽核的人與日期）。
- 畫面多了、少了或改了一處，主線的 node 測試（`app/test/tools/webapp-deploy-4412.test.mjs`）和部署演練都會紅，紅燈訊息會列出是哪一處。作者跑 `node site_webapp/html-signoff.mjs --write` 照當下掃描改寫清單：沒變的那幾處保留原本的簽核，新的或片段改了的那幾處 `signed` 會是空字串。只看比對結果不改檔：`node site_webapp/html-signoff.mjs`。
- 怎麼簽：作者以外的另一位審查者在 PR 上逐處看那一處塞進去的內容是不是都先跳脫過或是固定的圖示，在 PR 留言逐處寫「簽核：檔名 片段」；作者再把那位審查者的名字和日期填進對應那一筆的 `signed`，寫成「名字 年-月-日」（例如 `大象 2026-12-22`）。格式不對當沒簽。
- 演練只要求清單和掃描一致；真部署另外要求每一處都簽完，有一處沒簽就紅、不部署。

## 回滾

線上壞了要回上一版，兩種做法擇一（都要有 Firebase 專案 `asnmessenger` 的 Hosting 管理權限，例如 Firebase Hosting 管理員或專案擁有者；由擁有者或擁有者指定、有這個權限的人做）：

1. Firebase 主控台 → Hosting → 站台 `asn-message` → 版本紀錄，在上一個好的版本按「回復」。
2. 指令：在主控台的版本紀錄查到上一個好的版本代號，跑 `npx firebase-tools@<release/FIREBASE_TOOLS_VERSION 的版本> hosting:clone asn-message@<版本代號> asn-message:live --project asnmessenger`（複製某一個版本用 `站台@版本代號`；`站台:名稱` 是預覽頻道的寫法，複製的是頻道上現在的版本，不是舊版本）。

回滾之後線上的 `deployed.txt` 也跟著回到那一版記的提交。回滾不會改 repo，修好之後照常跟下一次發版或手動觸發部署。

沒在真的 Firebase 上跑過真部署、線上核對與回滾；流程裡的每一段 shell 都在本機用假的指令跑過，線上核對用假的網站跑過。
