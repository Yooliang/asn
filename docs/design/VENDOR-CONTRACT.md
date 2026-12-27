# 七家廠商共用的接口（#1917）

七家：Claude、Codex、Gemini、Grok、Muse、DeepSeek、MiniMax。每一家要做齊哪些項目、每項收什麼交什麼、做不到時畫面怎麼講，都定在這裡，只有一份。

- 定義：`shared/vendors/contract.json`，36 項，現在第 2 版。
- 每一家做到哪：`shared/vendors/<廠商>.json`，一家一個檔，各改各的，不會互相撞。
- 經 pi、雲端代理共用的那些項目：`shared/vendors/routes/pi.json`、`shared/vendors/routes/cloud.json`，只寫一份。

看自己缺什麼：`node app/test/tools/vendor-gaps.mjs codex`（換成自己的代號；加 `--all` 連做好的一起列）。

## 三種開法

| 開法 | 是什麼 | 哪幾家 |
|---|---|---|
| `local` | 電腦上自己的程式 | Claude、Codex、Gemini、Grok |
| `pi` | 經 pi 這個殼 | Claude、Codex、Grok、DeepSeek、MiniMax |
| `cloud` | 跑在雲端，用公開範本接進來 | Claude、Codex、Grok；Muse 用它自己的外掛（`own`） |

pi 和雲端範本不算廠商。但換班、詳情、重開後自己回來這類，五家經 pi 走的是同一支程式，做一次五家都有。所以 `contract.json` 每一項有 `sharedOn`：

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

狀態六種：`done` 能用、`partial` 部分能用、`ready` 寫好了還沒進主線、`todo` 還沒做、`cannot` 這一家做不到、`na` 這種開法用不到。除了 `done`，都要寫 `why`。

## Claude 收發信是另一條

其他家收信都實作 `app/src-tauri/src/bridge/engines/mod.rs` 的 `Engine`。Claude 走自己的收發室工作者（`app/src-tauri/src/bridge/worker.rs`），不經過 `Engine`，這次不搬。兩條交回來的結果相同：已轉交、失敗加原因、回覆全文。新的一家一律實作 `Engine`，不照抄 Claude 那條。

## 經 pi 時算哪一家

算帳號、用量、額度，一律用 `app/ui/lib/partner/partner-vendor.mjs` 的 `accountVendorOf`，後台 `partner_account` 是同一條規則，兩邊吃同一份案例（`shared/test-vectors/partner-account.json`）。

看的是 pi 回報的提供者，不是模型名字：

| pi 的提供者 | 算哪一家 |
|---|---|
| `anthropic` | Claude |
| `openai-codex` | Codex |
| `xai` | Grok |
| `deepseek` | DeepSeek |
| `minimax` | MiniMax |
| 其他（`openai` 金鑰、`google`、`openrouter`…） | 都不算，不猜 |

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
| `hold_mail(true／false)` | 等交接時進來的信先留著，換好或沒換成都會放開。自己排佇列的背景夥伴一定要做；視窗型的信本來就留在收發室，用預設就好 |
| `unchanged` | 等的這段時間沒有換成別的視窗或對話 |
| `replace` | 關舊的、開新的，第一句話用給的那一段。舊的關不掉或新的開不起來，照實回失敗 |

它的對話壞了、寫不出交接時，`ask` 回失敗，結果帶 `"next": "new_chat"`。畫面看到就給「開新對話」，按了送操作 `new_chat`：不要交接，直接換一段新的。這是本人按的，不自動做。

`handover` 對背景的 Gemini、Grok 現在等於直接開新對話。改成會寫交接之後，原本那個意思就由 `new_chat` 接手，兩個名字不要混用。

## 規矩

1. 定義只有一份。不夠用時回報給共用接口這條線改，各家不自己加欄位、不另寫一份。
2. 程式做好了，同一次改動把自己那個檔的狀態改掉。改名、關閉、切換模型、換班、詳情、叫回來、安裝、遠端開、選型號，測試會拿表和程式對，只改一邊會紅。
3. 切換模型和思考強度的畫面由 #7027 起那一串處理，各家不要動。
4. 沒在真機試過的，`why` 或說明裡照實寫。

守門：`app/test/ui/vendor-contract-1917.test.mjs`。

## 跟 #935 的關係

這份是 #1917（廠商適配介面）的第一步：先把要做齊什麼、接在哪裡定下來，程式行為不變。`PLUGIN-PLAN.md` 第 5 節的 `VendorAdapter` 草案裡，已經有共用出口的部分（收信、背景執行、登入、安裝、終端畫面、用量格式）沿用現成的，不另造。
