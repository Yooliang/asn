# ASN 官方網站（site）

純靜態網站（HTML／CSS，不用前端框架；只有「共用版面」要在改完後跑一支產生腳本。例外：藍圖與版本更新兩頁用外部腳本從資料庫讀內容），放在 Firebase Hosting（Google Cloud 專案 `asnmessenger`，正式網址 https://myasn.app（www.myasn.app 並存；Firebase 預設網址 https://asnmessenger.web.app 保留不關，舊版 App 寫死它））。
同時是 Google 登入同意畫面要求的「應用程式首頁、隱私權政策、服務條款」。

| 頁面 | 檔案 |
|---|---|
| 首頁 | `public/index.html` |
| 隱私權政策 | `public/privacy.html`（網址 `/privacy`） |
| 服務條款 | `public/terms.html`（網址 `/terms`） |
| 找不到頁面 | `public/404.html`（網址打錯時 Firebase 自動顯示） |
| 主機核准頁 | `public/link/`（`/link/?code=ABCD-2345`；測試 `supabase/test/approve_page.test.mjs`；Supabase Redirect URLs 要加 `https://myasn.app/link/`、`https://myasn.app/link/**`、`https://www.myasn.app/link/`、`https://www.myasn.app/link/**`、`https://asnmessenger.web.app/link/`、`https://asnmessenger.web.app/link/**`（加新不刪舊）） |
| 藍圖 | `public/roadmap.html`（`/roadmap`；各里程碑是寫在頁面裡的未來規劃，要改里程碑直接改這個檔；支援總表與待辦內容在資料庫，見下方；樣式 `home.css`＋`sub.css`；測試 `supabase/test/roadmap_page.test.mjs`） |
| 版本更新 | `public/log.html`（`/log`；只列發版、最新在上，內容在資料庫；網址沿用 `/log`） |
| 邀請加入頁 | `public/i/`（`/i/…`，有自己的腳本與較嚴的 CSP） |
| 雲端代理技能說明 | `public/skill/`（`/skill/`；說明本體 `asn-cloud-agent.md`，輕量檢查 `version.json`） |

## 共用版面：選單、Logo、圖示怎麼改

每一頁的頁首（Logo＋選單）、頁尾連結、網站圖示 `<link>` 都只在 `make-layout.mjs` 寫一份（`NAV`、`BRAND`、`FOOTER_NAV`、`PAGES`），再寫進各頁標記區段 `<template data-layout="header:start"></template>` 到 `<template data-layout="header:end"></template>`（另有 `head`、`footer` 兩種）之間。**區段內不要手改。**

- **改選單**：編輯 `make-layout.mjs` 的 `NAV`，執行 `node site_official/make-layout.mjs`。順序固定：首頁、功能、畫面、下載、藍圖、版本更新、隱私權政策、服務條款；首頁的錨點在別的頁要寫完整連結（`/#features`）。目前頁自動加 `aria-current="page"` 並高亮。
- **新增一頁**：在 `PAGES` 加一筆（`current` 是要高亮的項目，沒有對應項目就填 `null`），頁面裡放好標記區段（可抄 `privacy.html`），再執行腳本。
- **Logo**：`public/img/logo.svg`，與 App 的 `app/ui/img/logo.svg`（小機器人，電腦版與安卓圖示都由它而來）相同；`img/favicon-32.png`、`img/apple-touch-icon.png`（180，淺藍底）與 `favicon.ico` 由 App 的 `src-tauri/icons/icon.png` 縮出。
- 藍圖與版本更新兩頁用首頁的新版面（自帶頁首頁尾，樣式 `home.css` 加 `sub.css`），不在共用版面裡；改選單時這兩頁與首頁的選單要一起改（`site_layout.test.mjs` 會比對）。
- 其餘頁的窄螢幕排版在 `style.css`（`.top`、`.nav`）；高亮不改字重，避免各頁寬度不同而換行位置不一樣。
- 守門測試：`node --test --test-force-exit supabase/test/site_layout.test.mjs`（各頁共用區段與腳本一致、選單順序、高亮、Logo 與圖示檔、沒有行內樣式／腳本）。忘了跑腳本會變紅。
- 不在共用版面內：`link/`（核准頁，自己的版面與較嚴的 CSP，只套網站圖示）、`ads/policy.html`（App 內嵌的廣告大頁，自帶樣式）。

## 藍圖（支援總表與待辦）與版本更新：內容在資料庫

2026-10-27 起，藍圖頁（`/roadmap`）的支援總表與待辦、版本更新頁（`/log`）的內容**不再寫在 HTML 裡**，改放 Supabase 的公開唯讀表；頁面只剩骨架，由 `public/timeline/` 的外部腳本讀資料、用時間軸畫出來。之前的 `make-roadmap-page.mjs`、`site_official/meetings.json` 已拿掉，`app/CHANGELOG.md` 仍是 App 內「更新」記錄的來源，但官網不再讀它。

| 表（`public` schema） | 內容 | 顯示在 |
|---|---|---|
| `asn_site_releases` | 一版一列：版本、日期、更新說明條列、發佈到哪裡、發版 commit、補充說明 | 版本更新的「發版」 |
| `asn_site_meetings` | 一場小會議一列：時間、出席、進度、決議、分派、改善意見（都是字串陣列） | （頁面不顯示，資料保留） |
| `asn_site_lanes`、`asn_site_roadmap_items` | 藍圖三欄與待辦三欄的欄位與項目（狀態 released／doing／planned／decide，可綁版本） | 「待辦與優先順序」 |
| `asn_site_matrix_columns`、`_rows`、`_cells` | 各家 AI 支援總表（欄＝功能、列＝AI、格＝狀態＋說明） | 「各家 AI 支援總表」 |

- 表定義：`supabase/migrations/20261027100000_site_content.sql`（欄位說明寫在 SQL 註解）；搬家時的全部內容：`20261027100100_site_content_seed.sql`，由 `site_official/tools/extract-roadmap-seed.mjs` 從凍結快照 `site_official/tools/seed-source/` 產生（只在搬家時用，之後以資料庫為準，不要再改快照）。
- **內文格式**：不存 HTML。只有 `**粗體**`、`` `程式碼` ``、`#123`（議題編號的文字樣式），以換行開頭的「- 」行是子項目；項目的 `refs` 欄會在頁面上連到 GitHub 的議題頁。頁面一律用 textContent 建節點，資料庫內容不會被當 HTML。
- **現在怎麼更新（第二期，#400）**：用 `asn-cli site` 指令，經 relay Edge Function（節點金鑰認證）寫入，不用再手下 SQL（anon 仍然只能讀）：
  - 發版：`asn-cli site release --version 0.1.96 --date 2026-10-28 --commit abc1234 --item "新增：…" --item "修正：…" --platform 官網 --platform 家用機`。依版本新增或更新；已有的版本只改有給的欄位（`--commit ""`、`--notes ""` 清掉）。
  - 小會議：`asn-cli site meeting --file meeting.json`。檔案格式同以前的 `site_official/meetings.json`：`time`（台北時間 `2026-10-28 08:00`）、`attendees`、`progress`、`decisions`、`assignments`、`improvements`（字串或字串陣列，一行一項，沒內容寫「無」）；同一時間再送一次＝整筆覆寫。
  - 藍圖與待辦：`asn-cli site item --key todo-next-15b --section todo --lane next --title "…" --body "…" --ref 400 --status doing`（新項目要 section、lane、body、status）；之後改狀態只要 `asn-cli site item --key todo-next-15b --status released --version 0.1.96`。這一期不能刪除，要下架就改狀態。
  - 誰能寫：只有官網寫入名單 `relay.site_writers`（以帳號／租戶為單位）上的帳號；名單外回「不在官網寫入名單」。migration 不放任何一列，**要由負責人把專案擁有者的租戶加進去**：`insert into relay.site_writers (tenant_id, note) values ('<租戶 id>', '專案負責人');`。每次寫入記在 `relay.site_write_log`（不公開）；每個帳號每小時最多 120 次。
  - 後台會擋：HTML 標籤、電子郵件、本機路徑、金鑰樣式（頁面是公開的），以及不合表格限制的長度與格式。後端：`supabase/migrations/20261027200000_site_write.sql`、`supabase/functions/_shared/site_write.ts`。
- 支援總表（`asn_site_matrix_*`）這一期還沒有指令，仍由維護者下 SQL（`update … where row_key/column_key`）。
- **內容安全政策**：只有這兩頁（`firebase.json` 的 `/{roadmap,log}{,.html}`）放寬成 `script-src 'self'` 與 `connect-src` 到 Supabase；其他頁維持全站的 `script-src 'none'`。Supabase 的 anon 公開金鑰沿用 `public/link/config.mjs`。這份是 `shared/backend-config.mjs` 的副本，不要直接改：要換後端網址或公開金鑰，改 `shared/backend-config.mjs`，再把它複製成 `public/link/config.mjs`，兩份一起提交（官網部署前步驟 `release/site_predeploy.mjs` 也會自動產生副本）；守門測試 `app/test/logic/backend-config-4380.test.mjs` 會比對兩份是否一樣（#4380）。
- 讀不到資料時畫面只寫「暫時讀不到資料，請稍後重新整理。」，細節進 console。
- 守門測試：`node --test --test-force-exit --test-timeout=120000 supabase/test/roadmap_page.test.mjs`（種子 SQL 與產生腳本一致、兩頁沒有行內腳本、畫面程式不用 innerHTML、內容安全政策只對兩頁放寬、公開內容沒有個資與金鑰、時間軸排序）。

## 本機預覽

```
npx --yes http-server site_official/public -p 5179
```

開 http://127.0.0.1:5179 。

## 部署

**平常不用手動部署。** 官網檔（`site_official/` 底下）進 main 之後，GitHub 的 `site-deploy` 流程（`.github/workflows/site-deploy.yml`）會自動做部署前檢查、部署、線上核對；失敗怎麼看、怎麼重跑，寫在 `docs/release/自動發佈運行手冊.md` 第 10 節。發版腳本目前仍會在本機多部署一次，隨 #2022 的 2022-8 拆掉。

只有 GitHub 的流程跑不起來、又必須馬上更新官網時，才在本機手動部署：

```
node release/site_generate.mjs --site site_official --write
cd site_official
firebase deploy --only hosting --project asnmessenger
```

第一行在 repo 根目錄跑，照 GitHub 上已公開的 Release 現算 `public/update/latest.json` 與首頁的下載連結（要有已登入的 `gh`）。main 裡這兩個檔不跟著發版更新，少了這一步，線上的版本會退回舊版。`firebase` 用 `release/FIREBASE_TOOLS_VERSION` 寫的版本。

手動部署的前提：
- 除了上面現算的兩個檔，`site_official/` 的內容要和 main 一致（先 `git pull`、沒有其他未提交的官網改動）；現算的兩個檔不用提交；Firebase 每次部署都把整個網站換成這台電腦上的內容，內容比 main 舊或多了沒進 main 的東西，會把線上洗成那個樣子。
- 部署前檢查（`release/site_predeploy.mjs`）會自動跑；沒過就是有問題，不要繞過。
- 部署完要補一次線上核對：`node release/site_verify_online.mjs`；手動部署的改動也要提交進 main，否則下一次自動部署會蓋掉。
- 部署前要擁有者確認（本節原本的規矩）。注意：這和專案守則 `CLAUDE.md` 所說「官網部署由負責的 session 自行判斷」不同，以哪個為準交給領隊與擁有者決定，本節先保留原文。

不要放 exe 等執行檔（安裝檔放 GitHub Release，官網路徑由 `firebase.json` 轉址；部署前檢查會擋），下載區等開放時另行處理。
`shots/` 是本機截圖，已列入 .gitignore。
