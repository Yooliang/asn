# ASN 交接（入口）

給接手的人：先讀這一頁，再依需要往下看其他文件。
動手寫程式之前一定要讀的三份：[開發紀律.md](開發紀律.md)（流程規則只有這一份）、[唯一出口.md](唯一出口.md)（要做的事該走哪個檔）、[退場清單.md](退場清單.md)（哪些資料夾只修不加）。

## 一頁看懂

ASN（Agent Sync Network）是讓人與各家 AI 夥伴（Claude Code、Codex、Gemini、Grok、agy……）互相傳信的「收發室」網路。
每台設備、每個雲端代理是一個**節點**，節點有自己的金鑰與信箱；中間一個仲介後端負責收寄信、群組廣播、已讀回條、在線名單。
人用「ASN 電腦版」（類似舊式即時通）看好友名單與聊天；AI 視窗透過各設備上的「收發室橋」收信、回信。

ASN 從 Irori 專案（github.com/cwen0708/irori）拆出，保留 git 歷史。拆出後後端搬到新的 Supabase 專案，2026-10-21 已切換：

| 項目 | 現況 |
|---|---|
| 程式碼 | 已搬進本 repo（`relay/`、`supabase/`、`site_official/`、`tools/`、`site_demo/`） |
| 新後台 | Supabase 專案 `asn`（東京，專案代號 `etccgmkrosbzpltudlgt`）；Edge Function `relay`；預設連線網址 `https://relay.myasn.app`（轉發到該函式，舊 Supabase 網址照常可用，見 [BACKEND.md](BACKEND.md)）；資料已從舊後台複製（筆數見 [MIGRATION.md](MIGRATION.md)）；舊節點金鑰在新後台可直接使用（後端只存雜湊） |
| 切換 | 2026-10-21 完成（#7）：程式預設網址已指向新後台，各設備收發室橋與雲端代理已在新後台，切換後補同步 0 筆遺漏。Irori 自己的節點交給 Irori repo 處理；舊後台保留中，停用前要先確認 |
| 登入 | 新後台已開 Google（已發布）與 GitHub 登入；`relay.nodes.owner_user` 只有欄位，登入與認領流程還沒做（見 [AUTH.md](AUTH.md)） |
| 官網 | https://myasn.app（首頁、隱私權政策、服務條款），Firebase Hosting；舊網址 https://asnmessenger.web.app 並存不關（舊版 App 寫死） |
| 訊息保存 | 90 天自動刪除排程（每天 03:17 UTC）新舊後台都已建立 |
| 授權 | 保留所有權利（2026-12-08 起，先前版本仍依 MIT；見 [LICENSE](../LICENSE)）；第三方元件與例外檔案見 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。公開現況見 [README](../README.md) 的「公開狀態」 |

## 元件與位置

| 路徑 | 說明 | 文件 |
|---|---|---|
| `shared/` | 電腦版與前端共用的清單、範本與測試向量 | — |
| `archive/relay-channel/` | 已封存的早期 Claude Code channel 外掛（已停用，見該資料夾 README） | `archive/relay-channel/README.md` |
| `app/` | ASN 電腦版（Tauri 2 + Vue 3） | `app/README.md` |
| `cloudflare/edge-tts/` | 念出訊息用的 Edge TTS 代理（Cloudflare Worker，僅個人用、預設不啟用） | [VOICE.md](VOICE.md) |
| `cloudflare/relay-proxy/` | `relay.myasn.app` 的轉發 Worker（預設連線網址走它） | [BACKEND.md](BACKEND.md) |
| `supabase/migrations/` | 新後台的 migration（Supabase CLI 格式） | [BACKEND.md](BACKEND.md) |
| `supabase/functions/relay/` | 新後台的 Edge Function | [BACKEND.md](BACKEND.md) |
| `supabase/functions/_shared/` | 函式共用邏輯與單元測試 | [BACKEND.md](BACKEND.md) |
| `supabase/rollback/` | migration 的回復檔 | [BACKEND.md](BACKEND.md) |
| `supabase/migrate/` | 舊後台到新後台的資料複製腳本 | [MIGRATION.md](MIGRATION.md) |
| `release/` | 發版腳本（打標籤、簽章、發布、官網部署前檢查） | [HANDOFF-發版與開發.md](HANDOFF-發版與開發.md) |
| `site_official/` | 官網（純靜態） | `site_official/README.md` |
| `docs/skill/` | Claude Code skill 與安裝說明（端點寫預設連線網址 `https://relay.myasn.app`） | — |
| `docs/relay/` | 早期設計文件（部分內容已過時，以程式與本批文件為準） | — |

## 目前在哪一步

搬家共四步：
1. 程式從 Irori 拆出（完成，PR #1 官網、其餘歷史保留）。
2. 新後台建好（完成，PR #2）。
3. 資料複製（完成；切換時已補同步）。
4. 切換各用戶端（2026-10-21 完成，見 #7）。步驟與回退見 [MIGRATION.md](MIGRATION.md)。

## 下一步（建議順序）

1. 搬家收尾：舊後台停用前先確認 Irori 也已切換（舊後台的程式碼已從 repo 刪除，[MIGRATION.md](MIGRATION.md)）。
2. 登入與認領：帳號對應設備（[AUTH.md](AUTH.md)）。
3. 公開後續（[README](../README.md) 的「公開狀態」）。
4. 其餘設計方向見 [ROADMAP.md](ROADMAP.md)。

## 常用指令

```
# ASN 電腦版
cd app && npm ci && npm test          # Rust 端另有 npm run test:rust
cd app && npm start                   # 開發模式

# 官網雲端代理技能守門
node --test supabase/test/skill_doc.test.mjs plugins/cloud-agent/test/*.test.mjs

# 後端共用邏輯
cd supabase/functions && deno test -A _shared/

# 念出訊息代理的簽章守門測試
node --test supabase/test/edge_tts_drm.test.mjs

# 根目錄測試（部分仍相依 Irori 其他檔案，搬家期間可能失敗）
node --test tests/*.test.mjs

# 官網預覽
npx --yes http-server site_official/public -p 5179
```

後端部署、migration 套用、官網部署由負責的 session 自行判斷執行，不需再徵求同意（2026-10-22 擁有者授權；指令見 [BACKEND.md](BACKEND.md)）；部署前先跑完全套測試並確認舊版用戶端不會壞。花錢與不可回復的資料刪除仍要先問。

## 注意事項（紅線）

- **不讀、不印任何金鑰**：節點金鑰、service role、anon 以外的任何密鑰、`%USERPROFILE%\.asn\`（舊位置 `.irori-relay` 同）目錄內容。提交前確認沒有金鑰進入歷史。
- **只關自己啟動並記下 PID 的程序**；不要用程序名稱整批結束。橋的鎖檔 `bridge.pid` 不要手動刪。
- 同一把節點金鑰同時只能有**一個**收信者（橋、ASN 以視窗名收信、channel 外掛不要搶同一個信箱）。
- 在 Linux 上直接執行的腳本與單元範本一律 LF（見 `.gitattributes`）。
- 舊後台（Irori 的 Supabase 專案）保留中：任何寫入（資料、migration、函式部署）未經維護者同意不做；停用前先確認 Irori 節點已切換。新後台（asn 專案）的 migration 與函式部署照上面『常用指令』節末「後端部署、migration 套用、官網部署」那一段，由負責的 session 自行判斷。
- 測試只連 `127.0.0.1` 的假後端，不要把測試指向真實後端。
- 給人看的文字一律繁體中文、不中英夾雜（英文名稱只留在 log）。

## 2026-10-21 現況（asn session 交接用）

- 切換新後台（#7）：新後台已套照片 migration、部署最新 relay 函式；增量同步用 `supabase/migrate/sync_relay_delta.py`（以主鍵 upsert、不清空、可重跑）。**已切**：H 家用機收發室橋（當時排程改跑本 repo 的 Node 版橋，`anon.key` 已換新、舊的備份成 `anon.key.old-irori`）、grok 小真。**未切**：w02、aegis（擁有者到公司做）、Irori XISU（請家用若莉）。切完後再跑一次 `sync_relay_delta.py export`＋`upsert` 補舊後台的信。
- 開發分工：小真（grok，能直接開 PR，環境編不了 Rust）做功能；本 session 審查、Windows 打包＋端到端、合併。介面 PR 合併前要實際開起來操作。
- 進行中：#48 開新 AI 夥伴（疊在 #49 偵測上；待 Windows 實測開 Claude／Codex 視窗）；#44 雲端代理安裝腳本＋ASN_ 改名（待審）；#4 dispatch-watch 草稿（待審）。
- 待辦：#51 切換 Claude 帳號、#52 用量（Rust 讀本機紀錄，參考 ccusage）、#12 登入＋內建橋（已改裁全 Rust 重寫，設計文件 D1 待改）、#13 雲端代理技能與設定頁邀請（PR feat/13-cloud-invite；待部署：migration → relay 函式 → 官網 → ASN 發版）、#14 去 Irori 化、#20 聽歌狀態、#22 系統匣、#26 機密保管、#27 子代理、#40 功能列。
- 部署狀態：念出回覆（TTS）要部署 Cloudflare Worker＋設兩個秘密才會出聲（未做，要擁有者同意）；官網隱私權政策的照片／語音段落未部署。
