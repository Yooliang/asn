# 七家廠商共用的接口（#1917）

七家：Claude、Codex、Gemini、Grok、Muse、DeepSeek、MiniMax。每一家要做齊哪些項目、每項收什麼交什麼、做不到時畫面怎麼講，都定在這裡，只有一份。

- 定義：`shared/vendors/contract.json`，36 項。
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

狀態六種：`done` 能用、`partial` 部分能用、`ready` 寫好了還沒進主線、`todo` 還沒做、`cannot` 這一家做不到、`na` 這種開法用不到。除了 `done`，都要寫 `why`。

## Claude 收發信是另一條

其他家收信都實作 `app/src-tauri/src/bridge/engines/mod.rs` 的 `Engine`。Claude 走自己的收發室工作者（`app/src-tauri/src/bridge/worker.rs`），不經過 `Engine`，這次不搬。兩條交回來的結果相同：已轉交、失敗加原因、回覆全文。新的一家一律實作 `Engine`，不照抄 Claude 那條。

## 規矩

1. 定義只有一份。不夠用時回報給共用接口這條線改，各家不自己加欄位、不另寫一份。
2. 程式做好了，同一次改動把自己那個檔的狀態改掉。改名、關閉、切換模型、換班、詳情、叫回來、安裝、遠端開、選型號，測試會拿表和程式對，只改一邊會紅。
3. 切換模型和思考強度的畫面由 #7027 起那一串處理，各家不要動。
4. 沒在真機試過的，`why` 或說明裡照實寫。

守門：`app/test/ui/vendor-contract-1917.test.mjs`。

## 跟 #935 的關係

這份是 #1917（廠商適配介面）的第一步：先把要做齊什麼、接在哪裡定下來，程式行為不變。`PLUGIN-PLAN.md` 第 5 節的 `VendorAdapter` 草案裡，已經有共用出口的部分（收信、背景執行、登入、安裝、終端畫面、用量格式）沿用現成的，不另造。
