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
| `pi` | 經 pi 這個殼 | 七家都要有。Gemini 和 Muse 還沒接進來 |
| `cloud` | 跑在雲端，用公開範本接進來 | Claude、Codex、Grok；Muse 用它自己的外掛（`own`） |

pi 和雲端範本不算廠商。但換班、詳情、重開後自己回來這類，各家經 pi 走的是同一支程式，做一次全部都有。所以 `contract.json` 每一項有 `sharedOn`：

- 列在 `sharedOn` 的開法：做一次全部都有，狀態只改 `routes/` 那一份；各家自己的檔再寫會被測試擋下。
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

一家一個檔，實作 `app/src-tauri/src/vendors/adapter.rs` 的 `VendorAdapter`，再加進同一檔的 `ADAPTERS`。現在搬過來的有 Gemini（`agy`，在 `app/src-tauri/src/vendors/gemini/agy.rs`）、Grok（在 `app/src-tauri/src/vendors/grok/adapter.rs`）、Codex（在 `app/src-tauri/src/vendors/codex/adapter.rs`，先搬列型號）和 MiniMax（在 `app/src-tauri/src/vendors/minimax/adapter.rs`，先寫終端畫面）；其他三家照舊，之後一家一張單搬。

程式裝在哪裡、最新版去哪裡問、登入了沒，寫成各家資料夾裡的一個 `DOOR`，再加進 `app/src-tauri/src/vendors/tool_doors.rs` 的 `DOORS`。沒有的格子不填，就是「不找、不問、查不到」。

| 函式 | 交什麼 |
|---|---|
| `id` | 廠商代號，跟 `shared/vendors/<代號>.json` 同一個 |
| `label` | 給人看的名字。手機選「哪一家（asn終端）」就用它 |
| `program`、`launch_key` | 執行檔的名字、啟動設定裡的代號。Gemini 是 `agy` 和 `gemini` |
| `in_asn_terminal` | 能不能開在 ASN 自帶的終端 |
| `terminal_keeps_exit` | 開在終端時要不要記下它怎麼結束的 |
| `terminal_args` | 開在終端時多帶的參數。核心給一個「去拿那一組」的函式，用得到的那家才拿，認不得就不帶 |
| `remote_background` | 別台電腦能不能開它的背景夥伴 |
| `resting` | 看終端畫面說它在忙、有空、輸入框有字、還是看不出來。沒有這種規則的不寫。取樣兩次、比對有沒有變，由核心做 |
| `refused` | 廠商擋下來時是額度用完還是送太快、多久後重置，以及要跟寄件人說的話。看不出來的回空的，照共用的說法 |
| `compaction_sign` | 怎麼知道它壓縮過對話：會自己說（Grok），或不會說、看用量從過半掉到不到一半算一次（MiniMax）。這兩種會記住次數，ASN 重開接著數。不寫就是不知道，不記也不顯示。Gemini 走自己的通道，次數由通道數，這裡不寫 |
| `quota_in_use` | 自動換班前要看的額度：現在登入的那個帳號讀到的那幾條。分不出來就回空的，只提醒、不自動換 |
| `menu` | 這一家的選單長得跟大家不一樣時才寫：問題、每一項要按的鍵和字、現在停在哪一項。認得是選單但不能替人按（例如可以複選），就給空的選項；要按的是 Enter 就給 `ENTER`。不寫就用共用的判讀。畫面和代答都問這一支，按哪一項一律由人決定 |
| `channel_args` | 內建通道的啟動參數。不寫就照啟動設定原樣 |
| `model_list` | 列型號用哪一句指令、要不要連錯誤輸出一起讀。還沒搬列型號的那家不寫。沒有這種指令的也不寫，例如 MiniMax 要開一段不送話的對話來問，寫在 `vendors/minimax/minimax_models.rs` |
| `model_rows` | 把「列型號」的輸出拆成代號和顯示名。讀不懂就回原因，寫進記錄 |

行程叫什麼、從哪個套件跑起來、哪些參數沒有終端畫面，寫成各家資料夾裡的一個 `MARK`，再加進 `app/src-tauri/src/vendors/process_marks.rs` 的 `MARKS`。

這一家現在列得出哪些型號，寫成各家資料夾裡的一個 `SOURCE`，再加進 `app/src-tauri/src/vendors/model_sources.rs` 的 `SOURCES`。快取、逾時和筆數上限在共用那邊，各家不自己管。

- 這一側只描述，不開程式、不讀寫檔、不連線。要不要照做由核心決定：執行檔檔名、控制字元、允許的資料夾，檢查都留在原本的地方。
- 還沒搬的 `agy` 部分：安裝、登入、讀額度、工具分類。
- 還沒搬的 Grok 部分：安裝位置、登入、讀額度、接手。
- 還沒搬的 Codex 部分：開視窗、收信、換班、接手、登入、讀額度。

## 收信、交信：照對話帳本

收信、交信照 [INBOX-LEDGER-5162.md](INBOX-LEDGER-5162.md)，這裡不另定一套。每一家要做到的六件事，和帳本的哪一步對上：

| 要做到的 | 帳本的函式 | 記成什麼 | 開關關著時怎麼做 |
|---|---|---|---|
| 收到通知 | 收下 `ledger_accept` 回的 `woken` | 不記 | 門鈴響就去後台拉信 |
| 領 | `ledger_claim`；橋一封一封領的用 `ledger_take` | `claimed`，已讀往前 | 沒有這一步，拉到就算確認 |
| 送進對話 | `ledger_mark`，`injected` | `injected` | 各家自己的檔 |
| 做完 | `ledger_mark`，`done` | `done`，做完的水位往前 | 交給引擎就跟後台確認；ACP 等那一輪結束 |
| 做不成 | `ledger_mark`，`failed`；沒送成、馬上可以再來的加 `soon` | `failed`，四次後不再試 | 寄一封「沒有做完」 |
| 回覆已寄 | `ledger_mark`，`replied`；`asn send` 帶「回哪一封」時由它記 | `replied` | `replied/`、`sent/` |

| 接法 | 誰領、誰標 | 什麼時候算做完 |
|---|---|---|
| Claude 視窗 | 橋。直接打進視窗的，外掛一封一封說「進去了」「做完了」 | 那一輪結束，而且該回本人的回了 |
| Codex | 橋 | 交給引擎就算 |
| ACP（走同一個引擎的背景夥伴） | 橋 | 一對一的信：那一輪結束，回了或做不成都算。群組訊息：交給引擎就算 |
| pi | 橋。擴充一封一封回報 | pi 全部停下來 |
| 雲端代理、Muse 外掛 | 那台上的收信程式 | AI 用原本的指令標完成 |

- 不新增自己的收信、已處理記號。
- 帳本的開關是 `dm_rooms`，關著時各家照舊收信，測試要照樣全綠。
- 收信時給夥伴看的提示是另一份：[MAIL-TIPS.md](MAIL-TIPS.md)。各家不要在自己的檔另寫一句給夥伴看的話。
- 開關關著時，其他家收信照舊實作 `app/src-tauri/src/bridge/engines/mod.rs` 的 `Engine`；Claude 走自己的 `app/src-tauri/src/bridge/worker.rs`。兩條交回來的結果相同：已轉交、失敗加原因、回覆全文。

## 都以帳本和共用連線為底

七家的收信、狀態、指令照這張表接，不另寫輪詢，也不另寫自己的收信：

| 要做的 | 電腦、沒有畫面的 ASN | 雲端代理 | 不要這樣做 |
|---|---|---|---|
| 收信、交信 | 上一節的帳本函式；信由橋交給引擎 | `node/ledger-mail.mjs`；Python 版和 Muse 用 `plugins/muse/ledger_mail.py` | 自己去後台拿信、自己存一份信或「處理過了」的記號 |
| 接指令（開新、改名、叫停、換班…） | 加在 `bridge/partner_ops` 和 `bridge/launcher.rs` 收的那一份 | 還沒有 | 自己去後台問有沒有指令 |
| 回報忙閒、額度 | 名單回報，和 `acct_remote` 的 `report_loop` | `recv.mjs` 的名單回報、`report.mjs` | 自己開一個迴圈送後台 |
| 往後台送 | `Relay` 的 `api`，連線通著時自己走連線，不通就走 HTTPS | `lib.mjs` 的 `api` | 自己組網址打後台 |
| 沒被叫醒時的保底 | `mailroom/poll_pace.rs` 的 `PollPace`，用 `watch()` 再等 `due` | `recv.mjs` 的 `armPoll` | 自己寫「每幾秒問一次後台」 |

讀這台自己的檔、看程序還在不在、問廠商自己的網站，不算問後台，可以自己定多久一次。讀到以後照上面那幾條送。

守門是 `app/test/ui/vendor-base-1917.test.mjs`：去後台拿信、拿指令的檔，和開連線的檔，都列在 `contract.json` 的 `base`。別的檔開始拿就會紅，列了卻沒在拿的也會紅。真的要加，同一張 PR 登記進去，並在說明寫為什麼不能用上表那一個。

## 只有背景、沒有視窗的怎麼標

`local` 的意思是「電腦上自己的程式」，不管有沒有畫面。分兩種：

| | 哪幾家 | 怎麼標 |
|---|---|---|
| 有終端版，收信在背景跑 | Gemini、Grok、MiniMax | 照常。`terminal` 照實寫：另開終端版看得到但收不到信，就是 `partial` |
| 完全沒有終端版 | DeepSeek | 廠商檔的 `local` 加 `"window": false`，`terminal` 寫 `na` |

- 只有「看它的終端畫面」這一項算不適用。等你回答、替你回答、打「/」指令、改名、關閉、叫回來、重開後自己回來、換班、停下這一輪、詳情，都不靠畫面，沒做就寫 `todo`，不能寫 `na`。測試會擋。
- 引擎名就用廠商代號 `deepseek`、`minimax`；經 pi 的還是 `pi`，不會混。

## 經 pi 時算哪一家

算帳號、用量、額度，一律用 `app/ui/lib/partner/partner-vendor.mjs` 的 `accountVendorOf`，後台 `partner_account` 是同一條規則，兩邊吃同一份案例（`shared/test-vectors/partner-account.json`）。看的是 pi 回報的提供者，不是模型名字：

| pi 的提供者 | 算哪一家 |
|---|---|
| `openai-codex` | Codex |
| `deepseek` | DeepSeek |
| `minimax`、`minimax-cn`（中國版） | MiniMax |
| `anthropic` | Claude（擁有者 2026-12-29 定）。pi 自己寫明用 Claude 訂閱登入時扣的是加購用量，所以帳號頁寫額度用完時，這一位可能還能用 |
| `xai` | 用訂閱登入時算 Grok；用金鑰、或舊版外掛沒說的，不算 |
| 其他（`openai`、`google`、`openrouter`…） | 都不算，可能是金鑰也可能是訂閱，不猜 |

Claude、Codex、Grok 用的是訂閱還是金鑰，看這位夥伴用量裡的 `login`（`plan`、`key`）：`key` 一律不算那個帳號。舊版外掛沒送時，Claude、Codex 照舊算，Grok 不算。

pi 自己另外登入，看不出登入的是哪個帳號。所以這一家只有一個帳號、而且那台對得到它時才算；有兩個以上就不算。

## 叫停：`interrupt`

停的是正在做的這一輪，夥伴和對話都留著，排著的信接著做。結果三種：停下來了（ok）、它本來就沒在做、停不下來（後兩種是失敗，帶原因）。寄件人收到「收到了，但沒有做完」（`acp_worker/fail_notice.rs` 的 `half_done`）。

每一家只寫「怎麼停」。畫面按鈕、後台允許清單、電腦端收單，各家共用一份，不要各做一顆。

## 換班怎麼接

流程只有一份：`app/src-tauri/src/bridge/partner_ops/handover.rs` 的 `handover_with`。順序是檢查、請前任寫交接、等到寫完、確認還是同一位、關舊開新、第一句話帶上交接。Claude 和共用引擎的背景夥伴（Gemini、Grok）都走這一份。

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

它的對話壞了、寫不出交接時，`ask` 回失敗：句子用 `handoff.retry_or_new`，寫明可以按「開新對話」，結果帶 `"next": "new_chat"`。**失敗那一行只放字，不放按鈕**（狀態列不放按鈕是 #1907 的規矩）：本人照那句話，從夥伴選單按「開新對話」，送的是操作 `new_chat`，不自動做。

請它寫交接的那段話只有兩種，都在 `handoff_ask.rs`：叫它存成檔案的 `ask_handoff_text`、叫它用回覆交出來的 `ask_handoff_reply_text`。各家不另寫；測試會掃整個資料夾。

換班成功的結果欄位：`handoff_path`、`handoff_done`（流程會加）、`model`（沿用的型號，不知道就不帶）、`model_basis`（怎麼知道的）。

背景工作者（Gemini、Grok 這類共用引擎的）以前送 `handover` 等於直接開新對話，舊版畫面現在還是這樣送。所以要它寫交接的，送 `handover` 時多帶 `with_handoff: true`；沒帶的照舊直接開新對話，新版畫面要這個就送 `new_chat`。只有共用引擎的看這一欄，其他夥伴的 `handover` 一律寫交接。欄位存在 `relay.partner_ops.with_handoff`，電腦端的 `Op` 也多這一欄。

## 開的時候選型號：哪幾家能選

電腦在啟動設定摘要裡回報 `launch_model_vendors`，例如 `["claude", "gemini"]`。別台的畫面只給清單裡有的那幾家選型號。

- 舊版電腦沒有這一項，當成只有 Claude、Gemini 能選；連選型號都不收的更舊版本，寫「那台電腦的 ASN 版本較舊，不能選型號，請先更新」。
- 新的一家做好收型號之後，在自己的 `SOURCE` 把 `remote` 填成它收型號的方式（`app/src-tauri/src/vendors/model_sources.rs` 的 `Remote`），再到 `app/ui/lib/launch/model-catalog.mjs` 的 `LAUNCH_MODEL_RUN` 寫它是哪一種開法。測試會真的送一個型號進去，回報說能選卻不收，或收了沒回報，都會紅。
- 畫面判斷只問 `app/ui/lib/launch/remote-launch-models.mjs` 的 `remoteModelVendors`。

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

- 種類照 #6446 寫好的 `ScreenKind`：新的一家加一個自己的種類和一列說明，不要另開一份清單，也不要塞進 Claude 的種類。那張還沒進主線，要用的等它。
- 判斷寫在 `<廠商>_screen.rs`，收畫面文字，回種類與選項。有一點對不上就當認不得，不給按鈕。寧可漏報，不可給錯按鈕。
- 樣本放 `app/src-tauri/tests/fixtures/term-screens/`，用真的畫面；合成的檔名要寫 `synthetic`。

## 狀態來源

忙、閒、等回答、額度用完，由 `app/ui/lib/partner/partner-state.mjs` 的 `STATE_SOURCES` 決定哪個來源說了算。雲端的 Muse 現在認忙閒和等回答，額度用完還不認。

最近進度時間的欄位叫 `progress_at`，值是毫秒的整數（1970 年起算），送字串會被丟掉；後台要等 #7107、#7101 進主線才收。畫面用共用的一份判斷，不分是哪一家，不另列名單。電腦端只在忙碌而且超過十分鐘沒進展時送。

pi 三種都認：忙閒、等你回答（`waiting`）、要登入或額度用完（`held`）。

## pi 擴充的版本號

`plugins/pi/inbox.mjs` 的 `EXT_VERSION` 只有一串，大家共用。一個號碼只代表一件事，新的一律包含舊的：

| 號碼 | 代表 |
|---|---|
| 5 | 換得了型號 |
| 6 | 主線現在的，再加上信一封一封回報進了對話、做完了（#5162） |
| 7 | 停下這一輪（#1918） |
| 8 | 換得了思考強度（#6999） |
| 9 | 收得到「/」指令，壓縮也走這個（#1918） |

- 要用某個功能，就看那個功能的門檻，不看最新號碼。
- 做叫停、壓縮的分支不能拿 6 當門檻，不然只會回報的擴充會被當成停得下來。擴充只有一份，別條原樣拿。
- 再加功能從 10 開始，先寫進這張表再用。

## 改同一支資料庫函式的時候

後台自動部署只套這次新增的檔，事後照順序再套一次也補不回來。所以：

- `asn_relay_partner_op`、`asn_relay_set_node_caps`、`asn_relay_list` 這類好幾家都要改的函式，只在現有的函式上換掉自己那一小段，不整支重寫。整支重寫會把別家已經加的一起蓋掉，套的當下不報錯。
- 檔號要比主線最新那支整支重寫的大，不然會被它蓋回去。
- 後台放行的操作和廠牌，資料庫也要收。只改一邊，`supabase/test/partner_op_layers_sql.test.mjs` 會紅：它照檔名順序套完全部的檔，再真的送一次。

## 規矩

1. 定義只有一份。不夠用時開單改這一份，各家不自己加欄位、不另寫一份。
2. 程式做好了，同一次改動把自己那個檔的狀態改掉。程式和狀態在同一條分支上，就直接寫 `done`，合進去才對得上；`ready` 只用在程式在另一條分支、另一張還沒合的 PR，或入口先關著等真機試；`why` 寫清楚是哪一種。寫好但沒真的試過的，`why` 要說沒試過什麼；整個開法都沒真的接過（例如 Gemini 的雲端），在那個開法加一行 `note` 說明。改名、關閉、切換模型、換班、詳情、叫回來、安裝、遠端開、選型號，測試會拿表和程式對，只改一邊會紅。
3. 切換模型和思考強度的畫面由 #7027 起那一串處理，各家不要動。
4. 沒在真機試過的，`why` 或說明裡照實寫。

守門：`app/test/ui/vendor-contract-1917.test.mjs`、`app/test/ui/vendor-base-1917.test.mjs`、`supabase/test/partner_op_layers_sql.test.mjs`。

## 跟 #935 的關係

這份是 #1917（廠商適配介面）：把要做齊什麼、接在哪裡定下來，並先搬 `agy` 一家。`PLUGIN-PLAN.md` 第 5 節草案裡，已經有共用出口的部分（收信、背景執行、登入、安裝、讀終端畫面、用量格式）沿用現成的，不另造；草案和這份不一樣時，照這份。
