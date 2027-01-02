# 多引擎狀態矩陣（#4484）

#3885 拆出的第 1 步：把六個引擎現在的狀態訊號盤成一張表，給後續共用狀態契約（#4485）與各引擎轉接器（#4487～#4492）當輸入。只盤現況、不改程式；「保留專用轉接／採用共用契約」是給後續步驟的建議，定案在 #4485。

基準：2026-12-19 主線程式（`app/src-tauri/src/bridge/`、`app/src-tauri/src/launch/`、`plugins/`）。終端畫面訊號只涵蓋 ASN 自己開的終端，可靠度是讀畫面、不是引擎回報，格子裡逐項註明。投遞與名單的設計背景見 [BRIDGE-ENGINES.md](BRIDGE-ENGINES.md)；`docs/AGENT-ENGINES.md` 寫的是已刪除的舊橋（#2614），只當歷史輸入。

## 矩陣

| 引擎 | 名單來源 | 忙／閒來源 | 等使用者來源 | 進度與停滯訊號 | 可執行操作與可靠度 | 專用模組位置 |
|---|---|---|---|---|---|---|
| Claude | `~/.claude/sessions/<pid>.json`（橋讀 session 檔列視窗） | session 檔 `status`；裝了 ASN 外掛時外掛狀態檔覆蓋（busy／idle／waiting_user／background／scheduled，`roster.rs` 的 `map_mod_state`；外掛說 idle、session 檔說 waiting 時留 waiting，#7954） | 有：外掛 `waiting_user`（含問題與選項、等待中的工具名）；沒裝外掛時 session 檔 `waitingFor` 與 `statusUpdatedAt`（內部欄位，可靠度中）；ASN 開的 Claude 終端另有讀畫面的一條：`launch/screen_catalog.rs` 卡住畫面清單（等你回答：權限／信任資料夾／匯入資料夾外的檔／計畫／問題／切換模型／換帳號、需要登入、額度用完等）由 `launch/term/watch.rs` 判讀寫 `screen/<sessionId>.json`，`roster.rs` 的 `apply_screen_codes` 併進名單說明（只改說明、不改狀態），`launch/stuck_prompt.rs` 對卡住的框另寄通知（範圍只限 ASN 開的終端，可靠度：讀畫面） | 外掛心跳新鮮度（忙碌類狀態超過 10 分鐘沒更新就不採用，回到 session 檔狀態）；ASN 終端的畫面代號（screen codes）能指出卡在哪種畫面，但沒有「最近進度時間」欄位 | 寄信轉交（收發室 worker 用 SendMessage）、遠端打字與代答走終端路徑、換班與關閉；可靠度高，是核心原本的路 | `bridge/core.rs`、`bridge/core/`、`bridge/roster.rs`、`launch/screen_catalog.rs`、`launch/term/watch.rs`、`launch/stuck_prompt.rs`、`plugins/claude-mod/` |
| Codex | `~/.codex/session_index.jsonl`（有名字的 thread）∩ `thread-writer-locks/`（正被行程開著） | 唯讀 `codex app-server` 查 `thread/turns/list` 最新一輪是否進行中 → busy／idle，讀不到或回應沒有 turn 清單送 unknown（#4488），名單條目帶 `state_source: codex-app-server`；另外標示 `login-required`／`limit` | app-server 無可靠來源：停在核准時 `thread/turns/list` 回的跟正在跑一模一樣，也沒有通知送到唯讀連線（0.180.0 實測，#6428），不要拿 busy 推。ASN 開的終端有訊號可接、還沒接：視窗標題變成「[ ! ] Action Required」，0.180.0 另送 `OSC 7501` 的 `state=blocked`、`kind=permission` | turn 狀態與 `updatedAt`（名單排序用）；沒有進度時間，停滯只能看 turn 長時間不結束 | `codex queue` 投遞、關閉與換模型（`codex_ops.rs` 改啟動參數，忙碌時擋）；完全存取的視窗不收外部來信（fail-closed）。可靠度中：依賴 Codex 內部檔與 app-server 介面 | `bridge/engines/codex.rs`、`vendors/codex/codex_state.rs`、`vendors/codex/codex_ops.rs` |
| Grok | 沒有自己的名單：使用者終端機開的 Grok 經「接手」後開在 ASN 終端（#6519 起）；以前接手出來的 ACP 背景工作者照舊，名單走 `agents.json` 那條 | 接手後同 ACP 工作者（橋自己跑佇列）；ASN 開的 Grok 終端另有讀畫面規則：`launch/term/status.rs` 的 `status()` 兩次取樣比對畫面與游標、處理中標記與空輸入框判 busy／idle／unknown（程式註明只有 grok 有閒置規則），桌面終端面板經 `term_status` 在用，結果經 `partnerStateOf`（來源 `grok-screen`）對成共用狀態，在 `term-panel.mjs` 的 `rowsOf`（#6551，不進名單；範圍只限 ASN 開的終端，可靠度：讀畫面）。使用者自己開的 Grok 也看得出來，接手時用它擋下正在忙的（#6515，`bridge/engines/grok_busy.rs`）：`~/.grok/sessions/<資料夾>/<對話>/events.jsonl` 最後一筆 `turn_ended` 是閒置，`phase_changed` 是正在做（1.0.116 實測，#6508） | 接手後同 ACP（權限核准簿）；ASN 開的 Grok 終端畫面是信任提問或選單時，同一支 `status()` 回 waiting_user 並附選項（讀畫面）；`events.jsonl` 最後一筆 `permission_requested` 是停在等核准，接手前會讀它、等核准就先擋下（#6515），平常的狀態顯示還沒接 | 接手後同 ACP（佇列、健康狀態、登入／額度分類）；ASN 終端以畫面／游標有無變化當進度訊號，沒有進度時間欄位 | 接手既有對話（關掉原本的、在 ASN 終端用 `--resume` 接回；沒接上直接回報、附手動指令）；以前接手的工作者操作同 ACP 工作者。可靠度中：接手定位靠 Grok 的 active 記錄與行程比對 | `vendors/grok/grok_adopt.rs`（接手定位）、`launch/term/status.rs`（ASN 終端忙閒與等使用者）；其餘同 ACP |
| Pi | `~/.asn/pi-windows/<sessionId>.json`（ASN 擴充每 60 秒寫心跳登記；pid 活著、`at` 在 5 分鐘內才列） | 登記檔 `state` 是 `busy` 送 busy、`idle` 送 idle，缺值或其他值送 unknown（`pi.rs`，#6548）；不忙而且上一輪的錯誤看得出是登入或額度時改送 `login-required`／`quota`（`pi_fail.rs`，#7953），共用契約算卡住（held）；名單條目帶 `state_source: pi-registry`。接手的 Pi 窗格自己判不出忙閒，名單上那一列改讀同一台、同一種、同一個資料夾的夥伴狀態（`term-chat.mjs` 的 `termFriends`，#6551） | 登記檔無等使用者欄位；使用者自己開、按了接手的 Pi 窗格另有讀畫面的一條：`launch/term/status.rs` 判要使用者選的提問（例如信任資料夾），回 waiting_user 並附選項、可代答（#483；範圍只限接手的窗格，可靠度：讀畫面）。ASN 開的 Pi 是夥伴窗格，不進終端面板（#8320），沒有這一條，提問要在它的終端畫面上回答 | 心跳 `at` 新鮮度（5 分鐘沒更新就下名單）；沒有進度時間，busy 卡住與真的在跑分不出來，終端提問只指出在等選、不指出進度 | 檔案收件匣投遞（原子寫入 `~/.asn/pi-inbox/`）；換模型、改名走控制檔請求（`vendors/pi/pi_control.rs`，擴充回結果檔）。可靠度中：全靠檔案約定，擴充沒裝或太舊就沒有訊號（名單會標擴充較舊） | `bridge/engines/pi.rs`、`vendors/pi/pi_control.rs`、`pi_adopt.rs`、`pi_args.rs`、`launch/term/status.rs`、`plugins/pi/` |
| ACP（含 Gemini／agy） | `~/.asn/agents.json` 列的工作者，起得來的才列 | 橋長駐子程序、自己排佇列：正在跑一輪就是 busy；狀態優先序 stopped＞login-required／quota＞waiting＞busy＞idle（`acp_worker.rs` 的 `roster_status`），名單條目帶 `state_source: acp-worker`（#6545） | 有：`session/request_permission` 進權限核准簿（`acp_approvals.rs`），政策分 allow／deny／ask，ask 時寄信問人、有逾時，那封信在對話裡有允許、拒絕的按鈕（#7970）；這一輪有待答的詢問時名單與詳情送 waiting，名單只舉手、不跳框（#6545） | 佇列長度、健康狀態（ok／login-required／quota／unavailable）、登入／額度失敗後換新驅動重試；一輪跑太久靠核心逾時，沒有進度時間欄位 | 投遞、停止、重開、換班接手、權限政策；可靠度高：行程是橋自己開的，狀態是第一手 | `bridge/engines/acp.rs`、`acp_worker.rs`、`acp_client.rs`、`acp_agy.rs`、`acp_approvals.rs`、`acp_policy.rs`、`acp_config.rs` |
| Muse（雲端代理） | 不在本機橋的名單裡：是雲端節點，靠收發室節點名單出現 | 自己回報（不是讀畫面）：`plugins/muse/asn.py` 把 `presence.json` 的 idle／busy／waiting 隨名單回報送出（#4475、#4476），busy 有效期預設 15 分鐘、最長 1 小時，逾期退回 idle（`read_presence`） | 有：同一份 `presence.json` 的 waiting，送成 `away`；等待不過期（#6573） | 心跳（`plugins/muse/heartbeat.py`，預設 45 秒一次，401 就停）只證明收信迴圈活著；沒有進度訊號 | 收信、回信、群組發言（節點身分）；沒有本機可執行的操作。可靠度：心跳與門鈴只證明在線，不證明在處理 | `plugins/muse/`（asn.py、inbox.py、resident.py、heartbeat.py、bell_poll.py） |

## 每一項的建議：保留專用轉接或採用共用契約

共用契約（#4485）要收的是「狀態詞彙與欄位」，不是訊號來源本身：六個引擎的訊號來源全是廠商介面或檔案約定，沒有兩個長得一樣，來源一律保留專用轉接；轉接器把專用訊號翻成共用欄位（忙／閒、等使用者、未知、最近訊號時間）才是共用的部分。

| 引擎 | 建議 | 理由 |
|---|---|---|
| Claude | 保留專用轉接（#4487） | session 檔與外掛狀態檔是 Claude 專屬格式；waiting_user／background／scheduled 三種狀態其他引擎沒有對應，共用契約要能容納「等使用者」與「背景工作中」，不能壓成 busy／idle |
| Codex | 保留專用轉接（#4488） | 名單靠 Codex 內部索引檔與鎖檔、忙閒靠 app-server 查 turn，都是廠商介面；login-required／limit 是標示狀態，映射進契約時不能當忙碌 |
| Grok | 採用共用契約、經 ACP 轉接（#4489） | 開新夥伴與以前接手出來的是 ACP 工作者，名單與佇列狀態由 ACP 轉接器填；#6519 起接手的開在 ASN 終端；ASN 終端的讀畫面忙閒／等使用者（`launch/term/status.rs`）與接手定位是 Grok 專用訊號，轉接時要註明範圍只限 ASN 開的終端 |
| Pi | 保留專用轉接（#4489） | 登記檔與控制檔是 ASN 自己的檔案約定，但只有 Pi 擴充在寫；二值 state 進契約時停滯只能填未知、不能補猜；等使用者只有接手的窗格讀畫面提問那一條，填的時候要註明範圍 |
| ACP | 保留專用轉接（#4489） | 行程與佇列是橋自己的，訊號最完整；核准簿的等使用者是真訊號，契約的等使用者欄位以它和 Claude 外掛為準 |
| Muse | 採用共用契約（#4492）；契約 `muse-heartbeat` 報得出忙閒與等使用者（#6573） | 忙閒、等使用者都是雲端代理自己回報；沒有最近進度時間，可能停滯判不出，等 #4486 接上時再定 |

## 結論：後續步驟的輸入

1. **能填滿契約欄位的只有 ACP 與 Claude（裝外掛時）**：忙／閒、等使用者都有真訊號。Codex 缺等使用者、Pi 登記檔缺等使用者與停滯（等使用者只有接手的窗格讀畫面提問）、Grok 接手前只有 ASN 終端讀畫面訊號、Muse 有自己回報的忙閒與等使用者（#6573），但沒有進度訊號。契約（#4485）必須有「未知」值，且畫面（#4490）要把未知與閒置分開顯示，不准用閒置充數。
2. **沒有任何引擎提供「最近進度時間」**：能用的只有訊號新鮮度（Pi 登記 `at`、Claude 外掛心跳、ACP 佇列與健康、Codex turn 狀態）。疑似停滯判定（#4486）只能用「忙碌持續多久＋訊號多久沒更新」推，矩陣這一欄就是它的輸入上限；終端文字正規化雜湊只是補充，要接現有這套讀畫面訊號（`launch/screen_catalog.rs`、`launch/term/watch.rs`、`launch/term/status.rs`），不另寫一份判讀。要更準得先讓各轉接器回報最近一次訊號時間。
3. **標示狀態要先決定映射**：login-required／quota／limit／stopped 不是忙也不是閒，核心忙碌判斷只認 busy／working／running。契約收這幾種時要保留「不能處理信」的意思，不能壓進 idle。
4. **等使用者的真訊號分兩類**：引擎／橋回報的（Claude 外掛 waiting_user、ACP 核准簿）與 ASN 終端讀畫面的（Claude 卡住畫面清單、Grok／Pi 終端提問，範圍只限 ASN 開的終端、可靠度較低）。契約填等使用者時要能分出這兩類，不能把讀畫面訊號當引擎回報。跨引擎共用核准等待（#3763）先支援 Codex 時要注意：Codex 目前沒有等核准訊號進橋，那是新訊號、不是現有欄位改名。
5. **Grok 不要另開狀態路**：背景工作者走 ACP，#4489 的轉接器涵蓋它；接手的開在 ASN 終端（#6519 起），走既有的終端讀畫面；Grok 專用的是接手定位（`grok_adopt.rs`）與 ASN 終端讀畫面忙閒／等使用者（`launch/term/status.rs`），後者是既有訊號、不是新開一條。
