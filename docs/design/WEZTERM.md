# 0.2.0：ASN 開的視窗全部改用 WezTerm，第 2 格固定按鈕

擁有者 2026-10-30 定案（群組 #1669，取代 #1664）：ASN 開的視窗全部改用 WezTerm（Windows 安裝檔已帶 wezterm，直接用那份）；claude 也要有「在等你回答」提醒與代答；對話視窗上排第 2 格固定按鈕（狀態表、用詞、跨設備）整包進 0.2.0。藍圖 todo-next-15q。

本文件只定設計，不含程式。分工：asn雯 主筆；第五節遠端指令／後台由 asn西川 撰寫。行號以 main 1fb4934c 為準，路徑省略 `app/src-tauri/src/`。

> **現況（#3110，#4088 文件同步）**：Windows 已拿掉 WezTerm 視窗程式，只留終端服務。終端服務開著時新開的夥伴開在共用終端服務（mux）裡，關掉或開不起來退回一般終端，不再開 WezTerm 視窗程式；安裝檔只附指令工具與終端服務（`wezterm.exe`、`wezterm-mux-server.exe` 等），不附 `wezterm-gui.exe`、`libEGL.dll`、`libGLESv2.dll`（#4083、#4087 已完成）。舊版各自一扇視窗的夥伴只剩相容碼：集中的相容碼在 `app/src-tauri/src/launch/old_window.rs`（#4085），其餘散在各檔的相容碼看 #4276，保留期限也看 #4276，集中的那支已登記在[退場清單](../退場清單.md)；本機看畫面的外部檢視去留與驗收看 #4084。下面的第〇節「先講現況」寫的是 #3110 之前的現況，跟現在的行為矛盾（例如原生主控台開窗），第一節「開視窗的每條路改走 WezTerm」與第十二節開關敘述也是 0.2.0 當時的歷史設計，都已被 #3110 取代，不要照它們理解現行 Windows 行為。沒有逐節標明的章節不要當現行行為：未標記者不代表仍是現行，現行行為以這段註記、程式與設定頁為準。

## 〇、先講現況（跟直覺不一樣的地方）

- **ASN 現在開視窗根本不走 Windows Terminal。** #476 之後，Claude 夥伴一律用原生主控台開：`Start-Process conhost.exe "powershell.exe -NoExit -EncodedCommand …"`（`launch/local.rs:338-394`）。承載的 PowerShell 設標題、跑指令，結束後印「[ASN] 程式已結束」並停住（`local.rs:264-290`）。
- 跟 WT 有關的只剩三處「辨識」程式：`in_windows_terminal`（`vendors/claude/claude_switch.rs:295`）、`Plan._in_wt`（只記錄，`claude_switch.rs:530`）、`find_for` 的 WT 分支（`launch/console_resolve.rs:158-168`）。
- pi 已經先試自帶 WezTerm，開不起來或要背景開才退回原生主控台（`vendors/pi/pi_term.rs:53-69`）。agy／grok 的終端（#286）本來就是 WezTerm。
- 所以這次實際要換掉的是「原生主控台＋承載 PowerShell」這條路；「沒裝 WT」本來就不影響（見第八節）。

## 一、開視窗的每條路改走 WezTerm

> 歷史設計，已被 #3110 取代：現行 Windows 不再開 WezTerm 視窗程式，終端服務開著時夥伴開在服務裡、關掉或開不起來退回一般終端（見開頭現況註記）。本節留作當時設計紀錄，舊視窗只剩相容碼（集中的在 `old_window.rs`，其餘散在各檔看 #4276）。

### 1.1 收斂成一個開窗點

所有原生主控台的路最後都進 `local::start_window` → `start_window_env` → `start_window_windows`（`local.rs:209`、`214`、`338`）。改法是只換最底層：Windows 上 `start_window` 改呼叫自帶 WezTerm（`launch/wezterm.rs` 的 `start_in_workspace_clean`，`302-356`），上層各條路不用各自改。

| 路 | 進入點 | 改法 |
|---|---|---|
| 開新夥伴（本機） | `partner_launch_local`（`local.rs:11`） | 參數照舊由 `build_spawn_spec` 組（開新夥伴一律是新對話，不依名字接舊的）；開窗改走 WezTerm |
| 開新夥伴（手機／遠端） | `bridge/launcher.rs:192` → `start_remote_window`（`local.rs:132`） | 同上 |
| 接回對話（喚醒） | `bridge/partner_ops.rs:1342 resume` → `switch::real_launch` | 同上；`--resume <sid> -n 名字` 不變 |
| 換模型重開、改名退路 | `switch::run_with`（`claude_switch.rs:577`）、`partner_ops.rs:1227 reopen` | 關舊（見 1.3）後開新，開窗走 WezTerm |
| 接班換手 | `partner_ops.rs:1472 handover` → `reopen` | 同上 |
| pi | `pi_term.rs` | 已是 WezTerm 優先；退路改成跟 claude 同一套（1.4） |
| 背景／前台切換 | `console_resolve::find_for`（`126`） | 用既有的 WezTerm 分支（`136-142`：往上找得到 ASN 自己開的 `wezterm-gui`、且只擁有一扇視窗才切） |

### 1.2 視窗怎麼記住、怎麼判斷「ASN 開的」

- 每開一扇就寫進既有的對照表 `data_dir/wezterm-terms.json`（`launch/term.rs:164-180`、`206`、`1456`），新增 `kind: "claude"` 與 `session_id`。GUI pid＋建立時間已經在表裡。
- Claude 的身分照舊靠 `~/.claude/sessions/<pid>.json`（`console.rs:41-85`）。
- 「ASN 開的」改成：claude pid 往上找到的 `wezterm-gui` 在對照表裡、且建立時間相符。取代現在解開 `-EncodedCommand` 找字串的 `is_asn_host_cmdline`／`asn_host_of`（`claude_switch.rs:256`、`520`）。這兩個留到過渡期結束（第三節）。

### 1.3 關閉

- 沒了承載 PowerShell，`close_session`（`claude_switch.rs:542`）對 WezTerm 視窗改成：先結束 claude 那棵（`kill_set_with`，`claude_switch.rs:308-340`），再用 `WezTerm::stop`（`wezterm.rs:483-495`，建立時間對不上就不動）收掉那個 GUI。不送 `WM_CLOSE`。沒有承載殼以後 host 變成 None，`polite` 跟著變 false（`claude_switch.rs:543`），這是預期行為。
- 只動對照表裡、建立時間相符的那一個 GUI；不認得的一律不關。

### 1.4 背景開、程式結束後的畫面

- WezTerm 沒有隱藏啟動參數。背景開改成：開完立刻對那扇視窗 `ShowWindow(SW_HIDE)`。會不會閃一下要實測（第九節第 1 點）；閃得明顯就改「開在螢幕外再隱藏」。
- 程式結束後視窗要留著讓人看最後畫面：在 ASN 自己的設定檔 `data_dir/wezterm-term.lua`（`term.rs:315-325`）加 `exit_behavior = "Hold"`。不再包一層 PowerShell，程序樹保持 `wezterm-gui → claude`（中間是否多一層 OpenConsole 要實測，`find_for` 的 8 層上限夠不夠一起驗）。

### 1.5 退場與保留

- **退場**：`start_window_windows` 的 conhost 腳本與 `window_launcher_args(_env)`、`build_window_script(_env)`、`parse_launcher_output`（`local.rs:244-333`）；`post_close` 送 `WM_CLOSE` 那段（`claude_switch.rs:871`）；`launch/config.rs:284-286` 斷言「必須用 conhost」改寫成「Windows 開窗走 WezTerm」。
- **`config.rs:283` 的 env_clear 斷言不能拿掉**：它要求 `local.rs` 三個開視窗路徑都 `env_clear`。改走 WezTerm 後，環境由 `wezterm.rs:117` 的 `env_clear().envs(env)` 處理，env 要由呼叫端先過 `child_env`（同 `pi_term.rs:75`）。斷言改寫成「Windows 開窗走 WezTerm、傳進去的環境經過 `child_env`」，**WezTerm 開窗與退路主控台兩條都要涵蓋**，免得 `ASN_RELAY_KEY` 等金鑰類變數漏進 claude 視窗。
- **過渡期保留、第 4 階段才拿掉**：`is_asn_host_cmdline`／`asn_host_of`、`find_for` 的傳統主控台與 WT 分支、`in_windows_terminal`／`Plan._in_wt`。
- **只當退路**：自帶 WezTerm 找不到或開不起來時，照舊開原生主控台（同 pi 現在的做法），畫面提示一次「內建終端開不起來，改用一般終端」。
- **順帶修**：`locate_with`（`wezterm.rs:164`）只看檔案存不存在，`build.rs:8-21` 的空檔占位會被當成可用；改成大小為 0 就當找不到。

### 1.6 `console_resolve` 與 `wt_launch` 的去留

- `console_resolve`：保留。WezTerm 分支是新主路；主控台與 WT 分支只為辨識舊視窗。
- `wt_launch`：main 上已無這個函式（#476 拿掉），沒有要退場的 WT 開窗程式。

## 二、claude 在 WezTerm 裡的忙閒、「在等你回答」與代答

### 2.1 忙閒

- 主依據照舊：外掛狀態檔 `~/.asn/status/<sessionId>.json` 與 sessions 的 status（`claude_switch.rs:234 is_idle`）。比讀畫面可靠，也不用為 claude 調畫面規則。
- 畫面只用在「在等你回答」與代答前的重讀。

### 2.2 「在等你回答」

- 觸發：外掛已經掛 hook，加回報「等你回答」（權限詢問、信任詢問、選單）寫進狀態檔；沒裝外掛的視窗才每 5 秒讀一次畫面（`get_text`，`wezterm.rs:437`）判斷。
- 判斷：`classify_prompt`（`term.rs:1312`）加 claude 專用規則（權限詢問的 1／2／3 選項、信任資料夾、AskUserQuestion 選單）。規則依實機截樣寫，截樣存測試資料。
- 提醒：沿用現有 agy／grok 的「在等你回答」提醒（名單標記＋通知），不另做。

### 2.3 代答（沿用 term.rs 的審查約束，一條不放寬）

1. 只經 UI 確認：電腦版名單（`ui/pages/list/list.js:1063`、`1094`）或手機確認流程（`term_remote.rs` 的 `offer_*`／`local_confirm_*`）。AI 夥伴的信不能觸發代答。
2. 送前重讀畫面：提示還在、種類相符、選項合法才送（`answer`，`term.rs:611-654`）。按鍵只從固定對照表產生（`term.rs:1160-1184`）。
3. 資料夾授權：要有授權記錄才可代送（`confirm_send`，`term.rs:425-448`、`656-674`）。

### 2.4 profile 白名單怎麼放寬

- 現在 `resolve_command`（`term.rs:934-960`）只收 agy、grok，測試 `term.rs:1848-1854` 明擋 claude，怕啟動設定裡的 claude 被這條路直接執行。
- 放寬方式：**「依 profile 開終端」那條路不收 claude**（名單「＋」的進階終端照舊只有 agy／grok）。claude 視窗一律由 1.1 的開窗點開，開完把 `kind: "claude"` 寫進對照表；忙閒、等你回答、代答這些「對已開視窗的操作」才認 claude。
- 認領（`term.rs:1018-1020`）加 claude，但只認對照表裡、建立時間相符的那扇。
- 測試 `term.rs:1848-1854` 保留「依 profile 開不准 claude」，另加「對照表裡的 claude 視窗可讀畫面、可代答」。

## 三、舊版開的視窗怎麼過渡

- **升級不砍任何視窗。** conhost 視窗是獨立程序，ASN 更新重啟不影響它們；新版不主動關、不主動搬。
- 新版仍認得舊視窗：`asn_host_of` 判為「ASN 開的（舊式）」，前後景照舊用 `ConsoleWindowClass`；名單、管理選單照常。
- 舊視窗下一次被重開（換模型、接回對話、接班、改名退路），新的那扇就開在 WezTerm。不另做「一鍵搬過去」。
- 舊式視窗不提供「在等你回答」與代答（沒有畫面可讀），第 2 格照常是切到背景／叫回前台。
- 第 4 階段（0.2.x 之後、至少隔兩個版本）才拿掉舊式辨識；拿掉前那台電腦若還有舊式視窗，就會被當外部，可用「接手管理」接過來。

## 四、接手管理

### 4.1 拿得到什麼

- 這台電腦讀得到：`~/.claude/sessions/<pid>.json` 有 **claude 程序本身的 pid**（原生版 claude.exe、npm 版 node.exe，不是殼）、cwd、sessionId（`bridge/roster.rs:178-200`）。外掛狀態檔沒有 pid、cwd（`plugins/claude-mod/hooks/status.ts:12-25`）。
- **後台與別台拿不到**：名單只送 name、status、cwd 最後一段、engine…（`roster.rs:297-332`，後台白名單 `supabase/functions/_shared/roster.ts:5`），也沒有欄位分辨外部或 ASN 開的。
- 所以：在哪台按都一樣，**實際判斷與執行都在夥伴所在那台**；別台只需要多一個旗標決定顯示哪個字（4.4）。

### 4.2 流程（在夥伴所在那台執行）

1. 依名字找 sessions 裡活著的那筆；必須是外部（不在對照表、`asn_host_of` 也不是）。記下 pid、sessions 檔的 `startedAt`、程序實際建立時間（`heartbeat::process_started_ms`，`heartbeat.rs:89`）、sessionId、cwd。
2. 要閒置：忙就回「對話進行中，等它閒置再接手」。
3. cwd 要在 `cwd_allow` 允許清單（同接回對話）；不在就反灰寫「這個資料夾沒有允許」。
4. 預檢：自帶 WezTerm 在、參數組得出來（`resume_argv`，`partner_ops.rs:1580`）、sid 對應的對話紀錄檔存在。預檢不過就不關任何東西。
5. **先關後開**：三項全過才結束 claude 那棵，任一不符或查不到就中止、不關：
   - ① 程序映像是 claude.exe 或 node.exe；
   - ② `startedAt` 與程序實際建立時間相符（**嚴格版**：缺欄位、查不到一律不關）。另寫一個判斷，**不重用** `roster::same_process`（`roster.rs:208`），它是「查不到就當同一個」，方向相反；
   - ③ 結束前再讀一次建立時間，跟第一次相同。

   結束用 `close_session` 並**寫死 `polite=false`**（`claude_switch.rs:543`：true 會先送關閉訊息，外部視窗會連使用者的終端一起關）。只結束 claude 與子程序，**使用者的終端視窗與殼留著**（`claude_switch.rs:542-566`）；等程序真的結束。
   測試：`startedAt` 缺欄位不關；建立時間不符不關；外部視窗接手時不送關閉訊息。
6. 在同一個資料夾開 WezTerm：`claude --resume <sid> -n <原名>`，寫進對照表。之後就是 ASN 開的視窗。
7. 第 6 步失敗：回報「已關掉原本的，接手沒開起來」，夥伴變離線，第 2 格變「接回對話」可以再試；對話不會丟。

### 4.3 為什麼先關後開

- 「先開再關」會讓兩個程序同時 `--resume` 同一段對話：Claude Code 是共寫同一份紀錄還是另開，未知；而且同名、同 sid 兩筆時 `find_target` 直接失敗（`partner_ops.rs:891`），接回對話的防呆也會擋（`1356-1361`）。
- 先關後開、且預檢通過才關，最壞情況是「變離線、按接回對話」，跟現有 pi 接手（`partner_ops.rs:603-683`）同一個順序。
- 領隊定案（#1677）：先關後開；5.5 遠端 `adopt` 的電腦端順序與本節一致。

### 4.4 確認框與別台顯示

- 確認框（#1677 定案，寫實際行為）：「會結束你原本視窗裡的 claude，改由 ASN 的視窗接著同一段對話。原本的終端視窗會留著。」
- 名單加一欄 `managed`（`asn`／`self`，第 2 階段做；「支援的動作」清單留到第 3 階段，見 5.6），比照 `hidden` 的加法（`roster.rs:297-317`、`roster.ts`、migration 仿 `20261026000000_roster_hidden.sql`、`ui/lib/roster/roster.mjs:104-112`）。舊版電腦不送 → 別台顯示反灰「請先更新那台」。
- 判斷盲點：npm 版 claude 外面多一層 node、或使用者自己用 WezTerm 開，`asn_host_of` 可能判錯；改用對照表後只會把「不認得的」當外部，不會把外部當成 ASN 開的。要實測（第九節）。

## 五、跨設備遠端指令（asn西川）

### 5.1 原則：不開新通道，沿用「遠端管理夥伴視窗」

現有的遠端管理（手機「⋯」選單下令 → 後台 `asn_relay_partner_op` 排進 `relay.partner_ops` → 敲目標電腦門鈴 → 電腦端 `bridge/partner_ops.rs` 取走、再驗一次、執行、回報 `partner_op_result`）已經有完整的簽章、授權、忙碌、限流與稽核。第 2 格按鈕的跨設備動作**全部走這一條**，只加動作，不另開路。理由：簽章與授權審過一次就好，新動作不會多出新的繞過點。

### 5.2 動作對照（第六節狀態表 → 後台動作）

| 第 2 格按鈕 | 後台動作 | 狀態 |
|---|---|---|
| 接回對話 | `resume` | 已有，不動（原「喚醒」鈕併進來，只換字） |
| 恢復運行（內建通道被停掉） | `restart` | 已有，不動（只換字） |
| 停止運行（內建通道運行中） | `close` | 已有，不動（電腦端 ACP 分支原本就是「結束工作者程序、名單顯示已停止」，只換字） |
| 切到背景／叫回前台 | `window`（新） | 新增 |
| 接手管理 | `adopt`（新） | 新增 |

`close` 對 Claude 視窗仍是「關閉視窗」，只是第 2 格不再給 Claude 視窗這顆按鈕（它們只有切背景／叫回前台、接回對話）；「管理」選單裡原本的關閉項不變。

### 5.3 簽章與權限（四層，新動作一律照舊，不放寬）

1. **Edge `relay`**：`requestPartnerOp` 沒有本人簽章（`signedUser` 為空）在打資料庫前就回 401；`PARTNER_OPS` 清單加入 `window`、`adopt`，`parsePartnerOp` 只留該動作用得到的欄位，其餘丟掉。
2. **資料庫函式 `asn_relay_partner_op`**（security definer，ACL 維持只有 `postgres`、`service_role`）：
   - 呼叫節點與目標節點都要是簽章者名下、同租戶、狀態 active，否則 `forbidden`／`not_found`；
   - 目標名字 5 分鐘內要在名單上，否則 `not_found`（這同時擋掉「電腦離線」，畫面灰掉寫「電腦離線」）；
   - 收發室與 ASN 自己的視窗一律 `protected`；
   - 目標電腦沒開「允許我的其他設備替你的電腦開新夥伴」（`launcher` 為空）回 `no_launcher`，畫面灰掉寫「未開遠端」；
   - 同一視窗有未完成的操作回 `busy`；每台電腦每小時最多 30 次，回 `rate_limited`。
   新動作要同時改兩處：動作白名單（函式內的 `p_op not in (...)`）與資料表的 `partner_ops_op_check`，用新的 migration 重寫函式、放寬檢查；比照 `20261028210000` 的做法，部署前先和線上定義逐字比對。
3. **電腦端 `partner_ops.rs`**：`KNOWN_OPS` 加入兩個新動作；`execute` 一開頭照舊再驗 `allow_remote_launch`（非 `info` 一律要）；ASN 自己的視窗與收發室再擋一次（`protect`）。**所有決定關誰、開哪個資料夾、用什麼指令的資料一律在這台電腦本機取得，遠端請求只帶「視窗名字」與下列的少數欄位**（延續 `launcher.rs` 的原則：指令一律來自本機）。
4. **稽核**：每筆都寫內建收發室 log 與該夥伴的往來記錄（誰下令、何時、做了什麼、結果），新動作的 `what()` 要有中文描述。

### 5.4 新動作 `window`：切到背景／叫回前台

- 欄位：`to`，只能是 `front` 或 `back`。**用目標狀態，不用「切換」**：兩台設備同時按、或連按兩下，結果仍是同一個狀態，不會互相抵消。
- 電腦端：找到該夥伴的 WezTerm 視窗（第一～三節定義怎麼認），要求切到指定狀態；已經在該狀態就直接回 ok（冪等）。找不到視窗回 `failed`「找不到這個視窗」，第 2 格畫面不再顯示這顆（回到灰色「檢查中…」重查）。
- 風險低（不關程序、不丟對話），但仍受上述全部閘門約束，因為它會動使用者螢幕上的視窗。
- 舊版（尚未改走 WezTerm、還是 WT／主控台）開的視窗：升級過渡期的處理見第三節；電腦端若這個視窗不是 WezTerm 管的，回 `failed`「這個視窗還不能這樣切」，不猜。

### 5.5 新動作 `adopt`：接手管理（會結束對方原本視窗裡的 claude）

這是整批裡**唯一會結束程序**的動作，所以限制最嚴。領隊在 #564 定案：順序、確認框、判斷條件都與第四節一致（先關後開），這裡只補遠端獨有的部分。

- 欄位：只有視窗名字與 `confirmed`（必須是 `true`）。**遠端請求不帶 pid、session id、資料夾**：這三樣由目標電腦本機從 `~/.claude/sessions/<pid>.json` 讀取（見 4.1）；讀不到就回 `failed`「讀不到這個視窗的對話或資料夾」，第 2 格灰掉寫原因，**不猜**。
- `confirmed` 由下令那台設備的確認框產生，框內文字與 4.4 相同（「會結束你原本視窗裡的 claude，改由 ASN 的視窗接著同一段對話。原本的終端視窗會留著。」）；缺少或不是 `true`，Edge 就回 `bad_request`，不打資料庫。這是為了防止誤觸，不是安全邊界（安全邊界仍是本人簽章＋電腦端開關）。
- 電腦端的順序**就是 4.2 的七步**（先關後開），不另寫一套：讀 sessions 檔 → 要閒置 → cwd 在 `cwd_allow` → 預檢（自帶 WezTerm 在、`resume_argv` 組得出來、**sid 對應的對話紀錄檔存在**）→ 全過才關 → 開 WezTerm 接回。預檢任一不過，不關任何東西。
- 「可以關」的判斷（嚴格版，另寫，**不直接重用** `roster::same_process`，那個是「查不到就當同一個」，方向相反）：按下時讀 sessions 檔的 pid，必須同時滿足
  1. 程序映像是 `claude.exe` 或 `node.exe`；
  2. `startedAt` 與程序實際建立時間相符（`startedAt` 缺欄位或讀不到建立時間，一律不關；#1680 取代原「早於 sessions 檔寫入時間」）；
  3. 結束前再讀一次建立時間，與第一次相同。
  任一不符就中止、不關。防的是 claude 已結束、sessions 檔殘留、pid 被別的程式重用。建立時間不另存狀態，遠端也不傳。
- 關的方式：呼叫 `close_session` 時**寫死 `polite=false`**（不經 `host.is_some()` 推導）。polite 為 true 時會先對目標送關閉訊息，外部視窗收到會連使用者的終端一起關；我們只結束 claude 那個 pid 與其子程序，使用者的終端視窗與殼留著。不比對名稱、不整批結束。
- 回報分階段：`stage:closing`（結束原本的 claude）、`stage:opening`（開 ASN 的視窗），沿用現有階段格式，畫面依它顯示中文。
- 失敗與結果：
  - 預檢不過或判斷不符：`failed`，原視窗原封不動；
  - 已關掉原本的、但 WezTerm 沒開起來：`failed`「已關掉原本的，接手沒開起來」，夥伴變離線，第 2 格變「接回對話」可再試，對話不會丟（同 4.2 第 7 步）；
  - 結束後等不到程序消失：`unconfirmed`，不重試、不改用強制結束。

### 5.6 版本相容與灰態

- 先部署後台（migration＋Edge），再發新版 ASN。舊版 ASN 收到 `window`／`adopt` 會回「這個版本的 ASN 不認得這個動作」（現有行為），不會執行。
- 分階段（領隊 #564 定案）：第 2 階段先做名單 `managed` 欄（決定顯示「接手管理」還是別的字，見 4.4）；「支援的動作」清單**留到第 3 階段**做遠端時再加。清單若要動名單回報格式，就退回「按了才失敗＋寫原因」（現有行為，舊版回「不認得這個動作」），不為它擴張格式。有清單之後，沒有該動作的目標，第 2 格灰掉寫「對方版本太舊」。
- 灰態用詞對照（滑過寫原因）：`no_launcher`＝未開遠端；`not_found`／`device_offline`＝電腦離線；名單還沒回＝檢查中…；`busy`＝已有操作進行中。
- 手機本身沒有 ASN 開的視窗，只當下令端；目標是手機時第 2 格不顯示。

### 5.7 測試與審查

- Edge：`partner_ops_test.ts` 加新動作的格式檢查、沒簽章回 401、`confirmed` 缺少回 `bad_request`。
- 資料庫：pglite 測試涵蓋新動作的各個拒絕分支（他人節點、跨租戶、離線、未開放、保護名單、忙碌、限流），並做還原驗證（把新 migration 的檢查拿掉，測試必須變紅）。
- 電腦端：假的作業系統介面測 `adopt`——
  - 順序是先關後開，預檢任一不過（含對話紀錄檔不存在）不關任何東西；
  - 嚴格判斷：映像不是 claude／node 不關、`startedAt` 與實際建立時間不符不關、`startedAt` 缺欄位不關、結束前第二次讀到的建立時間不同不關；
  - 外部視窗接手時傳 `polite=false`，不送關閉訊息；
  - 關掉後 WezTerm 沒開起來回 `failed` 並寫明原因；結束後等不到消失回 `unconfirmed`；
  - `allow_remote_launch` 關閉時不執行。
- 動到「關程序」與 security definer 函式的部分，依慣例由 asn真 最後審；部署 migration 前先比對線上定義並在群組公告。

### 5.8 待第四節確認的前提

第四節已查證：sessions 檔有 claude 程序本身的 pid、cwd、sessionId，別台與後台拿不到，所以判斷與執行都在夥伴所在那台（4.1）。拿不到其中任一項的條目，這顆按鈕灰掉寫原因，本節其餘（`window`、換字）不受影響。

## 六、第 2 格固定按鈕：狀態表與用詞

字一律四個字；群組不放這格。

| 夥伴種類 | 狀態 | 按鈕 | 做什麼 |
|---|---|---|---|
| 外部（自己開的 claude） | 在線 | 接手管理 | 第四節 |
| ASN 開的視窗 | 在線、前台 | 切到背景 | 隱藏視窗 |
| ASN 開的視窗 | 在線、背景 | 叫回前台 | 顯示視窗 |
| ASN 開的視窗 | 離線 | 接回對話 | 現在的喚醒 |
| 內建通道（ACP） | 運行中 | 停止運行 | 現在的關閉 |
| 內建通道（ACP） | 已停止 | 恢復運行 | 現在的重開 |

反灰（滑過寫原因，20 字內）：「未開遠端」（那台沒允許遠端管理）、「電腦離線」、「檢查中…」；外部但不在線、或舊版電腦沒送 `managed` 時寫「請先更新那台」。

- 跨設備：夥伴在別台（含從手機按）時一樣顯示上表，經遠端管理送到那台執行（第五節）。手機的 `barSlots` 第 2 格（`ui/lib/chat/actionbar.mjs:120`，現在一律反灰）改成照上表。
- 用詞一起改：「管理」選單、名單右鍵、手機「⋯」：喚醒→接回對話、重開→恢復運行、ACP 的關閉→停止運行（`ui/lib/partner/partner-ops.mjs:17`、`93`；`actionbar.mjs:99-100`、`292`；`ui/pages/list/list.html:281-288`；`ui/lib/partner/partner-launch-ui.mjs:135`；對話框 `ui/lib/partner/partner-ops-ui.mjs:63-100`）。
- 舊的「把這台電腦上開著的終端納入管理…」（`actionbar.mjs:202-212`）由接手管理取代；名單「＋」裡的「ASN 開的終端（進階）」照舊。

## 七、分階段與發版

每階段單獨可發，前一階段不依賴後一階段。版本號暫定 0.2.0-rc.1～rc.4，全部完成發 0.2.0；預發版號在官網更新與 Play versionCode 的換算要先確認，不行就改用 0.1.113～0.1.116。

| 階段 | 內容 | 動到 | 需領隊親審 |
|---|---|---|---|
| 0.1.112（已排） | 電腦端白名單補 restart、remove＋防漏測試 | Rust | — |
| 第 1 階段 | 開窗改走 WezTerm（1.1～1.5）、舊視窗辨識保留、退路、`locate` 大小檢查 | Rust | 啟動參數、關程序 |
| 第 2 階段 | 第 2 格固定按鈕（本機）、用詞全改、接手管理（本機）、名單 `managed` 欄 | 前端、Rust、migration | 關程序 |
| 第 3 階段 | 遠端：前後景、接手管理新 op；手機第 2 格 | 前端、Rust、後台、migration | 遠端指令 |
| 第 4 階段 | claude「在等你回答」與代答（第二節） | 外掛、Rust、前端 | 代答約束 |
| 之後 | 拿掉舊式主控台辨識（第三節） | Rust | — |

一次只跑一個 Rust 建置；後台與 migration 先比對線上再套、附回復檔。

## 八、沒裝 Windows Terminal 的電腦

- ASN 開視窗本來就不靠 WT（第〇節），改 WezTerm 後也不靠。家用機沒裝 WT 行為完全一樣。
- 會影響的是「自帶 WezTerm 不在」：開發版沒抓檔、占位空檔、被防毒軟體隔離。這時退回原生主控台（1.5），功能少了「在等你回答」與代答，其餘照舊。
- 使用者自己在 WT 開的 claude：照外部處理，第 2 格是接手管理；接手後就在 WezTerm。
- 非 Windows：`start_window_unix`（`local.rs:397`）不動。

## 九、要實測才能定的點

1. 背景開：開完再隱藏會不會閃。
2. `exit_behavior = "Hold"` 能不能取代「程式已結束」提示；程序樹中間有沒有 OpenConsole、`find_for` 8 層夠不夠。
3. 關閉：結束 claude 後 GUI 會不會自己關；`WezTerm::stop` 的建立時間核對在實機上可靠。
4. 隔離設定檔 `return {}` 真的不讀使用者的 `~/.wezterm.lua`；中文字型、配色目視。
5. 每扇一個 GUI（`--always-new-process`）開十幾個夥伴的記憶體與啟動時間。
6. claude 的權限詢問、信任詢問、選單畫面截樣，`classify_prompt` 的「>」「❯」適不適用。
7. `send-text --no-paste` 送中文進 claude 輸入框。
8. npm 版 claude（node 包一層）的 pid 與外部判斷。
9. 接手管理：結束外部 claude 後，使用者的終端是否乾淨回到殼；`--resume` 立刻接得上。
10. 預發版號（rc）在官網更新與 Play versionCode 換算可不可行。

## 十、領隊定案（#1677、#1680，調查員 #1678 補充）

1. 接手管理：預檢全過後先關後開；5.5 與第四節一致；預檢加「sid 的對話紀錄檔存在」。
2. 確認框寫實際行為：只結束原本視窗裡的 claude，終端視窗留著。
3. 第 2 階段先做名單 `managed`；「支援的動作」清單留到第 3 階段，名單格式要動就退回「按了才失敗＋寫原因」。
4. 關程序前三項核對：映像是 claude／node、`startedAt` 與程序實際建立時間相符（嚴格版，查不到就不關）、結束前再比一次。關的時候寫死 `polite=false`。
5. 版本號：第 1 階段發版前由雯確認 0.2.0-rc.N 在 updater（latest.json 比版本）與 Play versionCode 換算都行，行就用 rc，不行就 0.1.113 起；結果貼群組再發。
6. env_clear 斷言改寫後要涵蓋 WezTerm 開窗與退路主控台兩條（1.5）。

## 十一、mux 生命週期（B0 實測，給 0.2.0 第 2 階段 B2）

> 調查員 2026-10-31 在工作機實測（session 1 桌面中斷中）。WezTerm 用同版官方 zip（20240203-110809-5046fc22），socket 用短路徑，只關自己開的 PID。原始紀錄見 PR #598 留言。

### 11.1 實測結果

| 項目 | 結果 |
|---|---|
| 預設窗格 0 | mux-server 一啟動就自己開一個窗格（id 0，workspace `default`，預設跑 cmd）。它繼承 **mux-server 自己的完整環境**。用 `wezterm-mux-server -- <程式>` 可以指定窗格 0 跑什麼 |
| `cli spawn` 開的窗格環境 | ＝**下 cli 指令那個程序的環境**＋**登錄檔使用者變數（HKCU\Environment）**。mux-server 自己的環境**不會**帶進來 |
| 登錄檔與呼叫端同名 | **登錄檔優先**：呼叫端把 `ASN_RELAY_DEFAULT_AGENT` 設成別的值，窗格裡仍是登錄檔的值。env_clear 清不掉登錄檔變數 |
| `cli spawn` 能否逐窗格帶環境 | 沒有 env 參數（只有 `--cwd`、`--workspace`、`--new-window` 等）；只能靠呼叫端程序的環境 |
| cli 連不上 socket | **預設會自己跑 `wezterm-mux-server --daemonize`**（用預設設定和預設 socket）。加 `--no-auto-start` 後 27ms 回錯，不起任何東西 |
| 同一個 socket 起第二個 mux | 起得來，而且**搶走 socket**；之後 cli 只看得到第二個。第一個 mux 和它的窗格繼續跑，但再也連不到 |
| 只結束 mux（不帶子程序） | 底下的 OpenConsole 與窗格程式**全部跟著結束**，沒有孤兒；夥伴一起斷 |
| 窗格全部關閉 | mux **不會**自己結束 |
| 啟動 mux 的程序結束 | mux 照樣活著 |
| 多個用戶端同時連 | 16 條 list／get-text 平行，全數成功（0.07 秒） |
| socket 路徑 126 字元 | 起不來：`path must be shorter than SUN_LEN` |
| mux 執行中覆蓋執行檔 | 覆蓋失敗（busy），**改名可以** |
| GUI `connect` 接 mux（桌面中斷） | `front_end` OpenGL、Software 都是 `Failed to create window: The OpenGL implementation is too old`；WebGpu 起得來（未能確認畫面）。GUI 結束不影響窗格 |

### 11.2 B2 照這樣做

1. **一個使用者一個 mux**，socket 固定放短路徑（例如 `%LOCALAPPDATA%\ASN\m\sock`，B2 加長度測試）。
2. **每條 cli 都帶 `--no-auto-start`**，並明給 `WEZTERM_UNIX_SOCKET`。
3. **起 mux 前先試連**（`cli --no-auto-start list`）：連得上就沿用，連不上才起新的。起新的之前，再確認沒有別的 ASN 實例正在起（用檔案鎖，或在已知路徑放 pid 檔，核對建立時間）。
4. **啟動 mux 時環境先過 `child_env`**，並指定窗格 0 跑一個無害、不會結束的程式；窗格 0 不給夥伴用，也不送字。
5. **下 cli spawn 的程序先清空環境，只放白名單**（`child_env` 的結果＋該夥伴自己的變數），跟第 1 階段 wezterm.rs:117 同一份規則。config.rs:283 的斷言改成檢查 cli spawn 的環境。
6. **登錄檔使用者變數**：
   - 逐夥伴給的變數（例如 `ASN_PI_NAME`）不能跟登錄檔裡的同名；B2 啟動時讀 HKCU\Environment 的**名字**（不讀值），撞名就記 log，並改用包裝指令設定。
   - `child_env` 會濾掉的名字（`CLAUDE*`、`NO_COLOR`、`envc::is_secret` 判為金鑰的）如果出現在登錄檔，WezTerm 會把它們帶回窗格。B2 遇到這種情況，要嘛用包裝指令在窗格裡先清掉，要嘛在夥伴清單提示「使用者環境變數裡有金鑰類變數，請移到別處」。不可以自動改使用者的登錄檔。
   - 未實測：第 1 階段 `wezterm-gui start` 開的窗格是否也會把登錄檔變數加回來（推測會，同一套 WezTerm 程式碼）。B4 順手驗。
7. **停 mux 只由 ASN 決定**：mux 不會自己結束，也不跟著 ASN 結束（0.2.0 的目標是 ASN 關掉時夥伴繼續跑）。**有夥伴時**只在使用者明確要求、或更新流程需要時停；停之前要講清楚「會中斷 N 個夥伴」。**沒有夥伴時**由 ASN 收掉空的 mux（todo-next-15q）：最後一個夥伴關掉時，和 ASN 啟動時各查一次。只停這個資料夾 pid 檔記的那一個，編號、建立時間、執行檔路徑都要對得上；清單查不到、逾時或讀不懂都不停；和開新窗格互斥，別人正在開就這次不收；只查一次不重試。
8. **更新**：安裝程式先把執行中的 mux 執行檔改名（`.old`）再放新檔；舊 mux 繼續跑到下次重開，`.old` 檔在下次啟動、沒有舊 mux 在跑時清掉。conpty.dll、OpenConsole.exe 也被 mux 占用，要一起這樣處理（只實測過 mux 執行檔本身，B4 驗這兩個）。
9. **看畫面的 GUI**：`connect` 失敗只影響「看」，不影響夥伴；失敗時給人看的話＝「這台電腦的桌面目前沒有人登入，開不了終端畫面；夥伴照常在背景執行」。

### 11.3 B2a 實測補充（asn-2，2026-10-31，家用機，同版官方 zip）

| 項目 | 結果 |
|---|---|
| 窗格 0 跑完就結束 | mux 照樣活著；之後 `cli spawn` 開的窗格編號是 1、2、3…，**編號不會重用**，所以夥伴不可能拿到 0 |
| 沒有任何窗格時開新窗格 | 不帶 `--new-window` 會報「`--pane-id` was not specified…」而失敗；**一律帶 `--new-window`**（或 `--workspace`）才開得起來 |
| 窗格看得到的 WezTerm 變數 | `WEZTERM_UNIX_SOCKET`、`WEZTERM_PANE`、`WEZTERM_EXECUTABLE`、`WEZTERM_CONFIG_FILE` 等由 WezTerm 自己設進窗格（見下方「接受的風險」） |
| 用 std 的 `Command` 起 mux | mux 會繼承起它那個程序的可繼承控制代碼（含標準輸出管道）。實測從管道下測試，測試程序結束了，讀管道那端還一直等不到結束，直到 mux 被停掉。**改用 `CreateProcessW`、不繼承控制代碼** 後就沒有這個問題 |
| 起 mux 的程序結束 | mux 還在（不繼承控制代碼＋新程序群組＋盡量脫離 Job Object）。實測紀錄：PR B2a 說明 |

決定：
- **窗格 0 跑 `cmd /c exit`，立刻結束**，不留常駐的 cmd（回應 asn真 #599 第 3 點）。
- **接受的風險**：WezTerm 會把 socket 位置設進每個窗格，夥伴程序因此能連上 mux、讀別的夥伴的畫面、送字過去。同一個使用者的程序本來就連得到這個 socket，不是新的邊界；環境白名單擋不住這件事。ASN 自己不把 socket 路徑放進窗格白名單（`config.rs` 有守門測試）。

## 十二、開關：ASN_TERM_WEZTERM 與 ASN_TERM_MUX（#611）

> 歷史設計，已被 #3110 取代：下面「開關開著就用 WezTerm 開視窗」的敘述是拿掉視窗程式之前的行為。現行 Windows 只留終端服務與指令工具，舊視窗只剩相容碼（集中的在 `old_window.rs`，其餘散在各檔、保留期限都看 #4276）；開關現行意義以程式與設定頁為準，本節留作當時設計紀錄。

為了讓 main 隨時可以發版，第 1 階段（#573）的 WezTerm 開窗放在開關後面。

Linux（電腦版與無視窗版，#4972）一律開在終端服務：不看設定頁開關與 `bridge.json` 的 `term_server_on`，也沒有系統終端的退路（`linux_term`，定義在 `app/src-tauri/build.rs`）。`ASN_TERM_WEZTERM=0`／`ASN_TERM_MUX=0` 仍能關掉，關掉後開夥伴會回白話原因。原本開在系統終端的夥伴不強關，同名再開時會認出它還活著，但不能從 ASN 切前景。

- **`ASN_TERM_WEZTERM`**：ASN 開的夥伴視窗走自帶的 WezTerm。**Windows 預設開（0.2.4 起）；`=0` 才退回原生主控台。** 其他平台要明講 `=1`。 其他值都算開。
- **`ASN_TERM_MUX`**（#607）：開在共用的 mux（伺服器終端）。**Windows 預設開（0.2.4 起）；`=0` 才關**，其他平台要明講 `=1`，其他值都算開。**WezTerm 開關也開才有效**；WezTerm 關著時這個沒有作用。這是對 #607 的刻意改動，關係的唯一定義在 `win_term::switches_from`。
- 兩個開關都在 ASN 啟動時讀一次，執行中改環境變數不會生效，要重開 ASN。
- **關著時等同 0.1.113**：開窗（開新夥伴、接回對話、換模型重開、換班接手）直接開原生主控台；經 pi 的背景開也走原生主控台（前景開本來就先用自帶終端）；「ASN 開的」只認舊式承載 PowerShell；關閉不收自帶終端的視窗；隔離設定檔維持空設定；不認領對照表裡的夥伴視窗列；不啟用 mux。

### 從 #573 開發版升級上來要注意

- 要設 `ASN_TERM_WEZTERM=1` 才維持 WezTerm 開窗；沒設就回到原生主控台。
- 先前開著時留下的 WezTerm 視窗，關著之後會被當成使用者自己開的：按「關閉」只結束 Claude，視窗本身要手動關。**升級前先把這些視窗關掉。**
- 因為上一點，關著時對照表裡的夥伴視窗列不認領，只改標為保留（留在檔案裡、不查不碰）；之後再把開關打開，會照常認回。
- 隔離設定檔如果內容恰好是第 1 階段寫的 Hold 版本（`return { exit_behavior = "Hold" }`，一個字不差），關著時會改寫回 `return {}`；使用者改過、內容不同的檔不動。再把開關打開，空設定會照舊升級成 Hold 版本。

## 終端畫面往上看更早的內容（#904）

平常每一幅只送畫面。往上捲到頂、或停在不是底部時，才向後端要一次歷史（後端一次給 1 到 1000 行）；拿到之後先不重畫（新的畫面只留最新一幅），回到底部或按「回到最新」才恢復。沒有歷史或讀取失敗時，五秒內不再要；要的過程中重複捲不會重複要，過期的那次回來不算。離底部兩個像素內算在底部；在底部往上捲而載入歷史時，往上讓出三列，看得到歷史出現了。寫進終端的內容由 `historyToWrite` 組：最後面「畫面列數」那幾行是目前畫面，前面都是歷史；跟 `frameToWrite` 一樣先去掉最尾端多出來的一個換行；行數不足時當作沒有歷史。狀態在 `app/ui/lib/term/term-history.mjs` 的 `createHistory`。

## 自建 WezTerm 的修改

跟上游 tag 不一樣的每一處（cherry-pick、ASN 補丁、建置設定），以及合上游時怎麼逐項判斷，見 [WEZTERM-自建修改清單.md](WEZTERM-自建修改清單.md)。新增或拿掉修改時，要在同一張 PR 一起更新那份清單。

## Linux 按需取得 WezTerm（#893 第 3 張）

Linux 沒有安裝檔可以附帶 WezTerm。`ASN_WEZTERM_DIR` 沒設、而且這台還沒取得過固定版本時（Linux 兩種建置都會取，PATH 上有沒有 wezterm 都一樣；無視窗版另看遠端總開關），ASN 在背景從本 repo 自建的 GitHub release（上游版本加 ASN 修補，與 Windows 同一批）取得固定版本（`launch/wezterm_fetch.rs`），取好後下一次開夥伴就用得上。取得版有 ASN 的記憶體修補（#2460），所以優先於 PATH 上自行安裝的；取得之前或取得失敗（例如沒網路）時，PATH 上的照舊可用。取得失敗而 PATH 上有可用的，設定頁不顯示失敗（log 仍有記錄）；已經在跑的終端服務沿用，不因換版重開（兩版互通，見 #2460）。

- 版本與雜湊：唯一來源是 `build/wezterm-pins.json`（Windows 的 `fetch-wezterm.mjs`、Rust、CI 探測腳本都讀它或有測試核對）。
- 發行版：讀 `/etc/os-release` 的 `ID`、`VERSION_ID`；Ubuntu 20.04／22.04／24.04／26.04、Debian 10／11／12／13（x86_64）；ARM 只有 Ubuntu 22.04／24.04／26.04 與 Debian 12／13。Debian 13 用 Debian 12 的包。`ID` 不是 ubuntu、debian 的（Linux Mint、Pop!_OS、Zorin、LMDE 等），照 `UBUNTU_CODENAME`、`DEBIAN_CODENAME` 換成底的那一版再挑；沒寫或不認得就是還沒有支援，不看 `ID_LIKE`（#7766）。ARM（aarch64，uname 的 arm64 也認）的表是 `wezterm-pins.json` 的 `linux_aarch64`，與 `linux` 同形，目前有 ubuntu-22.04（24.04、26.04 也用它）與 debian-12 兩包（#2863），Ubuntu 20.04、Debian 10／11 的 ARM 還沒有支援；挑檔的唯一出口是 `wezterm_fetch/pick.rs` 的 `pin_key`，ARM 缺鍵就不下載、不退回 x64 的檔，安裝資料夾名稱多一段 `-aarch64`（x86_64 不變）。其他的不下載，回「請用套件管理員安裝 wezterm，或設定 ASN_WEZTERM_DIR」。
- 流程：檢查磁碟空間 → 下載到私有暫存資料夾（只連官方 GitHub 主機、有逾時與大小上限）→ 核對 SHA-256（不符就刪檔、不重試）→ 解 xz → 只取 `wezterm`、`wezterm-mux-server` 兩個一般檔案 → 跑 `--version`（雜湊核對之後才執行）→ 原子改名到 `<資料目錄>/ASN/wezterm/<版本>-asn.<N>-<發行版>/`。任何失敗都清掉暫存資料夾。
- 找程式的順序（`wezterm::locate`）：`ASN_WEZTERM_DIR`（設了就只認它）→ 這裡取得的 → PATH。沒有 `wezterm-gui` 時 `WezTermDir.gui` 是 `None`，要開 GUI 的地方回「這台電腦沒有安裝 WezTerm 桌面版」。
- 不做：自動更新版本、重試、預先下載、沒列出的 ARM 發行版／macOS／其他發行版。

### 取得失敗的顯示與退避（#893 第 4 張）

- Linux 的網址取自本 repo 的自建 release（tag 為 `wezterm-<版本>-asn.<N>`，記在 `wezterm-pins.json` 的 `linux_tag`；包是平的結構，直接放 `wezterm`、`wezterm-mux-server`）；基底網址在 `release_base`。資料夾名稱帶 `asn.<N>`，換修補版時舊資料夾不會被沿用。Rust 端還會核對它必須等於程式內的常數，改了 json 也導不到別處。
- Windows 安裝檔附的 WezTerm 改取本 repo 自建的 release（pins 的 `windows_bundle`：上游同版本加上上游 #7706 與 ASN 修補 0001、0002、0003、0004，修 mux-server 的堆疊溢位與 PID 重用錯接，並加上定時寫存活訊號 heartbeat.json；0.2.45 起是 asn.2、0.2.46 起是 asn.3、asn.4 起含心跳補丁、asn.5 起含放掉閒置窗格訂閱的補丁 0004（#2460），修改清單見 [WEZTERM-自建修改清單.md](WEZTERM-自建修改清單.md)）。`fetch-wezterm.mjs` 先用 `gh attestation verify --repo Yooliang/asn --signer-workflow …/wezterm-build.yml --source-ref refs/heads/main` 驗建置來源證明，再核對 SHA-256 與大小，任何一項不符就刪快取、讓建置失敗，不退回上游。pins 頂層的 `windows_zip_sha256`／`windows_zip_size` 是上游官方壓縮檔，只給 CI 自建時核對現成檔用。
- 大小核對：實收位元組數必須等於 pins 的 `size`（Windows 是 `windows_bundle.size`），不等就當失敗，和雜湊不符一樣刪檔、報錯。
- 失敗會記下原因分類與時間（`<資料目錄>/ASN/wezterm/fetch-state.json`），一天內不自動重下；設定頁按「重試」才忽略退避。成功就清掉紀錄。
- 原因分類（`network`／`disk`／`mismatch`／`unsupported`／`unrunnable`／`other`）各有一句給使用者看的話（`ui/lib/term/term-server-setting.mjs`）；網址、雜湊、錯誤碼只寫進 log。
- Linux 的設定頁沒有「夥伴共用同一個終端服務」開關，只寫「夥伴開在 ASN 終端裡」；缺 wezterm、取得中、取得失敗與重試鈕顯示在那一行底下。Windows 的畫面不變。

### 缺少系統函式庫與中途斷線的分類（#893 第 5 張）

- 取得的程式跑 `--version` 失敗時，從 stderr 解析缺的函式庫名（`error while loading shared libraries: libssl.so.3: …`），設定頁寫「缺少系統函式庫 libssl.so.3，請用套件管理員安裝後按重試」。顯示原本的 soname，不換算成套件名：各發行版套件名不同，猜錯會誤導，soname 用套件管理員的「搜尋檔案」功能一定找得到。名稱只留英數與 `. _ + -`、最長 40 字元（後端與前端各過濾一次），路徑與 stderr 原文只寫進 log。解析不出名稱時用原本那句。
- 下載中途斷線、逾時、實收長度不足一律算「網路」；只有完整收到卻雜湊不符、或大小超過預期，才算「檔案不符」。
