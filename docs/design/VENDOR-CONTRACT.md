# 七家廠商共用的接口（#1917）

七家：Claude、Codex、Gemini、Grok、Muse、DeepSeek、MiniMax。每一家要做齊哪些項目、每項收什麼交什麼、做不到時畫面怎麼講，都定在這裡，只有一份。

- 定義：`shared/vendors/contract.json`，36 項，現在第 17 版。
- 每一家做到哪：`shared/vendors/<廠商>.json`，一家一個檔，各改各的，不會互相撞。
- 經 pi、雲端代理共用的那些項目：`shared/vendors/routes/pi.json`、`shared/vendors/routes/cloud.json`，只寫一份。

看自己缺什麼：`node app/test/tools/vendor-gaps.mjs codex`（換成自己的代號；加 `--all` 連做好的一起列）。

## 三種開法

| 開法 | 是什麼 | 哪幾家 |
|---|---|---|
| `local` | 電腦上自己的程式 | 七家都有。Muse 是 Muse Code（指令 `muse`）、DeepSeek 是 DeepSeek Harness（`dsh`）、MiniMax 是 MiniMax Code（`mcode`） |
| `pi` | 經 pi 這個殼 | 七家都要有。Gemini 用 Google AI Ultra 帳號或金鑰、Muse 用 `meta`（pi 0.86.1 起，帳號或金鑰），兩家寫在各自的分支，還沒併進來 |
| `cloud` | 跑在雲端，用公開範本接進來 | Claude、Codex、Grok；Muse 用它自己的外掛（`own`） |

pi 和雲端範本不算廠商。但換班、詳情、重開後自己回來這類，各家經 pi 走的是同一支程式，做一次全部都有。所以 `contract.json` 每一項有 `sharedOn`：

- 列在 `sharedOn` 的開法：由一條線做，狀態只改 `routes/` 那一份；各家自己的檔再寫會被測試擋下。
- 沒列的（登入、帳號額度、額度用完怎麼講、多帳號）：各家不同，寫在各家自己的檔。

## 每一項的欄位

| 欄位 | 意思 |
|---|---|
| `takes`、`gives` | 收什麼、交什麼。各家內部怎麼做隨意，交出來的要一樣 |
| `cannot` | 這一家做不到時，畫面要怎麼講 |
| `claude` | Claude 現在怎麼做，當第一參考。寫法是「檔案#函式」 |
| `plug` | 新的一家接在哪裡。接這裡，不要另寫一條路 |
| `sharedOn` | 哪幾種開法共用一份狀態，見上面 |
| `note` | 容易看錯的地方 |
| `escape` | 做不成時的另一條出路叫什麼操作，例如換班的 `new_chat` |
| `op` | 送到電腦的操作名稱（要經後台的才有）。`contract.json` 的 `opsPending` 是定好名字、但後台和電腦還不收的；接上之後從那裡拿掉，測試會擋漏拿 |

狀態六種：`done` 能用、`partial` 部分能用、`ready` 寫好了還用不到（在另一張還沒合的 PR，或入口先關著等真機試）、`todo` 還沒做、`cannot` 這一家做不到、`na` 這種開法用不到。除了 `done`，都要寫 `why`；廠商檔裡可以再加 `issues`，寫相關的單號。

整種開法都用不到時寫 `"supported": false`，加 `status`：`todo` 是還沒接、`cannot` 是做不到（沒寫就當 `cannot`），再加 `why`。看缺口的指令會列成「整種開法」一行。

**同一支程式只有一種答案。** `contract.json` 的 `sameProgram` 列出五家 ACP 夥伴共用、狀態一定要一樣的項目，現在有 `stuck`。收得到信的那幾家寫得不一樣，測試會紅。五分鐘沒動靜就自動停下是大家共用的，但它不會在名單上寫「可能停住了」，所以一律寫 `partial`。

## 各家的差別寫在哪裡（電腦端）

一家一個檔，實作 `app/src-tauri/src/vendors/adapter.rs` 的 `VendorAdapter`，再加進同一檔的 `ADAPTERS`。現在只有 Gemini（`agy`）搬過來，在 `app/src-tauri/src/vendors/gemini/agy.rs`；其他六家照舊，之後一家一張單搬。

| 函式 | 交什麼 |
|---|---|
| `id` | 廠商代號，跟 `shared/vendors/<代號>.json` 同一個 |
| `program`、`launch_key` | 執行檔的名字、啟動設定裡的代號。Gemini 是 `agy` 和 `gemini` |
| `in_asn_terminal` | 能不能開在 ASN 自帶的終端 |
| `terminal_args` | 開在終端時多帶的參數。從核心給的那一組挑，認不得就不帶 |
| `remote_background` | 別台電腦能不能開它的背景夥伴 |
| `channel_args` | 內建通道的啟動參數 |
| `model_rows` | 把「列型號」的輸出拆成代號和顯示名 |

- 這一側只描述，不開程式、不讀寫檔、不連線。要不要照做由核心決定：執行檔檔名、控制字元、允許的資料夾，檢查都留在原本的地方。
- 還沒搬的 `agy` 部分：安裝、登入、讀額度、工具分類。

## 收信、交信：照對話帳本

〔擁有者 2026-12-27〕收信、交信全部對齊對話帳本；0.4 的帳本先合進主線，0.5 再接上去。

規格是 [INBOX-LEDGER-5162.md](INBOX-LEDGER-5162.md)，這裡不另定一套。2026-12-29 時主線已經有：純規則和檔案層、後台、電腦端的收發室（橋）、雲端代理和 Muse、額度帳本、`asn recv` 和沒有畫面的收件匣（#8846）、主人直接打進視窗的那條（#8810）、pi 和 Claude 外掛一封一封回報（#8811）、群組和好友對話的歷史改讀帳本（#8838、#8851）。還沒有：手機把對話存在本機（#8861）。沒有的那幾段由 0.4 那邊做，各家不要重寫。

每一家要做到的六件事，和帳本的哪一步對上：

| 要做到的 | 帳本的函式 | 記成什麼 | 開關關著時怎麼做 |
|---|---|---|---|
| 收到通知 | 收下 `ledger_accept` 回的 `woken` | 不記 | 門鈴響就去後台拉信 |
| 領 | `ledger_claim`；橋一封一封領的用 `ledger_take` | `claimed`，已讀往前 | 沒有這一步，拉到就算確認 |
| 送進對話 | `ledger_mark`，`injected` | `injected` | 各家自己的檔 |
| 做完 | `ledger_mark`，`done` | `done`，做完的水位往前 | 交給引擎就跟後台確認；ACP 等那一輪結束 |
| 做不成 | `ledger_mark`，`failed`；沒送成、馬上可以再來的加 `soon` | `failed`，四次後不再試 | 寄一封「沒有做完」 |
| 回覆已寄 | `ledger_mark`，`replied`；`asn send` 帶「回哪一封」時由它記 | `replied` | `replied/`、`sent/` |

五種接法，誰做哪一步：

| 接法 | 誰領、誰標 | 什麼時候算做完 | 0.5 這邊要改什麼 |
|---|---|---|---|
| Claude 視窗 | 橋。直接打進視窗的，外掛一封一封說「進去了」「做完了」 | 那一輪結束，而且該回本人的回了 | 不用。主線已接好，直接打進視窗的也接好了 |
| Codex | 橋 | 交給引擎就算 | 換班時把信扣在記憶體的 `codex/mail_hold.rs`：扣住的還不能標做完，不然這時關掉 ASN 信就不會再來 |
| ACP（Gemini、Grok、Muse Code、DeepSeek、MiniMax） | 橋 | 一對一的信：那一輪結束，回了或做不成都算。群組訊息：交給引擎就算，重開 ASN 時沒回完的會補轉交 | 不用各寫一份。換班時扣住的一對一的信還沒標做完，關掉 ASN 也會再來 |
| pi | 橋。擴充一封一封回報 | pi 全部停下來 | `plugins/pi` 的版本號照下面「pi 擴充的版本號」：6 是會一封一封回報，7 是再加上收得下停下這一輪、壓縮 |
| 雲端代理、Muse 外掛 | 那台上的收信程式 | AI 用原本的指令標完成 | 直接讀 `inbox.jsonl`、`done.jsonl` 的地方改問帳本，見下表 |

七條分支這次新增的檔，哪些要改看帳本：

| 分支 | 檔 | 怎麼辦 |
|---|---|---|
| 第九路 Claude | `recv.mjs` 的 `tellSenders`、`holdFields` 直接讀 `inbox.jsonl`、`done.jsonl` | 改問帳本還有哪幾封沒做完 |
| 第九路 Claude | `limit-told.jsonl`、`doing/` | 留著。記的是「跟誰講過額度用完」和「這一輪做到哪」，不是收信記號 |
| 第五路 Codex | `codex/mail_hold.rs`（只在記憶體） | 見上表 |
| 第十路 Muse | `wake.json`，記「上次什麼時候叫過」 | 主線原本就有，照用；自己那份 `told.json` 已拿掉。刪掉只會多叫一次，不用匯入 |
| 第十路 Muse | `ops-pull.json`、`quota.json`、`renamed.json` | 留著，不是收信記號 |
| 第六、七、十一、十二路 | 沒有新增 | — |

- 從現在起不要再新增自己的收信、已處理記號。真的缺一種，先回報這條線。
- 舊記號怎麼匯入照規格第 13 節：沒做完的照舊檔做完；`done.jsonl` 有的，帳本補記 `done`，寫明是匯入的。信的編號前後相同，認得出是同一封。
- 寄信不進帳本（規格第 15 節第 5 題，領隊已定），照現有的寄件入口。所以 Codex 的 `codex_mail.rs` 不用改。
- 〔定〕移除設備：那一台的本機帳本整個清掉。登出、停用、斷線都不清（擁有者 2026-12-29）。橋、雲端代理和 Muse 已經這樣做，看後台有沒有說 `revoked`；各家不另外清。
- 帳本的開關是 `dm_rooms`，關著時各家現在的收信照舊，測試要照樣全綠。

合的先後：帳本的橋（#8648）和雲端（#8636）已經在主線；0.5 各家現在就可以照上面兩張表改。

收信時給夥伴看的提示（固定段、變動段，和實際對話分開；固定段在帳本只記版號）是另一份：[MAIL-TIPS.md](MAIL-TIPS.md)。各家不要在自己的檔另寫一句給夥伴看的話。

開關關著時，其他家收信照舊實作 `app/src-tauri/src/bridge/engines/mod.rs` 的 `Engine`；Claude 走自己的 `app/src-tauri/src/bridge/worker.rs`。兩條交回來的結果相同：已轉交、失敗加原因、回覆全文。

## 都以帳本和共用連線為底

〔擁有者 2026-12-29〕以後全部以對話帳本（#5162）和雙向連線（#6187）為底，電腦、手機、網頁的畫面也是。帳本的開關先關著；即時連線要改成預設開（#8817），由領隊那邊做。各家不要動開關。

七家的收信、狀態、指令照這張表接，不另寫輪詢，也不另寫自己的收信：

| 要做的 | 電腦、沒有畫面的 ASN | 雲端代理 | 不要這樣做 |
|---|---|---|---|
| 收信、交信 | 上一節的帳本函式；信由橋交給引擎 | `node/ledger-mail.mjs`；Python 版和 Muse 用 `plugins/muse/ledger_mail.py` | 自己去後台拿信、自己存一份信或「處理過了」的記號 |
| 接指令（開新、改名、叫停、換班…） | 加在 `bridge/partner_ops` 和 `bridge/launcher.rs` 收的那一份 | 加在 `node/ops.mjs` 收的那一份；Muse 是 `plugins/muse/ops.py`（第十路帶進來，併的時候在 `base` 補這一支） | 自己去後台問有沒有指令 |
| 回報忙閒、額度 | 名單回報，和 `acct_remote` 的 `report_loop` | `recv.mjs` 的名單回報、`report.mjs` | 自己開一個迴圈送後台 |
| 往後台送 | `Relay` 的 `api`，連線通著時自己走連線，不通就走 HTTPS | `lib.mjs` 的 `api` | 自己組網址打後台 |
| 沒被叫醒時的保底 | `mailroom/poll_pace.rs` 的 `PollPace`，用 `watch()` 再等 `due` | `recv.mjs` 的 `armPoll` | 自己寫「每幾秒問一次後台」 |

讀這台自己的檔、看程序還在不在、問廠商自己的網站，不算問後台，可以自己定多久一次。讀到以後照上面那幾條送。

2026-12-29 把七家分支都對過一次：**沒有一家另寫收信、另寫輪詢，或另開一條連到後台的連線。** 除了第十路要在 `contract.json` 的 `base.take.partner_op_pending` 登記 `plugins/muse/ops.py`，各家不用為這條改東西，併新版時測試會幫忙看著。

還沒照這樣的，都是共用的部分：

| 還沒有 | 現在怎麼做 | 誰收掉 |
|---|---|---|
| 主人直接打進視窗的信、Claude 外掛和 pi 一封一封回報 | 各自的記號檔 | 已經在主線（#8810、#8811） |
| 群組扣住的信和前文、補送前問「回過了沒」 | 橋直接問後台 | #5162，等片 5 進主線 |
| 「十分鐘沒回覆」的提醒 | 看 `replied/`、`sent/` 兩個資料夾 | #5162，還沒人領 |
| `asn recv`、`asn inbox`、沒有畫面的收件匣 | `inbox.jsonl`、`done.jsonl` | 第十一路，片 6 |
| `asn room` | 直接問後台，另存一份讀到哪 | #5162，還沒人領 |
| 電腦、手機、網頁的對話畫面 | 直接問後台 | 第七路，片 11，三端一起改。網頁沒有本機檔，用同一組接口、資料放記憶體 |
| 開新夥伴、夥伴操作 | 已經在主線（#8830），會從連線通知 | 第八路。各家不用改 |
| 狀態、頭像、改名、啟動設定、設備順序、釘選、讀過的群組 | 連線不會通知，固定時間問 | 第二、六路，#8821 |
| 名單、在線、待辦的固定詢問 | 60 秒或 120 秒一次 | 第二路，#8822、#8823：十分鐘問一次補漏，其餘有變才拿 |
| Muse、雲端代理的 Python 版 | 帳本接好了；沒有連線，用門鈴和輪詢 | 先照舊。要接時由第八路出一份 Python 的連線，各家不自己寫 |
| 雲端代理往後台送 | HTTPS；連線只用來收 | 先照舊 |
| `asn send` 這種跑完就結束的指令 | HTTPS | 不改。為一次請求開連線比較慢 |

合的先後：片 5、片 8，再片 6，再片 11，最後片 10 收掉舊格式。七家併新版不用等這些，自己也不用先做；做好會跟著主線進來。

守門：`app/test/ui/vendor-base-1917.test.mjs`。去後台拿信、拿指令的檔，和開連線的檔，都列在 `contract.json` 的 `base`；別的檔開始拿就會紅，列了卻沒在拿的也會紅。真的要加，先跟共用接口這條線說。

## 只有背景、沒有視窗的怎麼標

`local` 的意思是「電腦上自己的程式」，不管有沒有畫面。分兩種：

| | 哪幾家 | 怎麼標 |
|---|---|---|
| 有終端版，收信在背景跑 | Gemini、Grok、MiniMax | 照常。`terminal` 照實寫：另開終端版看得到但收不到信，就是 `partial` |
| 完全沒有終端版 | DeepSeek | 廠商檔的 `local` 加 `"window": false`，`terminal` 寫 `na` |

- 只有「看它的終端畫面」這一項算不適用。等你回答、替你回答、打「/」指令、改名、關閉、叫回來、重開後自己回來、換班、停下這一輪、詳情，都不靠畫面，沒做就寫 `todo`，不能寫 `na`。測試會擋。
- 引擎名就用廠商代號 `deepseek`、`minimax`；經 pi 的還是 `pi`，不會混。

## 自己的程式和 pi 都裝了，開新夥伴用哪一種

畫面照舊一家一列，不給使用者選開法。原則是**大家現在用的那一種優先，新接的當備用**，不能悄悄換掉扣誰的錢。所以兩組順序不一樣：

| | 先用 | 備用 | 為什麼 |
|---|---|---|---|
| Claude、Codex、Grok | 自己的程式 | 不自動換 | 照舊 |
| Gemini、Muse | 自己的程式 | 沒裝才經 pi | 經 pi 是這次新接的，沒有人在靠它。Gemini 經 pi 只有 AI Ultra 能登入，不然就是金鑰另外計費；Muse 經 pi 也可能是金鑰另外計費 |
| DeepSeek、MiniMax | 經 pi | pi 用不了才用自己的程式 | 現在的人都是經 pi 在用，自己的程式是這次新接的 |

Gemini、Muse 裝了自己的程式但沒登入時，標「尚未登入」並帶去登入，不自動改走 pi。判斷用 `pi-models.mjs` 的 `piStandIn`，開的時候要寫出用的是訂閱還是另外計費的金鑰。

DeepSeek、MiniMax 由上往下，第一個符合的就用：

| 順序 | 那台電腦的情況 | 開法 |
|---|---|---|
| 1 | pi 裝了，而且這一家在 pi 裡登入了 | 經 pi，跟現在一樣 |
| 2 | 自己的程式裝了，確定登入了 | 用自己的程式 |
| 3 | 沒裝 pi，自己的程式裝了，看不出有沒有登入 | 用自己的程式；開的時候才知道沒登入，就照實說並帶去登入 |
| 4 | 沒裝 pi，自己的程式裝了，確定沒登入 | 不開，標「尚未登入」，帶去登入自己的程式 |
| 5 | 其他 | 照現在經 pi 的說明走（沒裝、沒登入） |

- 自己的程式要在狀態表的 `open` 寫好了，第 2～4 列才算數；還沒寫好之前一律經 pi。
- 別台電腦照那台回報的判斷。舊版沒回報自己的程式，就當沒裝。
- 回報的欄位：啟動摘要裡，自己程式那個開法多一個 `login`，值是 `in`、`out`、`unknown`；沒帶就當 `unknown`。後台和資料庫已經收得下，不用新的資料庫檔。
- 電腦端由 `LaunchEnv` 的 `own_logins` 交出「啟動設定代號、登入狀態」，各家在那裡加自己的一筆，要用快取，不能讓名單回報等它。畫面讀 `remote-launch-models.mjs` 的 `ownProgramOf`。它認的是啟動設定的代號，不是 `engine`：背景程式回報的 `engine` 是驅動名（多半是 `acp`），拿來認會永遠當成沒裝。

| | 工具代號 | 啟動設定代號 | 開法 | 名單上的引擎 |
|---|---|---|---|---|
| DeepSeek | `dsh` | `deepseek` | 背景 | `deepseek` |
| MiniMax | `mcode` | `minimax` | 背景 | `minimax` |

- 選單上自己的程式和經 pi 併成同一列，一家只出現一次。
- 只管開新的。已經有的夥伴叫回來、換班，都用它原本那一種。
- 寫成一支共用的判斷，放在 `app/ui/lib/launch/auto-run.mjs`，手機、電腦、網頁同一份；DeepSeek 那條寫，MiniMax 直接用。上表每一列都要有測試。

DeepSeek、MiniMax 為什麼先 pi：

- #2354（擁有者 2026-11-26 要拿掉「運行」選項）的表寫明 DeepSeek、MiniMax 經 pi 開在 ASN 終端，比 #931 晚，也直接講這兩家。
- #931 在 2026-11-07 記下的決定是「預設改為 asn終端（原生 cli）」。「終端、背景、pi」這個順序是程式裡照它寫的，單上沒有這樣一句；當時也還不知道這兩家有自己的程式。
- 兩種開法登入的可能是不同帳號或金鑰，自動換會換掉扣誰的錢；DeepSeek 換過去還會沒有終端畫面。原本好好的人不能被悄悄換掉。

要改成自己的程式優先，等它在真機上收發信都試過，再問擁有者。

## 走 ACP 的共用能力

Gemini、Grok、Muse、DeepSeek、MiniMax 都走同一個 ACP 引擎。下面三件做在共用的檔裡，看程式自己宣告會什麼來決定，不看是哪一家，各家不要另補一份：

| 能力 | 怎麼決定 | 誰寫 |
|---|---|---|
| 接回舊對話 | 宣告 `agentCapabilities.loadSession` 就照現在用 `session/load`；沒有、但宣告了 `agentCapabilities.sessionCapabilities.resume` 就用 `session/resume`；都沒有才開新的，並說接不回來。接手也走同一支 | DeepSeek 那條，`acp/options.rs` 的 `Reopen`，`acp.rs` 只呼叫 |
| 換型號 | 開場回應裡有 `models` 就照現在用 `session/set_model`（Grok 兩種都給，走這條才不會改到它原本的行為）。沒有 `models`、但 `configOptions` 有型號那一項（`category` 是 `model`，沒寫 `category` 才看 `id` 是 `model`）就用 `session/set_config_option` | DeepSeek 那條，`acp/options.rs` 的 `ModelOption`、`switch_model` |
| 思考強度 | 在 `configOptions` 裡找 `category` 是 `thought_level` 的那一項，沒寫才看 `id` 是 `reasoning_effort` | Grok 那條，在已經寫好的 `acp_effort.rs` 補上看 `category` |

目前確定非補不可的只有 DeepSeek 的 `dsh`，所以前兩件由那條寫。第十二路實際連過 `mcode` 0.9.2（接假模型）：`session/load` 就接得上，不必等這兩件；換型號用 `session/set_model` 就換得動。沒登入有兩種說法，兩種都要認：開對話時回「Authentication required」；換到 MiniMax 的型號再送信時回「managed OAuth bearer is not synced」。

- 用 `session/set_config_option` 換完，以回應裡的 `currentValue` 為準，不照送出去的算成功；可以選的清單也用回應裡的更新，換了型號清單可能會變。
- Gemini、Grok 原本的行為不能變，兩條都要留著現有的測試。
- 依據是 ACP 官方的 session setup 與 session config options 兩頁。各家程式真的宣告了什麼，要拿實際回應當測試資料。

## Muse：電腦上的和雲端的怎麼分

Muse 有兩種，用引擎名分，不靠猜：

| | 引擎名 | 狀態來源 | 帳號怎麼算 |
|---|---|---|---|
| 電腦上的 Muse Code | `muse-code` | `acp-worker`，跟其他背景夥伴共用 | 那台自己回報在用的 Muse 帳號才算 |
| 雲端的 Muse | `muse` | `muse-heartbeat` | 照舊：有回報照回報，只有一個帳號就算那一個 |

- 名單條目、啟動設定的 `engine` 都寫 `muse-code`；啟動設定的代號和工具目錄的代號用 `muse`。
- 要知道「是哪一家」，用 `app/ui/lib/partner/partner-vendor.mjs` 的 `vendorOfEngine`，兩種都回 `muse`。圖示、名單分組、設備頁已經走這支。
- 不把雲端那個帳號算給電腦上的，因為兩邊的登入分開，額度是不是同一份還沒查到。
- 官方說明（dev.meta.ai/docs/muse-code）寫了：Windows、Mac、Linux 都能跑；`muse exec` 做完一件就結束；`muse serve` 是有版本的連線協定，`muse schema` 印出格式；登入用瀏覽器或金鑰。實際接的是 `muse acp`，走共用的 ACP 引擎，不讀畫面。額度要另外接 `muse serve` 那套才有數字，還沒做。
- 換型號要核對真的套上了：沒套上就不寫那個型號。這條規則看程式有沒有回報現用的型號，不看是不是 Muse。

## 經 pi 時算哪一家

算帳號、用量、額度，一律用 `app/ui/lib/partner/partner-vendor.mjs` 的 `accountVendorOf`，後台 `partner_account` 是同一條規則，兩邊吃同一份案例（`shared/test-vectors/partner-account.json`）。

看的是 pi 回報的提供者，不是模型名字：

| pi 的提供者 | 算哪一家 |
|---|---|
| `openai-codex` | Codex |
| `deepseek` | DeepSeek |
| `minimax`、`minimax-cn`（中國版） | MiniMax |
| `anthropic` | Claude（擁有者 2026-12-29 定）。pi 自己寫明用 Claude 訂閱登入時扣的是加購用量，所以帳號頁寫額度用完時，這一位可能還能用 |
| `xai` | 用帳號登入的算 Grok，用金鑰或問不到的不算。見下面的 `authType` |
| `google-ai-ultra` | 不算。用的是 pi 專用的每月額度，跟 Gemini 自己的程式分開 |
| `meta` | 不算（列在 `partner-vendor.mjs` 的 `PI_NOT_COUNTED`：開得了 pi，但不算進那一家的帳號。加 pi 提供者時兩件事要分開想）。帳號登入用 Muse 訂閱，金鑰另外計費；就算是帳號登入，也還沒查到跟 Muse Code 是不是同一份額度 |
| 其他（`openai`、`google`、`openrouter`…） | 都不算，可能是金鑰也可能是訂閱，不猜 |

Claude 那一列「扣加購用量」的依據：npm 套件 `@earendil-works/pi-coding-agent` 1.12.0 的 `dist/modes/interactive/interactive-mode.js`，常數 `ANTHROPIC_SUBSCRIPTION_AUTH_WARNING`（第 173 行）。提供者是 `anthropic`、而且是用訂閱登入時，`maybeWarnAboutAnthropicSubscriptionAuth` 會顯示它，原文寫「draws from extra usage and is billed per token, not your Claude plan limits」。用金鑰的本來就不是方案額度。這是 pi 的說法，沒有拿真的帳號對過扣款。

**分得出是帳號還是金鑰（`authType`）：**做成一份，哪一家都能用，分兩半：

| | 內容 | 誰 |
|---|---|---|
| 讀 | `pi auth check --provider <提供者> --json` 的 `authType`。電腦端 `launch/pi_models.rs` 的 `auth_type_of`，查提供者狀態的那一列多帶 `auth`；畫面用 `pi-models.mjs` 的 `providerAuth` | Muse 那條已經寫好，不要再寫一份 |
| 帶到夥伴身上 | 名單上經 pi 的夥伴多一個欄位 `pi_auth`，後台存下並帶回，別台也看得到 | Grok 那條，資料庫檔用 `20261228806000_partner_pi_auth.sql` |

- 值是 `oauth`（帳號）或 `api_key`（金鑰）；兩種都有時 pi 先用帳號，照它回的寫。問不到就不帶，不猜。
- 不帶 `--credentials`，不讀憑證檔。
- 算帳號時，`accountVendorOf` 和後台 `partner_account` 一起改：`xai` 而且 `pi_auth` 是 `oauth` 才算 Grok。`meta` 有了 `pi_auth` 也先不算，只拿來在別台寫明是訂閱還是另外計費。案例加進 `partner-account.json`。
- 「xai 用帳號登入就扣訂閱」是 pi 文件的說法，有一個外部的反例，沒有真的對過。用 pi 1.12.0 試過，帳號和金鑰都回得對；扣款沒有真的訂閱帳號可對，`grok.json` 的 `why` 照實寫了。

pi 自己另外登入，看不出登入的是哪個帳號。所以這一家只有一個帳號、而且那台對得到它時才算；有兩個以上就不算。要更準，得由 pi 回報登入的帳號。

## 叫停：`interrupt`

停的是正在做的這一輪，夥伴和對話都留著，排著的信接著做。結果三種：停下來了（ok）、它本來就沒在做、停不下來（後兩種是失敗，帶原因）。寄件人收到「收到了，但沒有做完」（`acp_worker/fail_notice.rs` 的 `half_done`）。

每一家只寫「怎麼停」。畫面按鈕、後台允許清單、電腦端收單，各家共用一份，不要各做一顆。

## 換班怎麼接

流程只有一份：`app/src-tauri/src/bridge/partner_ops/handover.rs` 的 `handover_with`。順序是檢查、請前任寫交接、等到寫完、確認還是同一位、關舊開新、第一句話帶上交接。Claude 已經改走這一份，行為不變。

各家實作同一檔的 `HandoverSide`，再從 `dispatch.rs` 呼叫 `handover_with`：

| 函式 | 要做什麼 |
|---|---|
| `shown` | 現在的顯示名 |
| `ready` | 動手前就看得出不能換的：開不了新的、同名分不清。回原因就什麼都不動 |
| `alone` | 同一段對話沒有別的視窗開著；沒有這種情形就回 `Ok` |
| `transcript` | 前任對話紀錄的檔案，沒有就 `None` |
| `ask(path)` | 請它寫交接，等到寫完。自己寫進 `path` 的回 `Ok(None)`；用回覆交出來的回 `Ok(Some(全文))`，流程會存檔，也放進新對話的開頭。寫不成回 `Err(結果)`，舊的留著 |
| `hold_mail(true／false)` | 等交接時進來的信先留著，換好或沒換成都會放開。自己排佇列的背景夥伴一定要做；信還留在收發室的（Claude 視窗）用預設就好。**信已經進了夥伴自己收件匣的也要做**，例如 pi：信一到就寫進 pi 的收件匣，不先扣住，等交接時會被舊的那一位讀走。請它寫交接的那一封要能越過扣住的信送到 |
| `unchanged` | 等的這段時間沒有換成別的視窗或對話。流程會在它之後再問一次 `alone`，各家不用自己查第二次 |
| `replace` | 關舊的、開新的，第一句話用給的那一段。舊的關不掉或新的開不起來，照實回失敗 |

它的對話壞了、寫不出交接時，`ask` 用同一檔的 `wrote_none(原因)` 回失敗：句子裡寫明可以按「開新對話」，結果帶 `"next": "new_chat"`。交了空白的交接，流程也回同一種。各家不要自己拼這一句。**失敗那一行只放字，不放按鈕**（狀態列不放按鈕是 #1907 的規矩）：本人照那句話，從夥伴選單按「開新對話」，送的是操作 `new_chat`，不自動做。`next` 留給程式分辨「這次該走哪條出路」，畫面不讀它。選單那顆由第六路寫好了。

請它寫交接的那段話只有兩種，都在 `handoff_ask.rs`：叫它存成檔案的 `ask_handoff_text`、叫它用回覆交出來的 `ask_handoff_reply_text`（第六路那條）。各家不另寫；測試會掃整個資料夾。

換班成功的結果欄位：`handoff_path`、`handoff_done`（流程會加）、`model`（沿用的型號，不知道就不帶）、`model_basis`（怎麼知道的）。

背景工作者（Gemini、Grok 這類共用引擎的）以前送 `handover` 等於直接開新對話，舊版畫面現在還是這樣送。所以要它寫交接的，送 `handover` 時多帶 `with_handoff: true`；沒帶的照舊直接開新對話，新版畫面要這個就送 `new_chat`。只有共用引擎的看這一欄，其他夥伴的 `handover` 一律寫交接。欄位存在 `relay.partner_ops.with_handoff`，電腦端的 `Op` 也多這一欄；自己組 `Op` 的地方（含測試）併的時候要補 `with_handoff: false`。

## 額度的兩種形狀

一個帳號的額度交這兩種之一，不要兩種都交，也不要把錢換算成幾成：

| 形狀 | 給誰用 | 內容 |
|---|---|---|
| `windows` | 用幾成算的：Claude、Codex、Gemini、Grok、Muse、MiniMax | 一段一筆：`name`（`five_hour`、`weekly`…）、`left_pct`（剩幾成，0～100）、`resets_at`、`read_at` |
| `balance` | 用錢算的：DeepSeek | 一份：`usable`（還能不能用，照那一家說的）、`amounts`（一種幣別一筆：`currency` 三個大寫字母、`left` 照原樣的數字字串）、`read_at` |

```json
{ "vendor": "deepseek", "balance": { "usable": true, "amounts": [{ "currency": "CNY", "left": "110.00" }], "read_at": "2026-12-27T05:00:00Z" } }
```

- 用完看 `usable`，不看金額是不是零。那一家沒說能不能用，才看是不是每一種幣別都是零。
- 沒有重置時間，畫面不寫「何時恢復」，寫「餘額用完，要先加值」。
- 金額用字串，不轉浮點數；幾種幣別就列幾筆，不加總、不換匯。
- 讀不到就整份不交，不交零。
- 金額只留在讀到它的那台電腦，先不送後台。後台現在也只收 `windows`。別台要看得到，得先決定金額能不能上傳。

## 開的時候選型號：哪幾家能選

電腦在啟動設定摘要裡回報 `launch_model_vendors`，例如 `["claude", "gemini"]`。別台的畫面只給清單裡有的那幾家選型號。

- 舊版電腦沒有這一項，當成只有 Claude、Gemini 能選；連選型號都不收的更舊版本，寫「那台電腦的 ASN 版本較舊，不能選型號，請先更新」。Codex、Grok 現在本來就不顯示這一欄，也不寫說明；接上的那一條要一起補上舊電腦的說明，不能留空白。
- 新的一家做好收型號之後，把自己的代號加進 `app/src-tauri/src/bridge/launcher/remote_model.rs` 的 `REMOTE_MODEL_VENDORS`，再到 `app/ui/lib/launch/model-catalog.mjs` 的 `LAUNCH_MODEL_RUN` 寫它是哪一種開法。測試會真的送一個型號進去，回報說能選卻不收，或收了沒回報，都會紅。
- 入口還關著的那一家，在同一檔的 `remote_model_vendors` 裡濾掉，入口開了才回報。測試用 `told_is_what_we_take` 開、關各驗一次。Codex 就是這樣接。
- 畫面判斷只問 `app/ui/lib/launch/remote-launch-models.mjs` 的 `remoteModelVendors`。
- 那台有回報清單、只是這一家不在裡面，寫「現在不能替這一家選型號」，不叫人更新。
- 背景夥伴送型號前要先核對那台列不列得出來，做法以第七路 Grok 那版為準：`remote_model_plan` 收一支 `bg_listed(廠牌, 型號)`，環境交 `bg_model_listed`，認得哪幾家寫在 `bg_model_vendor`。新的一家在那裡加一列，不另加參數、不另寫錯誤文字。

## 自動換班看誰的額度

巡檢一列一位夥伴（`bridge/compact.rs` 的 `Win`）。用的不是 Claude 額度的夥伴，自己那份放在 `own_quota`；沒帶才看 Claude 的。欄位名就這一個，不要另取。

- 用幾成算的：照現在的規則，額度夠才自動換，不夠或不知道就只提醒。
- 用錢算、沒有上限的（DeepSeek）：不擋，照壓縮次數自動換；讀到餘額用完才只提醒。經 pi 和自己的程式要一樣。

## 額度用完和送太快要分開

服務回「送太快，等一下」（常見的是 429）不是額度用完。不要標額度用完、不要扣住信、不要跟寄件人說用完了；等一下再試。只有那一家明講用完，或剩下的量是零，才算用完。各家照做，測試要有一例「送太快」。

## 思考強度怎麼帶

名字沿用 #6995、#6999 那一串（#7049、#7053、#7055），不另取：

| 哪裡 | 欄位 | 內容 |
|---|---|---|
| 送操作 `model` | `effort` | 那一家自己的檔名，小寫英文 1～16 字，例如 `high`。可以跟 `model` 一起送，也可以只送它 |
| `model` 的結果 | `effort` | 實際變成的那一檔，不是照選的那一檔回 |
| 詳情 `info` 的結果 | `effort` | 目前這一檔 |
| 詳情 `info` 的結果 | `efforts` | 這個型號可以選的，由低到高，例如 `["low", "high"]` |

- 讀不到目前那一檔，就不帶 `effort`，不猜。
- 沒有強度可調、或列不出有哪幾檔，就不帶 `efforts`，畫面不顯示那一段。
- 檔名給人看的字由畫面翻，電腦端只送代號。
- `efforts` 是這次新增的，Claude 與 pi 的檔位是固定的，照舊可以不送。後台收 `effort` 的部分在 #7049，那張進主線之前，別台電腦送不過去。

## 接手自己開的

各家寫一支 `<廠商>_adopt.rs`，照 `grok_adopt.rs`、`pi_adopt.rs` 現在的樣子，不另做一層：

- `proc_pid`：名單上那一列程序的標籤換成程序編號；不是這一家的回空。
- `resolve`：從程序編號找出唯一那段對話，回 `Found`，至少有 `session_id`、`cwd`。對到零段或多段、記錄過期，回白話原因，什麼都不動。
- 找到之後的重開、名字、資料夾檢查，用 `dispatch.rs` 現成的路。

Claude 的接手（`takeover.rs`）有自己的登記檔可以對，不走這一支。

## 看懂終端在問什麼

畫面種類只有一份清單：`app/src-tauri/src/launch/screen_catalog.rs` 的 `SCREEN_CATALOG`。名單說明、提醒、終端上的提示都從它查。

- 種類用 Codex 那一串（#6446 分支）已經寫好的 `ScreenKind`：`Claude(…)`、`CodexApproval`。新的一家加一個自己的種類和一列說明，不要另開一份清單，也不要塞進 Claude 的種類。這個型別還在 #6446，七條分支都沒有；要用的等那張進主線，或先照它的形狀寫。第七路已經寫的 `launch/term/grok_prompt.rs`，等它進來再併成一種。
- 判斷寫在 `<廠商>_screen.rs`，收畫面文字，回種類與選項。有一點對不上就當認不得，不給按鈕。寧可漏報，不可給錯按鈕。
- 樣本放 `app/src-tauri/tests/fixtures/term-screens/`，用真的畫面；合成的檔名要寫 `synthetic`。

## 狀態來源

忙、閒、等回答、額度用完，由 `app/ui/lib/partner/partner-state.mjs` 的 `STATE_SOURCES` 決定哪個來源說了算。Muse 現在三種都認：忙閒、等回答、額度用完（`status` 送 `quota`）。

最近進度時間的欄位叫 `progress_at`，值是毫秒的整數（1970 年起算），送字串會被丟掉；後台要等 #7107、#7101 進主線才收。畫面這邊只有一份：`rosterEntryReport` 看到這個欄位就用，不分是哪一家，不另列名單。Claude、Codex、MiniMax 三條各寫了一份只認自己的，合併時都改用這一份。#7101 的 `stall-7006` 有一支測試寫「只有 Claude 引擎回報的來源收這個時間」，跟這一份一起進時要把那支改掉；在分支上已經併了 #7101 的（Claude、Muse 兩條）由那條自己改。電腦端只在忙碌而且超過十分鐘沒進展時送。

pi 三種都認：忙閒、等你回答（`waiting`）、要登入或額度用完（`held`）。

## pi 擴充的版本號

`plugins/pi/inbox.mjs` 的 `EXT_VERSION` 只有一串，大家共用。一個號碼只代表一件事，新的一律包含舊的：

| 號碼 | 代表 |
|---|---|
| 5 | 換得了型號 |
| 6 | 帳本的信一封一封回報：進了對話、做完了（`LETTERS_EXT`，#5162）。主線現在是這一號（#8811） |
| 7 | 再加上收得下停下這一輪、壓縮（`SELF_OPS_EXT`） |

- 要用某個功能，就看那個功能的門檻，不看最新號碼。
- 做叫停、壓縮的分支不能拿 6 當門檻，不然只會回報的擴充會被當成停得下來。以第十一路的擴充為準，別條原樣拿。
- 再加功能從 8 開始，先寫進這張表再用。

## 資料庫檔與部署先後

第 1、2、4、5、6、9、10、13、14 支 12-29 已經在主線，別條不要再帶改過的版本。其他還在各條線。**合進主線的順序就是部署的順序**：主線檢查全綠後，後台會自動把新的資料庫檔套上去，再部署函式（`docs/BACKEND.md` 的「自動部署」）。檔名的號碼不管先後，比主線最新的小也照樣會套；同一批裡才照檔名排。所以這張表要當成**合併的順序**看，不能指望有人事後照表補套。

| 順序 | 資料庫檔 | 哪一條 | 改什麼 |
|---|---|---|---|
| 1 | `20261227213000_partner_account_via_pi.sql` | 共用接口 | 經 pi 的夥伴用哪個帳號 |
| 2 | `20261227214000_launcher_model_vendors.sql` | 共用接口 | 存下「哪幾家能選型號」 |
| 3 | `20261228110100_cloud_partner_ops.sql` | Claude（雲端） | 雲端夥伴收得到改名與詳情 |
| 4 | `20261228150000_mail_tips.sql` | 共用接口 | 收信提示的兩張表、三支函式，信箱和群組訊息各一個觸發。不改別支的函式，順序不拘；後台 `relay` 同一張 PR 帶著 |
| 5 | `20261228160000_list_quotas.sql` | 共用接口 | 名單請求帶 `quota=1` 時，一次查完同一個主人每位夥伴的額度，給 `asn_who` 用。只加一支新函式，順序不拘 |
| 6 | `20261228170000_compact_notice_no_balance.sql` | 共用接口 | 請交接的提醒信多一種 `remind_no_balance`：用錢算的帳號餘額用完。在現有的函式裡換兩小段。先套它再更新電腦端；電腦端送這種被退回時，改送 `remind_unknown` |
| 7 | `20261228801000_partner_op_resume_codex.sql` | Codex | `asn_relay_partner_op` 放行叫回 Codex |
| 8 | `20261229917000_acct_switch_codex.sql` | Codex | 從別台切換帳號收 Grok、Codex |
| 9 | `20261228803000_partner_op_interrupt.sql` | Gemini、Grok | 收 `interrupt`。已經在主線（#8772） |
| 10 | `20261229830000_partner_op_new_chat.sql` | Gemini、Grok | 收 `new_chat`。已經在主線（#8835） |
| 11 | `20261228805000_cloud_claim_gemini.sql` | Gemini | 雲端代理登入時能自報 Gemini |
| 12 | `20261229918000_partner_pi_auth.sql` | Grok | 記下經 pi 的是帳號還是金鑰。整支重寫 `partner_account`，以第 1 支為底，要留著「pi 用 anthropic 算 Claude」。要在第 1 支、#6355、#7107 之後 |
| 13 | `20261229831000_partner_op_with_handoff.sql` | Gemini | `partner_ops` 多一欄 `with_handoff`，`asn_relay_partner_op`、`asn_relay_partner_op_pending` 跟著收、跟著給。要在第 3、9、10 支之後。已經在主線（#8835） |
| 14 | `20261229143000_mail_tips_status_line.sql` | 共用接口 | 收信提示的字多存第 2 版。已經在主線（#8827） |

- 第 11 支改 `relay.device_codes` 的兩個廠牌限制、`asn_device_code_start` 和 `asn_device_code_approve`，上面幾支都不碰。後台的 `BIND_VENDORS` 要一起放行，只改一邊會紅。先套它，再部署後台和官網文件。
- 第 7 到第 13 支 12-29 上午一起換過號，排在主線 `20261228726000` 之後。分支上還是舊號的，連回復檔和測試一起改成表上的。
- **第 10、13 支 12-29 傍晚又換過號**（`20261228804000`、`20261228807000` 改成表上的），#8835 併主線時照 asn真 說的，排到主線最新那支後面。**各條分支上舊號的那兩支和回復檔，併這一版時要刪掉**，不要兩個號並存；測試拿這裡的。
- 第 3、7、9、10、13 支都在改同一支函式 `asn_relay_partner_op`，做法是在現有的函式裡換掉一小段，所以五支疊得起來。
- **#7049（`20261224174500_partner_op_effort.sql`）和 #6738（`20261223663000_partner_op_model_id.sql`）都整支重寫這支函式。** 哪一張在我們之後才合，就會把叫回 Codex、叫停、雲端改名，還有主線已經有的 pi 型號規則一起蓋掉，套的當下不報錯，合進去幾分鐘後線上就壞。#6738 還會讓兩種參數個數的同名函式並存。所以這兩張要在我們之前合；趕不上的，改成在現有函式上換掉一小段，檔號換成最新的。
- 事後補救不能靠「照順序再套一次」：部署工具只收這次新增的檔。要補就另開一支新的資料庫檔。
- 三道擋：`supabase/test/partner_op_layers_sql.test.mjs` 照檔名順序套完全部的檔，後台、狀態表說做得到的，那支函式卻不收，就會紅；同一檔列著哪幾支可以整支重寫，多一支就紅；線上套壞了，發後台程式前的 `schema-check` 會列出這支函式不同，不要發。
- 第 8 支改的是 `asn_relay_acct_switch` 和指令表 `relay.account_switches` 的廠牌限制，上面其他幾支都不碰。**主線現在從別台切換 Grok 會失敗**：函式收，指令表只准 Claude，存不進去；這一支一起修好。後台的 `parseSwitch` 要一起放行；只改一邊，同一支測試會紅。
- **`asn_relay_set_node_caps`（節點能回報哪些能力）不要整支重寫。** 主線的 `20261227501600_pair_steps.sql` 在裡面加了 `dm_sync`，帳本靠它；第 3 支改成只在名單裡插一個 `partner_ops`，誰先誰後都不會蓋掉別人的。#6764 原本整支重寫、沒有 `dm_sync`，那一張 12-29 已經改成同樣的插法、換號成 `20261229110000_setup_login_window.sql`。`supabase/test/late_deploy_1917_sql.test.mjs` 會實跑「主線的先部署、還沒合的後補」，跟照號碼順序套的比，函式少一個字就紅；同一檔還會照號碼順序套完，再看這幾支改的東西是不是都還在。各條新增資料庫檔時，檔名（不含號碼）加進它的名單。`node_caps_cloud_presence_sql.test.mjs` 會拿後台的名單和資料庫套完後的那一份比，少了就紅。
- **主線的 `20261229832000_presence_live.sql` 整支重寫了二十幾支函式**，裡面有 `asn_relay_list`、`asn_relay_acct_switch`、`asn_setup_request`、`asn_relay_launch`。改到這幾支的檔，號碼要排在它後面，而且只換掉一小段、不整支重寫：排前面會被它蓋掉，整支重寫會把它的在線判斷蓋回舊的。第 17 版已經照這樣換了三支：#6355 的 `20261229914000_roster_state_source.sql`、#7107 的 `20261229915000_roster_progress_at.sql`（要在 #6355 之後）、#6764 的 `20261229913000_setup_login_window.sql`。#6764 自己也改好了，登入視窗這支以它那一份為準：檔名、內容、回復檔和測試都原樣拿它的，別條不要另外改。#6355、#7107 兩張 PR 本身還要照改。第 8 支（Codex）和第 12 支（Grok）的內容不用動，只換成表上的號。
- **各條分支上這幾支的舊號，併第 17 版時要刪掉**，連回復檔一起：`20261223610000`、`20261224475000`、`20261229110000`、`20261229916000`、`20261228802000`、`20261228806000`。
- 後台程式改到的有 `partner_ops.ts`（操作名單、`with_handoff`）、`asn_presence.ts`（雲端夥伴的能力）、`launch.ts`（哪幾家能選型號）。先部署後台、還沒套資料庫的話，叫停和雲端夥伴的能力會被資料庫退回。
- **新後台配舊資料庫會退回**，所以同一張 PR 裡資料庫檔和後台程式要一起，不要拆成兩張。反過來，雲端範本先更新沒關係：後台不認得的能力只會丟掉那一個，其他照收。範本放在官網，合進主線就上線，本來也保證不了最後。
- 要退回時順序相反：先退雲端代理範本，再退後台程式，最後從第 13 支往回套 `supabase/rollback/` 的回復檔。
- **同一支資料庫檔只准一條線改。** 別條要帶著它，就原樣拿最新的那一份，回復檔和測試也是。現在 `20261228110100_cloud_partner_ops.sql` 以第九路為準。
- 再加資料庫檔之前，先看這張表和各條分支用過的號，選一個沒人用的，加進表裡。

## 併的時候照這樣

七條只併共用接口這一條；最新主線和第九路已經在裡面，不用另外併。

12-29 起，共用接口拆出去的 PR 都以主線那一份為準：收信提示、名單額度、算哪一家、哪幾家能選型號、換班流程、叫停、餘額提醒、雲端額度說明、背景夥伴換班和「開新對話」（#8835）、收信提示第 2 版（#8827）、從連線通知夥伴操作（#8830），全部都進主線了。分支上同一個檔撞到時留這裡的，再補自己那一家的幾行，不要拿舊的整個蓋回去。

**主線多了一道守門（#6546）：電腦端每個檔寫死的中文只准變少。** 新句子放進 `shared/i18n` 兩份字串表，用 `i18n::text("zh-Hant", "鍵", &[…])` 取，要 `&'static str`、句子裡又沒有要填的字，用 `i18n::fixed("zh-Hant", "鍵")`。再跑 `node ci/gen-i18n-catalog.mjs`。從別檔搬過來的句子，改過寫法就算新的。少了的，在 `app/` 跑 `node ../ci/rust-chinese-ratchet.mjs --update` 把基準降下來。各家要自己把新加的句子搬完，不能把基準調高。環境變數登記表 `flags/table.rs` 一列一個變數的說明不算（#8852），照常加列就好。

| 檔 | 怎麼併 |
|---|---|
| `plugins/cloud-agent/node/lib.mjs` | 收件人的 `ownerOf` 用這裡的，已經合好 |
| `plugins/cloud-agent/doc/asn-cloud-agent.tpl.md` | 以這裡的為底，補自己那一家的段落 |
| `plugins/cloud-agent/test/_helpers.mjs` 的清單、`README.md` | 兩邊都留 |
| `site_official/public/skill/` 兩個檔 | 不手解，跑 `node plugins/cloud-agent/build.mjs` 重產 |
| `codex-hook.mjs` | 用有 `nameOf` 的那版（第五、十路有，第七路要換） |
| `app/src-tauri/src/bridge/partner_ops/tests.rs`、`bridge/tests/engines_it.rs` 登記測試的那一行 | 兩邊都留；自己那幾個另起一處寫，下次才不會再撞 |
| `app/test/golden/rust-chinese-baseline.json` | 拿這裡的，再跑上面那支降下來 |
| `shared/i18n` | 兩邊的字都留，再跑 `node ci/gen-i18n-catalog.mjs` |
| 背景夥伴換班和「開新對話」：`acp_handover.rs`、`acp_worker/` 的 `handoff.rs`、`admin.rs`、`turn_run.rs`，`acp_admin.rs`、`handoff_ask.rs`、`engine_ops.rs`，和 `new-chat-1917`、`acp_handover_1917` 三支測試 | 用這裡的（#8835）。五條分支帶的是第六路較早那份，句子還沒搬進字串表。自己那一家另外加過的幾行再補回來 |
| `partner-ops.mjs`、`partner-ops-ui.mjs`、`mobile-ops.mjs`、`settings-panel.mjs`、`launcher.rs` | 以這裡的為底，只補自己那一家的幾行 |
| `bridge/core/codex_known.rs` | 用第五路的 |
| `without_login_first` | 用第五路的，放在 `auto_resume/codex.rs` |
| `record_started_model`、`set_option` | 用第十一路的；第七路的 `send_model` 多的 `client.switched` 一行要留 |
| `note_native` 和第六路的 `native_note.rs` | 同一件事，留第六路那份 |
| 換班的 `ask_in_window` | 用第十二路的，Claude 也走它 |
| 換班的 `told_prompt`（前任用回覆交出全文時的第一句話） | 用第六路 `10c35ffd2` 起的：全文就附在後面，不再叫下一任去讀檔案。`handover.rs` 跟著它，第五路多開放的 `HeldMail` 也留 |
| `plugins/pi/index.ts` | 第十一、十二路都改過，兩邊都留；帳本進來時再照上面改版本號 |
| `agent_setup/proc.rs` 的 `start` | 用第十二路的，多一個「一行最長多少字」；別條呼叫它的地方補 `MAX_LINE_CHARS` |
| `procscan.rs`、`launch/pi_login.rs` | 用第十一路 `00092d087` 起的：認得 dsh，也認得 Linux 上程序名是 MainThread 的新版 Node。`pi_login.rs` 的句子這裡已經搬進字串表，以這裡的為底再補第十一路多的 |
| `deepseek-balance.mjs` | 第十一路的為底，第十二路改的留著 |
| `launcher/open_titles.rs`、`core/tick_ops.rs`、`handover_next.rs`、`auto_resume.rs`、`acct_remote/taken.rs`、`device-tree.mjs` | 第五路也改了，兩邊都留 |
| `list.js` 的 `switchAccountRow`、`switch-vendors.mjs` 的 `rowSwitchOf` | 用第五路 `4d20b9905` 起的：照那一列的廠牌送。其他條帶的都是舊的那行 |
| `launch/pi-models.mjs`、`launch/auto-run.mjs` | 各條只加了自己那一家，全部都留；只拿第十一、十二路的，經 pi 的 Gemini 會不見 |
| `partner-ops.mjs` 的 `opNeverWorks` | 用第九路的，多一個 `ctx`；第六路呼叫它的地方跟著補 |
| `handoff_wait.rs` 的 `wait_for_handoff` | 用第十一、十二路的，多一個 `gave_up`；別條呼叫的地方補 `&\|\| None` |
| `LaunchEnv` 的 `own_logins` | 這裡只有空的預設，名單的回報已經在用；真的內容用第十一、十二路那份 `own_login.rs`（兩份一樣，DeepSeek、MiniMax 都有）；第七路那份只有 DeepSeek |
| `ownProgramOf` | 第七、十一、十二路的 `mobile-launch.mjs` 在用，留著 |
| `tauri.mjs` 的 `makePiLoginApi` | 是 #6602 的，不是哪一家的。`open` 有人用；`remoteRequest`、`remoteStatus` 是到別台開 pi 登入視窗的入口，後台已經收、畫面還沒接，留著不要刪，由 #6602 那張接 |
| `app/test/file-size-baseline.json` | 數字照併完的檔實際算 |

- 換班寫不成時，那句話會叫本人從選單按「開新對話」。那顆按鈕這裡已經有了（#8835），第六路自己那一份不用留，以這裡的為準。
- 收信提示的字升到第 2 版：多一句請夥伴開始做事時回報狀態。測試要用到版號的，讀 `shared/mail-tips.json`（電腦端是 `mail::tips::now_v`），不要寫死。
- #7743 要接上主線 #7094 的 `term_ident.rs`、`win_term.rs`，不然打過 `/new` 的 Codex 開不了終端。第五路做。
- 併完至少跑：`plugins/cloud-agent/test` 全部、`vendor-contract-1917`、`mail-tips-1917`、`partner_op_layers_sql`、自己那一家的 Rust 測試。

## 七家合進來的順序（12-29 試疊過兩次）

在本機把七條照下面的順序疊在這條分支上，全部疊得起來。第二次用的頭：Codex `63a2e2b75b`、DeepSeek `efa8434a9d`、MiniMax `8652e7f8d3`、Grok `b42c2b0663`、Gemini `9946658c43`、Muse `b48f354208`、Claude `e4222eadba`。疊完電腦端（沒有畫面的版本）8,637 支全過；畫面、工具、守門只剩這條落後主線的基準，和測試機沒有 systemd 的紅。真的程式都還沒試。

**順序：Codex → DeepSeek → MiniMax → Grok → Gemini → Muse → Claude。** 別家多半帶著舊的 Codex 檔，所以 Codex 先；pi 的檔由 DeepSeek 打底、MiniMax 接著；Claude 只剩一個重產的檔會撞，放最後。

下面是第一次疊的數字；第二次是把新頭併上去，沒有從頭重疊。

| 疊的時候 | 撞到的檔 | 主要是什麼 |
|---|---|---|
| Codex | 2 | 說明表 |
| DeepSeek | 24 | 帶著舊的 Codex 檔 |
| MiniMax | 25 | pi 的句子兩家各搬一次 |
| Grok | 54 | pi、DeepSeek、MiniMax 的檔都帶著舊的一份 |
| Gemini | 39 | 換班和開新對話的舊版 |
| Muse | 41 | 廠牌清單，和舊的 Codex、DeepSeek 檔 |
| Claude | 1 | 重產的檔 |

這個順序裡 Grok 的資料庫檔（表上第 12 支）會比 Gemini 的（第 11 支）早進主線，兩支不碰同一個東西，沒關係。

輪到自己時，**先把不是自己的檔換成這條分支上的那一份，再併**，大半就不會撞。

### 同一句搬了兩次，留哪一個

同一句話有兩個名字，中英文又都一樣，字串表的檢查會紅。留右邊的，左邊那組的檔也用右邊那家的。

| 拿掉 | 留下 |
|---|---|
| DeepSeek 的 `pi.swap_*`、`pi.swapped` | MiniMax 的 `pi.hand_*` |
| DeepSeek 的 `pi.slash_*`、`pi.not_run`、`pi.request_stuck`、`pi.user_said`、`pi.new_chat_seen`、`pi.waits`、`pi.waits_for` | MiniMax 的 `pi.command_*`、`pi.command_failed`、`pi.not_withdrawn`、`pi.owner_said`、`pi.new_chat_done`、`pi.waits_for_you`、`pi.waits_for_you_on` |
| Grok 的 `model.not_told`、`model.other_in_use` | DeepSeek 的 `acp.model_*` |
| Grok 的 `account.switch_not_here` | Codex 的 `account.no_switch_here` |
| Gemini 的 `partner.slash_busy` | DeepSeek 的 `partner.hands_full` |
| DeepSeek 的 `launch.off_here` | MiniMax 的 `launch.disabled_here` |

替 Codex 開新對話的說明用第五路的 `partner.new_chat_codex`（會講紀錄還讀得到）；`partner.new_chat_window` 只給 pi 用。別條測 Codex 用 `new_chat_window` 的那支測試跟著拿掉。

### 廠牌清單的次序

`claude, codex, gemini, grok, muse, deepseek, minimax, pi`。工具清單是 `claude, codex, agy, grok, muse, dsh, pi, mcode`。每家只插自己那一個，不要重排。`shared/launcher-profiles.mjs` 和 `launch/model-catalog.mjs` 兩份的次序要一樣。

### 各家自己分支上紅過的，都修好了

| 誰 | 什麼 |
|---|---|
| 第五路 `63a2e2b75b` | 四句 `codex.*` 和 `chat-note.mjs` 重複，那邊改用 `t()` 取 |
| 第十一路 `efa8434a9d` | `pi.never_talked` 做法相同；`without_login_first` 留第五路 `auto_resume/codex.rs` 的 |
| 第十二路 `8652e7f8d3` | 抽出共用的 `acp_profile(名稱, 引擎, 執行檔, 參數)`，各家的背景設定都用它，不要再各寫一份 |
| 第十路 `b48f354208` | 三支測試檔縮回去；`muse_profile` 改用上面那支 |
| 第六路 `9946658c43` | `headless-gaps.json` 拿掉 `deepseek_balance`，`lib.rs` 的開關改成 `#[cfg(desktop)]` |
| 第七路 `b42c2b0663` | 重複的句子照上表換好 |

`bridge/mail.rs` 的 Muse、DeepSeek、MiniMax 三個名稱寫在同一行（照第十二路那行），不然疊起來會超過 800 行。

`ASN_CODEX_MANAGE`、`CODEX_MANAGE_UI` 的登記和說明，只留第五路那一列。

### 寫死的中文

疊完沒有任何一個檔比主線的基準多。原本就在主線的不擋合併，照下面的人，動到那個檔時順手搬：

| 檔 | 誰 |
|---|---|
| `agent_tools/acp_login.rs` | 第十二路，`d4cc249be3` 已經搬完；第七、十一路帶的是舊的，換成它的 |
| `quota/quota_readers/` 的 `creds.rs`、`parse.rs` 裡 MiniMax 的部分、`settings.rs` | 第十二路 |
| `quota/quota_readers/agy.rs` | 第六路 |
| `quota/quota_readers/` 的 `store.rs`、`run.rs`、`readers.rs` 和 `quota_readers.rs` | 第八路，七家都合完再搬，免得又撞 |

## 規矩

1. 定義只有一份。不夠用時回報給共用接口這條線改，各家不自己加欄位、不另寫一份。
2. 程式做好了，同一次改動把自己那個檔的狀態改掉。程式和狀態在同一條分支上，就直接寫 `done`，合進去才對得上；`ready` 只用在程式在另一條分支、另一張還沒合的 PR，或入口先關著等真機試；`why` 寫清楚是哪一種。寫好但沒真的試過的，`why` 要說沒試過什麼；整個開法都沒真的接過（例如 Gemini 的雲端），在那個開法加一行 `note` 說明。改名、關閉、切換模型、換班、詳情、叫回來、安裝、遠端開、選型號，測試會拿表和程式對，只改一邊會紅。
3. 切換模型和思考強度的畫面由 #7027 起那一串處理，各家不要動。
4. 沒在真機試過的，`why` 或說明裡照實寫。

守門：`app/test/ui/vendor-contract-1917.test.mjs`、`app/test/ui/vendor-base-1917.test.mjs`。

## 跟 #935 的關係

這份是 #1917（廠商適配介面）的第一步：先把要做齊什麼、接在哪裡定下來。`PLUGIN-PLAN.md` 第 5 節的 `VendorAdapter` 草案裡，已經有共用出口的部分（收信、背景執行、登入、安裝、終端畫面、用量格式）沿用現成的，不另造。
