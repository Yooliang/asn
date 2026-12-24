# ASN 主控台（console）

看板網站 https://asn-console.web.app（Firebase 專案 asnmessenger，站名 asn-console），資料放同專案的 Realtime Database。

- `public/`：網頁。
- `public/admin/`：管理後台的外框（登入、左邊選單，#7394），網址 `https://console.myasn.app/admin/`，見下面「管理後台」。
- `collector/`：收集程式與自動合併包；判斷全部在這裡，工作機與線上共用。
- `cloud/`：線上版（Cloud Functions，排程函式 `consoleCollect`），說明見 `cloud/README.md`。
- `scripts/`：設定 GitHub App 用的小工具；工作機的排程腳本（`.ps1`、`.vbs`）沒有搬進來，收集程式現在由線上版執行。
- `database.rules.json`：資料庫規則；`test/database-rules.test.mjs` 守門。
- `state/`、`.firebase/`：本機執行時產生，不進版控（見 `.gitignore`）。

## 管理後台

- **還沒開放**：`public/admin/switch.js` 的 `ADMIN_OPEN` 是 `false`，打開只看得到「還沒開放」。要先試，在自己的瀏覽器執行 `localStorage.asnConsolePreview = '1'` 再重新整理。
- **開放前要做的**：Supabase 的 Redirect URLs 加 `https://console.myasn.app/**`（`docs/AUTH.md`）；後台函式的 `ASN_CONSOLE_ORIGINS` 設 `https://console.myasn.app`，並給第一個帳號角色（`docs/BACKEND.md` 的「管理後台」）；最後把 `ADMIN_OPEN` 改成 `true`。
- **加一頁**：在 `public/admin/pages.js` 的 `PAGES` 加一列。`needs` 寫這一頁要用到的後台動作，做不到那個動作的人選單上看不到，直接打網址也進不去；`show(box, { call })` 畫內容，後台動作一律用 `call(動作, 參數)`。真正的檢查在後台函式，這裡只決定畫面。
- **登入**：半小時沒動作或滿十二小時就登出，憑證只放在那一個分頁。`browser-login.mjs`、`config.mjs` 分別是 `app/ui/lib/account/browser-login.mjs`、`shared/backend-config.mjs` 的副本，要改就改原本那份再複製過來。
- **探索預覽**（#7406）：發佈前看到的跟 App 一樣。`preview/` 只有外框，畫面是 `node site_console/build-preview.mjs` 從 `app/ui` 把探索頁和樣式整套帶過來，放在 `public/explore-preview/`（不進版控，部署時建；本機要看先跑一次，要有 `app/node_modules`）。要預覽的內容拿 `explore_check` 回的整份 `doc`，不送次數。
- **開發進度**：直接拿看板的 `index.html` 和 `app.js` 來畫，看板改了這裡就跟著改。公開的看板照舊在首頁。

## 測試與部署

測試：在這個資料夾 `node --test`，不用安裝套件。

部署：網頁（`public/`）由 `.github/workflows/console-deploy.yml` 自動部署，只動到 `site_console/public/`、`firebase.json`、`.firebaserc`（或部署流程本身）才觸發，PR 先演練設定檢查、合進 main 才真部署 hosting 的 console target（Yooliang/asn#4297）。線上版（Cloud Functions）與資料庫規則還沒有自動部署：部署用的 `package.json` 與鎖定檔還沒搬進來（相依版本要先符合開發紀律的 14 天規則），等那一片再補。

從 Yooliang/asn#4292 之後的新位置搬進來；原本只存在工作機的本機倉庫，來源提交 `cc96bab`（feat/cloud 分支）。
