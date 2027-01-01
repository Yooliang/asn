# ASN 的 LINE 入口站台

受邀者在 LINE 裡打開 ASN 的站台資料夾（#4409）。畫面程式在 `app/ui`（入口頁 `pages/liff/liff.html`、`lib/liff/`），這裡只放建置與站台設定。目前有載入畫面、第一次使用的同意並建立帳號頁、加入群組頁、協作群組清單、對話頁、無法使用頁；部署流程見下面「部署」（#4411）。

## 網址

LINE 後台的 LIFF endpoint URL 設成站台根網址。LIFF 連結後面的路徑會接到這個網址後面：

- `https://liff.line.me/〈LIFF ID〉/i/〈邀請碼〉`：加入群組頁。
- `https://liff.line.me/〈LIFF ID〉/c/〈群組代號〉`：那個群組（#4408 的推播用這個）。
- `https://liff.line.me/〈LIFF ID〉`：協作群組清單。

`firebase.json` 把所有不是檔案的路徑改寫到 `pages/liff/liff.html`，建置時在頁面加 `<base href="/pages/liff/">`，頁內的相對網址才不會跟著 `/i/…` 跑掉。

## 建

在要看的分支上（先在 `app` 裝好相依套件，`release/prep.mjs` 會產 `vendor/liff.mjs`）：

```sh
node site_liff/build.mjs                  # 目前分支（只收 git 追蹤的檔，含尚未提交的修改）
node site_liff/build.mjs --with <分支>    # 目前分支的最新提交＋那支分支
```

輸出在 `site_liff/dist/`（不進版控）：

- 入口頁 `pages/liff/liff.html`，以及從 `pages/liff/liff.js` 沿著相對路徑引入找到的模組，原樣複製，其他畫面程式一律不收。
- 入口頁用到的樣式與圖：沿著頁面的 `link`、`img` 與樣式裡的 `url()` 收。
- `lib/web/web-templates.js`：樣板在建置時預先編譯（和網頁版同一套），`vendor/vue.global.prod.js` 換成不含編譯器的版本，安全政策不用開 `unsafe-eval`。
- `vendor/liff-config.mjs`：LIFF ID，建置時從環境變數 `ASN_LIFF_ID` 讀；沒設或格式不對就是空的，打開會顯示無法使用頁。
- `vendor/liff.mjs`：只打包初始化、看是不是在 LINE 裡、登入、看登入狀態、取 ID token、讀 ID token 內容（看過期沒）、開外部網址幾個模組（`build/liff-entry.mjs`）。
- `vendor/web-config.mjs`：後端網址、公開金鑰與版號，和網頁版同一份產法。

## 開網址與存檔案

LINE 自己的瀏覽器不支援 `<a download>`（LINE 官方文件列在不支援的項目）。在 LINE 裡點訊息裡的網址、按附件的下載，都用 `liff.openWindow({ external: true })` 交給手機的瀏覽器；附件交出去的是後台給的短效下載網址，先核對過主機與型別。不在 LINE 裡打開入口時，照網頁版的做法開新分頁、直接下載。

## LINE SDK

`@line/liff` 2.32.0，版號寫死。套件寫明使用 LIFF 就受 LINE Developers Agreement 約束，見 `THIRD_PARTY_NOTICES.md`。SDK 會連 `https://api.line.me`，初始化時也會從 `https://liffsdk.line-scdn.net` 抓自己的多語系字（沒開的話 SDK 的錯誤提示會變成原始鍵名）；登入時整頁轉到 LINE 的登入頁，回來再換 ASN 憑證。`vendor/liff.mjs` 由三邊共用的 `release/prep.mjs` 產生，電腦版與手機版的 `ui/vendor` 也會有這一份（約 83 KB），不會被載入。

## 安全政策

`firebase.json` 的安全政策：`script-src 'self' 'wasm-unsafe-eval'`（後者只給轉照片的編碼器，見 `app/ui/lib/photo/webp-canvas.mjs`）；`connect-src` 只有後台的 `https://` 與 `wss://` 主機加 `https://api.line.me`、`https://liffsdk.line-scdn.net`；`frame-ancestors 'none'`、`object-src 'none'`、`base-uri 'self'`、`form-action 'none'`。測試 `app/test/tools/site-liff-4409.test.mjs` 逐項比對。

## 部署（#4411）

流程檔是 `.github/workflows/liff-deploy.yml`（流程名稱 `liff-deploy`），跟官網那支 `site-deploy` 分開，所以 LINE 入口部署失敗不擋發版。部署到 Firebase 專案 `asnmessenger` 的站台 `asn-liff`（網址 `https://asn-liff.web.app` 與 `https://line.myasn.app`）。做法跟網頁版那支 `webapp-deploy` 一樣，差別寫在下面。

- **PR 只演練**：改到這支流程檔、`site_liff/**`、`site_webapp/deploy.mjs`（共用安全政策的拆法與抓標頭）、`release/FIREBASE_TOOLS_VERSION` 或 `release/online_checks.mjs` 的 PR 會跑演練（範圍登記在 `ci/scope.mjs` 的 `PR_PATHS_WITHOUT_PUSH`）。演練不碰金鑰、不部署：`node site_liff/deploy.mjs check`（站台是 `asn-liff`、`public` 指到 `build.mjs` 的輸出資料夾、只有一條改寫把所有路徑都交給 `pages/liff/liff.html`、沒有轉址、`.firebaserc` 的預設專案是 `asnmessenger`、安全政策合規），以及確認固定版本的 `firebase-tools` 抓得到、能執行。
- **跟發版部署**：`ASN 發版（標籤觸發）` 跑完而且成功，這支會被叫起來，取出那個標籤的提交部署。發版失敗就不演練也不部署。
- **手動觸發**：在 Actions 頁對 `liff-deploy` 按 Run workflow。只有選 `main` 才會真部署；選別的分支只跑演練。
- **開關**：真部署另外要 repo 變數 `ASN_LIFF_DEPLOY` 設成 `on` 才會跑，合進主線也不會自己蓋掉站台上現在的示意站。打開前要先有：站台 `asn-liff` 在 Firebase 建好、`line.myasn.app` 接上這個站台（線上核對兩個網址都要通）、repo 變數 `ASN_LIFF_ID` 設成 LINE 後台的 LIFF ID、`site-deploy` 環境的核准規則。第一次真部署由擁有者確認後手動觸發（會蓋掉示意站），看過線上核對通過再交給發版自動跑；時間與確認人記在 #4411。
- **真部署做什麼**：掛 GitHub 環境 `site-deploy` 取金鑰，照 lock 檔裝相依、`node release/prep.mjs`、帶 `ASN_LIFF_ID` 跑 `node site_liff/build.mjs`，在 `dist/deployed.txt` 記下這次部署的提交，跑 `node site_liff/deploy.mjs ready`（演練那些再加上：入口頁建好了、`vendor/liff-config.mjs` 帶著格式對的 LIFF ID、`deployed.txt` 是這次的提交；LIFF ID 沒設就紅、不部署，免得上線只看到無法使用頁），寫入部署憑證暫存檔，`firebase-tools deploy --only hosting:asn-liff --project asnmessenger`，最後線上核對，憑證暫存檔不論成敗都刪掉。
- **線上核對**：`node site_liff/deploy.mjs verify` 抓兩個網址的根網址與一條邀請路徑（`/i/check`，看改寫有沒有生效）的回應標頭：安全政策要等於 `firebase.json` 寫的那一條，而且 `script-src` 只有 `'self' 'wasm-unsafe-eval'`、沒有 `unsafe-eval`、`connect-src` 只有後台的 `https://` 與 `wss://` 加 LINE SDK 的兩個來源、`frame-ancestors 'none'`；`deployed.txt` 要等於這次部署的提交。最多試 10 次、每次隔 6 秒。
- **失敗通知**：發版叫起或在 `main` 手動觸發、開關打開時，演練、部署或線上核對失敗（含被取消），會在發版紀錄議題（repo 變數 `ASN_RELEASE_ISSUE`）留一則，開頭固定「【LINE 入口部署失敗】」，只帶流程名稱、提交前 8 碼與這一輪的連結。
- **打開 LINE 登入**：部署本身不打開訪客路線。擁有者在第一次真部署完成、#4403 已部署之後，才設正式環境的 `ASN_LIFF_ORIGINS` 與 LINE Login channel ID（#4411 第 7 點），時間與確認人記在 #4411。

## 回滾

線上壞了要回上一版，兩種做法擇一（都要有 Firebase 專案 `asnmessenger` 的 Hosting 管理權限，由擁有者或擁有者指定、有這個權限的人做）：

1. Firebase 主控台 → Hosting → 站台 `asn-liff` → 版本紀錄，在上一個好的版本按「回復」。
2. 指令：在主控台的版本紀錄查到上一個好的版本代號，跑 `npx firebase-tools@<release/FIREBASE_TOOLS_VERSION 的版本> hosting:clone asn-liff@<版本代號> asn-liff:live --project asnmessenger`。

要先停掉之後的自動部署，把 repo 變數 `ASN_LIFF_DEPLOY` 改成 `on` 以外的值。
