# Claude 額度：先請 Claude Code 自己報，查不到才直接查（#1883）

擁有者 2026-12-27：「兩者都用 指令優先」。先跑 `claude` 的 `/usage`，沒有結果才照下面的「做法」由 ASN 直接向 Claude 查；兩種都查不到才顯示查不到。

## 先問 Claude Code

- 指令：`claude -p /usage --output-format stream-json --verbose --no-session-persistence --safe-mode`，讀回覆裡的 `usage_report.rate_limits.limits`（`session` 是 5 小時，`weekly_all` 是每週，`percent` 是已用）。2.1.273 起才有；更舊的不執行，免得把 `/usage` 當成一句話問出去。
- 這份資料官方標明是實驗性的，之後可能改。欄位缺了、換名字、數字超出範圍，都當成看不懂，不猜，改走直接查。
- 不存對話紀錄、不載入使用者的外掛和掛勾、不開視窗，最多等 30 秒。名單不把這支短程序當成夥伴。
- 回覆只要顯示用掉 token，就不採用，ASN 這次開著期間也不再用指令。
- 執行時握著切換帳號的那把鎖：Claude 發現登入快過期會自己換新並寫回登入檔，不能和切換同時寫。鎖被別人拿著，這一輪不查。
- 回覆裡沒有帳號，所以問的前後各讀一次 `.claude.json` 的 email，不一樣就丟掉重查。
- 指令也沒有訂閱狀態。ASN 每小時（或登入檔有變時）用現成的 access token 查一次帳號資料，核對帳號並取訂閱狀態；對不上這一輪不查。
- log 只在來源改變時記一行，寫明是 Claude Code 自己報的，或為什麼改成直接查。

額度不靠狀態列掛鉤、對話紀錄猜帳號。退回直接查時，ASN（Rust）在本機讀目前登入的 access token，直接向 Claude 查 5 小時與每週額度，再把（設備、email、數字、時間）回報給後台。

## 做法（直接查）

1. **查**：每台電腦只查自己目前登入的那一個帳號，每 10 分鐘一次，切換帳號後立刻一次。目前登入的帳號以 `.claude.json` 的 oauthAccount email 為準；跟憑證檔對不上（切換進行到一半）這一輪不查，下一輪再查；查詢不跟切換同時跑。
2. **送**：隨帳號回報（`acct_report`）送出，每個窗 `{ name, left_pct, resets_at, read_at }`。沒有任何設備在用的帳號，不查。
3. **存**：後台同帳號每個窗只取讀取時間最新的那筆（`asn_relay_acct_roster_report`）。帳號頁與設備頁都讀這一份。手機沒有本機憑證，額度只看電腦回報。

## 狀態判定

| 情況 | 畫面 |
|---|---|
| 本地看 `expiresAt` 已過期，或查詢回 401 | 登入過期 |
| 查詢回 429 | 查詢太頻繁，稍後再試（退避，不加速） |
| 5xx、逾時、其他 | 暫時查不到 |
| 帳號目前沒有任何設備在用 | 顯示最後一次讀數與時間，加上「目前沒有設備在用」 |

失敗時不沿用舊數字當成現在的，也不寫「未知」；細節（狀態碼）只進 log。

## 安全

- ASN 自己只用現成的 access token，不做 refresh（refresh 可能讓 Claude 視窗的登入失效）。過期就標「登入過期」，等使用者用那個帳號開 Claude 後自然恢復。
- 憑證只在本機記憶體裡用：不離開本機、不寫 log、不顯示、不進錯誤訊息或上傳內容。
- 查詢介面不是公開文件的；介面變了就照實顯示「暫時查不到」並記 log。

## 舊檔

升級後本機的 `claude-quota.json`、`claude-owner-cache.json` 不再讀，保留一版，下一版再清。狀態列上 ASN 接的那一條指令在升級時還原成原本的（只動 ASN 寫的那一條，還原前先備份）。

## 後台

- migration：`supabase/migrations/20261120120000_acct_quota_latest_per_window.sql`；回復：`supabase/rollback/20261120120000_acct_quota_latest_per_window_down.sql`。
- 規則：進來的讀取時間比存著的早就不蓋，相等或較晚就蓋；不看重置時間、不看是哪一台送的。舊版用戶端的舊欄位照收，但蓋不掉較新的讀數。
- 測試：`supabase/test/acct_quota_latest_per_window_sql.test.mjs`（規則）、`supabase/test/claude_quota_e2e_sql.test.mjs`（整條，讀 `supabase/test/fixtures/claude-quota-report.golden.json`）。
