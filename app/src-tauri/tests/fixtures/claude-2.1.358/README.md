# Claude Code 2.1.358 的登入與額度畫面（#7806）

2026-12-24 在雲端 Linux 用 claude 2.1.358、tmux 窗格 110x44 取樣，設定資料夾是新建的暫存資料夾，登入檔是假的，後端是本機的假伺服器（所以有過期、401、作廢、額度用完）。資料夾換成 `~/proj`，送出去的話換成「你好」，其他照原畫面；`⎿` 和 `❯` 後面是不換行空格，不要換成一般空格。`.ansi.txt` 是帶顏色的（`tmux capture-pane -e -p`）。

| 檔案 | 內容 | 預期 |
|---|---|---|
| login-expired.txt、login-401.txt | `∷` 開頭的登入過期、401（前後對調、會折行） | Login，要送指令 |
| login-revoked.txt、not-logged-in.txt | `⎿` 開頭的作廢、沒登入 | Login，要送指令 |
| login-cancelled.txt | 登入過期後打 `/login` 又按掉 | Login，要送指令 |
| login-code-rejected.txt、first-run-code-rejected.txt | 授權碼沒被接受，等按 Enter（對話裡、第一次開） | Login，一顆登入，按下去只按 Enter |
| login-finishing.txt | 送出授權碼後的「Finishing sign-in…」 | 還沒有結果 |
| login-expired-box.ansi.txt | 輸入框的淡色提示，第一個字在游標上 | 算空的 |
| login-typed.ansi.txt | 打了 `/login`，下面列出指令清單 | 指令打進去了 |
| usage-auto-continue.txt、usage-menu.txt、idle.txt | 額度用完、額度選單、閒著 | UsageLimit、UsageMenu、沒有 |
| wez-login-expired.txt、wez-login-expired-box.ansi.txt | 同一個畫面，改在 ASN 自己建的 WezTerm（80x24，`get-text`、`get-text --escapes`）裡取 | Login；輸入框算空的 |
| wez-login-typed.ansi.txt | 同上，打了 `/login`；80 格寬時指令說明會折行 | 指令打進去了 |
| wez-login-code-rejected.txt | 同上，授權碼沒被接受，那句話折成三行 | Login，一顆登入 |
| first-start-code-typed.txt | 第一次開的登入頁打了授權碼，最下面換成「esc to clear」；網址換成假的 | LoginCode，輸入列有字 |
| login-done.txt、first-start-login-done.txt | 登入成功，等按 Enter（對話裡、第一次開） | 沒有框；送授權碼那一步會接著按 Enter |
| add-dir.txt | 帶 `--add-dir` 開、第一次用那個資料夾，問要不要加掛（2026-12-30，窗格 120x40，資料夾名換成 `/home/me/shared-notes`） | StartupAsk，兩個選項，停在「No, start without it」 |
