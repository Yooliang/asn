# 引擎通用的核准請求介面（#6432）

狀態：設計稿，待領隊看過；只寫文件，不改程式。母單 #3763。

各引擎停下來等使用者核准時，都轉成這一份形狀，交給現有的詢問卡與名單大手。後面接引擎的單照這裡的欄位做，不各自取名。

基準：2026-12-26 主線 `464218b3b`。「有」是讀程式確認的；「要新增」是現在程式裡沒有的；沒有讀程式或真樣本佐證的寫「推測」。主線上還沒有 Codex 的核准判斷。

兩件前置的查證 12-24 有結果了，用的是真的 Codex 0.180.0，另外拿 0.154.0 對過；沒有在 Windows 上試過：

- **畫面長相（#6424）**：跑指令、改檔、新增檔案三種核准的選項都是「1. Yes, proceed」「2. Yes, and don't ask again for …」「3. No, and tell Codex what to do differently」，頁尾固定是「Press enter to confirm or esc to cancel」。樣本在分支上，還沒進主線。
- **app-server 讀不讀得到（#6428）**：讀不到。停在核准時，最新一輪回的跟正在跑一模一樣。所以「等回答」只能從 ASN 終端看，不是 ASN 開的 Codex 看不出來。

這份跟 #6434、#6437、#6446 上 12-24 的展開說明與實測有五處寫法不同，都還沒定，兩種寫法並列在第八節，等領隊定。

下面省略的路徑：`term/`＝`app/src-tauri/src/launch/term/`，`claude_screen`＝`app/src-tauri/src/launch/claude_screen.rs` 與同名資料夾，`engines/`＝`app/src-tauri/src/bridge/engines/`，`view/`＝`app/src-tauri/src/view/`，`notice/`＝`app/ui/lib/notice/`。

## 一、結論

1. **共用形狀就是詢問卡現在吃的那一份**：`term/notices.rs` 的 `PhoneOffer`，經 `view/perm_remote.rs` 的 `offer_body` 轉成 JSON，再由 `notice/perm-ask.mjs` 的 `normalizeList` 收下。詢問卡、名單大手、危險提示、內容雜湊都沿用。
2. **要新增的欄位只有兩個**：選項上的 `needs_text`（這一項要打字）、請求上的 `answer_in_window`（這一筆只能到原視窗回答，卡片只給看）。
3. **`PartnerNotice` 只說「誰停在哪種畫面」**（視窗名、代號、夥伴代號），不帶內容。內容在開卡時才重讀畫面產生，所以介面分兩層：提醒一層、請求內容一層。
4. **Codex 缺的多半不是欄位，是認人與判讀**：ASN 開的 Codex 視窗目前在終端對照表上認不到夥伴代號，要先補（第五節第 1、2 點）。

## 二、欄位

欄位名用詢問卡收到的 JSON 名稱；Rust 端名稱不同的寫在格子裡。

| 欄位 | 意義與規則 | 現有位置 | Codex |
|---|---|---|---|
| `partner_id` | 哪一位夥伴。認人只用它，名字只拿來顯示（開發紀律第一節 3-2） | 有：`PartnerNotice.partner_id`；本機卡由 `notice/desk-ask-api.mjs` 的 `localRow` 填，遠端由 `view/perm_remote.rs` 的 `send_create` 填 | 要新增：列上寫得到代號（第五節第 1 點） |
| 工作階段 | 送回答前核對「還是同一段對話」用，只留在電腦端，不放進卡片 | 有：`term/names.rs` 的 `session_of_partner`（對話編號）、`live_session_of`（程序編號）；終端那一格是 `launch/term.rs` 的 `SessionSnap`（終端編號與窗格） | 對話編號有：`engines/codex.rs` 的 `open_windows` 把 thread 編號放進 `Window.session_id`。程序編號沒有（固定填 0），核對方式要新增（第五節第 2 點） |
| `code`（種類） | 停在哪種畫面。提醒文字、名單上的說明都從它查 | 有：`PartnerNotice.code`，登記在 `launch/screen_catalog.rs` 的 `SCREEN_CATALOG` | 要新增一個代號，#6437 建議 `codex_approval`。這張表的鍵現在是 `ClaudeScreenKind`，怎麼放進 Codex 有兩種寫法，待領隊定（第八節第 1 點）。同一個檔的 `status_of` 也要決定這個代號對到名單的哪個狀態，等核准對到 `waiting` |
| `id` | 這一筆請求的編號 | 有：本機由 `desk-ask-api.mjs` 的 `localId` 組，遠端是後台 `relay.perm_requests.id` | 沿用 |
| `hash` | 內容雜湊。回答時帶回來，跟重讀的畫面不符就不送 | 有：`PhoneOffer.hash`，由 `term/notices.rs` 的 `phone_offer` 算；遠端清單裡叫 `body_hash` | 沿用；完整選項與危險代碼現在只有 `Permission` 會綁進雜湊，核准種類也要綁 |
| `window_name` | 視窗名，只顯示 | 有：`PhoneOffer.name` | 沿用 |
| `prompt_text` | 提示全文，照畫面原文，最多 16,000 字 | 有：`PhoneOffer.text`，上限是 `PHONE_TEXT_MAX` | 要新增：從 Codex 畫面取全文（第五節第 3 點） |
| `complete`、`full_len` | 有沒有看到全部、截斷前幾字。看不到全部就不能當成一般的同意 | 有：`PhoneOffer.complete`、`PhoneOffer.full_len` | 沿用；認不出上緣或畫面有省略時 `complete` 填否 |
| `options_full` | 選項清單，每項是 `n`、`label`、`kind`、`needs_text`（見第三節） | 前三個有：`claude_screen` 的 `FullOption`；`needs_text` 要新增 | 要新增：從 Codex 畫面判讀 |
| `options` | 給舊版畫面的選項，只有 `n` 與 `label`，編號必須是 `options_full` 的子集 | 有：`PhoneOffer.options` | 沿用；不放 `needs_text` 的項目 |
| `risk` | 危險代碼與「看不出全貌」 | 有：`PhoneOffer.risk`，由 `launch/perm_risk.rs` 的 `assess` 判斷，只對 `Permission` 做 | 要新增。第一步要不要走 `assess` 有兩種寫法，待領隊定（第八節第 2 點）。兩種都不能讓卡片看起來像沒有危險 |
| `answer_in_window` | 這一筆只能看，卡片把所有選項變灰並指路到原視窗 | 要新增。現有最接近的是 `options` 與 `options_full` 都給空：卡片只畫全文、沒有按鈕（`app/ui/parts/ask-box.mjs` 的 `AsnAskBody`） | #6437 填是，#6446 接通後填否 |
| `expires_at` | 這一筆請求何時過期，不是引擎自己的期限 | 有：遠端 10 分鐘（`REQ_TTL_MS`，後台同值）；本機 `LOCAL_TTL_MS`，每次重讀往後延 | 沿用 |

不另設「引擎」欄位：畫面要寫「請到 Codex 視窗」時，引擎名取名單那一列的 `engine`（`app/ui/lib/roster/roster.mjs` 的 `buildFriends`），電腦端取 `app/src-tauri/src/partner/directory.rs` 的 `engine_of`。

## 三、選項與語意

| 欄位 | 規則 | 現有位置 |
|---|---|---|
| `n` | 1～9，由上到下從 1 起算 | 有：`FullOption.n`；`term/screen_actions.rs` 的 `phone_answer_with` 只收 1～9 |
| `label` | 畫面原文，不翻譯、不改寫 | 有：`FullOption.label`，最多 200 字 |
| `kind` | `allow_once` 只這一次、`allow_always` 影響不只這一次（卡片要按住一秒）、`deny` 拒絕、`other` 認不出 | 有：`claude_screen` 的 `OptionKind`、`option_kind_code`；卡片的規則在 `perm-ask.mjs` 的 `optionsView` |
| `needs_text` | 是＝選了之後還要打字才算回答；沒帶＝否 | 要新增：`FullOption`、`offer_body`、`normalizeList` 三處 |

- `kind` 決定要不要按住、框的紅黃（`askTone`）與回答後留的那行字（`notice/ask-box.mjs` 的 `recordText`）。Codex 不能沿用 `full_kind` 的字樣比對，要另寫判斷：確定只放行一次的才填 `allow_once`；是同意但範圍不確定的填 `allow_always`；其他認不出的填 `other`。
- 照 #6424 的樣本，「Yes, proceed」填 `allow_once`，「Yes, and don't ask again for …」填 `allow_always`，「No, and tell Codex what to do differently」填 `deny`。最後這一項要不要帶 `needs_text: true` 有兩種寫法，待領隊定（第八節第 4 點）。
- `needs_text` 不改用新的 `kind` 值：畫面與後台遇到不認得的 `kind` 都當 `allow_always`，會畫成可以按的鈕。
- 帶 `needs_text` 的項目，卡片不能按（#6449），`decideArgs` 與 `phone_answer_with` 也都要拒絕。
- 現有做法是把要打字的項目整個拿掉（計畫核准在 `claude_screen` 的 `full_kind` 回空；問題框用 `is_free_input_row` 濾掉那一列）。Codex 改成留著並變灰，因為母單要求畫面明確引導回原視窗，拿掉會讓人以為沒有這條路。

**傳到別台設備時**，新欄位過不去：後台 `supabase/functions/_shared/perm_request.ts` 的 `parseCreate` 與資料庫函式 `asn_relay_perm_req_create` 都只留 `n`、`label`、`kind`，也不收 `answer_in_window`。不改後台時照下面做，別台不會出現按了沒用的鈕：

- `needs_text` 的項目從送出去的 `options_full` 拿掉。卡片的 `splitOptions` 對不上數量，會照原樣顯示全文，那一項看得到字、沒有鈕。
- `answer_in_window` 的請求，`options` 給空陣列、`options_full` 不帶（後台不收空的 `options_full`）。卡片只畫全文，並指路到那台電腦。**代價**：`offer_body` 有完整選項時才會帶 `risk`，所以別台看不到任何危險提示。別台要不要看得到，也請領隊看這份時一起定；要的話後台兩處得一起改。
- 這兩件事只在遠端那條做（`view/perm_remote.rs` 的 `Entry::body`）；本機那條（`view/ask_local.rs` 的 `partner_ask_offer`）照帶完整欄位。

## 四、狀態

| 狀態 | 意義 | 詢問卡（Claude 讀畫面） | ACP 核准簿（`engines/acp_approvals.rs`） | Claude 外掛（`plugins/claude-mod/hooks/`） | Codex |
|---|---|---|---|---|---|
| 等回答 | 提示還在，沒有人回答 | 提醒清單有這一筆；後台 `pending` | `Approvals` 的 `items` 裡有這一筆 | `state: waiting_user` | 要新增：核准畫面在就是等回答 |
| 已回答 | 答案已送到引擎 | 本機 `partner_ask_choose` 成功；後台 `decided`→`taken`→`done` | `Answer::Allow`、`AllowAll`、`Deny` | 答完寫回 `busy` | 沿用詢問卡那一欄 |
| 取消 | 沒有經過卡片就不用回答了：在視窗裡自己答了、引擎收回、換了一個提示 | 重讀畫面沒有這個框，`record_notice` 拿掉提醒；遠端由 `Tracker::plan` 撤回，後台 `cancelled` | 沒有自己的值：`cancel_all` 以 `Answer::Deny` 結案 | 沒有自己的值：同樣寫回 `busy` | 沿用詢問卡那一欄 |
| 逾時 | 請求過期，沒有人回答 | 後台 `expired`；本機沒有逾時 | `Answer::Timeout`，照拒絕處理（預設 5 分鐘） | 沒有 | 沿用詢問卡那一欄 |
| 工作階段結束 | 視窗關了或程式結束了 | 提醒跟著視窗那一列拿掉；看到結束標記時 `partner_screen_view` 回空；送回答時回 `PARTNER_ENDED`。後台沒有這個值，記成 `cancelled` | 沒有自己的值：停止、關閉時呼叫 `cancel_all` | `idle` 加說明「已結束」 | 沿用詢問卡那一欄；結束標記 Codex 視窗也有（`exit_nonce`） |

規則：

- **畫面是準的**。舉手跟著「核准畫面還在不在」走，不跟著請求的期限走：遠端請求逾時只代表那一筆作廢，畫面還停著，舉手就留著，`Tracker` 會重建請求。同一個框前 6 次會通知（`MAX_SENDS`），之後照樣重建、只是不再推播（#7813）；後台不認得不推播這件事時才停止重建。
- **逾時、取消、工作階段結束都不替使用者送任何答案給 Codex。** ACP 逾時當拒絕，是因為橋自己要回覆那個請求；Codex 的提示留在它的視窗裡，不用回。
- **沒送成不是狀態，是回答的結果**：後台記 `failed`，卡片寫原因，然後照重讀的畫面決定是等回答還是取消。

## 五、Codex 要補的

1. **夥伴代號**。`launch/win_term.rs` 的 `spec_for` 只替 Claude 視窗記對話編號，Codex 視窗是 `KIND_WINDOW`、對話編號空白；名單上 Codex 的程序編號又是 0，所以 `launch/term_ident.rs` 的 `spot_of` 兩種認法都對不到列，提醒帶不出 `partner_id`，`askable` 會整筆略過。開窗時 `launch/codex_open.rs` 的 `append_resume` 已經把 thread 編號放進參數，記到列上就對得到。PR #7094（#6434 第 1 段，還沒合）就是這樣做：列上多一欄 `engine`，並記下 thread 編號。夥伴代號它只記在看畫面用的那一份、不寫到列上，免得連帶改到 Claude 的自動接回與退信。沒有在實機確認過。
2. **送出前的核對**。`term/screen_actions.rs` 的 `partner_screen_checked` 要有程序編號，Codex 沒有；`term/mux_ops.rs` 的 `current_partner_rows`，以及 `term/screen_actions.rs` 的 `watched_partners`、`partner_screen_view`，也只收 `KIND_CLAUDE`。取框與送回答走同一個核對，所以顯示卡片時就會碰到，不能留到送回答才補。`KIND_WINDOW` 不等於 Codex，要另外確認引擎（PR #7094 的 `engine` 欄）。程序編號 #6437 的做法是從那一列的窗格往下找 Codex 程序，`launch/term/open_wait.rs` 的 `engine_root` 已經認得出來。
3. **判讀結果轉成請求**。`term/prompt.rs` 的 `ScreenPrompt` 給終端面板用，`TermPrompt` 的本文最多 500 字（`PROMPT_TEXT_CHARS`）、選項沒有 `kind`，不能直接當請求內容。Codex 的判斷只寫一份，請求要的全文、`kind`、`needs_text`、`complete` 都從那一份出；那一份放哪裡見第八節第 3 點。
4. **送什麼鍵**。詢問卡那一條（`term/screen_actions.rs` 的 `phone_answer_with`）對這類選項只送一個數字鍵，不帶 Enter、不看游標。真的 Codex 上試過：按 1 馬上執行、按 3 馬上中斷，都不用再按 Enter（#6446 的 12-24 留言）。`menu_keys` 與從 1 算的 `ScreenPrompt.cursor` 只給終端面板那一條用，這裡不碰。
5. **哪一條送得到**。`term/status.rs` 的 `status` 與 `answer` 經 `snapshot` 取窗格，會拒絕 ASN 開的夥伴視窗，只有接手的終端走得到。詢問卡的回答要走 `partner_phone_answer`。

## 六、對照 ACP 核准簿與外掛

這兩處現在都不進詢問卡，這份只定它們的欄位對到哪裡，不排它們的工作。

| 共用欄位 | ACP 核准簿 | Claude 外掛狀態檔（`status.ts` 的 `StatusDoc`） |
|---|---|---|
| `partner_id` | 沒有：認的是 `WorkerKey` | 沒有：檔案認 `sessionId`，由橋對到夥伴 |
| 工作階段 | 沒有記 | `sessionId` |
| `id` | 4 碼編號（`new_id`） | 沒有 |
| `prompt_text` | `summary`，是整理過的摘要、不是原文 | `prompt.question`，第一題、最多 200 字；權限框只有工具名 `waitingTool` |
| `options_full` | 沒有存：回覆只分允許、全部允許、拒絕，對到 `allow_once`、`allow_always`、`deny`。引擎給的原選項在 `engines/acp_client.rs` 用完即丟 | `prompt.options`，最多 6 個、各 40 字，沒有語意 |
| `needs_text` | 沒有 | 沒有 |
| `hash`、`complete`、`risk` | 沒有 | 沒有 |
| `expires_at` | `ask.timeout_ms`（`engines/acp_config.rs`） | 沒有 |

外掛的提問只用來標狀態與寫通知（`bridge/roster.rs` 的 `read_mod_question`）；Claude 的詢問卡內容來自讀畫面，不是這一份。

## 七、各單要的答案在哪

| 單 | 這份給的答案 |
|---|---|
| #6434 認得核准畫面 | ASN 開的 Codex 視窗走不到 `status`（第五節第 5 點），照現有 `TermPrompt` 接進終端面板或另寫一支，待領隊定（第八節第 3 點） |
| #6437 舉手與卡片 | 第二節全部欄位，`answer_in_window` 填是；先補第五節第 1、2 點。名單列出手另外要兩件事之一：名單說明帶新代號的字，而且代號列進 `notice/ask-box.mjs` 的 `CHOICE_CODES`（橋的 `apply_screen_codes` 現在只替 Claude 補說明），或 #6440 的 `waiting` 已經送出。代號也要列進 `goes_to_phone` |
| #6440 名單狀態 | 「等回答」對到名單的 `waiting`（`app/ui/lib/partner/partner-status.mjs` 的 `RAW_STATUS`），其他四種狀態都不是 `waiting`，照原本的規則算 |
| #6443 狀態契約 | 「等回答」對到 `waiting_user`。app-server 讀不到（#6428），所以用讀畫面：`partner-state.mjs` 的 `STATE_SOURCES` 另登記一個來源鍵，`tells` 只有 `waiting`，不混進 `codex-app-server`。`engines/mod.rs` 的 `state_source_of` 現在照那一筆名單列決定來源：Claude 依 `mod_loaded` 分成 `claude-plugin` 與 `claude-session`，Codex 只有一個。Codex 要並存兩種來源，可以在這裡分，也可以像 Claude 讀畫面那樣在畫面端換（`partner-state.mjs` 的 `rosterEntryReport`）；#6443 的展開選後者，好處是後台收名單的白名單不用改 |
| #6446 送回答 | 帶 `partner_id`、`hash`、`n`；送前重讀，雜湊不符、選項不在、`needs_text` 都不送。走第五節第 5 點說的 `partner_phone_answer` 那一條，只送數字鍵（第五節第 4 點） |
| #6449 自由文字 | 第三節的 `needs_text`：本機變灰加說明，別台沒有鈕、只看得到字。別台也要變灰，就要連後台兩處一起改 |

## 八、待領隊定：兩種寫法

「甲」是這份原本的寫法，「乙」是蚵仔煎 12-24 在實作單上的展開說明或實測後的建議。

主線和開著的 PR 都還沒有照哪一種做：開著的只有 #6434 第 1 段（PR #7094），不含下面任何一點。`oyster/6446-codex-answer` 那一疊分支寫好了但沒有開 PR，第 1、2、3、5 點照乙，第 4 點照甲。

| 哪一點 | 甲 | 乙 |
|---|---|---|
| 1. 畫面種類怎麼放進 `SCREEN_CATALOG`（#6437） | `ClaudeScreenKind` 加一種 Codex 核准。改的地方少，但 Claude 的畫面分類也會碰得到它 | 不加，把 `kind` 包一層：是 Claude 的哪一種，或 Codex 核准。兩家分得開，但用到 `kind` 的地方都要跟著改 |
| 2. 第一步的危險提示（#6437、#6446） | 核准種類直接走 `assess`，比中什麼就顯示什麼。規則是照 Claude 的框寫的，套在 Codex 上沒有驗過 | 只能看的那一步先不評估，什麼都不寫；開放按選項之前，一律標「看不出全貌」，要按住一秒。分支上第一步照這樣，第二步是照 `assess` 比、再一律標「看不出全貌」 |
| 3. 認核准畫面的程式放哪（#6434） | 加進 `term/prompt.rs`，沿用 `TermPrompt` 與 `waiting_status`。終端面板的 `status` 走不到 ASN 開的 Codex 視窗，所以只對接手的終端有用 | 另寫 `launch/codex_screen.rs`，跟 `claude_screen` 對稱，給監看與詢問卡用，不接 `status`。Grok、pi 不會被它誤報 |
| 4. 「No, and tell Codex what to do differently」（#6446、#6449） | 帶 `needs_text: true`，卡片上不能按，請人到 Codex 視窗。#6449 照這樣做，分支上也是 | 不帶，可以直接按，寫明「會中斷這一輪」。12-24 真機試過：按 3 不會跳出輸入格，只是中斷、回到輸入框；要告訴它怎麼改，是再傳一句話。照甲的話，跑指令與改檔這兩種最常見的核准在卡片上只能允許、不能拒絕 |
| 5. 「Yes, and don't ask again for …」這類以後都允許的（#6446） | 照第三節 `allow_always` 的規則，按住一秒就送 | 列出來但不能按，寫「請到 Codex 視窗選」；它會改變之後所有的核准，要開放由領隊決定 |

不管選哪一種，第二節的欄位名都不變。
