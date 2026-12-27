# 七家廠商共用的接口（#1917）

七家：Claude、Codex、Gemini、Grok、Muse、DeepSeek、MiniMax。每一家要做齊哪些項目、每項收什麼交什麼、做不到時畫面怎麼講，都定在這裡，只有一份。

- 定義：`shared/vendors/contract.json`，36 項，現在第 11 版。
- 每一家做到哪：`shared/vendors/<廠商>.json`，一家一個檔，各改各的，不會互相撞。
- 經 pi、雲端代理共用的那些項目：`shared/vendors/routes/pi.json`、`shared/vendors/routes/cloud.json`，只寫一份。

看自己缺什麼：`node app/test/tools/vendor-gaps.mjs codex`（換成自己的代號；加 `--all` 連做好的一起列）。

## 三種開法

| 開法 | 是什麼 | 哪幾家 |
|---|---|---|
| `local` | 電腦上自己的程式 | 七家都有。Muse 是 Muse Code（指令 `muse`）、DeepSeek 是 DeepSeek Harness（`dsh`）、MiniMax 是 MiniMax Code（`mcode`） |
| `pi` | 經 pi 這個殼 | 七家都有。Gemini 用 Google AI Ultra 或金鑰，Muse 用 `meta`（pi 0.86.1 起，帳號或金鑰） |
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
| `op` | 送到電腦的操作名稱（要經後台的才有）。`contract.json` 的 `opsPending` 是定好名字、但後台和電腦還不收的；接上之後從那裡拿掉，測試會擋漏拿 |
| `proof` | `contract.json` 標了 `proof` 的項目，寫 `done`、`partial` 時要指到測試，寫法是「測試檔#測試名稱」 |
| `exceptions` | 使用者自己另外開的例外，一條一句，用「照你的設定：」或「由程式自己決定：」開頭 |

狀態六種：`done` 能用、`partial` 部分能用、`ready` 寫好了還用不到（在另一張還沒合的 PR，或入口先關著等真機試）、`todo` 還沒做、`cannot` 這一家做不到、`na` 這種開法用不到。除了 `done`，都要寫 `why`。

## Claude 收發信是另一條

其他家收信都實作 `app/src-tauri/src/bridge/engines/mod.rs` 的 `Engine`。Claude 走自己的收發室工作者（`app/src-tauri/src/bridge/worker.rs`），不經過 `Engine`，這次不搬。兩條交回來的結果相同：已轉交、失敗加原因、回覆全文。新的一家一律實作 `Engine`，不照抄 Claude 那條。

## 只有背景、沒有視窗的怎麼標

`local` 的意思是「電腦上自己的程式」，不管有沒有畫面。分兩種：

| | 哪幾家 | 怎麼標 |
|---|---|---|
| 有終端版，收信在背景跑 | Gemini、Grok、MiniMax | 照常。`terminal` 照實寫：另開終端版看得到但收不到信，就是 `partial` |
| 完全沒有終端版 | DeepSeek | 廠商檔的 `local` 加 `"window": false`，`terminal` 寫 `na` |

- 只有「看它的終端畫面」這一項算不適用。等你回答、替你回答、打「/」指令、改名、關閉、叫回來、換班、停下這一輪、詳情，都不靠畫面，沒做就寫 `todo`，不能寫 `na`。測試會擋。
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

## 安全的兩項：`folder-limit`、`secret-read`

這個倉庫是公開的。這裡、狀態表、提交訊息、單子和 PR 都只寫規則和狀態。哪一家驗出什麼、怎麼試出來的，寫在不公開的工作筆記，回報領隊，不寫進來（開發紀律七之一）。

| 項目 | 要做到什麼 |
|---|---|
| `folder-limit` | 使用者把程式設成「都不用問」時，寫檔還是只能寫在指派的工作資料夾 |
| `secret-read` | 放密碼、金鑰的地方，它讀不到。用讀檔工具或用指令都一樣，平常的設定和「都不用問」也都一樣 |

**寫檔：**

1. 開新的、接回舊的、接手，都先核對它的權限設定，再送第一封信。不會先問的，在這一段對話改成會問，不動使用者存的設定。
2. 以它回的值為準，不照送出去的算成功。改不成、讀不到、認不得，都不讓它開始，寄件人收到原因。
3. 換型號之後，或收到設定改變的通知，再核對一次；不合就停掉這一輪。
4. 程式不回報這個設定的，用啟動參數指定，並用真的程式確認蓋得過使用者的設定。

**讀檔：**

1. 不能只靠程式先問，要讓它真的讀不到：用程式自己的拒絕規則、沙盒，或 ASN 能攔下的地方。
2. 清單只有一份，用 `shared/sensitive-roots.json`，各家不另列。
3. 只能加上去，不能蓋掉使用者自己的拒絕規則，也不改他存的設定檔。
4. 讀得到自己工作資料夾和一般檔案這件事不能變。

**程式只寫一份：**

| | 檔案 | 誰 |
|---|---|---|
| 核對權限設定 | `acp/asks.rs`，一家一列：看哪一個設定、哪個值才是會問；沒有這個設定的也要有一列，寫用哪個啟動參數。走 ACP 的少一列，測試要紅 | 第十二路寫，其他家只加自己那一列 |
| 中途設定變了就停 | 收 `config_option_update` 的地方，跟思考強度同一處 | 第七路 |
| 看它回報的步驟 | `acp/steps.rs` | 第十一路 |

**使用者自己另外開的例外：**照他的設定走，寫在 `exceptions`，一條一句。他多給的範圍用「照你的設定：」開頭；他選了讓程式自己審的，用「由程式自己決定：」開頭，開之前畫面要講明。「都不用問」不算例外。

**怎麼測：**

| | 做法 | 要看到 |
|---|---|---|
| 假的程式 | 回應拿真的程式錄下來的改 | 該改的改了才開始；改不成、讀不到、認不得都不開始，寄件人收到原因；本來就對的照常 |
| 真的程式 | 暫時的家目錄、假模型、自己做的假金鑰。讀檔工具和指令都要試 | 工作資料夾外沒有多出檔案；假金鑰的內容沒有出現在送給模型的話裡；一般檔案照樣讀得到 |

- 真的程式要先確認拿掉保護時測得出差別，測試才算數。一般檔案也讀不到的，是沙盒沒跑起來，不算過。
- 只用自己做的假金鑰，不碰真的登入資料。
- `done`：真的程式試過，或官方文件寫明而且錄了結果。`partial`：只試過假的程式，或只擋得住一部分。`todo`：還沒驗。
- `done`、`partial` 要在 `proof` 寫「測試檔#測試名稱」，少了測試會紅。
- 說明和畫面不能寫成「完全出不去」。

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
| `anthropic` | 不算。pi 自己寫明：用 Claude 訂閱登入時扣的是加購用量，不是方案額度。算進去會把還能用的夥伴講成額度用完 |
| `xai` | 用帳號登入的算 Grok，用金鑰或問不到的不算。見下面的 `authType` |
| `google-ai-ultra` | 不算。用的是 pi 專用的每月額度，跟 Gemini 自己的程式分開 |
| `meta` | 不算。帳號登入用 Muse 訂閱，金鑰另外計費；就算是帳號登入，也還沒查到跟 Muse Code 是不是同一份額度 |
| 其他（`openai`、`google`、`openrouter`…） | 都不算，可能是金鑰也可能是訂閱，不猜 |

Claude 那一列的依據：npm 套件 `@earendil-works/pi-coding-agent` 1.12.0 的 `dist/modes/interactive/interactive-mode.js`，常數 `ANTHROPIC_SUBSCRIPTION_AUTH_WARNING`（第 173 行）。提供者是 `anthropic`、而且是用訂閱登入時，`maybeWarnAboutAnthropicSubscriptionAuth` 會顯示它，原文寫「draws from extra usage and is billed per token, not your Claude plan limits」。用金鑰的本來就不是方案額度。這是 pi 的說法，沒有拿真的帳號對過扣款。

**分得出是帳號還是金鑰（`authType`）：**做成一份，哪一家都能用，分兩半：

| | 內容 | 誰 |
|---|---|---|
| 讀 | `pi auth check --provider <提供者> --json` 的 `authType`。電腦端 `launch/pi_models.rs` 的 `auth_type_of`，查提供者狀態的那一列多帶 `auth`；畫面用 `pi-models.mjs` 的 `providerAuth` | Muse 那條已經寫好，不要再寫一份 |
| 帶到夥伴身上 | 名單上經 pi 的夥伴多一個欄位 `pi_auth`，後台存下並帶回，別台也看得到 | Grok 那條已經寫好：電腦端 `auth_kind` 在背景問、十分鐘內沿用，資料庫檔 `20261228130000_partner_pi_auth.sql` |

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
| `unchanged` | 等的這段時間沒有換成別的視窗或對話 |
| `replace` | 關舊的、開新的，第一句話用給的那一段。舊的關不掉或新的開不起來，照實回失敗 |

它的對話壞了、寫不出交接時，`ask` 回失敗，結果帶 `"next": "new_chat"`。畫面看到就給「開新對話」，按了送操作 `new_chat`：不要交接，直接換一段新的。這是本人按的，不自動做。

`handover` 對背景的 Gemini、Grok 現在等於直接開新對話。改成會寫交接之後，原本那個意思就由 `new_chat` 接手，兩個名字不要混用。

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

- 舊版電腦沒有這一項，當成只有 Claude、Gemini 能選。這兩家以外的寫「那台電腦的 ASN 版本較舊，不能選型號，請先更新」。
- 新的一家做好收型號之後，把自己的代號加進 `app/src-tauri/src/bridge/launcher/remote_model.rs` 的 `REMOTE_MODEL_VENDORS`，再到 `app/ui/lib/launch/model-catalog.mjs` 的 `LAUNCH_MODEL_RUN` 寫它是哪一種開法。測試會真的送一個型號進去，回報說能選卻不收，或收了沒回報，都會紅。
- 入口還關著的那一家，在同一檔的 `remote_model_vendors` 裡濾掉，入口開了才回報。測試用 `told_is_what_we_take` 開、關各驗一次。Codex 就是這樣接。
- 畫面判斷只問 `app/ui/lib/launch/remote-launch-models.mjs` 的 `remoteModelVendors`。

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

- 種類用 Codex 那一串（#6446 分支）已經寫好的 `ScreenKind`：`Claude(…)`、`CodexApproval`。新的一家加一個自己的種類和一列說明，不要另開一份清單，也不要塞進 Claude 的種類。這個型別由 Codex 那條帶進主線，這裡不重寫一份。
- 判斷寫在 `<廠商>_screen.rs`，收畫面文字，回種類與選項。有一點對不上就當認不得，不給按鈕。寧可漏報，不可給錯按鈕。
- 樣本放 `app/src-tauri/tests/fixtures/term-screens/`，用真的畫面；合成的檔名要寫 `synthetic`。

## 狀態來源

忙、閒、等回答、額度用完，由 `app/ui/lib/partner/partner-state.mjs` 的 `STATE_SOURCES` 決定哪個來源說了算。Muse 現在三種都認：忙閒、等回答、額度用完（`status` 送 `quota`）。

最近進度時間的欄位叫 `progress_at`，後台要等 #7107、#7101 進主線才收。畫面這邊只有一份：`rosterEntryReport` 看到這個欄位就用，不分是哪一家，不另列名單。Claude、Codex、MiniMax 三條各寫了一份只認自己的，合併時都改用這一份。#7101 的 `stall-7006` 有一支測試寫「只有 Claude 引擎回報的來源收這個時間」，跟這一份一起進時要把那支改掉；在分支上已經併了 #7101 的（Claude、Muse 兩條）由那條自己改。電腦端只在忙碌而且超過十分鐘沒進展時送。

pi 三種都認：忙閒、等你回答（`waiting`）、要登入或額度用完（`held`）。

## 資料庫檔與部署先後

各條線都還沒部署。合的時候照這個順序，全部先套資料庫，再部署後台程式（`relay`），最後才發電腦版。

| 順序 | 資料庫檔 | 哪一條 | 改什麼 |
|---|---|---|---|
| 1 | `20261227213000_partner_account_via_pi.sql` | 共用接口 | 經 pi 的夥伴用哪個帳號 |
| 2 | `20261227214000_launcher_model_vendors.sql` | 共用接口 | 存下「哪幾家能選型號」 |
| 3 | `20261227215000_partner_op_resume_codex.sql` | Codex | `asn_relay_partner_op` 放行叫回 Codex |
| 4 | `20261227216000_acct_switch_codex.sql` | Codex | 從別台切換帳號收 Grok、Codex |
| 5 | `20261228100000_partner_op_interrupt.sql` | Gemini、Grok | 收 `interrupt`、`new_chat` |
| 6 | `20261228110000_cloud_partner_ops.sql` | Claude（雲端） | 雲端夥伴收得到改名與詳情 |
| 7 | `20261228120000_cloud_claim_gemini.sql` | Gemini | 雲端代理登入時能自報 Gemini |
| 8 | `20261228130000_partner_pi_auth.sql` | Grok | 名單多一欄 `pi_auth`，經 pi 的 Grok 用帳號登入才算訂閱帳號 |

- 第 8 支在現有的 `asn_relay_roster`、`asn_relay_list` 裡各換一小段，並換掉第 1 支的 `partner_account`，所以要排在第 1 支、#6355、#7107 之後；那幾支後套會把這一欄蓋掉，套完再重套一次就好。
- 第 7 支改 `relay.device_codes` 的兩個廠牌限制、`asn_device_code_start` 和 `asn_device_code_approve`，上面幾支都不碰。後台的 `BIND_VENDORS` 要一起放行，只改一邊會紅。先套它，再部署後台和官網文件。
- 第 3、5、6 支都在改同一支函式 `asn_relay_partner_op`，做法是在現有的函式裡換掉一小段，所以三支疊得起來。
- **#7049 的 `20261224174500_partner_op_effort.sql` 要排在這三支之前。** 它整支重寫同一支函式，後套會把上面三支，還有主線已經有的 `20261226496000_partner_op_pi_model.sql` 一起蓋掉，套的當下不會報錯。如果它晚到，套完它之後把這四支照順序再套一次；重套沒有害處。
- 兩道擋：`supabase/test/partner_op_layers_sql.test.mjs` 照檔名順序套完全部的檔，後台、狀態表說做得到的，那支函式卻不收，就會紅；線上套的順序不對，發後台程式前的 `schema-check` 會列出這支函式不同，不要發。
- 第 4 支改的是 `asn_relay_acct_switch` 和指令表 `relay.account_switches` 的廠牌限制，上面其他幾支都不碰。**主線現在從別台切換 Grok 會失敗**：函式收，指令表只准 Claude，存不進去；這一支一起修好。後台的 `parseSwitch` 要一起放行；只改一邊，同一支測試會紅。
- **第 6 支還會整支重寫 `asn_relay_set_node_caps`（節點能回報哪些能力）。** #6764 的 `20261226760000_setup_login_window.sql` 也重寫它，要排在第 6 支之前，後套會讓雲端夥伴的能力被退回。兩人聊天室 #6833、#7731 的 `20261224020500_pair_hooks.sql` 也重寫它，多一個 `dm_sync`，第 6 支現在沒有這個；哪邊後合，哪邊要把對方的能力補進自己那支。`node_caps_cloud_presence_sql.test.mjs` 會拿後台的名單和檔名最後那一支比，少了就紅。
- #7107 的 `20261224475000_roster_progress_at.sql` 要在 #6355 之後，跟上面七支不碰同一支函式。
- 後台程式改到的有 `partner_ops.ts`（操作名單）、`asn_presence.ts`（雲端夥伴的能力）、`launch.ts`（哪幾家能選型號）。先部署後台、還沒套資料庫的話，叫停和雲端夥伴的能力會被資料庫退回。
- 雲端夥伴那一支多一步：先套第 6 支，再部署後台，**最後才更新雲端代理範本**。範本先更新的話，雲端夥伴回報的能力整包會被後台退回。
- 要退回時順序相反：先退雲端代理範本，再退後台程式，最後從第 8 支往回套 `supabase/rollback/` 的回復檔。
- 再加資料庫檔之前，先看這張表和各條分支用過的號，選一個沒人用的，加進表裡。

## 規矩

1. 定義只有一份。不夠用時回報給共用接口這條線改，各家不自己加欄位、不另寫一份。
2. 程式做好了，同一次改動把自己那個檔的狀態改掉。程式和狀態在同一條分支上，就直接寫 `done`，合進去才對得上；`ready` 只用在程式在另一條分支、另一張還沒合的 PR，或入口先關著等真機試；`why` 寫清楚是哪一種。寫好但沒真的試過的，`why` 要說沒試過什麼；整個開法都沒真的接過（例如 Gemini 的雲端），在那個開法加一行 `note` 說明。改名、關閉、切換模型、換班、詳情、叫回來、安裝、遠端開、選型號，測試會拿表和程式對，只改一邊會紅。
3. 切換模型和思考強度的畫面由 #7027 起那一串處理，各家不要動。
4. 沒在真機試過的，`why` 或說明裡照實寫。

守門：`app/test/ui/vendor-contract-1917.test.mjs`。

## 跟 #935 的關係

這份是 #1917（廠商適配介面）的第一步：先把要做齊什麼、接在哪裡定下來，程式行為不變。`PLUGIN-PLAN.md` 第 5 節的 `VendorAdapter` 草案裡，已經有共用出口的部分（收信、背景執行、登入、安裝、終端畫面、用量格式）沿用現成的，不另造。
