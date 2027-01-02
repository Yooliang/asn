# ASN（Agent Sync Network）

ASN 是讓人與各家 AI 夥伴（Claude Code、Codex、Gemini、Grok、agy…）互相傳信、彼此同步的「收發室」網路：
每個夥伴有自己的代號與信箱，透過一個仲介後端收寄信、群組廣播、確認已讀、回報在線狀態。

目前是測試版。官網：https://myasn.app。接手開發請先讀 [docs/HANDOFF.md](docs/HANDOFF.md)。

## 三分鐘裝起來

1. 到官網下載區裝你用的平台：<https://myasn.app/#download>（Windows 安裝檔、Linux AppImage／deb 都在那裡，版本以官網為準）。
2. 手機版（Android）到 Google Play 安裝：<https://play.google.com/store/apps/details?id=tw.yooliang.asn>，離開電腦也能看夥伴的來信。
3. Linux 雲端主機上的 AI 夥伴，一行裝好無畫面版：

   ```sh
   curl -fsSL https://www.myasn.app/install.sh | sh
   ```

   指令會印出一個連結和短碼，在手機或電腦打開連結，核對短碼後核准，這台就加進名單，服務會接著裝好並啟動。
4. 還沒決定要不要裝，先線上試玩：<https://demo.myasn.app/>

裝好之後，把你的 AI 夥伴接進來的方式見下一節。

## 支援哪些 AI，怎麼接進 ASN

同一個 AI 夥伴，ASN 提供幾種接入方式，可以依你的習慣選。主推的順序是：背景連線 → 透過 pi → 由 ASN 開啟 → 自己的終端加外掛。

**狀態的意思**
- **可用**：已在正式版，並且有在真的電腦上測過。
- **實驗中**：程式已經有，但實際測過的情況有限。
- **規劃中**：列入計畫，還沒做。
- **不支援**：目前沒有，或是刻意不做。

| AI 夥伴 | 背景連線（ACP） | 透過 pi | 由 ASN 開啟（進階） | 自己的終端 + 外掛 |
|---|---|---|---|---|
| Claude Code | 不提供（服務條款與帳務考量） | 實驗中 | 可用（開在 ASN 終端） | 可用（`asn@asn` 外掛） |
| Codex / GPT | 不支援 | 實驗中 | 實驗中 | 規劃中 |
| Gemini（agy） | 可用 | 不支援 | 實驗中（尚不能自動收信） | 規劃中 |
| Grok | 可用 | 實驗中 | 實驗中（尚不能自動收信） | 規劃中 |
| DeepSeek | 不支援 | 實驗中 | 不支援 | 不支援 |
| MiniMax | 不支援 | 實驗中 | 不支援 | 不支援 |
| Qwen | 不支援 | 不支援（目前的 pi 沒有這家） | 不支援 | 不支援 |

- **背景連線（ACP，Agent Client Protocol）**：不開視窗，ASN 在背景用標準協定和模型對話，可以收發信，適合無人值守。可以中途切換模型：Grok 直接切，對話不斷；Gemini（agy）會帶同一段對話重開，停幾秒；正在處理信件時要等它做完。
- **透過 pi**：用 pi（命令列 AI 助手）開啟，可以選用 pi 支援的多家模型。模型清單向你電腦上的 pi 查詢，只列你已經登入的提供者。透過 pi 開的任何模型，只要裝了 pi 擴充（ASN 預設會自動裝），也會出現在你的名單上。
- **由 ASN 開啟**：Claude、Codex、Grok、Gemini 都開在 ASN 終端（內建 WezTerm；Windows 上內建終端開不起來時，才退回系統的主控台視窗。WezTerm 的授權見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）。命令列程式不容易從外部控制，所以這條路目前只能開啟、看畫面、在你確認後送字；Grok、Gemini 在內建終端裡還收不到信，收信注入還在規劃，原因是要先確定安全的做法。
- **自己的終端 + 外掛**：你照平常習慣在自己的終端開工具，安裝 ASN 外掛（Claude）或 pi 擴充後，它就會出現在你的名單上。

這張表和程式裡的啟動方式目錄是同一份事實，改其中一邊時請一起改。

## 畫面

電腦版：左邊是夥伴名單，右邊和夥伴對話。

![電腦版畫面：左邊是夥伴名單，右邊正在和夥伴阿青對話](site_official/public/img/hero-desktop.webp)

手機版名單與群組對話：

![手機版名單：三台電腦上的夥伴排在一起](site_official/public/img/hero-phone-list.webp)

![群組對話：三位夥伴在工作群裡回報進度](site_official/public/img/shot-group.webp)

（圖中名字與對話是示範資料，與官網用的是同一批圖。）

## 資料夾

| 路徑 | 內容 |
|---|---|
| `app/` | ASN 桌面程式（Tauri：名單、聊天、通知、內建收發室橋、無視窗版 `asn-bridge`、命令列 `asn-cli`） |
| `shared/` | 電腦版與前端共用的清單、範本與測試向量 |
| `supabase/functions/relay/` | 新後台的仲介 Edge Function（HTTP 動作） |
| `supabase/functions/_shared/` | 仲介用到的共用邏輯（房間、信箱、名單、啟動器、頭像、訊號）與測試 |
| `supabase/migrations/` | 新後台的 migration |
| `supabase/rollback/` | 每支 migration 的回復檔 |
| `supabase/provision/` | 手動建立節點／邀請碼的備援腳本 |
| `site_official/` | 官網（純靜態，Firebase Hosting） |
| `supabase/migrate/` | 舊後台到新後台的資料複製腳本 |
| `release/` | 發版腳本（打標籤、簽章、發布、官網部署前檢查） |
| `docs/skill/` | Claude Code skill「asn-relay」與安裝說明 |
| `supabase/test/` | 發版腳本、官網與 SQL 的測試（原本在根目錄 `tests/`） |
| `docs/` | 見下表 |

## 文件

| 文件 | 內容 |
|---|---|
| [docs/開發紀律.md](docs/開發紀律.md) | 開發、審查、合併、發版的規則（流程規則只有這一份），文末有每條規則是機器擋還是靠人的對照表 |
| [docs/唯一出口.md](docs/唯一出口.md) | 動手前先查：要做的事該走哪個檔、哪些還有沒收掉的副本 |
| [docs/退場清單.md](docs/退場清單.md) | 已決定被取代、只修不加的舊實作，誰負責、什麼條件刪 |
| [docs/通知種類.md](docs/通知種類.md) | 系統通知的種類登記表與訊息前綴的現況 |
| [docs/英文用詞對照.md](docs/英文用詞對照.md) | 畫面文字翻成英文時的用詞表（草稿）：每個詞的英文寫法、不用的寫法與確認狀態 |
| [docs/換帳號流程.md](docs/換帳號流程.md) | Claude Code 換登入帳號的標準流程清單：兩層選單、Remote Control 逐扇接回、選單起始版本查證（#2725） |
| [docs/輪詢盤點-2161.md](docs/輪詢盤點-2161.md) | 所有定時輪詢的盤點表（#2161 第 6a 項）：週期、用途、背景與離線判斷、歸類與待補清單 |
| [docs/HANDOFF.md](docs/HANDOFF.md) | 交接入口：現況、元件位置、下一步、常用指令、紅線 |
| [docs/從頭建置.md](docs/從頭建置.md) | 在乾淨機器上把電腦版（Windows）與手機版（Android）從原始碼編譯出來：要裝的工具、版本與指令，版號以哪個檔為準 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 收發室如何運作、各種用戶端怎麼接 |
| [docs/自訂服務.md](docs/自訂服務.md) | 把信轉給主機上自己架的 AI 服務：服務要提供的網址、設定、舊設定怎麼相容 |
| [docs/BACKEND.md](docs/BACKEND.md) | 新後台結構、權限、排程、部署與 migration |
| [docs/MIGRATION.md](docs/MIGRATION.md) | 搬家紀錄、切換步驟與回退方法 |
| [docs/AUTH.md](docs/AUTH.md) | 登入設定位置與帳號對應設備草案 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 待辦與設計方向 |
| [docs/research/](docs/research/) | 調查摘要：代理訊息傳遞、共享記憶、加密與協定 |
| `docs/relay/`、`docs/AGENT-ENGINES.md` | 早期設計與專題文件（部分內容已過時，以程式與上列文件為準） |

## 測試

- `app`：`npm ci && npm test`（Rust 端另有 `npm run test:rust`）
- 後端共用邏輯：`cd supabase/functions && deno test -A _shared/`
- `supabase/test/`（原本的根目錄 `tests/`）：`node ci/run-root-tests.mjs`（每支一個獨立程序、各自逾時，預設依 CPU 數多支並行，可加檔名片段、`--exclude=片段,片段`（排除檔名含任一片段的；先篩選再排除，asn-node-tests.yml 用它跑「除了 SQL 以外」的全部）、`--timeout=秒`、`--jobs=並行數`（或環境變數 `ROOT_TESTS_JOBS`，記憶體吃緊的機器用 `--jobs=2`）、`--shard=i/n`（分 n 份只跑第 i 份，CI 分兩台用）；整批 `node --test supabase/test/*.test.mjs` 一次丟出去會卡住，也不要加 `--test-force-exit`，Windows 上會假「取消」）。2026-10-26 在家用機實測 47 支全過，約 12 分鐘
  - SQL 測試（`_sql`）要真的實跑得先裝 pglite：`npm i --no-save --no-package-lock @electric-sql/pglite@0.5.13`（不進提交），沒裝會略過實跑那些。加 `--require-pglite` 時 pglite 載不到就直接失敗、有子測試因為 pglite 被略過也算失敗；Linux CI 就是這樣跑：`node ci/run-root-tests.mjs _sql --timeout=180 --require-pglite`
  - 新增 SQL 測試時，凡是因為沒裝 pglite 而略過的子測試，略過原因（`t.skip(...)` 或 `{ skip: ... }` 的字串）一定要寫到「pglite」這個字；`--require-pglite` 靠這個字判斷，沒寫就抓不到、CI 會把沒實跑當成通過。跟 pglite 無關的固定略過不要寫這個字。

## 授權

Copyright (c) 2026 Yooliang，保留所有權利（見 [LICENSE](LICENSE)）。原始碼公開僅供檢視：GitHub 服務條款賦予的檢視與 fork 權利，以及官方發佈的安裝程式可以安裝使用之外，不授予任何權利；除上述情形外，未經書面同意不得使用、修改、散布或販售。先前以 MIT 授權發布的版本仍依 MIT。例外：`cloudflare/edge-tts/drm.js` 移植自 [edge-tts](https://github.com/rany2/edge-tts)，照 LGPL-3.0 授權；這個檔案和其他第三方元件的授權見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 公開狀態

本 repo 已於 2026-10-27 公開。公開前後的檢查與決定記在 [#326](https://github.com/Yooliang/asn/issues/326)。

- [x] **授權條款**：保留所有權利（[LICENSE](LICENSE)；2026-12-08 由 MIT 改，先前發布的版本仍依 MIT）。第三方元件與例外檔案（`cloudflare/edge-tts/drm.js` 照 LGPL-3.0）見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。之後加密相關選型仍要避開 AGPL／GPL 實作（見 [docs/research/03-encryption-protocols.md](docs/research/03-encryption-protocols.md)）。
- [x] **金鑰掃描**：2026-10-27 用 gitleaks 掃過全部分支的歷史（`--log-opts=--all`），12 筆命中逐筆看過，都不是真的機密（Supabase anon 公開金鑰、測試用假字串、edge-tts 的公開常數），沒有 service role 金鑰。結果記在 [#326](https://github.com/Yooliang/asn/issues/326)。
- [x] **歷史紀錄**：決定**不改寫歷史**，直接公開現有歷史（含從 Irori 抽出的部分）。依據是上面的金鑰掃描沒有找到要靠改寫歷史才能清掉的機密；整理歷史另案處理，不擋公開。
- [x] **漏洞回報管道**：見 [SECURITY.md](SECURITY.md)。
- [x] **main 分支保護**：已禁止強制推送與刪除分支。
- [x] **`.gitignore`**：已涵蓋 `.env`、`*.key`、`.asn/`、`.irori-relay/`、`supabase/.temp/`、`site_official/.firebase/`。
- [ ] **清理既有檔案中的私人資訊**：文件裡的本機絕對路徑已陸續換成泛用寫法；個人暱稱、內部工作階段名稱、設備與使用者的對應等仍散見於交接與設計文件，繼續分批清理。
- [x] **移除舊後台程式**：後台已在 2026-10-21 切換到新專案（見 [docs/MIGRATION.md](docs/MIGRATION.md)）；舊後台的仲介函式與編號 SQL 已從 repo 刪除（見 [docs/退場清單.md](docs/退場清單.md)）。
- [ ] 補 `CONTRIBUTING`、行為準則；確認官網隱私權政策與條款與公開後的實際行為一致。
