# ASN Claude mod（第一期，#134）

把 ASN 收發室的「寄信」接進 Claude Code 視窗（需要 Claude Code 2.1.306 以上、支援 mod 的版本）。

## 裝法

開發／試用（只這個 session）：

```
claude --plugin-dir <ASN 原始碼>/plugins/claude-mod
```

正式安裝（本機資料夾 marketplace，只做一次）：

```
claude plugin marketplace add <ASN 安裝資料夾>\claude-mod
claude plugin install asn@asn
```

- `claude-mod` 資料夾裡的 `.claude-plugin/marketplace.json` 把它自己宣告成名為 `asn` 的 marketplace，外掛 `asn` 的 `source` 是相對路徑 `./`，所以語法是 `外掛名@marketplace名` ＝ `asn@asn`。
- `source` 是相對路徑時，Claude Code 直接讀該資料夾，不另存副本；ASN 更新時覆蓋檔案後，在視窗執行 `/reload-plugins`（新開 session 會自動讀）就生效，不必重裝。
- 預設裝在 user scope（`--scope user`），之後每個新視窗都會自動載入。
- 要停用：`claude plugin disable asn`；再啟用 `claude plugin enable asn`。
- 第一次載入要使用者在畫面按「開啟」；`claude -p` 與雲端代理不適用。

## 設定（userConfig）

| 欄位 | 說明 |
| --- | --- |
| `asn_cli_path` | ASN 安裝資料夾的 `asn-cli.exe` 完整路徑（ASN 設定頁「寄信指令」可複製）。**優先使用**。留空會自動找：先看 `%LOCALAPPDATA%\ASN\asn-cli.exe`，再看 `~/.asn/cli.json` 記的位置（ASN 每次打開都會寫），檔案存在才用。 |

順序：`asn_cli_path` → Windows 預設位置 → `~/.asn/cli.json` 記的位置；都沒有，`asn_send` 會回「尚未設定」而不寄信。

## 第一期做了什麼

1. **`asn_send` 工具**（`isDeferred:false`，全名 `mcp__asn__asn_send`）：`to`／`room` 二選一、`body` 必填（只傳檔案時可以不給）、寄給 `to` 或一對一房間（`room` 給 `dm-…`）時 `expects_reply`（boolean）必填，對應 `--reply`／`--no-reply`；一對一房間用 `--pair` 交給 asn-cli，太舊的 asn-cli 不認得它會直接擋下，工具回「太舊，要更新」（#9412）；`reply_to` 選填；`files` 選填，最多四個完整路徑，對應 `--file`（#7927）。實際是呼叫 `asn-cli send`，所以 `replied/`、`sent/` 記號、寄件人判定、額度都照原本行為。回傳 stdout（`sent id=…`）或錯誤。**不會自動帶 reply_to**。另有 `asn_status`（回報在做什麼）與 `asn_who`（查夥伴的完整位址、夥伴編號和一對一房間編號，`name` 給名字、位址或電腦名稱的一段，選填；`open_room` 給 true 時，指得出是哪一位、還沒有房間就順便開好，對應 `asn-cli who --open-room`；開不成時名單照給、算成功，最後一行寫原因；太舊的 asn-cli 會擋下，工具請他先不帶 `open_room` 再查，更新後就能用；背後是 `asn-cli who`，輸出原樣給，#9412）。
2. **Bash／PowerShell 守門**：命令裡有 `send.mjs`／`asn send`／`asn-cli send`，用了 `--to` 卻沒有 `--reply`／`--no-reply` → 拒絕並提示改用 asn_send。`--room` 不擋。
3. **本人簽章紅線（ASN#118）**：mod 寄出的信一律是成員身分。`asn_send` 組出的參數、Bash 寄信命令只要出現 `as_person`、`x-asn-user`、`--person`、`ASN_USER…`、`user_token` 之類字樣就擋。mod 不傳任何環境變數給子行程，也不讀任何金鑰檔（金鑰由 asn-cli 自己讀）。

## 狀態列未讀數（第一期還沒做，但唯讀查詢已備好）

`recv --once`／`--watch` 都會 ack，不能拿來輪詢。現在 asn-cli 有唯讀的 **`asn-cli recv --peek`**：列出本視窗目前未讀的信，一行 JSON `{"count":N,"messages":[{"id","from","at","preview"}]}`（preview 截 80 字），**不 ack、不改任何狀態、不寫記號**；加 `--count-only` 只輸出 `{"count":N}`。狀態列腳本可直接輪詢它。後端要先部署 `inbox_peek` 動作（migration `20261022030000_inbox_peek.sql`）；還沒部署時 asn-cli 會印中文錯誤並以結束碼 4 離開，這時狀態列就不要顯示數字。

## 視窗狀態檔

mod 把這個視窗的細部狀態寫到本機檔，給 ASN 內建橋讀進 roster。

- **路徑**：`~/.asn/status/<sessionId>.json`（`~` 取 `USERPROFILE`，沒有再取 `HOME`；資料夾不存在會自動建）。
- **格式**：`{ "sessionId", "state", "detail", "at", "turnId", "plugin", "mailFormat" }`
  - `state`：`busy`｜`idle`｜`waiting_user`｜`background`｜`scheduled`
  - `detail`：人看得懂的短字串，例如 `背景工作 2 件`、`背景工作 1 件・閒置 2 件`、`背景工作 0 件・閒置 1 件`（#1368：件數只算在跑的，閒置另外寫）、`ScheduleWakeup 13:20`、`AskUserQuestion：<問題前 80 字>`、`中斷`、`出錯`、`已結束`
  - `at`：寫檔時間（epoch 毫秒）；`turnId`：目前這一輪；`plugin`：`asn@<plugin.json 的 version>`
  - `mailFormat`（#9005）：看得懂的來信格式，現在是 `2`（標頭、守則、內文三段，見 `docs/design/MAIL-HEADER.md`「三段格式」）。沒有這個欄位＝只看得懂舊信頭，收發室就照舊寫。讀法在 `hooks/frame.ts`。
  - `segment`（選填，#5233）：最近一次 `asn` 區段的寄送結果 `{ id?, ok, detail, at }`；`id` 是回的那封信編號（沒帶編號就沒有），`detail` 是白話原因（不含區段內文，截到 200 字），`at` 是記下的時間。區段沒寄出（不知道本人位址、寄信指令失敗、編號是夥伴的信）寫 `ok:false`，之後寄成功改寫 `ok:true`；橋讀這欄就知道區段有沒有寄出，不必只看視窗內的提醒。
  - `letters`（選填，#5162）：`[{ id, step, at? }]`，最近 20 封。只有橋在 submit 的 `mail` 帶 `track: true` 時才寫：`in`＝這封進了對話、`over`＝做完了（本人的信要回了才算，沒回的等提醒那一輪結束）、`fail`＝那一輪出錯、還沒回（帶出錯那一刻的 `at`；這時外掛不自己跟寄件人說「處理出錯了」，由橋再給一次）、`lost`＝外掛重新載入過，不知道做完沒。接回同一段對話時從上次的檔讀回來。程式在 `hooks/letters.ts`。
  - `model`／`context`／`ctxAt`（選填）：拿得到才寫；`effort`（選填，#6993）：目前的思考強度（`low`｜`medium`｜`high`｜`xhigh`｜`max`），取自 Stop 事件的 `effort.level` 與 `/effort` 執行後的回覆，換了模型就先不寫，等下一輪結束再補；`waitingTool`（選填）：最近一次跳權限框的工具名（只有名字，不寫指令內容），夥伴卡住太久時收發室拿來通知本人。
  - `tasks`（選填，#539 之三）：`state` 為 `background` 時寫，`[{ id, desc, kind?, st }]`，最多 20 筆，在跑的排前面。`command`（指令全文）與 `last_assistant_message` 不存；說明壓成一行、遮掉像金鑰的字串、截到 60 字。ASN 對話頁「工作項目」按鈕讀它列出本機的背景工作。
    - `st` 只有 `run`（在跑）與 `idle`（閒置）兩種（#1368）。Stop hook 的 `background_tasks` 只放 status 為 running／pending 的工作，teammate 一輪結束後 status 仍是 running，所以閒置要另外看：Stop 時（有背景工作才）呼叫 `$.agent.list()`（最多等 300ms；`agent.list`、`$.clock.sleep`、`setTimeout` 一起比，任一個上限先到就算逾時），用 Claude Code 自己換算好的 status：`running`／`waiting`／`pending` 算在跑、`idle` 算閒置、`completed`／`failed`／`killed` 不列不計，沒看過的值算在跑並用 `console.info` 記一筆。
    - 對應方式：`background_tasks` 裡 `type` 為 `subagent`、`teammate` 的整批改由 `agent.list` 涵蓋（teammate 的任務代號和 `agent.list` 的 id 對不上，所以只看 type）；`background_tasks` 裡這兩種的筆數比 `agent.list` 列得出來的（在跑＋閒置）多時，差額從 `background_tasks` 補算成在跑（優先補 id 不在 `agent.list` 裡的），件數不會比 `background_tasks` 少；其餘（shell、monitor、workflow…）照舊取 `id`、`description`、`type`，一律算在跑。子代理／teammate 那幾筆的 `id`、`desc`、`kind` 取自 `agent.list` 的 `id`、`description`、`type`。
    - 退回舊做法：`$.agent.list` 不存在、丟錯、逾時或格式不對，或合起來一件都沒有時，`background_tasks` 全部算在跑（子代理、teammate 也不扣），件數不少算；`console.info` 記一筆原因。
    - `state` 與自動回信的判斷不看這些：有 `background_tasks`（不論在跑或閒置）照樣是 `background`。
- **狀態轉換**（只看主迴圈，子代理輪次一律忽略）：
  - `session.start` → `idle`；`turn.start` → `busy`。
  - `AskUserQuestion` 呼叫前 → `waiting_user`，使用者答完回來 → `busy`。純觀察，不改也不擋該工具。
  - `turn.complete`：該輪的 `classic.Stop` 帶有 `background_tasks` → `background`；否則有 `session_crons` → `scheduled`；否則 `idle`。結束原因是中斷或出錯一律 `idle`（detail 註明）。`Stop` 與 `turn.complete` 的先後沒有保證：`turn.complete` 先寫一次，`Stop` 晚到會重算並覆蓋。
  - `session.end` → 寫 `state:"idle"`、`detail:"已結束"`（引擎沒有刪檔與改名的介面，所以不刪檔）。
- **寫檔方式**：直接覆蓋（無法先寫 `.tmp` 再改名），讀的一方讀到半份 JSON 要當沒有。任何寫檔失敗都吞掉（最多 `$.ui.log` 一行），不影響 Claude 運作。
- **過期**：超過 30 分鐘沒更新的檔由讀的一方判為過期（ASN 內建橋負責），mod 不做清理。

## 指令清單檔

mod 把這個視窗能用的 `/` 指令寫到本機檔（#6459），ASN 電腦版在打字框打 `/` 時讀它，列成指令選單（#6470）。

- **路徑**：`~/.asn/commands/<sessionId>.json`（`~` 的取法、資料夾不存在會自動建，與視窗狀態檔相同）。
- **格式**：`{ "v": 1, "sessionId", "at", "plugin", "hash", "commands", "models", "dropped" }`
  - `commands`：`[{ name, description, source }]`，順序照 Claude Code 給的。名字只收英數、`:`、`_`、`-`，最長 64 字；同名只留第一筆；最多 500 筆。`source` 是 `builtin`｜`plugin`｜`user`｜`mcp`，不認得的寫 `other`。
  - `description` 壓成一行、遮掉像金鑰的字串、截到 80 字。整個檔超過 65,536 位元組時，說明改截到 40 字，再放不下就清空；指令不會因為放不下而少掉。
  - `models`：`/config` 的模型清單裡，樣子合格的模型名稱，最多 50 個；讀不到就是空的，指令照寫。
  - `dropped`：沒收進來的筆數。`hash`：`commands` 與 `models` 內容的雜湊，讀的一方可以拿來判斷有沒有變；`at` 不算在內。
- **什麼時候寫**：開窗或外掛重新載入、換模型、主迴圈每輪結束各看一次。每次都拿檔案裡的內容比，一樣就不寫；檔案被清掉或壞掉就補寫。
- **讀不到時**：讀清單丟錯、超過 3 秒、格式不對、一筆都不能用，都保留原本的檔，同一個原因在一個視窗裡只記一行。
- 換對話（`/clear`、`/resume`）後寫到新的檔；`/clear` 之後要到第一輪結束才有新檔，在那之前當作沒有清單。舊檔不刪，過期由讀的一方判斷。

## 第三期：來信輪次自動回信

由夥伴來信觸發的那一輪，做完時外掛自動把最後的回答寄回寄件人（#134）。本人（回信位址 `u:` 開頭）的信不整段自動寄，改走下面的區段（#4828）。

### 本人的話：`asn` 區段

- **寫法**：開頭行 ```` ```asn ```` 或 ```` ```asn <信件編號> ````，收尾是同樣或更多個反引號單獨一行；別的程式碼區段裡面的字不掃。
- **時機**：主迴圈的回答列一寫入（`session.append`、`door: response`）就寄；沒收尾的區段在本輪結束時寄到該段結尾。子代理的不寄。
- **不重寄**：只處理本輪進行中的列；寄過的列編號記在 `$.store`，接回對話、壓縮或重開不會再寄舊話。
- **寄給誰**：帶編號回那一封；沒帶回本輪最後一句本人的話；都沒有就寄給這個視窗最近一次的本人位址（記在 `$.store`）。還不知道位址就不寄，提醒改用 `asn_send`（asn-cli 沒有查本人位址的指令）。本人位址在認得出本人信時就記下：控制檔 submit 的 `mail` 欄位、帶本人抬頭的信（不論 `reply=yes` 或 `reply=no`）、代送（備用轉交）進來且認得出收發室的本人信都算。
- **重複**：同一輪同一收件人、去空白後內文相同（編號相同或有一邊沒給）的區段與 `asn_send` 只寄一次。
- **說明列**：控制檔 submit 打進來的本人話（不論有沒有 `mail`）與帶本人抬頭的信，在存下的那一列後面附「這句是擁有者從 ASN（手機）傳來的，他看不到終端」與寫法；鍵盤打的字不附。新格式（`[ASN_HEAD]` 開頭）的信標頭裡已經寫了怎麼回，不再附。
- **提醒**：沒回的本人信有背景工作或排程也照樣提醒一次，再沒回就寄一行通知。內文上限同下，超過截斷並寫「內容過長，已截斷」。

- **記下來信**：`turn.start`（主迴圈，子代理忽略）解析開頭文字。要 `[RELAY 來信]` 開頭、`trust=member|owner`，且 `reply=yes`，或有新版「【要回信】」行（帶回信位址與 id，優先於第一行的 `from`／`id`；舊版只有第一行也能用）。`reply=no`／`?`、寄件人含「收發室」、內文以「［收發室］」開頭、trust 不是 member／owner 的一律不記。使用者自己打字的輪次不記。整段輸入剛好是一包 `<pasted_content id="…">` 時先拆掉外層再解析，包裝前後另有字就不拆。本人信送進視窗時只剩內文（#3908），不走這條：認信資訊由 submit 的 `mail` 欄位另外帶進來，見下面 submit 那段。
- **代送的來信開一輪**：這一輪的文字若是跨工作階段的外層包裝，且包裝在最前面（前面最多一行引言）、裡面緊接 `[RELAY 來信]`，就照一般來信記下寄件人；不帶包裝的照舊。帶包裝的只認收發室送的（`from-name` 等於收發室視窗名：`ASN_MAILBOX_NAME`，沒設就用 `asn-cli send --whoami` 判定的節點組成 `<節點>-收發室`；併進當輪的代送列同一規則），其他工作階段的訊息不追蹤、不自動回寄。兩封以上一起開一輪時，都記進同一輪，整段回答不自動寄，照下一條逐封回。
- **忙碌時插進當輪的訊息**（`hooks/turns.ts`）：`prompt.submit` 帶 `turnId` 的本人輸入先記著；`session.append` 的 `queued_command` 列（或送出後同一輪又有工具跑完）才算真的併入。沒併入的照舊，等它自己那一輪；還在排隊的會一直記到真的出現為止（跨輪也認）。只有背景工作會讓夥伴信的提醒延後，排程不會；本人的信都不延後。併入後（一般打字、`reply=no`、代送的來信也算；代送列只認外層包裝後第一個抬頭，要回的列入逐封回）整段回答不自動寄給任何人，併入那一列附上指示，要 AI 用 `asn_send` 帶 `reply_to` 逐封回；做完還有沒回的，用 `$.prompt.submit` 提醒一次，再沒回就寄一則固定文字給各自的寄件人。中斷或出錯時直接各自寄那一行。同一位有好幾封時只寄一則，「這封信」改寫成「你傳來的 N 封信」。
- **本輪已回就不寄**：`asn_send` 的 `to` 等於寄件人、`room` 等於那封信的房間，或 `reply_to` 等於信件 id；或 Bash 的 send.mjs／asn send／asn-cli send 帶 `--reply-to <id>`／`--to <寄件人>`（成功才算）。
- **`turn.complete`（同一 turnId、主迴圈，只限夥伴的信）**：`answer` 且沒有背景工作／排程（`classic.Stop`）→ 把 answer 寄回（信頭有「房間編號」就 `--pair <編號> --reply-to <id>`；沒有房間、或房間那條確定沒寄出才 `--to <from>`，程式在 `hooks/rooms.ts`）；結尾是問句（`?`／`？`，或最後一句含嗎、呢、要不要、是否）→ `--reply` 並在內文前加「（對方在問）」，否則 `--no-reply`；跟同一位連續自動問超過 3 次時照寄、不再要對方回，並寫明先停在這裡；停過一次、或收到對方不是自動問的信（要不要回都算）就重新算；answer 為空寄「（這一輪沒有文字回覆）」；超過 20000 字截斷並註明。`aborted`／`error`／`refusal` → 寄一行「這封信的處理中斷了／出錯了／被拒答了」（`--no-reply`）。
- **簽章**：自動寄出走同一個 `buildSendArgv`，簽章守門照舊（一律成員身分）。寄信失敗吞掉，最多 `$.ui.log` 一行。
- **限制**：Stop 與 turn.complete 的先後沒保證，Stop 還沒到時最多等 0.6 秒。有背景工作或排程時整輪不寄，之後真正做完的那一輪若不是同一個 turnId（不是來信觸發）也不會寄；第一版不處理。【要回信】行格式已由 ASN 主線定案：第三行 `【要回信】回信位址=<位址> 信件編號=<id>：…`，只認這兩個欄位（值不含空白，遇空白或全形冒號結束）；第二行「寄件人：」說明含「收發室」也算系統信。

## 外掛控制檔（rename／model／command）

ASN 橋（`bridge/partner_ops.rs`，格式見 `docs/design/PARTNER-OPS.md` 第八節）要改這個視窗的名字或模型時，寫 `~/.asn/control/<sessionId>.json`：`{"id","op":"rename"|"model","arg","at"}`。

- **偵測**：`session.start` 先讀一次記下啟動時就在的 submit，之後每 1.5 秒讀一次（`$.clock.every`）；啟動那次拿不到家目錄／視窗編號就下一輪重讀（這時輪詢本來也讀不了控制檔，不設上限）、JSON 壞掉也下一輪重讀，記好之前不處理任何請求（JSON 連續三次壞掉才照沒有舊請求處理並記 log）；讀檔失敗會立刻重讀一次，兩次都失敗照檔案不存在（檔案不存在時讀取就是丟錯、訊息格式不保證，分不出暫時讀不到：若舊請求剛好兩次都讀不到、之後輪詢讀到了，可能被當新請求送出，這是已知取捨）；重讀窗口內才到的新請求會被記成啟動時就在的、回 `ok:false` 不送，橋會當待確認；檔案不存在、sessionId 不是英數／`-`／`_`（≤128）一律安靜忽略。
- **執行**：`rename` → `$.command.run({ command: 'rename', args: arg })`；`model` → `command: 'model'`。完成後在狀態檔加 `control: {id, ok, detail}`（id 原樣回傳、detail 中文 ≤200 字），其餘欄位照舊，之後的狀態更新也會保留這個欄位。
- **command**（從手機傳 / 指令）：`{"id","op":"command","command","args","at"}`，`command` 只收 `[A-Za-z0-9:_-]{1,64}`（不含開頭斜線），`args` 可空、≤2000 字、不含控制字元；用 `$.command.run({ command, args })` 執行，成功時 `detail` 放指令輸出文字（保留換行，截 1500 字；沒有輸出寫「已執行 /指令」，切換模型寫換成哪個）。輸出依序取：回來的 `text`、回來的 `context`（`/context` 這類給 AI 看的那份）、Claude 另外寫進對話的 `<local-command-stdout>`（會開畫面的指令，例如 `/effort`、`/model`、`/rename`，回來是空的；只認自己這一筆 `<command-name>` 之後的，最多等 0.5 秒）。視窗沒有這個指令回 `ok:false`「這個視窗沒有 /指令 這個指令」，其他拒絕帶原因。只有本人簽章、以 / 開頭的信會被電腦端轉成這種控制檔。
- **submit**（本人的信，#3329、#3908）：`{"id","op":"submit","text","at","mail"?}`；`text` 是要送進對話的字：外掛回報 `mailFormat: 2` 時是標頭、守則、內文三段（#9005），舊外掛只給內文，要回覆的信另帶 `mail: {"from","id"}`（回信位址與信件編號，格式不合法就拒絕不送）；送出前先用 `turns.expect` 把認信資訊記下，之後那一輪（或忙碌時併進當輪）靠內文對回這封信，自動回信與逐封提醒照舊；不用回覆的信不帶 `mail`、不記。送出被引擎丟掉或出錯就忘掉這份紀錄。文字照代送貼上的規則清理（CRLF／CR 換成 LF、只留 Tab 與換行、去結尾換行、清理後空白拒絕、上限 12288 位元組）；固定用 `$.prompt.submit({ text, wait:false, asUser:true })`，控制檔裡的 `wait`、`asUser` 一律忽略（`asUser:false` 不會被當成來信、不會自動回信）。送出後 poll 立刻處理下一筆（不等 submit 回來，忙碌時它可能要等整輪），結果之後才寫進 `control`：`detail` 是 `submit ms=<毫秒> wait=false asUser=true next=resolved`，被引擎丟掉是 `next=drop reason=…`、丟錯是 `next=error …`，這兩種 `ok:false`。同時可以有多筆在飛。送出前控制檔已不在或換了 `id` 就不送；外掛重新載入前就寫好的 submit（啟動時已在控制檔裡的那筆）不重送，直接回 `ok:false`；啟動後新到的不比 `at` 與啟動時間，電腦時鐘往回撥也照送。這種信不經過 `prompt.submit` 掛鉤，自動回信靠送出前記下的 `mail` 認信資訊，不靠文字抬頭。
- **規則**：`at` 超過 2 分鐘的忽略；同一個 `id` 只執行一次；op 不認得、arg 空白／含控制字元／rename 超過 100 字／model 格式不合法 → `ok:false` 帶中文說明，不執行。外掛不刪控制檔（橋會刪）。
- **忙的時候先等著**：狀態是 `busy`、`waiting_user` 時先不把指令交給 Claude（交出去就收不回來，外掛自己下的指令也不會經過自己的 `command.run` hook）；每次輪詢與一輪結束時再看，閒下來、同一份請求也還在才執行，等著的不受 2 分鐘限制。橋逾時會刪控制檔，不在就不執行、不寫結果。
- **橋放棄等待**：已經開始執行無法取消的，跑完發現控制檔不在照樣寫 `control`，`detail` 開頭加「（橋已放棄等待）」。切換模型（`model` 與聊天傳的 `/model 參數` 都一樣）執行前後各讀一次目前模型比對：有變才算切成；沒變時看 Claude 的回覆：有回話、又沒說換成（「Set model to」），就寫 `ok:false` 與「沒有切換模型」並帶原因，原文寫進 log，同一家族的另一版、認不出家族的型號都一樣；例外是打的正是目前型號的全名、Claude 說「Kept model as」，算成功（只打簡稱 `opus` 仍算沒有切換）。Claude 沒有回話時，要求的家族（haiku／sonnet／opus／fable）與目前不同也算沒有切換。模型讀不到就看回覆原文：說換成了算成功，說維持原樣算沒有切換；沒有回話但換完讀得到，就跟要的那個比。這樣還是看不出來（含模型沒變、沒有回話、又認不出家族），寫 `ok:false` 與「無法確認有沒有切換模型」，有回話就接「，Claude 說：…」，不冒充成功。橋放棄等待與否都一樣。
- **心跳**：狀態檔沒有變化時，計時器定時重寫一次：`at` 換成現在、上下文用量重讀一次（其餘欄位照上次寫出去的內容）。忙碌（`busy`）時每 30 秒一次——一輪可以跑很久、用量一路長到壓縮，橋靠這個數字在快滿時叫夥伴交接；其餘狀態每 5 分鐘一次，讓收發室不會把閒置超過 30 分鐘的視窗當成沒外掛。用量重讀不到就不寫那一欄，不拿上次的數字冒充現在的。還沒寫過狀態、或寫入失敗沒留下內容就不重寫。
- **選填欄位**：狀態檔另有 `model`（`$.session.model()`）、`context: {used, limit, percent}`（`$.session.usage()`）與 `ctxAt`（那個用量是什麼時候讀的，毫秒；每次寫檔與心跳都重讀，記的是讀之前的時刻），拿不到就不寫。沒有 `ctxAt` 的是舊版外掛，橋不信它的用量新舊。
- 程式在 `hooks/control.ts`，測試在 `hooks/control.test.ts`。

## 限制

- Bash／PowerShell 守門以命令字串判斷（含 `--to` 且無 `--reply`／`--no-reply` 旗標字樣），內文剛好含有這些字樣會放行；這是提醒用的守門，不是安全邊界。
- 後續：第二期收件匣面板與身分段、第三期轉交改由 mod 收；詳見 #134。

## asn 技能與開窗提示

讓沒有 ASN 原始碼的電腦上的 Claude 也知道怎麼用收發室。

- **`skills/asn/SKILL.md`**：收信格式與信任等級（owner／member）、`asn-cli` 各子命令、回信要回 `from=` 完整位址、查版本的方法。技能的說明文字每個視窗都會列出，Claude 自己會判斷何時讀。
- **`skills/asn/CHANGELOG.md`**：不在 repo 裡，打包時把 `app/CHANGELOG.md`（ASN 版本更新記錄的唯一來源）帶進這個位置（`tauri.conf.json` 的 `bundle.resources`），所以更新說明跟著 ASN 發版自動更新，不用另外維護。
- **開窗提示**：`session.start` 用 `$.session.append` 附一則系統提示「這台裝了 ASN x.y.z，看 asn 技能」。附不上（例如引擎說沒有對話可附）只記一行 log，不影響開窗。

## 開發

```
claude plugin validate plugins/claude-mod
claude plugin test plugins/claude-mod
```

寄信與來信解析的純邏輯在 `hooks/lib.ts`，視窗狀態檔邏輯在 `hooks/status.ts`，指令清單檔在 `hooks/commands.ts`；測試在 `hooks/asn.test.ts`、`hooks/block.test.ts`、`hooks/status.test.ts`、`hooks/reply.test.ts`、`hooks/control.test.ts`、`hooks/turns.test.ts`、`hooks/queued.test.ts`、`hooks/commands.test.ts`。
