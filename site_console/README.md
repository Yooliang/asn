# ASN 主控台（console）

看板網站 https://asn-console.web.app（Firebase 專案 asnmessenger，站名 asn-console），資料放同專案的 Realtime Database。

- `public/`：網頁。
- `collector/`：收集程式與自動合併包；判斷全部在這裡，工作機與線上共用。
- `cloud/`：線上版（Cloud Functions，排程函式 `consoleCollect`），說明見 `cloud/README.md`。
- `scripts/`：設定 GitHub App 用的小工具；工作機的排程腳本（`.ps1`、`.vbs`）沒有搬進來，收集程式現在由線上版執行。
- `database.rules.json`：資料庫規則；`test/database-rules.test.mjs` 守門。
- `state/`、`.firebase/`：本機執行時產生，不進版控（見 `.gitignore`）。

測試：在這個資料夾 `node --test`，不用安裝套件。

部署：網頁（`public/`）由 `.github/workflows/console-deploy.yml` 自動部署，只動到 `site_console/public/`、`firebase.json`、`.firebaserc`（或部署流程本身）才觸發，PR 先演練設定檢查、合進 main 才真部署 hosting 的 console target（Yooliang/asn#4297）。線上版（Cloud Functions）與資料庫規則還沒有自動部署：部署用的 `package.json` 與鎖定檔還沒搬進來（相依版本要先符合開發紀律的 14 天規則），等那一片再補。

從 Yooliang/asn#4292 之後的新位置搬進來；原本只存在工作機的本機倉庫，來源提交 `cc96bab`（feat/cloud 分支）。
