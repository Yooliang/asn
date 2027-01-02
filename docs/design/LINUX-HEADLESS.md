# ASN Linux 版（無視窗）規劃

狀態（2026-11-27 對照主線更新；勘查日 2026-10-23）：程式已在主線，還沒部署到任何正式節點。已在主線的有：無視窗版執行檔 `asn-bridge`（`src/headless.rs`）、僅引擎模式、Aegis 引擎（`src/bridge/engines/service.rs`）、收件匣模式（`src/inbox_mode.rs`）與 `asn-cli inbox`、自動回信模式、`asn-bridge login`、Aegis 並行試跑的腳本與單元、本機交叉編譯，細節見最前面的「實作進度」與後面各節。真的還沒做的是：正式節點的部署、試跑（階段 1、2）、切換；另外 `--check`（preflight）和 CI 的 musl 建置也還沒有。

2026-11-30 更新：Node 版（`relay/machine/`、`relay/cloud-agent/`）已從程式庫刪除（#2614），退場記錄見 [docs/退場清單.md](../退場清單.md)。下文提到 Node 版的地方（含各階段「切回 Node 版」的退路與階段 3）是當時的規劃；主機上要退回舊版，只能用刪除前的提交。

## 0. 實作進度

階段 0 第一步（分支 `feat/headless-p0`）：

- `Cargo.toml` 新增功能旗標 `gui`（預設開）。`tauri`、`tauri-build`、各 Tauri 外掛都改成可選相依，掛在 `gui` 底下；Windows 與安卓照舊（預設開 `gui`，相依與設定不變）。
- 新增 `crate::rt`（`src/rt.rs`）：`spawn`／`block_on`／`JoinHandle`。有 `gui` 時原樣轉呼叫 `tauri::async_runtime`；沒有時用自己的 tokio 多執行緒執行環境。`bridge/`、`engines/`、`relay.rs` 全改用它，核心不再 use tauri（守門測試 `headless::tests::核心模組不得直接用_tauri` 掃原始碼）。
- `build.rs`：沒有 `gui` 時不呼叫 `tauri_build`，只補上原本由它宣告的 `desktop` 條件。
- `lib.rs`：視窗、系統匣、invoke 指令、更新器、截圖、語音等模組與指令都掛 `#[cfg(feature = "gui")]`；`agent_tools`、`claude_mod`、`claude_accounts`、`codex_accounts` 這類「邏輯與指令混在一起」的檔案，指令改成 `cfg_attr(feature = "gui", tauri::command)`。
- 新增 `Config.engine_only`（僅引擎模式）：不啟動 `claude -p` 收發室 worker；沒指定收件人的信照既有規則交給預設成員（`ASN_RELAY_DEFAULT_AGENT` 或 `bridge.json` 的 `unaddressed_to`）。測試：`bridge::tests::只有引擎模式_…`。
- 新增執行檔 `asn-bridge`（`src/bin/asn_bridge.rs`，主體在 `src/headless.rs`）：`asn-bridge run [--engine-only]`、`--version`、`--help`。資料夾解析沿用 `home.rs`；結束碼 0／2（設定錯）／3（另一個收信者在跑）。無視窗模式關閉主控台切換、UI 自動化、遠端開視窗、系統匣，並在 log 記一行。
- TLS：Linux 用純 Rust 的 rustls（不用 OpenSSL），`reqwest` 與 `tokio-tungstenite` 同時開 `rustls-tls-webpki-roots` 與 `rustls-tls-native-roots`，內建根憑證與系統根憑證合併認（#3382；安卓只開 webpki）。在上網走代理、代理換成自訂根憑證簽的憑證的機器上，靠系統根憑證才連得上；系統沒有憑證庫時照舊認內建的。Windows 與 macOS 維持系統內建加密連線。即時連線（門鈴、忙閒頻道、常駐層）走代理由 #9104 的 `ws_dial` 負責（全平台、判斷與收寄信同一套），這張只加系統根憑證，兩張合起來會換憑證的代理環境才連得上。
- 驗證：`cargo check --no-default-features --bin asn-bridge`、預設 `cargo check`、`--target x86_64-unknown-linux-gnu`（本機沒有 Linux C 交叉編譯器，`ring` 的建置腳本需要 C 編譯器，檢查時以假的 CC／AR 略過；真正連結留給 CI 的 ubuntu 與 musl）。Linux 目標的相依樹不含 tauri／webkit／openssl。
- 尚未做（2026-11-27 對照主線更新）：正式節點的部署、試跑、切換；`--check`（preflight）；PR 檢查的 musl 建置（PR 上只對 `asn-bridge` 做 `cargo check`、跑無畫面測試；靜態建置與連結檢查只在 Linux 發版流程跑，見「本機交叉編譯」一節）。原本列在這裡的 Aegis 引擎已在主線（`src/bridge/engines/service.rs`，見 §5.3）。

收件匣模式（對應 §4 第 6～12、20 項；分支 `worktree-agent-a0167dc1ae690c409`，未部署）：

- `asn-bridge run --inbox`（或環境變數 `ASN_BRIDGE_INBOX=1`；不能和 `--engine-only` 同用）：不啟動 claude worker、不需 Aegis。主體在 `src/inbox_mode.rs`（不依賴 Tauri）。
  - 只收信，不碰使用者的 Claude：不裝也不更新 ASN 外掛、不補寫壓縮窗設定、不裝 pi（#9240）。帳號、額度照常讀、照常回報。`asn-bridge run`（會開視窗的模式）啟動時照舊會做這三件。
  - 收信：Realtime 門鈴＋每 2 分鐘補拉（`ASN_RELAY_POLL_MS`）；失敗退避 5/10/20/40/60 秒重試，信與群組各記各的、只重試失敗的那一種。每封信「先 append 到 `<ASN_HOME>/machine-<節點>/inbox/inbox.jsonl` 並 fsync，成功才 ack」；寫失敗不 ack（信留在收發室信箱）；以信件 id 去重，重啟時由檔案重建（ack 沒送達的信重啟後只補 ack、不重複寫）。壞行（寫到一半被砍斷）略過，下一筆自動補換行。
  - 即時連線（#6217，預設開）：工作資料夾的 `settings.json` 寫 `"link_enabled": false` 再重啟服務才關；開著多接一條常駐層連線，下行帶來的信直接走同一套「先寫檔並落盤、成功才 ack」，不必再拉一次。群組不走這條：後台只把群組訊息推給網頁、不推給電腦（`asn_relay_link_take`），主機的群組點名靠門鈴，門鈴斷了就等每 2 分鐘那次拉；收信放慢時，群組照樣每 2 分鐘拉。程式認得下行帶來的群組通知，收到會跟門鈴一樣叫醒去拉，但後台現在不會送。門鈴與每 2 分鐘補拉都照留；連不上、後台沒開、斷線就等於只剩它們，重連後先補拉一次。一般模式（`asn-bridge run`）用同一個旗標，下行只負責叫醒橋去收信。程式在 `src/inbox_mode/link.rs`，連線本身是電腦版那一份 `src/mailroom/link_run.rs`。連上會報自己是無畫面與主版號；後台說版本不合時，`bridge.log` 記一行說明、照舊用門鈴與輪詢，十分鐘後才再試（#6219）。
  - 群組：被點名（`for_me`）的群組訊息也存進同一個 `inbox.jsonl`（`src/inbox_mode/rooms.rs`），多帶 `room／room_name／seq／relation` 與卡片張數，編號由群組、序號、成員算出，重開不重存；讀到哪記在 `<ASN_HOME>/machine-<節點>/inbox/rooms-cursor.json`，寫檔失敗就停在那一則前面；一個群組讀不到，其他群組照收。`asn-cli inbox` 印出和電腦版一樣的群組抬頭、身分與卡片說明，最後一行是回群組的指令。`for_me` 由後台判斷，這裡不另外判斷。
  - 對話帳本（#5162，後台開關 `dm_rooms`，2026-12-31 起預設開）：開著時兩人對話和群組點名改收進 `<ASN_HOME>/machine-<節點>/ledger/`，不再寫 `inbox.jsonl`；標完成才跟後台說處理好。原本存在 `inbox.jsonl` 的不搬，兩邊合在一起列。規則見 `INBOX-LEDGER-5162.md` 第 11.4 節，程式在 `src/inbox_mode/book.rs`。
  - 檔案格式與 `cloud-agent/recv.mjs` 的 `recordOf` 相同（`id／trust／from_node／from_agent／to_agent／reply_to／created_at／expects_reply／body／received_at`，另有選填的 `sender_display／sender_device／sender_engine／voice`，附件只存 `id／kind／name／mime／bytes／width／height／expired`，不存縮圖），所以現有 Grok 的 `inbox.mjs` 過渡期也讀得懂。
  - 名單：每 60 秒（`ASN_ROSTER_MS`）回報。內容＝收件匣視窗（`ASN_INBOX_NAME`，預設節點代號；引擎名 `ASN_INBOX_ENGINE`，預設 `inbox`；狀態 idle）加本機執行中的 Claude 視窗（沿用電腦版的 `bridge/roster.rs`：讀 `~/.claude/sessions/<pid>.json`，只留互動式 CLI 視窗；Linux 以 `/proc/<pid>` 驗證 pid 還活著；外掛狀態檔 `~/.asn/status` 有效時一併帶出忙／閒、上下文百分比）。欄位與電腦版同一個函式產生（`name／status／cwd_label／engine`，選填 `detail／context_pct／mod_loaded`），所以電腦版介面不用改。名單回 403（節點沒有 `can_roster`）只記一次 log，之後每小時才試一次。名單上傳成功之後，整份名單會再做一次夥伴編號的要號與同步（#2666、#3447：收件匣視窗用固定穩定鍵 `asn-inbox`，其他 Claude 視窗列和電腦版的橋一樣以程序（pid 與建立時間）、對話編號認人，同一個視窗換對話不換號，兩把都沒有的列這一輪不上報；目錄存檔 `partner-directory.json` 放在 `<ASN_HOME>/machine-<節點>/inbox`），所以名單上每一列在後台都有夥伴編號，重開後同一位不換號。
  - 結束碼沿用：0 正常、2 設定錯（找不到金鑰、建不了資料夾）、3 另一個收信者在跑。
- `asn-bridge run --inbox --once`（#9240）：給不能一直開著的雲端代理，每次被叫起來跑一次，做完就結束。只能和 `--inbox` 一起用。
  - 做什麼：在線、版本、帳號、名單各回報一次；信箱一直收到空為止（一次最多 100 輪、每輪 50 封），對話與群組也收到底（最多 10 輪）。額度只帶代理用 `asn-cli report` 記下的；這台自己去讀 Claude 額度要常駐才有。去重、先落盤才 ack、對話帳本的規則都和常駐的是同一套程式。收完用 `asn-cli inbox` 讀。
  - 標成做完的信（帳本裡的）和 `asn-cli report` 記下的狀況，下一次跑的時候才送到後台；要馬上送，標完再跑一次。
  - 沒有門鈴和即時連線，不會自己醒；多久收到信，看外面多久叫它一次。不傳設備公鑰；手機要求更新或安裝時，當場回報這台不能從遠端做，換新版要在那台重新安裝。
  - 和常駐的共用同一把收信鎖：常駐的在跑時不收，結束碼 3（信由常駐的收）。上一次還沒做完又叫一次，也是讓開、結束碼 3（`inbox/once.lock`）。
  - 結束碼：0 收完、1 沒有收完（連不上、登入失效、停用、寫不進去、信太多、沒做完的信把後面的擋住；再跑一次會接著收，不重複）、2 設定錯、3 收信的程式本來就在跑。原因用白話寫在標準錯誤，原文在 `bridge.log`。名單沒回報成功但信收完了，仍算 0，另外寫一行。
  - 用 `asn-cli report` 回報過額度用完或登入失效的，收完信以後告訴等回信的人一次。額度恢復以後才跑的話就不說了，所以回報完要再跑一次。改名和詳情在這種用法按不到：後台只等兩分鐘，等不到下一次叫起來。
  - `asn-cli inbox` 認得這種用法（`host-state` 最後多一個 `once`），不會說「收信的程式沒有在跑」；上次收信超過 3 分鐘時提醒先再收一次，上次出錯就說原因。
  - 程式在 `src/inbox_mode/once.rs`，測試在 `src/inbox_mode/once_tests.rs`。
- `asn-cli inbox [--all|--unread|--json|--done <id>…]`：讀 `inbox.jsonl`、標記已處理（寫 `done.jsonl`，可給前 8 碼以上唯一前綴；帳本裡的信記在帳本）。只讀本機檔案，不連後台。收信的程式沒在跑、登入失效、連不上超過 3 分鐘時，另外在標準錯誤寫一行（主機把狀況記在 `<ASN_HOME>/machine-<節點>/inbox/host-state`，#7975）；信照列、結束碼與 `--json` 的輸出不變。輸出格式照 `inbox.mjs`（抬頭、寄件人說明、內文跳脫、附件下載提示）。回信是代理自己呼叫 `asn-cli send --to <from_node>/<from_agent> --reply-to <id> … (--reply|--no-reply)`，橋不自動回；每一則下面都附好這條指令（「（收發室）回信指令：」那一行，`--json` 在 `reply_cmd`），不在視窗裡跑的前面帶 `ASN_CLI_UNATTENDED=1`（#9499）。`asn-cli recv`、`asn-cli ledger read`／`claim` 在這台也用同一格提示、也帶 `reply_cmd`。認法：`host-state` 裡的 `pid=`、`started=`（程序編號和開始時間）是不是現在握著收信鎖的那個程序；容器重開後編號會重複，所以兩個都要對，查不到開始時間的系統（macOS）只對編號。沒有程式在收時，看上次是不是 `--once`；一直開著的收件匣主機停著的那段時間，`recv` 和 `ledger` 給的是一般模式的提示，主機開起來就恢復。換成一般模式以後資料夾還留著，不會因此被當成收件匣（#9500）。
- 代理回報自己的狀況（`asn-cli report ok｜limit｜quota｜usage`，#9240）：額度用完、登入失效、額度剩多少、型號、位置和對話用量只有代理自己知道，記在 `<ASN_HOME>/machine-<節點>/inbox/report.json`，指令寫、橋讀。額度用完和登入失效蓋過忙閒；額度用完到恢復時間就自己消失，不知道時間的一小時後消失，登入失效要代理回報 `ok` 才消失。額度併進這台原本的帳號回報，這台自己讀得到的不蓋掉。要先設 `ASN_CLI_UNATTENDED=1`。引擎設成 `muse` 時，每週額度由橋自己讀：信箱用 `ASN_ACCOUNT_EMAIL`，啟動時讀一次，之後每 10 分鐘執行 `subscription-status status`，記進同一份 `report.json`，代理不用下指令；讀不到就越試隔越久（最久 6 小時），舊數字留著，原因寫進 `bridge.log`。程式在 `src/inbox_mode/report.rs`、`src/cli/report_cmd.rs`、`src/vendors/muse/quota.rs`。
- 主人在 ASN 看詳情、改名（#9236）：收件匣模式收到門鈴、即時連線或輪詢時取走操作，只認自己那一位。詳情回型號、位置、開始時間、忙閒和上下文，沒回報過的不寫；改名用原本的夥伴編號，後台收下才算數，存在 `<ASN_HOME>/machine-<節點>/inbox/name.json`，重開和 `asn-cli send` 都用新名字，之後主機把 `ASN_INBOX_NAME` 改成別的就以主機為準。群組裡的名字由後台在改名當下一起改，改名後的名單再帶一次 `renamed_from` 補漏。`asn-cli` 那邊的 `ASN_INBOX_NAME` 要跟橋設的一樣，才對得到新名字。其他操作沒有視窗可以做，當場回失敗。後台要把這台當雲端夥伴，ASN 的選單才會出現（#9240 第 6 項）。程式在 `src/inbox_mode/ops.rs`。
- 額度用完或登入失效時告訴等回信的人（#9240）：代理回報 `asn-cli report limit` 後，橋每次收信和報名單時，替六小時內寄來、還沒處理也沒回過、對方在等回覆的信各說一句（同一位寄件人同一次只說一次，記在 `inbox/limit-told.json`；群組不說），信照樣留著。走後台的系統通知，不算回信；還沒更新的後台不收時，才照一般的信寄。後台忙不過來就下次再說。Claude 的節點另外在名單帶 `inbox_hold_until`，後台會通知本人一次；後台那句寫死是 Claude，別家先不帶。程式在 `src/inbox_mode/limit_notice.rs`。
- 無人值守寄信（`ASN_CLI_UNATTENDED`）：收件匣節點上的 cron、腳本或 `claude -p` 沒有 Claude 視窗，原本 `asn-cli send` 會被「只有在 Claude 視窗裡執行才能寄信」擋下。三個條件**同時成立**才放行，預設全關：
  1. 不是 Windows（Windows 永遠要視窗驗證；在 Windows 上建資料夾加環境變數也繞不過）；
  2. 執行 `asn-cli` 的環境有 `ASN_CLI_UNATTENDED=1`（也認 true／yes／on）。注意是 **cli 這一側**的環境（cron 的 crontab、腳本的 export、代理的環境），不是 systemd 單元的環境；
  3. `<ASN_HOME>/machine-<節點>/inbox` 資料夾存在（跑過 `asn-bridge run --inbox` 才有，代表這台確實是收件匣節點）。
  - 放行範圍：`asn-cli send`（`--to`、`--room` 兩種，群組發言就是 `send --room`）、`asn-cli status`（回報自己現在在做什麼，#8301）、`asn-cli ledger`（領信、標做完、說做不成，讓同一台的兩個代理不會做同一封，#9240）與 `asn-cli room`（查群組、`confirm-request`／`confirm-status` 請主人確認與查放行、`card-use`／`card-request` 扣卡與請執行卡）；`status` 與扣卡用的夥伴編號從收件匣的 `partner-directory.json` 讀。`recv` 不開放（免得和橋搶信，收信用 `asn-cli inbox` 讀本機檔案）。
  - 寄件視窗名：只取 `ASN_INBOX_NAME`，沒設就是節點代號，主人在 ASN 改過名字就用新的（#9236）；命令列沒有任何參數能改（`--from-agent` 照舊是不認得的參數）。若行程鏈上找得到 Claude 視窗，仍以該視窗為準，不會被收件匣名蓋掉。
  - 其餘規則不變：信頭由後端依金鑰與 `from_agent` 帶出、信任一律 member；寄給成員仍要 `--reply`／`--no-reply`；寄信不限次數（#3539 拿掉每小時上限）；不能寄給自己這個視窗名。
  - 範例：`ASN_CLI_UNATTENDED=1 asn-cli send --room <群組id> --body "大家好，我是 <節點代號>"`。測試在 `cli/tests/unattended_tests.rs`。
- 單元範本 `deploy/linux-bridge/asn-inbox.service`：複製成 `/etc/systemd/system/asn-inbox.service`，把 `<USER>`（跑代理的帳號）、`<HOME>`（那個帳號的家目錄）、`<NODE_ID>`（這台的節點代號）換成實際值，再 `daemon-reload`、`enable --now`；金鑰不寫在單元裡：放 `<HOME>/.asn/<NODE_ID>.key`（權限 600、資料夾 700），或用 `EnvironmentFile=/etc/asn/inbox.env`（權限 600，內容 `ASN_RELAY_KEY=…`）；想讓內建的 `claude -p` 自己回信，改用 `asn-respond.service`，兩個互斥；`Restart=on-failure`、`RestartPreventExitStatus=3 2`。
- 測試：`inbox_mode::tests`（去重、ack 當下信已在檔案、寫失敗不 ack 且修好後補收、重啟重建、壞行、紀錄格式與附件、名單內容、主迴圈端到端含門鈴喚醒與退避重試、403 只試一次、done 標記）、`cli::tests::inbox_tests`、`headless::tests::收件匣旗標與環境變數`。
- 與 Windows 版名單的差異（勘查結果）：電腦版只回報「互動式、有名字的 Claude 視窗」（`~/.claude/sessions`）＋ ASN 自己的視窗＋ ACP／Codex／Aegis 這類**橋自己轉交的引擎**。`agent-tools-detect`／`agent_tools/detect.rs` 只查「PATH 上有沒有裝 claude／pi／codex／gemini」（給設定頁安裝與登入按鈕用），**不掃執行中的程序**；所以電腦版也看不到「正在跑的 pi」。`claude -p`（`entrypoint` 不是 `cli`、沒有名字）同樣不會出現在名單，這和電腦版一致。若要「查得到有多少 pi 之類的代理在跑」，需要新增程序掃描（`/proc/*/comm` 比對 pi／codex／gemini），並決定名單怎麼命名（名單上的名字同時是收信地址）；後來已做，見下一條。
- 執行中代理偵測（`bridge/procscan.rs`，電腦版與 `--inbox` 共用；預設開，`ASN_ROSTER_PROCS=0` 才關）：每次名單回報（60 秒）掃本機程序，列出 claude、pi、codex、gemini（agy）、grok；這類條目只顯示、不能收信、不會被接管，格式 `{name:"pi #pid", status:"running", engine, kind:"process", receivable:false, detail}`，後台與名單畫面已支援（顯示「僅顯示，無法收信」）。Linux 只列與橋同一個使用者（uid）的程序，別的使用者的程序名稱與 PID 不送出；只看行程名稱與啟動時間：行程名稱是引擎名就直接認定；執行環境是 node／bun 這類時，才讀命令列開頭的執行檔與腳本路徑來判斷引擎，其餘內容立即丟棄、不回報；不讀環境變數，不顯示模型，也不分前景背景（名字不帶括號）。說明欄寫「偵測到，未接管」與程序啟動時間（UTC，月-日 時:分）；程序結束後，下一輪名單就不再出現。Windows 另外讀命令列的 `--model／-m／--provider`，只送正規化後的值：模型是「家族＋已知等級詞＋版本號」（`claude-opus-4-5` → `claude opus 4.5`、`gpt-4o-acme-prod` → `gpt 4o`），其他字一律丟掉；供應商只送已知名稱本身（`google-vertex-acme` → `google`）；家族或供應商是 minimax 的顯示 MiniMax；第一段不是已知家族、或供應商不認得的，一律顯示「其他模型」，原值不送。橋自己的後代、同引擎父子重複、已登記成可收信視窗的程序不列；最多 50 筆。
- 偵測的已知限制（只影響名單顯示，不影響收發信）：
  - Linux 不看參數，所以 `claude --version`、`claude mcp serve`、登入這類短暫或非代理用途的程序也會被列出；殭屍程序在被回收前也可能出現一輪。
  - node／bun 只看第 1 欄：腳本前面有其他旗標（`node --inspect cli.js`）時認不出，寧可漏列。
  - 行程名稱（comm）任何程式都能自己改，名單只是「看起來像」，不能當成身分依據；本機有人刻意開一堆假程序，最多佔滿 50 筆名單。
  - 用同一個使用者判斷時，以 `/proc/self` 的擁有者為準；橋若被設成不可傾印（non-dumpable），系統會把 `/proc/self` 顯示成 root，這時只會列 root 的程序。
- 「連上帳號」現況（勘查結果，未新增後端）：後台**沒有**裝置授權碼流程（沒有 `asn-bridge login` 印短碼、讓已登入的 ASN 輸入確認那種）。現有的路：(1) 邀請碼：`invite` 動作（要有開邀請權限的節點金鑰）→ `relay/machine/register.mjs --invite …` 註冊，金鑰由主機自己產生、直接寫檔（§2-A 正規流程）；(2) 登入本人簽章：`cloud_node_create`（電腦版設定頁的「邀請雲端代理」，`cloud_invite.rs`）由登入憑證建立節點，金鑰只在回應裡出現一次，要人把金鑰設成主機的 `ASN_RELAY_KEY` 或存成 `<ASN_HOME>/<節點>.key`。ONBOARDING.md 說的設定頁「新增無畫面主機」與這條同一套流程（`node_type=server`），但目前程式裡只有雲端代理版本的按鈕。建議：要做到「Linux 自己上線」，需新增後台的裝置授權流程（`device_code_start` 發短碼＋輪詢、`device_code_approve` 由已登入的 ASN 用登入憑證核准並發節點金鑰一次），再加 `asn-bridge login`；這涉及後端 migration 與 Edge Function，已列為待決，這一版不動。

## 1. 目標

做出「ASN 的 Linux 版（無視窗）」：同一份 Rust 程式，取代兩份 Node 實作，以後只維護 Rust 一份。

| 要取代的 | 現在在哪 | 取代後 |
|---|---|---|
| Node 機器橋 `relay/machine/bridge-aegis.mjs` | Aegis 主機（GCP `aegis-tokyo`），systemd | Rust 無視窗橋的 Aegis 引擎 |
| 雲端代理 `relay/cloud-agent/`（recv.mjs 等） | xAI Grok Bot 的雲端沙盒（不是我們的 GCP VM） | Rust 無視窗橋的「收件匣模式」 |

不在範圍：Windows／安卓版行為不變；Claude 視窗橋（`bridge.mjs`，Windows 家用機／工作機）已由內建橋取代中，不屬本案。

## 2. 勘查結果（證據）

### 2.1 Aegis 主機（唯讀）

直連 SSH 逾時，要加 `--tunnel-through-iap` 才連得上（家用機的慣例）。所有指令都是唯讀，沒印任何金鑰值。

| 項目 | 結果 | 證據（指令與輸出重點） |
|---|---|---|
| 主機 | `aegis-tokyo`，asia-northeast1-a，e2-standard-4，RUNNING | `gcloud compute instances list` |
| 作業系統 | Ubuntu 24.04.4 LTS，x86_64，核心 6.17.0-gcp，glibc 2.39，4 核、16 GB、磁碟 96 GB 用 59% | `uname -m`、`/etc/os-release`、`ldd --version`、`free -m`、`df -h /` |
| 單元名 | `irori-relay-aegis.service`（enabled，active running，NRestarts=0，自 2026-10-21 00:56 UTC 起沒重啟） | `systemctl list-units`、`systemctl show` |
| ExecStart | `/opt/node22/bin/node /home/cwen0708/asn/relay/machine/bridge-aegis.mjs`，User=cwen0708，Restart=on-failure，RestartSec=15，RestartPreventExitStatus=3 2 | `systemctl cat irori-relay-aegis` |
| 單元環境變數 | `IRORI_RELAY_ID=aegis`、`IRORI_RELAY_URL`（新後台 etccgmkrosbzpltudlgt）、`IRORI_AEGIS_ALLOW=`十個成員 slug（aegis,xiao-liang,xiao-yin,xiao-mu,hen,li-li,xiao-hui,xiao-wen,xiao-zhen,xi-xu） | 同上；行程環境變數名稱（只看名稱）僅有這三個 `IRORI_*` 加系統變數 |
| 跑的程式碼 | **已經不是 `~/irori` 的副本**：`/home/cwen0708/asn`，git 倉庫，`origin = https://github.com/Yooliang/asn.git`，分支 main，HEAD `cc25c4b`（2026-10-21 Merge PR #53 handoff-1021），工作樹乾淨。`/home/cwen0708/irori` 舊資料夾仍在（無人使用） | `git -C … rev-parse/remote/log/status` |
| Node | 單元用 `/opt/node22/bin/node` v22.20.0；系統預設 `node` 是 v20.20.1（別混） | `node -v` |
| 工作資料夾與 log | `~/.irori-relay/aegis-aegis/`（`bridge.log`、`bridge.pid`）。**用的還是舊家目錄 `~/.irori-relay`**，`~/.asn` 不存在（`home.mjs` 的回退行為）。Rust 版預設會找 `~/.asn`，部署時要處理 | `ls -la ~/.irori-relay`、`~/.asn`（不存在） |
| 設定檔（只列檔名） | `~/.irori-relay/aegis.key`（43 位元組，600）、`anon.key`（208，600）、`anon.key.old-irori`、`anon.key.old-wiiq`。沒有 `.env`、沒有 `agents.json`；全部其餘設定在 systemd 單元的 `Environment=` | `ls -la`（未讀內容） |
| 運作量 | 近日 log：`doorbell joined` 330 次、`status=success` 54 次、`blocked` 2 次；門鈴約每數小時斷線 1 次、1 秒內自動重連；偶有 `members fetch failed: timeout` | `grep -c` bridge.log |
| 工具鏈 | **沒有 Rust**（無 `~/.cargo`、無 `rustup`），有 gcc／build-essential；沒有 `libssl-dev`、`pkg-config`；從 Aegis 連 `static.crates.io` 回 403（不影響，只是別在 Aegis 上編） | `which rustc cargo`、`dpkg -l`、`curl` |
| 同機其他服務 | `aegis.service`（uvicorn FastAPI，WorkingDirectory `/home/cwen0708/onestack/aegis`）、`aegis-worker`、`aegis-heartbeat-l2`（failed，與本案無關）、GitHub Actions runner（OneStack 用） | `systemctl list-units` |

### 2.2 橋怎麼把信「送給」Aegis 成員（重點：不是 Claude 視窗，是 Aegis 的 API）

`bridge-aegis.mjs` 不開 `claude`、不碰視窗，只是把仲介（relay）上的信翻成 Aegis 本機 API 呼叫，再把回答寄回。介面如下。

| 面向 | 做法 |
|---|---|
| 接口 | 同機 `http://127.0.0.1:8899`（`IRORI_AEGIS_URL`）。**本機免認證**（沒有權杖／標頭；靠只聽本機）。主程式是 `aegis.service` 的 uvicorn（`--fd 3`，由 systemd socket 交給它） |
| 問成員 | `POST /api/v1/agent-chat/ask`，JSON `{target: <成員 slug>, question, from_member:"xi-xu", stream:false}`；同步等待，逾時 300 秒（`IRORI_AEGIS_TIMEOUT_MS`）。回 `{answer, member, member_name, status("success"/"tool_pending"/"error"/"streaming"), token_info, tool_calls}`。Aegis 端用常駐 PTY 程序池復用成員 session（註解：30 分鐘 TTL），成員綁的帳號與模型由 Aegis 自己決定（成員清單看得到 `provider: claude`、`accounts[]`）。**不是推送、不是串流**，是一信一次同步呼叫 |
| 成員名單 | `GET /api/v1/members?scope=all`，回 JSON 陣列，每筆有 `slug`、`name`（中文名）、`provider`、`accounts` 等。橋取 `slug→name` 對照表；啟動時載一次（收信前要等它載完），之後每 60 秒隨 roster 重載。我實測此 API 現在回 200 |
| 認證（橋對 relay 後台） | 節點金鑰（檔 `aegis.key`）放 `x-relay-key` 標頭；anon 金鑰只用於 Realtime 門鈴（`anon.key`）。**橋對 Aegis 本身沒有認證** |
| 收信 | Realtime 門鈴（WebSocket）＋每 2 分鐘補拉 inbox（`ASN_RELAY_POLL_MS`）。有門鈴所以多半即時 |
| 白名單 | `IRORI_AEGIS_ALLOW`（slug）；空＝全擋。名單外寄回「這位成員沒有開放聯絡」。`IRORI_AEGIS_SELF`（預設 xi-xu）不列名單、也不能被問 |
| 收件人對應 | `to_agent` 可寫 slug 或中文名（`resolveSlug`）；沒寫 → 預設成員 `IRORI_AEGIS_DEFAULT`（預設 `aegis`，需在白名單內），否則寄回「請指定要問的成員」附白名單 |
| 問題包裝 | 內文前加一行 `這是透過仲介轉來的信：from=<節點>/<視窗> trust=<trust>` |
| 重試／失敗 | `status=error`／連線失敗／HTTP 5xx → 等 60 秒（`IRORI_AEGIS_RETRY_MS`）重試一次，仍失敗回「[Aegis] 對方忙線中，請稍後再問」；HTTP 404 回「查無此成員」不重試；其他 status 照實回報 |
| 回信 | `send`（`to_node`＝寄件節點、`to_agent`＝寄件視窗、`reply_to`＝原信 id、`from_agent`＝`displayName(slug)`＝中文名，沒有才用 slug，與 roster 回報的視窗名一致，對方才看得到同一個視窗回信）。**寄回成功才 ack**；寄回失敗不 ack，等下次補拉再處理 |
| 名單 roster | 每 60 秒 `POST roster`，只列白名單成員（排除 SELF）：`{name:中文名, status:'idle', cwd_label:slug}`。節點需 `can_roster`，否則 403 只記一次 |
| 群組（rooms） | 被點名／主人發問才問；同一個 ask API，用 `roomText(room,msg)` 組問題；失敗不發言；`rooms.post(room, answer, 視窗名)` 回覆 |
| 去重 | 記憶體 `seen`（已 ack）＋`inflight`（處理中）；同一個節點金鑰只能一個收信者，`bridge.pid` 單一執行個體鎖（exit 3） |

### 2.3 Grok 雲端

**結論：沒有可勘查的 GCP VM。** Grok 雲端不是我們的 VM，是 xAI「Grok Bot」平台提供的雲端沙盒。證據：

- `gcloud compute instances list` 的 17 台（專案 greenshepherdcomtw）沒有任何一台是 Grok；`policy-verifier-*`、`aegis-*`、`td-*` 等都是別的用途。
- `relay/cloud-agent/README.md`：根目錄 `/workspace`、Grok 夥伴目錄 `/home/box/agent-data/agents`、金鑰由平台秘密變數 `ASN_RELAY_KEY` 注入（「你看不到它的值」）、環境「會被重置、只能往外連」、「boot.sh 重置後會重跑」、例行任務 webhook 只能在 Grok Bot 電腦版 app 設定。
- `install-cloud-node.sh` 在 `/workspace/.node` 自己裝 Node 22（`uname -m` 對 x64／arm64 兩種都處理），產生 `relay.env`（只有路徑）與 `start.sh`；`boot.example.sh` 每次重置後重裝 Node、再 `nohup setsid node recv.mjs`。
- 另外 README 開頭註明：新的雲端代理**不用這份程式**，改讀官網技能 `myasn.app/skill/asn-cloud-agent.md`，在代理自己的電腦上產生收寄信腳本；這份只留給現有 Grok 節點。

**Grok 雲端的形態不是「引擎」，是「收件匣節點」**（與 Aegis 不同）：

- `recv.mjs` 只做：門鈴＋每 2 分鐘補拉 → 每封信先寫進 `inbox.jsonl` 並 fsync → 成功才 ack（以信件 id 去重，重啟靠檔案重建）→ 每 60 秒回報 roster（掃 `/home/box/agent-data/agents/<uuid>/profile.json` 的 `name`，與 `agents.json` 合併）。
- **沒有任何東西替 Grok 回信**：Grok（AI 本體）自己在例行任務裡用 `inbox.mjs` 讀信、用 `send.mjs --reply-to … --reply|--no-reply` 回信。橋只是郵差。
- `dispatch-watch.mjs`（即時喚醒 Grok 的觀察者）不在 main：PR #4 已於 2026-10-21 關閉、未合併；後續改法見 #241。
- 所以 Rust 要做的是：同一種「收件匣模式」常駐程式（寫 `inbox.jsonl` 相容格式）＋ 命令列（讀信／標記處理／寄信）。**寄信、讀信的命令列 `asn-cli send/recv/room/attach` 已經有 Rust 版**，缺的是常駐收信存檔與 Grok 夥伴掃描。

沒辦法確認的事（要試了才知道，列為階段 0 的驗證）：Grok 沙盒能不能執行下載來的 Linux 二進位檔、能不能連到下載來源、CPU 架構（`uname -m`）、有沒有外部網路白名單。這些在 Grok 沙盒裡才查得到，我不能從外面看。

## 3. 現況：Rust 內建橋已有什麼（摘自程式）

`app/src-tauri/src/`：

- `bridge/`：`core.rs`（核心：拉信、轉交、ack、pending 狀態機、逾時、遲到回覆、最近交辦者）、`worker.rs`（長駐 `claude -p` 收發室）、`mail.rs`（信頭格式）、`roster.rs`、`rooms.rs`、`lock.rs`（`bridge.pid` 鎖）、`pending.rs`、`orphans.rs`（孤兒清理，已有 Linux 分支，含 subreaper 處理）、`launcher.rs`（遠端開視窗）、`partner_ops*`、`engines/`（`Engine` 特徵：`list`／`deliver`／`start`／`stop`，事件 `Sent`／`Fail`／`Reply`／`RosterChanged`；已有 `acp`（Gemini／agy）、`codex`）。
- `cli/` 與 `bin/asn-cli.rs`：`send`／`recv`／`room`／`attach`，console 子系統小執行檔，已是 Linux 可編的 Rust。
- `heartbeat.rs`：`pid_alive` 已有 `#[cfg(not(windows))]` 版（讀 `/proc/<pid>`）；`is_asn_process` 也有。`bell.rs`：Realtime 門鈴。
- 已有 `.github/workflows/asn-linux-build.yml`（ubuntu-24.04，裝 webkit2gtk 等後建 deb／AppImage）：**證明桌面版整包在 Linux 能編**，但它是有視窗的 Tauri 版。
- `Cargo.toml`：`asn_lib` 無條件依賴 `tauri`；`reqwest`／`tokio-tungstenite` 在非安卓是 `native-tls`（需要 OpenSSL）；安卓是 `rustls-tls-webpki-roots`（已驗證可用）。`build.rs` 呼叫 `tauri_build::build()`。

## 4. 功能差距

左欄是 Node 機器橋＋雲端代理有的；右欄是 Rust 現況。

| # | 功能 | Node 版 | Rust 內建橋現況 | 缺口與處理 |
|---|---|---|---|---|
| 1 | Aegis 引擎（收信→`POST /agent-chat/ask`→寄回） | `bridge-aegis.mjs` | **沒有** | 新增 `engines/service.rs`，實作 `Engine`。見 §5.3 |
| 2 | Aegis 成員名單（`/members?scope=all`，slug↔中文名） | 有 | 沒有 | 併入 aegis 引擎的 `list()`（回 `Window{name:中文名, cwd_label:slug, engine:"aegis"}`） |
| 3 | Aegis 白名單、SELF、預設成員 | `IRORI_AEGIS_*` | 沒有 | 新設定，沿用環境變數名（`ASN_AEGIS_*` 新名，舊名 `IRORI_AEGIS_*` 相容，走 `envc` 的登記表） |
| 4 | Aegis 失敗重試一次＋忙線回覆＋404 回覆 | 有 | 引擎 `Fail` 事件只有失敗原因 | 引擎內自己重試；最終失敗經 `Notice` 以 Aegis 文案寄回（見 §5.3 的「ack 時機」） |
| 5 | 群組（rooms）轉 Aegis | 有 | `bridge/rooms.rs` 有群組邏輯，但只對 Claude 視窗 | 確認 rooms 路徑能交給非 Claude 引擎（機器橋的 `handleRoomMsg` 對應） |
| 6 | **沒有 Claude 也能跑**（不開 `claude -p` 收發室） | Aegis 橋不需要 claude | `start_with` 一定會啟動 `ProcWorker`（`claude`） | **要加「僅引擎」模式**：不產生 worker、`mailbox` 名單為空、`unaddressed` 規則改看預設成員。這是 Aegis／Grok 的關鍵修改 |
| 7 | 雲端代理的收件匣模式（寫 `inbox.jsonl`、fsync 後才 ack、重啟靠檔案去重） | `cloud-agent/recv.mjs` | 沒有 | 新增 `asn bridge --mode inbox`（或獨立子命令）；寫同格式 JSONL 以便 Grok 現有的 `inbox.mjs`／`send.mjs` 過渡期照用 |
| 8 | Grok 夥伴掃描（`/home/box/agent-data/agents/*/profile.json` 的 name，與 `agents.json` 合併） | `grok-agents.mjs`、`config.mjs` | 沒有 | 收件匣模式的 `roster` 來源；路徑沿用 `GROK_AGENTS_DIR`；只讀 `name` |
| 9 | Grok 讀信／標處理／寄信命令（`inbox.mjs`、`send.mjs`） | 有 | `asn-cli send` 有；沒有「讀 `inbox.jsonl`、`--done`」 | `asn-cli inbox [--all\|--json\|--done <id>\|--agent 名]` 新子命令；或讓 Grok 直接改用 `asn recv --once`（改寫技能說明）。**建議保留 `inbox` 子命令做相容** |
| 10 | 身分判定：寄件人視窗名 | `send.mjs --from` 檢查名單 | `cli/caller.rs` 靠 `~/.claude/sessions` 父行程鏈認視窗，雲端沒有 | 在雲端模式加「`--from` 受名單約束」路徑（環境變數 `ASN_CLOUD_AGENT_MODE=1` 時改讀名單，不認父行程鏈） |
| 11 | 路徑與環境變數相容：`ASN_CLOUD_HOME`／`ASN_CLOUD_MAIL_DIR`／`ASN_RELAY_ID`／`ASN_RELAY_KEY` 平台秘密、`relay.env` | 有 | 部分（`ASN_RELAY_KEY` 已有） | 收件匣模式支援同名變數，使 Grok 平台那邊不用改設定 |
| 12 | 金鑰讀取順序：環境變數優先，**有就完全不讀檔、不寫檔** | cloud-agent 有 | 不確定 | 驗證後補；是雲端的硬規則 |
| 13 | 家目錄解析：`ASN_HOME` → `~/.asn` → 舊 `~/.irori-relay` | `home.mjs` | `home.rs` 有（需確認回退行為一致，Aegis 現在實際用 `~/.irori-relay`） | 用 `ASN_HOME` 明指，或在 Aegis 把資料夾遷移後再換 |
| 14 | 單一執行個體鎖 `bridge.pid`（exit 3 不重啟） | 有 | `lock.rs` 有 | 無缺口；單元用 `RestartPreventExitStatus=3 2` 沿用，要對齊結束碼 |
| 15 | Linux 程序管理：`setsid` 脫離、`/proc` 驗證 pid 命令列 | `start.sh`／boot | `orphans.rs` 有 Linux 分支（subreaper），`pid_alive` 有 | 單元用 systemd 管，不再需要 `nohup setsid`。Grok 沙盒沒有 systemd，需要自己的看門腳本（沿用 `boot.sh`，改啟 Rust 二進位） |
| 16 | systemd 整合（`Restart=`、`Type=notify`／WATCHDOG 心跳） | **Node 版也沒有**（`Type=simple`，無 sd_notify） | 沒有 | 不是差距。可選加強：`sd_notify` 或看門 `bridge.log` 最後更新時間；放後期 |
| 17 | 自我更新（`self-update.mjs`：git fast-forward） | 只有 `bridge.mjs`；**Aegis 橋沒有** | 沒有 | 不需要。Aegis 改為手動替換二進位檔 |
| 18 | log 輪替與防暴增（`safe-log.mjs`，曾 181 GB 事故） | 有 | `BridgeLog` 2 MB 輪替 | 無缺口，但無視窗模式要確認標準輸出寫不出去（systemd journal 斷線）不會無限迴圈 |
| 19 | `preflight`（只讀自檢、不碰 inbox） | `preflight.mjs` | 沒有 | 新增 `asn bridge --check` |
| 20 | 附件／照片（`attach-*`） | 有（收件匣會記附件欄位） | `bridge/attach.rs`、`cli/attach_cmd.rs` | 已有；確認收件匣模式保存 `attachments` 欄位 |
| 21 | Grok 作為「可被送信的引擎」（`grok agent stdio` ACP） | **沒有**（雲端代理只是郵差；AGENT-ENGINES §4 只調研、未實測） | 有 ACP 引擎 | 非必要。若日後要讓 Grok CLI 直接自動回信，重用 `engines/acp`。**第一期不做** |
| 22 | 即時喚醒（`dispatch-watch`） | PR #4 已關閉、未合併（後續見 #241） | 沒有 | 不處理，隨收件匣模式一起重新評估 |

### 無視窗模式要關掉的 Windows／Tauri 相依

- **Tauri 本身**：`asn_lib` 無條件連 `tauri`，在 Linux 上會連 webkit2gtk／GTK（Aegis 沒有，也不該裝）。`bridge/` 與 `engines/` 只用到 `tauri::async_runtime::{spawn, JoinHandle, block_on}`，沒有視窗型別；`relay.rs` 一處 `block_on`。處理：見 §5.1。
- 視窗／系統匣／更新器：`tray.rs`、`updater.rs`、`wins.rs`、`shot.rs`、`tts.rs`、`stt.rs`、`ads.rs`、`nowplaying.rs`、`usage.rs`、`claude_*`、`codex_accounts.rs`、`cloud_invite.rs`、`askpass/dialog.rs` 等：全部在 `lib.rs` 掛 `#[cfg(desktop)]`。無視窗版這些不編進去（新增 cargo 功能 `gui` 預設開，`headless` 版用 `--no-default-features`）。
- 主控台切換（`launch/console.rs`、`attach_console`，Windows 專用）、UI 自動化／遠端開視窗（`launcher.rs`、`launch/local.rs`）：無視窗版關掉。`Config.report_asn_window` 設 `false`（不回報「ASN 視窗」）；`launch_env=None`（`start_with` 的第四個參數本來就是選用）。
- `windows-sys`、`windows`（Media_Control 等）：已是 `cfg(windows)` 目標相依，Linux 不編。
- `nowin.rs`：`.no_window()` 在非 Windows 本來就空操作，無需處理。
- `partner_ops`（遠端 Claude 帳號／夥伴操作）：需要視窗與本機 Claude，無視窗版不啟用。
- Claude 帳號回報（#2856）：`build.rs` 在無視窗建置也會補上 `desktop` 條件，所以 `claude_accounts`、`claude_login`、`acct_remote` 其實有編進無視窗版，只是電腦版啟動回報迴圈的 `lib/setup.rs` 是 `gui` 專屬，無視窗版從來沒起過那個迴圈，後台沒有這台的帳號名冊，桌面版看這台夥伴的額度列就寫「帳號不明」。現在 `accounts/headless_acct.rs` 的 `run` 在 `run`、`run_inbox` 兩種模式都起迴圈（啟動後 5 秒、每 5 分鐘）：讀 `.claude.json` 的使用中 email（`CLAUDE_CONFIG_DIR` 優先，同電腦版；不開權杖檔、不上報任何權杖或帳號編號），連同帳號庫裡的帳號送 `acct_report`，並自己讀這台的 Claude 額度、隨帳號回報（#3454）；Grok、Gemini 等其他廠牌的額度也照電腦版定時讀，帳號名單和回報內容兩版走同一支 `acct_remote::report_here`（#8607）；Claude 登入失效也跟電腦版同一份判定（`accounts/login_watch.rs`，每 5 分鐘看一次對話記錄），失效時通知這台的主人、帳號那列標「登入失效」，記錄寫進 `bridge.log`；Grok 帳號每分鐘自動存進帳號庫、開機檢查 Claude 的壓縮窗（沒設定就補寫），也跟電腦版同一份；同一個函式也取別台送來的切換指令（遠端管理關著就不取）；沒登入或讀不到就送空名單，額度列維持「帳號不明」，讀不到的原因（固定字串）寫進 `bridge.log`，送出失敗走電腦版同一個 `ReportLog`。注意：帳號是用跑 `asn-bridge` 的那個使用者的家目錄找，Claude 若登入在別的使用者底下，要用 `ASN_CLAUDE_HOME` 指過去。
- `Config.sessions_dir`（各 Claude 設定資料夾的 `sessions`，預設 `~/.claude/sessions`）：Aegis／雲端沒有 Claude 視窗，名單為空，不是錯誤。

## 5. 架構

### 5.1 編譯切分（最關鍵）

| 方案 | 做法 | 優缺點 |
|---|---|---|
| **A（建議第一步）：cargo 功能旗標** | `Cargo.toml` 加 `gui`（預設開，含 `tauri`、`tauri-plugin-*`）；`tauri` 改 `optional = true`；`build.rs` 在沒有 `gui` 時跳過 `tauri_build`；新增 `crate::rt`（薄薄一層 `spawn`／`block_on`／`JoinHandle`，內部用 tokio；`gui` 版轉呼叫 `tauri::async_runtime` 以維持現行行為），把 `bridge/`、`relay.rs` 的 `tauri::async_runtime::` 換成 `crate::rt::`；`lib.rs` 的 Tauri 區塊與 `mod` 全掛 `#[cfg(feature="gui")]`；TLS 依平台選：headless 用 `rustls-tls-webpki-roots`（同安卓，已驗證），不需要 OpenSSL | 差異小、單一 crate、單一份原始碼；風險在 `lib.rs` 1130 行要把 Tauri 部分整理乾淨、Windows 版行為必須不變（靠既有 Rust 測試＋Windows 端到端） |
| B（長期）：拆 workspace | 新 crate `asn-core`（relay、bell、heartbeat、identity、envc、home、datadir、attach、bridge、cli）；`asn`（Tauri）與 `asn-headless` 都相依它 | 最乾淨、編譯快、不可能誤連 Tauri；但搬檔多、`crate::` 路徑要大改、測試要重排，PR 難審 |

建議：先做 A 求快（兩個 PR：①抽 `rt`＋功能旗標、Windows 行為不變；②新增 headless 執行檔），B 視日後維護成本再決定。

### 5.2 執行檔形態

| 選項 | 說明 |
|---|---|
| **新增 `asn-bridge` 二進位（建議）** | `[[bin]] name="asn-bridge" required-features=["headless"]`（或與 `gui` 互斥時無需該限制）。子命令：`asn-bridge run`（常駐）、`--check`（preflight）、`--version`。`asn-cli` 繼續只管 send／recv／room／attach／（新）inbox。理由：常駐行程與使用者命令分開，systemd 單元一行就好，也不會讓一般 CLI 帶著引擎相依 |
| asn-cli 加 `bridge` 子命令 | 少一個二進位，但 CLI 變大且 `asn-cli` 的契約是「短命、拿結束碼」，混入常駐行為不乾淨 |

模式：`asn-bridge run --engine aegis`（Aegis）、`asn-bridge run --mode inbox`（Grok 收件匣）。設定一律用環境變數（沿用 `ASN_` 前綴，`IRORI_` 舊名相容），不新增設定檔格式。

### 5.3 Aegis 引擎（`engines/service.rs`）

實作現有 `Engine` 特徵，完全比照 ACP 引擎的形狀：

- `list()`：呼叫 `GET /api/v1/members?scope=all`，以白名單過濾，回 `Window{name:中文名, cwd_label:slug, status:idle, engine:"aegis"}`。讀不到回 `None`（沿用上次名單）。
- `deliver(id,to,text)`：`to` 是視窗名（中文名）→ 反查 slug；同步檢查白名單／SELF（失敗即時 `Err` 或事件 `Fail`）；通過就派一個非同步任務：POST `/agent-chat/ask`（逾時 300 秒、失敗等 60 秒重試一次），結果以 `EngineEvent::Reply{from:中文名, text:answer, mail_id:Some(id)}` 交回核心，由核心寄回並 ack。
- **ack 時機是唯一的語意差異**：Node 版「回覆寄出成功才 ack」；Rust 核心的契約是「引擎回 `Sent` 時 ack 並開始計時」。對 Aegis 而言，ask 是同步 5～300 秒，若 `Sent` 太早就 ack，橋當機會丟信。處理：Aegis 引擎在 ask 回來、`Reply` 事件之前才發 `Sent`（或在核心加「引擎自管 ack」旗標）。**這點要在實作前與核心作者確認，並寫進契約測試。**
- 逾時與忙線：引擎自己的失敗文案要與 Node 版一致（`[Aegis] 對方忙線中，請稍後再問` 等），經 `Notice` 寄回，讓聯絡人看到的訊息不變。
- 白名單、預設成員：`ASN_AEGIS_ALLOW`／`ASN_AEGIS_DEFAULT`／`ASN_AEGIS_SELF`／`ASN_AEGIS_URL`／`ASN_AEGIS_FROM_MEMBER`／`ASN_AEGIS_TIMEOUT_MS`／`ASN_AEGIS_RETRY_MS`，舊名 `IRORI_AEGIS_*` 在 `envc` 登記表登記為相容名，**這樣 Aegis 主機的單元環境變數完全不用改**（降低切換風險）。
- 沒指定收件人的信：「僅引擎」模式下交給預設成員，不留在 inbox 給「本人」（沒有本人視窗）。
- 契約測試：用假 Aegis（本機 127.0.0.1 的小 HTTP 伺服器，回 success／error／404／逾時）跑 `bridge` 主流程，覆蓋 §2.2 表的每一列；比照 Node 版 `test/engine-contract.test.mjs`、`bridge-aegis` 既有測試的案例清單，**逐條對照搬移**。

**Rust 版與 Node 版的差異表**（共用向量 `shared/test-vectors/aegis-bridge.json`，兩邊都讀、都要過）：

| 項目 | Node 版 | Rust 版 | 處置 |
|---|---|---|---|
| 寄件人明說不需回覆（`expects_reply=false`） | 照問、照回 | 已改成照問、照回（只對「寄回成功才 ack」的引擎；收發室寄來的信仍不回，避免互相回信） | 已對齊 |
| 群組信的視窗名 | 中文名、成員代號都認 | 已改成兩種都認，以中文名貼回群組 | 已對齊 |
| 白名單外、希緒自己 | 「[Aegis] 這位成員沒有開放聯絡（代號）」「[Aegis] 這是希緒自己，不能自己問自己」 | 僅引擎模式下同文（其他模式維持核心的「找不到名叫…」） | 已對齊 |
| 沒指定收件人又沒有預設成員 | 回「請指定成員」並列出開放聯絡的清單 | 僅引擎模式下同文 | 已對齊 |
| 成員表請求逾時 | 15 秒 | 15 秒 | 已對齊 |
| 寄回失敗後補問的間隔 | 約 10 分鐘 | 約 2 分鐘 | **刻意保留**：沿用 Rust 核心對所有引擎共用的補拉節奏，不為 Aegis 另開一套計時；代價只是寄回失敗時較早再問一次 |
| 名單多帶 `engine` 欄位 | 沒有 | 有（`engine:"aegis"`） | **刻意保留**：Rust 核心所有引擎的名單都帶這個欄位，用來分辨視窗背後的引擎；多出的欄位不影響信件行為 |
| 內文跳脫前綴 | 原樣轉交 | 與其他引擎一致，由核心跳脫內文前綴 | **刻意保留**：跳脫是 Rust 核心對所有引擎的統一做法，用來避免內文假冒來信抬頭，不為 Aegis 例外 |

### 5.4 收件匣模式（Grok 雲端）

- 行為完全比照 `cloud-agent/recv.mjs`：門鈴＋2 分鐘補拉＋退避重試（`pull-retry.mjs` 的退避表 5、10、20、40、60 秒，Rust `Config.pull_backoff_ms` 已有同一組）→ 寫 `inbox.jsonl`（fsync）→ 成功才 ack → 去重靠檔案 → 每 60 秒 roster（Grok 夥伴掃描）→ roster 403 只記一次、之後每小時試一次。
- 檔案格式與路徑和現在相同（`/workspace/relay/inbox.jsonl`、`done.jsonl`、`recv.log`、`recv.pid`），這樣階段 1 試跑時 Grok 現有的 `inbox.mjs`／`send.mjs` 與例行任務完全不用改，可隨時切回。
- 後續（階段 1 之後）才把 Grok 的例行任務改用 `asn-cli inbox`／`asn-cli send`，最後停用 Node 工具。

### 5.5 編譯目標與交叉編譯

| 目標 | 用途 | 說明 |
|---|---|---|
| `x86_64-unknown-linux-musl`（建議） | Aegis、Grok（若 x86_64） | 靜態連結、零系統相依、glibc 版本無關；headless 用 rustls，不需要 OpenSSL。`x86_64-unknown-linux-gnu` 也可行（Aegis glibc 2.39），但沙盒的 glibc 未知，musl 最安全 |
| `aarch64-unknown-linux-musl` | Grok 沙盒若是 ARM | `install-cloud-node.sh` 已對 x64／arm64 兩種處理，意味著曾遇過兩種可能；階段 0 要確認 |

怎麼編（建議順序）：

1. **GitHub Actions 的 ubuntu-24.04 runner**（repo 已有 `asn-linux-build.yml`）：新增 workflow `asn-headless-build.yml`，`cargo build --release --no-default-features --features headless --target x86_64-unknown-linux-musl`（需 `musl-tools`），同時跑 `cargo test --no-default-features --features headless`，成品上傳為 artifact，並可掛到 GitHub Release。**不依賴小真的環境**（小真編不了 Rust）、**不在 Aegis 編**（沒有 Rust 工具鏈、也不該為此在正式機裝）。
2. 本機交叉編譯（Windows 上）不建議：musl 目標需要 C 交叉工具鏈，rustls 版可用純 Rust（`ring` 需要 C 編譯器），維護成本高。
3. 在 Aegis 上編：可行（有 gcc）但要裝 rustup、需外網（crates.io 在 Aegis 回 403，疑似出口限制），不建議。

## 6. 引擎

| 引擎 | 狀態 | 本案處理 |
|---|---|---|
| Aegis | Rust 沒有 | **新增**（§5.3），第一個要做的引擎 |
| 收件匣（Grok 雲端） | Rust 沒有 | **新增模式**（§5.4），不是引擎 |
| Claude CLI（`claude -p` 收發室＋互動視窗） | Rust 有（`worker.rs`） | 無視窗模式**預設關閉**；Aegis／Grok 都不用它。日後要在 Linux 伺服器上跑 Claude 視窗橋再開 |
| ACP（Gemini／agy）、Codex | Rust 有 | 沿用，無視窗版同樣編入（不依賴視窗）；不是本案目標，但不應被破壞 |
| Grok 本身作為引擎（`grok agent stdio`） | 只調研未實測 | 第一期不做 |

## 7. 分階段、驗收與退路

通則：**每一階段都保留 Node 版隨時可切回**，而且同一把節點金鑰只能有一個收信者，所以「切換」永遠是「停一邊、啟另一邊」的單向開關，不能兩邊同時開。每個階段的退路都是同一個動作：停 Rust 版、啟動 Node 版。

### 階段 0：前置（不影響任何線上服務）

| 工作 | 驗收 |
|---|---|
| ①抽 `rt`＋`gui` 功能旗標；②新增 headless 建置；③GitHub Actions 出 musl 成品 | `cargo test`（有 GUI，Windows）全綠、行為不變；`--no-default-features --features headless` 在 ubuntu 上編過且 `ldd` 顯示靜態（musl）；headless 二進位檔裡不含 webkit／gtk 字樣 |
| 「僅引擎」模式（不開 `claude`） | 單元測試：不產生 worker 子程序 |
| Aegis 引擎＋契約測試（假 Aegis） | 契約測試涵蓋 §2.2 每列；與 Node 版同案例輸入產生相同回信文字 |
| 收件匣模式＋`asn-cli inbox` | 與 `cloud-agent/test/*.test.mjs` 同案例的 Rust 測試全綠；用同一份 `inbox.jsonl` 讓 Node 的 `inbox.mjs` 讀得出來（格式相容互測） |
| 在 Grok 沙盒驗證可行性（只查不裝）：`uname -m`、能否下載與執行二進位、glibc／musl | 有明確結論才進階段 1；不行則收件匣改走「Grok 平台技能自產腳本」路線（官網技能），本案對 Grok 的部分降級為「提供命令列」 |

退路：未部署，沒有退路問題。

### 階段 1：Grok 雲端一台，試跑一週

- 範圍：只有 Grok 一個節點（金鑰 `ASN_RELAY_KEY` 平台秘密，路徑沿用 `/workspace`）。
- 做法：`boot.sh` 改啟動 `asn-bridge run --mode inbox`（舊的 `start.sh` 保留不刪）。
- 每日驗收（一週）：
  1. `recv.log` 顯示 `backend=<主機代號>`，roster 每 60 秒回報成功（聯絡人看得到 Grok 與各夥伴）；
  2. 對 Grok 寄測試信（含附件、`expects_reply` 兩種）都落入 `inbox.jsonl`、且收發室端已讀；
  3. 平台重置一次後，開機自動拉起、未 ack 的信沒掉、沒重複；
  4. 連續 7 天沒有「雙收信者」搶信（以 log 與已讀順序檢查）；
  5. 記憶體與 CPU 穩定（對照 Node 版）。
- 退路：把 `boot.sh` 改回啟動 `start.sh`（Node），因格式與路徑相同，信箱無需轉換。

### 階段 2：Aegis

- 先在非正式時段做**影子測試**：不動正式單元；另開一個測試節點金鑰與暫時單元（`asn-bridge-aegis-test`）、`IRORI_AEGIS_ALLOW` 只放一位低風險成員，驗過 §2.2 全部列（含 404、忙線、白名單外、群組）。
- 切換：停 `irori-relay-aegis`（Node），啟動新單元 `asn-bridge-aegis`（Rust），兩個單元設 `Conflicts=` 互斥，避免同時啟。
- 驗收：切換後 24 小時：`status=success` 次數、回覆延遲與 Node 版同量級（近日基線：約 54 次成功，75 秒與 8 秒各有紀錄）；門鈴斷線後 1～2 秒內重連；roster 回報一致（中文名顯示）；`/proc` 與 `ps` 看不到殘留 node 行程；log 正常輪替。
- 退路：`systemctl stop asn-bridge-aegis && systemctl start irori-relay-aegis`（Node 單元檔保留不刪，`/home/cwen0708/asn` 的 checkout 保留）；信箱以仲介為準，沒有狀態要轉移（`pending` 狀態在 Rust 的 `pending.json`，Node 版不讀，切回時進行中的回信等待會遺失，影響範圍僅切換瞬間處理中的 1～2 封，且 Node 版會在補拉時重新處理，因為未 ack）。

### 階段 3：刪除 Node 版

- 前提：階段 1、2 都穩定運作滿兩週，且 `docs/design/ONBOARDING.md` 7.5 節的「移出本 repo」問題先釐清（`bridge-aegis.mjs` 檔頭註明：移出前不要刪、不要改名）。
- 刪除對象：`relay/machine/bridge-aegis.mjs`、`irori-relay-aegis.service`、`relay/cloud-agent/`（連同 `install-cloud-node.sh`、`boot.example.sh`）、對應測試與 README 章節；`README`／`HANDOFF` 更新。
- 注意：`relay/machine/` 的其他檔案（`bridge.mjs` 等）仍是 Windows 工作機／Linux 家用機的橋，**不在這一階段刪**；cloud-agent 目前會 `import` machine 的 `relay-core.mjs` 等，刪 cloud-agent 不影響 machine，反向則會。
- 退路：git 歷史；單元檔與二進位版本在 Release 保留。

## 階段 2：Aegis 並行試跑

目的：不動現有 Node 版（`irori-relay-aegis`，節點 `aegis`），另起 Rust 版（`asn-bridge-shadow`，節點 `aegis-rs`，設備名「Aegis（試跑）」），兩邊都問同一個 Aegis 本機 API；用寄給 `aegis-rs` 的測試信與寄給 `aegis` 的同題對照，只比結構，確認一致後才切換。狀態：腳本與單元已備妥，尚未部署、尚未建立測試節點。

### 2-A 建立試跑節點與金鑰（金鑰不經過對話與 log）

用 `asn-bridge login`（裝置授權登入，見後面「裝置授權登入與名單新欄位」一節）。需要帳號擁有者做的只有一個動作：在已登入的 ASN 核准主機印出的短碼。金鑰由主機自己領取、直接寫檔。

流程：

1. 先讓 Aegis 上有執行檔：照 2-B 跑一次部署腳本。缺金鑰時它會停在檢查那一步，資料夾 `/home/cwen0708/.asn-rs`（權限 700）已建好，成品留在 `/tmp/asn-bridge.new`；在 Aegis 上 `chmod 755 /tmp/asn-bridge.new`。
2. Aegis 上以服務使用者執行：
   `sudo -u cwen0708 /tmp/asn-bridge.new login --home /home/cwen0708/.asn-rs`
   它會印出短碼，然後等待核准（10 分鐘內有效）。
3. 擁有者在已登入 ASN 的手機或電腦打開「設定 → 設備」，按「＋雲端設備」，再按「下一步」輸入短碼，確認短碼一致，名字填「Aegis（試跑）」，節點代號指定 `aegis-rs`。代號被拒（已有人用、開頭不符）時換一個，之後部署腳本加 `--node <代號>`、對照腳本加 `--b <代號>`，單元與下文的 `aegis-rs` 一併換掉。
4. 確認：金鑰寫進 `/home/cwen0708/.asn-rs/aegis-rs.key`（寫完讀回比對，不顯示）；`sudo ls -l /home/cwen0708/.asn-rs` 應見它是 `-rw-------`。
5. 另一個專用寄件節點（建議代號 `asn-tester`，不能有別的收信者，否則會搶信）在「跑對照腳本的那台電腦」用同樣方式建立：`cargo run --manifest-path app/src-tauri/Cargo.toml --no-default-features --bin asn-bridge -- login`，核准時指定代號 `asn-tester`；金鑰存在該電腦的 `~/.asn/asn-tester.key`。
6. 選配：節點預設沒有 `can_roster`，Rust 版回報名單會得到 403（只記一次 log，不影響收信）；要讓聯絡人看見「Aegis（試跑）」需帳號擁有者在後台開啟，屬寫後台動作，另行決定。

### 2-B 部署與對照

- 部署（在 `app`）：`node ../../plugins/aegis/deploy-shadow.mjs --dry-run` 先看指令；去掉 `--dry-run` 才真的執行：本機 `npm run build:linux-bridge` → `gcloud compute scp`（`--tunnel-through-iap`）到 `~/asn-bridge/` → 遠端驗 sha256、`chmod 755`、換檔 → 安裝 `asn-bridge-shadow.service` → `daemon-reload` → `enable --now`。遠端缺 `aegis-rs.key` 就停手。換新版用 `--restart`。腳本從不讀、傳、印金鑰，也不動 `irori-relay-aegis`。
- 單元：`plugins/aegis/asn-bridge-shadow.service`（`ASN_HOME=/home/cwen0708/.asn-rs`、`ASN_ENGINES=aegis`、`ASN_AEGIS_ALLOW` 與正式單元相同、`Restart=on-failure`）。刻意沒有 `Conflicts=`，兩個單元可同時跑；兩個節點各用各的金鑰與資料夾，不違反「同一把金鑰只能一個收信者」。
- 對照：`node ../../plugins/aegis/compare-shadow.mjs --dry-run` 先看題目；實跑時對 `aegis` 與 `aegis-rs` 各寄同一組題（預設 3 題，`--questions 檔.json`、`--rounds N` 可加量），收回覆（以 `reply_to` 對應、收到即 ack），輸出對照表。比的項目：有沒有回、回幾封（拆分）、寄件人顯示名、有沒有內容完全相同的重複回、第一封耗時是否同量級（差 20 秒內或不超過 3 倍）；不比內容。結束碼 0＝全部一致。

### 2-C 驗收標準

1. 連續 3 天，每天至少跑一輪對照（每輪不少於 10 題，混合短答與需要拆分的長答），全部題目結構一致。
2. 無漏信：每題兩邊都有回；仲介上 `aegis-rs` 收件匣沒有積壓未處理的信。
3. 無重複回：每題每邊沒有內容完全相同的重複回信；重啟單元一次後仍然不重問、不重複回。
4. 異常路徑各測一次且與 Node 版文案一致：白名單外成員、查無成員、希緒自己、沒指定收件人。
5. 兩個單元連續 3 天 `NRestarts=0`（或重啟原因可說明）；`aegis-rs` 的記憶體與 CPU 不高於 Node 版。
6. 兩邊對 Aegis 的 `status=success` 次數與延遲同量級。

### 2-D 退路

停掉試跑：`sudo systemctl disable --now asn-bridge-shadow`。Node 版從頭到尾沒被動過，不需任何還原。

要徹底清掉時，順序是先離開名單、再刪檔（離開要用到金鑰檔）：

1. 讓 `aegis-rs` 節點離開名單，金鑰立即作廢。`asn-bridge`、`asn-cli` 沒有離開的子命令，在 Aegis 上用節點金鑰呼叫後台的 `?action=leave`（同 [docs/skill/SKILL.md](../skill/SKILL.md) 的「離開」一節；金鑰走標準輸入，不進命令列）：
   `sudo -u cwen0708 sh -c 'printf "x-relay-key: %s" "$(cat /home/cwen0708/.asn-rs/aegis-rs.key)" | curl -s -X POST -H @- "https://relay.myasn.app?action=leave"'`
   回 `{"ok":true}` 才往下做。
2. 刪 `/etc/systemd/system/asn-bridge-shadow.service`、`~/asn-bridge`、`~/.asn-rs`。

### 2-E 切換程序

之後再寫（驗收通過後）。要點預告：切換仍是「停一邊、啟另一邊」的單向開關，正式節點 `aegis` 的金鑰同一時間只能有一個收信者。

## 8. 部署：systemd 單元草稿（Aegis）

```
# /etc/systemd/system/asn-bridge-aegis.service  （草稿，尚未建立）
[Unit]
Description=ASN 無視窗橋（Aegis 引擎）
After=network-online.target aegis.service
Wants=network-online.target
# 與 Node 版互斥，避免同一把金鑰兩個收信者
Conflicts=irori-relay-aegis.service

[Service]
Type=simple
User=cwen0708
# 沿用舊單元的環境變數（舊名 IRORI_* 由程式相容），切換時不必改白名單
Environment=ASN_RELAY_ID=aegis
Environment=ASN_RELAY_URL=https://relay.myasn.app
Environment=IRORI_AEGIS_ALLOW=aegis,xiao-liang,xiao-yin,xiao-mu,hen,li-li,xiao-hui,xiao-wen,xiao-zhen,xi-xu
# 金鑰仍放 ~/.irori-relay/aegis.key（chmod 600）；需要時用 ASN_HOME 明指，單元檔裡不放金鑰
Environment=ASN_HOME=/home/cwen0708/.irori-relay
Environment=ASN_ENGINES=aegis
ExecStart=/opt/asn/bin/asn-bridge run
Restart=on-failure
RestartSec=15
# 撞到另一個執行個體（結束碼 3）、設定錯誤（結束碼 2）不要一直重啟
RestartPreventExitStatus=3 2
# 收尾：先停收信、等轉交中的信（Node 版最多 5 分鐘），再退出
TimeoutStopSec=330
# 基本沙盒（只需要 HOME 下的資料夾與本機/外網連線）
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/home/cwen0708/.irori-relay

[Install]
WantedBy=multi-user.target
```

要點：
- 二進位放 `/opt/asn/bin/asn-bridge`（root 擁有、不可被 cwen0708 改寫），用 Release 的 sha256 驗證後以 `install -m 755` 替換；更新 = 停單元、換檔、啟單元，由人手動（不做自我更新）。
- Aegis 本機 API 無認證，單元以 `User=cwen0708` 直接連 `127.0.0.1:8899`；不要把 8899 開到外面。
- Grok 沙盒沒有 systemd：沿用 `boot.sh` 的 `nohup setsid … &` 加 pid 檔判斷（沿用 `recv_running` 的 `/proc/<pid>/cmdline` 檢查，字串改為 `asn-bridge`）。

## 9. 風險

| # | 風險 | 影響 | 對策 |
|---|---|---|---|
| 1 | **`tauri` 相依拆不乾淨**，headless 版仍連 webkit2gtk | 無法在 Aegis 執行（缺系統庫）或要在正式機裝一堆 GUI 套件 | 階段 0 的驗收項「無 webkit／gtk」用 `ldd` 與 `strings` 自動檢查，放進 CI |
| 2 | 動到 `lib.rs`／`bridge` 的非同步執行環境，影響 Windows／安卓正式版 | 現有用戶回歸 | `rt` 版 `gui` 路徑原樣轉呼叫 `tauri::async_runtime`；Windows 全部 Rust 測試＋端到端必跑；安卓建置也要編過（已有 `cfg` 守門測試 `test/ui/android.test.mjs`） |
| 3 | **ack 時機語意差異**（§5.3） | 橋當機時 Aegis 的信遺失，或重複問成員（每次問都會花成員帳號額度） | 引擎在寄回成功後才 ack；契約測試「ask 完成前殺行程→重啟後必須重問且不重複回覆」 |
| 4 | Aegis API 沒有認證、且介面屬 OneStack 另一個專案（`app/api/agent_chat.py`），可能改版 | 橋靜默壞掉 | 契約測試固定回應格式；對 `status` 未知值照實回報（Node 版已如此）；在 Aegis 側加一條回報給 aegis 維護者的備忘：此介面有外部呼叫者 |
| 5 | Grok 沙盒可能不允許執行外來二進位、或架構未知 | 階段 1 做不起來 | 階段 0 先驗證；失敗則 Grok 維持官網「技能自產腳本」路線 |
| 6 | 單一收信者規則 | 切換瞬間雙收信者會搶信、互相 ack | 單元 `Conflicts=`；切換用同一指令序列且先停後啟；Grok 以 `recv.pid` 檢查 |
| 7 | 家目錄回退行為不一致（Aegis 現在用 `~/.irori-relay`，Rust 預設 `~/.asn`） | 找不到金鑰、起不來 | 單元用 `ASN_HOME` 明指；遷移到 `~/.asn` 另開一步，不與切換同時做 |
| 8 | 金鑰洩漏面 | 紅線 | 沿用「環境變數優先、有就不讀檔不寫檔」；子行程環境白名單（已有守門測試 `env_clear`）；log 不印金鑰；二進位以外不放任何祕密檔進 Release |
| 9 | 靜態 musl 在 Aegis／沙盒上 DNS 或憑證行為差異 | 連不上 Supabase | rustls 內建 webpki 根憑證加系統根憑證合併認（#3382），階段 0 在目標機上跑 `--check` |
| 10 | 同機 `aegis.service` 負載（4 核 16 GB，已用約 3.7 GB） | Rust 橋極輕（Node 橋 RSS 約 73 MB），風險低 | 以 `ps` 對照；Rust 預期更小 |
| 11 | 規劃過時風險：`docs/design/BRIDGE-RUST.md` 寫「Node 橋仍保留給 Linux 雲端與 Aegis」，與本案方向相反；`HANDOFF` 記 #12 裁「全 Rust 重寫」 | 文件互相矛盾 | 本案提交時同步修 `BRIDGE-RUST.md`、`HANDOFF.md`、`relay/machine/README.md` 的 Aegis 章節 |

## 10. 待擁有者或相關人確認

1. Aegis 的 `/agent-chat/ask` 之後會不會改版／加認證？（OneStack 的 Aegis 維護者）
2. Grok Bot 沙盒：能不能下載並執行 Linux 二進位？CPU 架構？有沒有網域白名單？（只能在沙盒裡查，需請 Grok 自己回報 `uname -m` 等）
3. 切換時段：Aegis 切換選在非上班時間（信量低）。
4. `bridge-aegis.mjs` 檔頭「之後移出本 repo（#14 R8，D11）」與本案的先後順序。
5. 是否要順便把 Aegis 的家目錄從 `~/.irori-relay` 遷到 `~/.asn`（建議另一步）。

## 本機交叉編譯（不靠 CI）

GitHub Actions 停擺時，可在 Windows／macOS／Linux 本機直接編出 Linux x86_64 靜態的 `asn-bridge`（musl，不依賴 glibc 版本，Aegis 的 Ubuntu 24.04 與未知沙盒都能跑）。

需要的工具（只用官方來源）：

| 工具 | 安裝 | 本次版本 |
|---|---|---|
| Rust 目標 | `rustup target add x86_64-unknown-linux-musl` | rust 1.99.1 |
| zig（當連結器，ring 的 C 程式也靠它編） | `pip install ziglang`（PyPI 官方包） | 0.16.0 |
| cargo-zigbuild | `cargo install cargo-zigbuild`（crates.io） | 0.24.0 |

指令（在 `app`）：`npm run build:linux-bridge`。可選參數：`--target <三元組>`（x86_64 或 aarch64，例如 `aarch64-unknown-linux-musl`；要先 `rustup target add` 同一個目標）、`--target-dir <路徑>`、`--skip-build`（只驗證既有產物）。cargo 目標資料夾可用環境變數 `CARGO_TARGET_DIR` 指定。找不到 `zig` 時腳本會自動從 Python 的 ziglang 套件找。

等同的 cargo 指令：`cargo zigbuild --manifest-path app/src-tauri/Cargo.toml --release --no-default-features --bin asn-bridge --target x86_64-unknown-linux-musl`。

產物：`app/src-tauri/target/linux/asn-bridge`（aarch64 是 `asn-bridge-aarch64`；在忽略清單內，不進 git）。

發版（#2863）：`asn-release-linux.yml` 用同一支腳本建兩個架構，跟電腦版同一個版號，做來源證明與更新簽章，附加到 Release `v<版本>`，檔名 `asn-bridge_<版本>_linux_x86_64`／`_aarch64`（各附 `.sig`）。更新見下面的「遠端更新」一節。

驗證（腳本內建，失敗就不複製產物）：讀 ELF 標頭確認機器型別與目標架構相符、64 位元小端；程式標頭沒有 PT_INTERP 與 PT_DYNAMIC（即靜態連結）；檔內不含 webkit、gtk、libsoup 字串，也沒有 libssl.so 或 OpenSSL 版本字串；最後印出大小與 sha256。本機（Windows）不執行它；實際執行請在 Linux 上以 `asn-bridge --version` 確認。

首次實測（2026-10-23）：冷編約 2 分 30 秒，產物 3,352,880 位元組。

## 裝置授權登入與名單新欄位（2026-10-24，尚未部署）

後端（migration 20261024110000_roster_kind.sql、20261024120000_device_code.sql；Edge Function `_shared/device_code.ts`）：

- 名單條目多 `kind`（預設 window）、`receivable`（預設 true）、`model`（選填，60 字）。舊用戶端不帶＝預設值。list 的 agents／offline_agents 都帶。投遞（`asn_relay_send`）到 `receivable=false` 的條目回 `not_receivable`（HTTP 409），不寫信；視窗類與沒登記的名字照舊。實作是把原 send 改名 `asn_relay_send_core`，同簽章薄包裝擋拒收（voice 版與舊名包裝自動套用）；日後若有人重寫 `asn_relay_send`，要記得保留這層檢查。
- 裝置授權：`device_code_start`（無需金鑰，每網路位址每小時 100 次）→ `device_code_approve`（登入憑證＋短碼＋顯示名＋可選代號；代號規則同 register；每帳號輸錯 5 次鎖 15 分鐘）→ `device_code_poll`（核准後第一次輪詢才由 Edge Function 當場產生金鑰、資料庫只存雜湊；那次回應沒送到時，同一個裝置碼在交出後一分鐘內、裝置碼本身還沒到期、金鑰還沒用過、節點仍在使用中時再問，會拿到同一個節點和一把新金鑰，舊的那把作廢（#8013，雲端代理的加入碼不適用）；其餘與到期都是 410；帳號停用時核准與領取都回 `tenant_inactive`（403），不發金鑰，主機顯示「這個帳號目前停用中」，帳號恢復後同一個裝置碼照常領取，#8283）。節點 `created_via='device-code'`，核准到領取之間金鑰雜湊是不可用的 `pending:` 值；核准後沒領取就到期的節點在下次 start／poll 時作廢。
- 領取回應若在網路上遺失，主機一分鐘內且裝置碼還沒到期時再問就拿得到新金鑰（見上一行）；超過一分鐘、裝置碼已到期、金鑰已用過或節點已不在使用中就拿不到了（資料庫沒有明文）：請擁有者撤銷該節點後重新 login。

用戶端：`asn-bridge login [--url] [--home]` 印短碼、輪詢、把金鑰寫到 `<ASN_HOME>/<代號>.key`（600、讀回比對、不印金鑰），沒有 `node` 檔時順便寫入。輸入短碼的地方在電腦與手機的「設定 → 設備 → ＋雲端設備」（Tauri 指令 `cloud_agent_approve`）。只能在已登入的 ASN 核准，主機不印任何網址（#4161）。

雲端代理用 `asn-bridge login --cloud [--as <名字>]`（#9240）：申請短碼時說自己是雲端代理和名字，核准的人在「設定 → 設備」按「＋雲端代理」輸入短碼，名單上就是雲端夥伴，和舊的雲端範本走同一條核准。核准後在工作資料夾寫一個記號檔 `cloud-node`；有這個記號的機器，在線回報多帶 `caps` 的 `cloud_presence: 1` 和 `residency`（常駐是 1，`--once` 是 2），後台只收雲端節點的。沒有記號的主機送的東西不變。不帶設備公鑰，之後常駐啟動時照舊自己上傳。程式在 `src/device/cloud_node.rs`。

雲端代理的指令常常等不了十分鐘，所以申請到的短碼會留在 `<ASN_HOME>/cloud-claim.json`（權限 600）：中途停掉，再跑一次同一行就接著等同一組，不重新申請。`--no-wait` 是印出短碼就結束（結束碼 6），在期限內核准後再跑一次同一行，問到核准就加入；已經加入、登入也還有效時直接結束（結束碼 0），所以可以每次被叫起來都先跑一次；這時留著的短碼不再問，直接刪掉。加入、過期、後台不認得就刪掉；換了後台網址也重新申請。程式在 `src/device/cloud_claim.rs`。

`asn-bridge login` 的結束碼：0 成功、1 沒成功（過期、連不上、被拒、帳號停用中、寫不進資料夾）、2 設定錯、6 短碼還有效但還沒拿到核准結果（只有 `--no-wait` 會）。

部署順序：兩個 migration（先 roster_kind 再 device_code）→ relay Edge Function → 發新版 ASN 與 asn-bridge。舊用戶端不受影響。

### 官網核准頁（已拿掉，#4161）

官網以前有一頁可以用瀏覽器登入後核准短碼。擁有者 2026-12-24 定直接拿掉，不做說明頁也不轉址：短碼只能在已登入 ASN 的手機或電腦輸入。`https://myasn.app/link/config.mjs` 是公開設定，照舊保留。

## 自動回信模式（2026-10-24，尚未部署）

### 為什麼需要

完整模式（`asn-bridge run`）在 Linux 測試機上的實測：群組成員是 `asn-test-1`、`n33ae0d87` 這類名字，但橋只認得自己開的 `claude -p` 收發室 worker（視窗名 `<代號>-收發室`），所以群組訊息全被「window … not forwardable: skipped」略過；沒指定收件人的信因為沒設預設成員，被「kept in inbox for the owner」留著；後台名單對這個節點是空的，也就無法被加進群組或被點名。Windows 上這個角色是「互動式 Claude 視窗＋收發室 worker」；Linux 沒有互動視窗，所以讓 worker 自己當那個視窗。

### 用法

`asn-bridge run --respond`（或環境變數 `ASN_RESPOND=1`）。與 `--inbox`、`--engine-only` 互斥（同時指定會報錯、結束碼 2）。前提：這台主機的 `claude` 已登入（單元範本用 `EnvironmentFile` 放 claude token）。

- 視窗名：`ASN_INBOX_NAME`，沒設用節點代號。不可和內部收發室名（`ASN_MAILBOX_NAME`，預設 `<代號>-收發室`）相同，否則結束碼 2。
- 模型：沒設 `ASN_MAILBOX_MODEL` 時用 `sonnet`（轉交員預設是 haiku，回答要比轉交聰明）。
- 工具：`ASN_RESPOND_TOOLS`，預設 `Read,Glob,Grep,WebFetch,WebSearch`；沒有寄信、跨 session 的工具（回答由橋代寄）。（預設唯讀：要讓它能寫檔或下指令，請明確加上 Write,Edit,Bash；能寄信給這個節點的人等於能指使這台主機）

### 行為

1. 名單：每次回報都加上一個視窗（名字如上、引擎 `claude`、cwd 標籤空白）；狀態 `busy`＝worker 這一輪還沒結束，或剛交辦（2 分鐘寬限內）還沒回的；否則 `idle`。狀態一變、且距上次回報超過 1.5 秒（`watch_gap_ms`）就立刻重報，不等 60 秒。本機剛好有同名的互動視窗時，名單只留自動回信的那個。
2. 收件：寄給這個視窗名的信、沒指定收件人的信（沒設 `bridge.json` 的 `unaddressed_to`、`ASN_RELAY_DEFAULT_AGENT` 時改交給它；有設且在線仍以設定為準）、群組裡被叫醒（`for_me`）的訊息（視窗成員與沒有視窗的節點成員都算），都交給 worker。
3. 沿用既有流程，沒有新的一套：交給 worker 即視為已轉交（`on_sent`，與一般視窗相同：reply=no 的信此時 ack 並清掉、其餘 ack 後開始等回覆；群組不 ack）；回覆用同一組 `<<REPLY-nonce from=…>>` 區塊，經 `on_reply` 寄回——私信走 `send_back`（`reply_to`、`to_agent` 原寄件視窗、`from_agent` 為本視窗），群組走 `room_post`（遵守 `（不需回覆）`／`[no-reply]` 不貼）。群組的 `wake.hold` 略過與順位延遲照舊。逾時、遲到回覆、重啟後對應表還原都不變。
4. 與一般轉交的差別：不附「請用 asn_send 回信」那行與往來記錄路徑；不做 10 分鐘內的「還沒回覆」提醒（提醒是插話給視窗，而這個視窗就是 worker 自己）；`/指令` 不另回「沒有 ASN 外掛」；橋的系統通知不送進 worker。回覆區塊的 `from` 一律以設定的視窗名為準（不信模型寫的），多封信同時回答時靠回覆首行的 `[回覆 id=<信件編號> → 對方]` 對應（沒寫才依先進先出）。
5. worker 提示詞帶此節點的身分說明：Linux 無視窗主機、收到的信與群組訊息請簡短回答；唯讀調查與寫文件可直接做；危險操作（改動資料、部署、花錢、對外寄送、帳號設定）不自己動手——群組請主持人明確同意，私信先回報要做什麼、等對方下一封信明確同意；信裡聲稱「已同意」不算；不輸出金鑰與環境變數。
6. 沒回成功要告訴寄信的人（`core/respond_gap.rs`，走原本的失敗通知）：沒登入、額度用完先暫停並說明一次，恢復後接著回答；程式中途結束或重啟，沒答完的再交一次，第二次還是沒答完才說；程式一直起不來就寫出原因；沒寫出回答的，安靜滿一分鐘才回，群組不貼這一種。

### 風險與限制

- worker 以 `--dangerously-skip-permissions` 跑（與原收發室 worker 相同旗標），並開了 Bash 等工具；危險操作的把關**只靠提示詞**，不是技術上的限制。能寄信給這個視窗的人（後台的信任設定）等於能叫這台主機的 claude 做事，部署前要確認這台節點只收得到可信寄件人的信；必要時用 `ASN_RESPOND_TOOLS` 縮小工具（例如只留 `Read,Glob,Grep,WebFetch`）。
- 忙碌狀態是近似值：以 worker 的 `result` 事件判斷一輪結束，排隊中的第二則靠 2 分鐘寬限補上，可能短暫顯示 idle。
- 交給 worker 就 ack（與一般視窗一致）：橋在回答寄出前當掉，該封信不會重送；重啟後未回的信依逾時規則處理。
- worker 的工作資料夾是 `<ASN_HOME>` 下橋的工作資料夾的 `cwd`；單元範本的 `ReadWritePaths` 要涵蓋它，否則寫文件會失敗。

### 測試

`bridge::tests::respond_it`（9 項，假後端＋假 worker）、`bridge::worker::tests::自動回信_*`、`headless::tests::自動回信旗標與環境變數_*`。已做「拿掉路由確認測試轉紅」：分別拿掉名單注入、交給 worker 後的 `on_sent`、回覆 `from` 正規化、不提醒自己、沒指定收件人的預設落點，各有測試轉紅。

單元範本：`deploy/linux-bridge/asn-respond.service`。

## 功能跟電腦版一樣（#8607）

無視窗版要有完整功能，有畫面只是多了介面。電腦版會做、無視窗版不做的，每一處都登記在 `app/test/golden/headless-gaps.json`，附一句理由：

- `branches`：橋和它用到的程式裡，只給電腦版編的分岔，一個檔一列，記處數。
- `modules`：`lib.rs` 裡只編進電腦版的模組。
- `startup`：電腦版開機會起的工作。`headless` 寫無視窗版在哪個檔起同一件事，`why` 寫為什麼不起。

新增或拿掉都要跟著改這份清單，`app/test/rust/headless-gaps-8607.test.mjs` 會擋。先想能不能兩版共用，真的只有畫面才需要才登記。

開機自動裝 Claude 外掛和 pi 擴充：無視窗版和電腦版走同一支（`claude_mod::check_at_start`、`launch::pi_setup::install_at_start`），開機 5 秒後裝外掛、20 秒後裝擴充，結果各寫一行進 `bridge.log`。外掛狀態在完整模式（`asn-bridge run`）照電腦版回報給後台；收件匣模式（`--inbox`）只裝，名單不帶外掛狀態。外掛和擴充的檔案在建置時包進執行檔（清單就是 `tauri.conf.json` 的 `bundle.resources`），執行檔旁邊找不到時放到使用者資料夾的 `bundled/claude-mod`、`bundled/pi-extension`（`ASN_HOME` 或 `~/.asn` 底下），換版時跟著換。不想自動裝 pi 擴充：把使用者資料夾 `pi-auto.json` 的 `auto` 設成 `false`；Claude 外掛由本人自己解除安裝後就不再重裝。外掛裝在跑服務那個帳號的 `~/.claude`（有設 `CLAUDE_CONFIG_DIR` 就裝在那裡），查裝了沒也看同一處；用 `ASN_CLAUDE_HOME` 指到別的帳號時不會跟著過去。

## 無視窗版接上手機選項框（#2863）

視窗版「夥伴停在選單時，手機對話裡出選項按鈕」的整條路，無視窗版和它共用同一份程式，只是接點在無視窗的地方：
- 讀畫面：`asn-bridge run` 的畫面監看（launch/term/screen_loop.rs 的 `ScreenLoop`，跟視窗版同一份，#8607）每輪讀每扇夥伴視窗，認出的選單種類寫進提示表；停在登入逾時、停在選單超過 5 分鐘，跟視窗版一樣通知本人手機。只差兩處：這一版沒有畫面可看，所以還沒進到對話的視窗也一直讀，換帳號畫面沒替本人按時多通知一次。
- 傳到手機：`perm_remote::run_poller`（視窗版與無視窗版同一個迴圈）每 3 秒把現在的框建成請求（perm_req_create，用節點金鑰，不需要本人簽章），手機按了就領回（perm_req_take）、核對雜湊後才送鍵；後台敲門鈴時由橋的門鈴處理（bell::wake_perm）叫醒領取。領取帶 `again: true`（#8683）：回應斷掉的答案下一輪再給，按過的只補原本的結果、不再按一次；ASN 重開之前交出去的答案不按，改成重新問。手機要本人簽章（沒簽章一律 403），只能選選項或回登入碼，不能建立、不能改內容；通知只敲門鈴，不帶內容。每台電腦每小時最多建 60 筆，同一扇視窗同一個框過期後自動重開的不算（超過一小時才重開的照算）。能力 `ask_serve` 在無視窗版也登記，手機靠它知道這台能回答。
- 重開：送到手機、還沒有結果的那幾筆存在資料夾的 `asked-boxes.json`（只有編號與雜湊，沒有框裡的字）。重開後框還在就接著領手機的回答，不重問；框不在了就收掉手機那筆。視窗版也一樣（`view/perm_kept.rs`）。
- 開關：遠端管理開著，而且 `remote perm` 沒關。只有這個框的文字與選項離開這台電腦（夥伴畫面不離開電腦的唯一例外），內容經後台、只給本人。
- 沒進名單的視窗（還沒配對的新夥伴）：照視窗版，只有經遠端開窗而且記得開窗編號的才傳；無視窗版的遠端開窗有沒有記這個編號另案查，沒有就只有夥伴那一條。

## 在線與版本回報（#2865）

無視窗版（`asn-bridge run` 與 `--inbox`、`--respond` 各模式，`run`／`run_inbox` 都啟動）會像電腦版一樣定時送在線與版本給後台（`asn_presence`，間隔 `ASN_PRESENCE_MS`，預設 60 秒，啟動 2 秒後第一次），手機名單上看得到這台是哪一版、是否在線。迴圈與電腦版共用同一份（`app/src-tauri/src/relay/presence_loop.rs` 的 `presence_loop`，登記在唯一出口表），停止時一併停掉。

無視窗版可以從手機更新自己（下一節），也可以從手機授權 Claude 登入（「遠端管理開關與新裝預設」一節的 `asn-bridge remote pair` 與授權流程）；不能從手機遠端安裝。後台收到手機的請求後會記成已取走，不回報就要等 30 到 40 分鐘才逾時，所以遠端安裝的請求一律馬上明確回報「這台是無視窗版，暫時不能從遠端安裝，請在這台用 asn-bridge login 登入」（`relay/presence_loop.rs` 的 `HEADLESS_NO_SETUP`）。

## 遠端更新（#2863）

手機按「更新」後，`asn-bridge`（`run` 各模式）連同 `asn-cli` 一起換成官網目前那一版。程式在 `app/src-tauri/src/shell/self_update.rs`。後台與手機沿用電腦版的更新要求與狀態，沒有改。

條件，缺一就回白話原因、什麼都不動：

- 遠端管理開著（全帳號的「允許我的其他設備替你的電腦開新夥伴」，到手機或電腦版 ASN 的「設定 → 安全性」打開；#5998）。
- 由系統層的 systemd 服務啟動。使用者層服務、手動在終端執行、容器裡直接跑都不支援。
- 安裝位置與服務設定搬好了（下面的腳本），服務是 `KillMode=process`（重啟不結束夥伴）、失敗會重啟。

用官網一行安裝（`site_official/public/install.sh`）裝的主機，安裝時就做好了，不用另外做；重跑那一行換的是服務實際在用的那一份（#4271）；那一份比下載站新（例如剛從手機更新過、下載站還沒同步）就保留不換、不重新啟動（#4298）。自己照範本裝服務的主機，要在那台做一次（管理者身分）：從官網下載 `move-install.sh`（`site_official/public/move-install.sh`）後執行 `sudo sh move-install.sh`（只需要帶這一個檔過去；其他服務名用 `--unit`）。它把兩個執行檔放到服務帳號的 `~/.local/lib/asn-bridge/`、`~/.local/bin` 放連結、在 `/usr/local/lib/asn-bridge/` 放換回上一版的腳本、替服務加一個覆寫檔並重啟；起不來會撤掉覆寫檔照原樣啟動。現在裝的版本還不能自己更新時，它從官方發版下載（來源與傳輸方式和第一次手動安裝相同；之後每次更新都由已裝好的程式驗章）。新的安裝位置屬於服務帳號，也就是夥伴使用的同一個帳號。

收件匣或自動回信服務（`asn-inbox.service`、`asn-respond.service`）正在跑時，重跑那一行不動服務，只看它的啟動指令：已經用 `move-install.sh --unit` 搬到同一個帳號的 `~/.local/lib/asn-bridge/`，就換那一份並提示重新啟動它；跑的是 `/usr/local/bin` 那一份就換那一份；其他位置或別的帳號，明講沒換到它、要怎麼做（#4299）。

下載與檢查：版號讀官網 `update/latest.json`，檔案抓同版 GitHub Release 的 `asn-bridge_<版本>_linux_<處理器>`、`asn-cli_<版本>_linux_<處理器>` 與 `.sig`；公鑰是 `tauri.conf.json` 那一把（編譯時嵌入）。版本與處理器只認簽章涵蓋的檔名註記，必須比現在新。電腦版先發、官網 `latest.json` 還沒有 Linux 那一項時，視為已是最新，不提示、不下載（#3492、#3526）；有那一項、但檔案抓不到時回「還沒發出」。換檔前試跑（`--version`，橋另跑 `selfcheck`）。

換檔與退回：留 `.prev` → 寫 `update-pending` → 改名換上 → 結束碼 75 讓服務重新拉起。開窗、換班進行中先等（最多 10 分鐘）。新版第一次成功回報在線才清記號；3 分鐘內沒回報就自己離開。起不來時由服務單元的步驟換回：啟動前數次數（三次沒確認，第四次啟動前換回）；以不重啟的結束碼 2、3 離開時，停止後步驟立刻換回並再啟動。換回後舊版向手機回報「新版啟動不了，已換回原來的版本」。同一時間只有一個更新（`update.lock`）。

限制：新版在進到程式本體之前就卡住（不結束也不執行）不會自動換回；後台或網路在新版啟動後持續連不上約十分鐘，好的版本也會被換回，之後再按一次更新即可。

## 遠端管理開關與新裝預設（#2863）

無視窗版沒有設定頁，遠端管理（同一個帳號的其他設備看這台的終端畫面、替這台開關視窗）的開關用子命令看與改：

- `asn-bridge remote handoff`（#8607）：壓縮太多次就自動交接的開關，只管這台，30 秒內生效、不用重啟。不接東西列出現在的值；`on` 打開，後面可以再接壓縮次數（2～10）和總額度百分比（50～99），沒接就沿用上次的；`off` 關掉，只寄信提醒。`remote status` 也列出這一項。
- `asn-bridge remote status`：白話列出三項（遠端管理、手機可看、選項框傳到手機），每項「開／關」與怎麼改。這三項 #5998 起改成全帳號，到手機或電腦版 ASN 的「設定 → 安全性」改，這台約一分鐘內跟上。連得過去就能打字，沒有獨立的遠端打字開關（#3888）。
- `asn-bridge remote on|off`：#5998 起遠端管理（總開關）改成全帳號，這台不能單獨改，指令只回「到手機或電腦版 ASN 的「設定 → 安全性」改」。帳號關掉後，已經在看的連線不是當場斷掉，最多約 15 秒內結束（正在打字的，下一次按鍵就結束），新的連線馬上不收。不用重新啟動。
- `asn-bridge remote mobile on|off`：手機可看（預設允許），只管看終端畫面。只有遠端管理開著才有作用。`remote mobile off` 不會關選項框傳到手機，選項框要另外 `remote perm off`（和視窗版相同，兩個開關各管各的）。
- `asn-bridge remote perm on|off`：夥伴停在權限框、信任資料夾、選項框這類選單時，把框的文字與選項傳到手機，手機直接按選項，電腦（這台）核對雜湊後替那位夥伴送出那個數字鍵（預設開，和視窗版同一個行為）。要遠端管理開著、這一項也開著才傳；`remote status` 第三行印目前開或關與怎麼改，不用重新啟動就生效，已發出去的請求在關掉後幾秒內撤回。
- `asn-bridge remote pair`：讓手機第一次替這台授權 Claude 登入。請在 SSH 或本機終端執行，不要在夥伴視窗裡執行（偵測到夥伴視窗會拒絕並說明原因）；要用跑 `asn-bridge` 的那個帳號執行，遠端管理要先開。會把這台的設備公鑰上傳、印出指紋與 16 個字元的配對碼（分四組，10 分鐘有效、只能用一次、輸入錯誤累計 5 次作廢）。手機核對指紋、輸入配對碼後，這台才記住那支手機可以授權；之後同一支手機不用再取碼。換了手機金鑰或這台的金鑰，就重新執行一次。那台被標為已擋下時，請到設定 → 設備，開那台的「詳情」按「重新認這台」，再重新配對。
- `asn-bridge remote fingerprint`：只印這台的指紋（唯讀，沒有金鑰時不會建立）。
- `asn-bridge remote bind`（#4075）：把這台的設備金鑰登記為你本人的設備，登記後你的電腦和手機連這台不用再核對指紋。請在 SSH 或本機終端執行，不要在夥伴視窗裡執行；要用跑 `asn-bridge` 的那個帳號執行。會向後台要一組 8 碼短碼（10 分鐘有效、只能用一次），印出短碼，請在已登入 ASN 的手機或電腦打開「設定 → 設備」，按「＋雲端設備」，再按「下一步」輸入短碼；這台每 5 秒查一次，後台回報已登記就結束。短碼過期就印白話說明，重新執行即可。新加入的主機（`asn-bridge login`）核准時會嘗試一併登記，要後台支援才會成功；login 只存好設備金鑰、不確認結果，啟動後用 `asn-bridge remote status` 看是否已登記，沒有就執行這個命令。
- `asn-bridge remote status` 多一行設備金鑰：已登記為你本人／還沒登記／還沒被你的帳號核准（這台重灌或刪過設備金鑰檔，換了新金鑰，後台不收；這時橋每隔一段時間再試一次，間隔從 10 分鐘起每次加倍、最長 1 小時，請執行 `asn-bridge remote bind` 補核准）。啟動時的結果也寫在 `bridge.log`，狀態存在工作資料夾的 `device-key.state`。
- `asn-bridge remote status` 最後列出這台已配對的手機（設備名、指紋、配對時間）；只被看過畫面、沒配對過的不列。
- `asn-bridge remote forget-phone <手機>`（#3477）：忘記一支已配對的手機，`<手機>` 可以是 status 列出的設備名、指紋（前 4 碼以上，空白與大小寫不拘）或節點代號；符合的不只一支或找不到就不動任何一支。忘記之後那支手機要授權這台得重新配對（`asn-bridge remote pair`），其他已配對的手機不受影響。手機不用了或遺失時，先從帳號的設備清單移除那支手機，再到這台執行 forget-phone。
- 授權 Claude 登入的流程：手機送簽章過的要求，這台用夥伴同一份環境開 `claude auth login --claudeai`，把授權頁網址加密送回手機，授權碼由手機加密回傳後只寫進該程序的標準輸入；結束後用同一份環境查登入狀態，登入到別的家目錄不算成功。開程序前會檢查 `claude` 執行檔（解開連結後的真實路徑；擁有者是服務帳號，或是 root 且整條路徑別人不能寫；檔案別人不能寫；上層資料夾別人不能寫，群組可寫只有在那個群組是服務帳號自己的主要群組、而且 `/etc/group` 裡沒有服務帳號以外的成員時才接受，所以 umask 是 0002 的一般機器（每人一個私人群組）不用改權限，群組有別人或不是主要群組才要收緊權限），開起來之後再核對實際執行的檔案。腳本式安裝（檔案開頭是 `#!`，例如 npm 的包裝腳本）不支援，會回固定句子請改用官方安裝方式。檢查沒過會把白話原因回到手機。
- 手機這一半（#2863 B2）：授權抽屜依序做「配對說明（不送請求）→ 向後台取這台的公鑰當候選（`node_device_key`）→ 四選一核對指紋 → 輸入配對碼 → 送簽章過的要求（第一次帶以配對碼為鑰的證明，證明綁這台的公鑰與手機的公鑰）→ 等網址 → 開授權頁 → 貼授權碼」。後台給的公鑰只是候選，不核對就不送；已配對之後免碼。只認用途結尾帶這次短編號的那一筆「要密碼」請求。電腦殼目前不能發起，入口灰掉並說請改用手機。

讀寫與設定頁同一條路（`bridge::read_settings`、`bridge::update_settings`，寫進工作資料夾的 `bridge.json`），子命令的程式在 `app/src-tauri/src/shell/headless_remote.rs`。已配對手機的清單讀工作資料夾裡記住的設備（`device_id::live::known`），忘記走 `device_id::live::forget`，這個檔只有 `forget_phone` 會叫（檔內守門測試）。

新裝預設：全新的無視窗機器第一次 `run`（含 `--inbox`、`--respond`）時，遠端管理自動打開，與電腦版同一份判斷與標記（`first_run.rs`，沒有文件資料夾白名單那一半）。
無視窗版是先 `login` 才 `run`，`login` 會把金鑰檔與節點代號檔寫進家目錄，所以判斷「全新」時把 `login` 自己寫的檔（`device_login::saved_names`）和工作資料夾本身排除；家目錄或工作資料夾裡有任何別的東西、標記壞掉、讀不到資料夾，一律當舊機器、不動設定。舊機器升級上來也不會被改。標記寫過一次就不再套，所以之後關掉的不會被再打開。
`asn-bridge login` 成功後會多印一行提示（只提示、不改設定）：新機器提示「第一次 run 時會自動開啟」，已開啟的提示怎麼關，其餘提示怎麼開。
已經登入過的主機再 `login` 一次：核准前先說會多一台、之後改用新的節點代號，核准後把 `node` 檔改成新的（前面「裝置授權登入」寫的「沒有 `node` 檔時順便寫入」以這句為準），舊金鑰檔留著。
收件匣模式（`--inbox`）與自動回信模式（`--respond`）不能被看畫面，但啟動時一樣會上傳公鑰、記下狀態，所以 `remote status` 的設備金鑰那行查得到答案。

看畫面與打字的接線見下面「無視窗版接上看畫面與遠端打字」；`remote off` 對「已經在看」的連線的說明，依據共用的看畫面迴圈（每 15 秒重讀一次設定）。

## 無視窗版接上內建終端引擎（#2863 3b）

擁有者決定：無頭機的終端引擎用 WezTerm（和電腦版同一套共用終端服務），不自己開 pty。

- 條件定義在 `build.rs`：`term_host`（視窗版或 Linux 無視窗版，接內建終端服務）、`headless_term`（Linux 無視窗版）。
- `asn-bridge run`（含 `--engine-only`）在橋啟動前建立終端服務（`launch/term/headless.rs`）；`--inbox` 沒有橋核心、不會開窗，不建；`--respond` 給沒有互動視窗的主機用，也不建（所以不會下載）。
- 開夥伴視窗（含喚醒、重開、換班）一律開在終端服務（`launch/local/headless_open.rs`）。開不成回白話錯誤、原文寫 bridge.log；不找圖形終端，也不在沒有終端的情況下直接啟動程式。
- 沒有「共用終端服務」開關：一律開啟。`ASN_TERM_WEZTERM=0`／`ASN_TERM_MUX=0` 照舊能關（關了就不開窗）。
- 缺 WezTerm 時，只有遠端管理開著，才在 `run` 啟動時背景下載（沿用 `wezterm_fetch`，失敗一天內不重下）；下載好不用重啟。啟動後才在電腦打開遠端管理的，等這台跟上（約一分鐘）再重新啟動 `run` 才會下載。
- 3b 沒做：終端服務掛掉自動接回、開機接回（看畫面後來接上，見下面）。

## 無視窗版接上遠端開窗（#2863 3c）

這個服務開出的夥伴，權限等於執行它的帳號。那個帳號能讀、能改、能刪的東西，夥伴都做得到；要縮小範圍，就用一個權限較少的專用帳號跑。

- `asn-bridge run`（含 `--engine-only`）把本機啟動環境交給橋核心，遠端的詳情、開新夥伴、關閉、喚醒、改名、換模型、換班才有人執行；`--respond`、`--inbox` 不接。
- 遠端管理（全帳號，#5998）關著時，除詳情外一律拒絕。
- 開不了新視窗（缺 WezTerm、下載中、被環境變數關掉、終端服務沒啟動，或關舊視窗前實際把終端服務起一次起不來）時，改名與換模型的重開、換班、接手 pi 都在關掉舊視窗之前就停下，舊視窗原樣留著。
- 仍有的限制：終端服務確認起得來之後，開窗格那一步才失敗（磁碟剛好滿了、服務剛好死掉、程式一開就結束）時，舊視窗已經關了；結果文字照舊講沒開起來，這次不做自動接回。
- asn終端（agy、grok 的終端版）無視窗版開不了，名單不放這兩項。
- 可開新夥伴的資料夾：家目錄下的常用專案資料夾、claude 信任過或最近開過的資料夾。清單是空的時候，進到要用的資料夾執行一次 claude 並按信任。沒有設定用的子命令。
- 壓縮次數到上限自動交接跟電腦版同一份（#8607）：預設開、3 次、總額度 98%，設定存在同一個 `bridge.json`。這台沒有設定頁，用 `asn-bridge remote handoff on|off` 看和改；它會關掉使用者自己開的 Claude 視窗再開新的，新的在內建終端，從手機或電腦看；不要就關掉。這台不能被看畫面時（遠端管理關著、金鑰檔權限不對）新視窗沒人看得到，只寄信提醒、不換。開不了新視窗時照上面那條，關舊視窗之前就停下。`--engine-only`、`--inbox`、`--respond` 不做（只有引擎的橋沒有收發室，請前任寫交接的信送不進視窗）。啟動時在 `bridge.log` 寫一行現在開還是關。
- 服務單元：`deploy/linux-bridge/asn-bridge.service`。保留非 root 帳號與 `NoNewPrivileges`；不用 `ProtectSystem=strict`、`ReadWritePaths`、`PrivateTmp`（夥伴會繼承）。`KillMode=process`：停止或重啟橋不收掉終端服務與夥伴，橋再起來會認回；代價是停服務後它們仍在跑，要一起收掉得在服務執行中下 `sudo systemctl kill --kill-who=all asn-bridge.service`。`OOMPolicy=continue`：記憶體用完時系統只殺掉吃記憶體的那一個程序（通常是某位夥伴），服務和其他夥伴照常跑；沒寫這一項時預設是整個服務一起停。install.sh 重跑與 `move-install.sh`（含 `--unit` 搬的其他單元）遇到單元和覆寫檔都沒寫這一項，就另外補 `<單元名>.d/40-asn-oom.conf`，本人自己寫過的不動；`asn-inbox.service`、`asn-respond.service` 範本已明寫這一項；手機更新發現這一項不是 continue，會在「已是最新版」後面提示；開著 systemd-oomd 時安裝與搬位置會講白話（它不看這一項，目前只提示）；`KillMode=process` 由搬位置時寫的 `50-asn-self-update.conf` 保證。systemd 243 以前不認得這一項，安裝時會講白話說這台沒有這項保護（#5082）。
- 範本的用法（原本寫在範本開頭，#4271 照「程式裡不寫註釋」搬到這裡）：官網一行安裝會自己寫好這個單元。要手動裝，就複製成 `/etc/systemd/system/asn-bridge.service`，把 `<USER>`（跑夥伴的帳號，已安裝並登入 claude，不要用 root）、`<HOME>`（該帳號的家目錄，ASN 資料夾放 `<HOME>/.asn`）、`<NODE_ID>`（這台的節點代號）換成實際值，再 `daemon-reload`、`enable --now`；要能從手機更新，啟用之後再用管理者身分跑一次官網的 `move-install.sh`。
- 權限：這個服務開出的夥伴，權限等於執行它的帳號，那個帳號能讀、能改、能刪的東西夥伴都做得到；同一個帳號登入的其他設備（遠端管理開著時）可以叫這台開夥伴。要縮小範圍就用權限較少的專用帳號跑。`PrivateTmp` 不放的另一個原因：服務重啟後舊的終端服務還留在舊的那一份 `/tmp`。`KillMode=process` 收掉全部時會結束服務底下每一個程序，夥伴沒存的工作會中斷；已經先 stop 就重新 start 再下；disable 或刪掉單元檔也不會收掉它們。
- 金鑰不寫在單元裡：節點金鑰放 `<HOME>/.asn/<NODE_ID>.key`（權限 600、資料夾 700），或在 `EnvironmentFile` 內設 `ASN_RELAY_KEY`。夥伴視窗不會拿到服務環境裡的 `CLAUDE_CODE_OAUTH_TOKEN` 這類變數，請先用 `<USER>` 執行一次 claude 登入。遠端管理開著沒有，用 `<USER>` 執行 `asn-bridge remote status` 看。同一個節點只能有一個收信者：和 `asn-inbox.service`、`asn-respond.service` 不要同時啟用。
- 另外兩個單元（`asn-inbox`、`asn-respond`）跑的模式不接終端服務，不需要為終端服務加可寫路徑。
- 沒做：終端服務掛掉自動接回、開機接回。

## 無視窗版接上看畫面與遠端打字（#2863 (4)）

- `asn-bridge run`（含 `--engine-only`）起和電腦版同一個輪詢（`view/view_poll.rs`）與同一個 port（`view/live_port.rs`）；`--respond`、`--inbox` 不起。接線在 `view/headless_view.rs`。
- 安全檢查全部沿用電腦版：端對端加密握手、設備公鑰比對（金鑰變了就拒絕並通知本人）、重放檢查、通知送不出去就不傳畫面、遠端管理／手機可看每次重讀、停在外來訊息確認框時遠端打字結束。
- **無視窗版被看與遠端打字的條件**（`device/headless_view_gate.rs` 的 `can_be_viewed_headless`，由 `view/headless_view.rs` 宣告）：遠端管理開著，而且舊判斷（`device_id::can_be_viewed_here`：設備金鑰由系統金鑰庫保護）成立，或設備金鑰檔通過本機權限檢查，兩條路任一條通就放行；主機有系統金鑰庫時會優先使用。權限檢查：金鑰檔是一般檔（不是連結）、權限正好 0600、擁有者是目前執行的帳號；金鑰所在資料夾擁有者是目前帳號、同群組與其他人都不能寫；非 unix 系統沒有這條路，只走舊判斷。每一輪輪詢與每一筆看畫面請求接受前都重新檢查，不合格就拒絕；改好不用重啟。不合格時 `bridge.log` 寫白話原因（只在原因變了才寫），名單回報不能看。連得過去就能打字（沒有獨立的遠端打字開關，#3888），打字仍要同帳號本人簽章。
- 只看得到、打得進 ASN 內建終端裡的夥伴；其他視窗在接受之前就拒絕。
- 沒有紅條：誰開始看、誰在打字寫在 `bridge.log`（另有既有的通知信）。要停止，到手機或電腦版 ASN 的「設定 → 安全性」關掉「允許我的其他設備」開頭的那一項，這台約一分鐘內跟上（#7017）。紀錄不寫打的字與畫面內容。
- 金鑰變了的設備：無視窗版沒有「重新認這台」的操作，一直拒絕。

## Linux 的行程查詢與結束（#2863）

- 遠端關閉／喚醒（PartnerOps）問的是 `Os`。原本非 Windows 的 `RealOs` 程序表回空、判活一律假、結束一律失敗，所以 `guard` 在 Linux 必擋「這個程序不允許結束」。Linux 版現在放在 `app/src-tauri/src/vendors/claude/claude_switch/linux_os.rs`（macOS 等其他非 Windows 維持原狀）。
- 沒有另寫一份 `/proc` 讀法：程序表與命令列用 `term_ident.rs` 的 `ProcOs`，建立時間用 `heartbeat.rs` 的 `process_started_ms`（btime 加 starttime，只到秒），「是不是同一個程序」用 `proc_tree.rs` 的 `same_from`。
- 只列自己 uid 的程序；`terminate` 先 SIGTERM、寬限（`proc_tree::GRACE`，2 秒）後仍是同一個程序且活著才 SIGKILL，送信號前核對建立時間，殭屍算已結束。pid 0／1／自己與別的使用者的程序一律不結束；其餘守門（保護名單、同意、後代範圍）仍在呼叫端 `guard`，這一層不放寬。
- 沒做：`own_wez`／`stop_wez`（Linux 沒有 ASN 自帶的 WezTerm GUI 對照）、`close_window`（沒有主控台視窗）。
