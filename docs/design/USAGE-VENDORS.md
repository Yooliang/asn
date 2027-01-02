# 各廠牌用量盤點與共用格式（#2760）

狀態：盤點與格式定版，Codex、pi、ACP 內容用量已接後端，Codex、pi、背景 Gemini 累積 token 與快取讀取也已接。畫面層每區獨立判斷（#3937），判斷看的是正規化後鍵在不在，不是值有沒有：`usageOf` 只在原始用量帶了 `compact`／`compact_limit` 鍵時才帶 `compact`、`compactLimit`，沒帶 `compact`／`compact_limit` 的廠牌壓縮區不出現；帶了但值不明（`null`）照舊顯示「—」（壓縮次數目前不明），不放 0。各廠牌後端接資料不在這份的範圍，見最後一節。

## 現在各廠牌能拿到什麼

| 廠牌 | 內容用量（已用／上限／百分比） | 壓縮次數 | 累積 token | 快取讀取 | 帳號 | 來源 |
| --- | --- | --- | --- | --- | --- | --- |
| Claude | 有 | 有 | 有 | 有 | 有 | 名單的 `context_pct`／`context_used`／`context_limit`（`bridge/roster.rs`）；累積與壓縮由橋巡檢 Claude 對話記錄（`bridge/core/usage_tick.rs` 的 `usage_targets`，算法在 `usage_totals`） |
| Codex | 有 | 無 | 有 | 有 | 有（帳號清單） | 名單回報時讀該視窗 rollout 最後一筆 `token_count`：`last_token_usage.total_tokens` 是已用、`model_context_window` 是上限，算出 `context_pct`／`context_used`／`context_limit`（`vendors/codex/codex_state.rs` 的 `read_context_usage`）；累積 token 與快取讀取由橋巡檢同一份 rollout（`usage_targets` 也挑 `engine == "codex"`），從檔尾往前找第一筆讀得到 `info.total_token_usage` 的 `token_count`（數字壞掉或沒有的那筆跳過、用前一筆）：新送出是 `input_tokens` 扣掉 `cached_input_tokens`，快取讀取是 `cached_input_tokens`（比 `input_tokens` 大時以 `input_tokens` 為上限），輸出是 `output_tokens`（`codex_state.rs` 的 `read_total_usage`，接帳在 `vendors/codex/codex_usage.rs`）。續接（resume）同一個 rollout 往後寫、`total_token_usage` 接著往上累加不歸零，帳上各欄取較大值照舊；分支（fork）的新 rollout 帶著父 thread 的累積數（`session_meta.forked_from_id` 指向父 thread，第一筆 `token_count` 的 `total_token_usage` 減 `last_token_usage` 正好是分支當下父 thread 的累積），讀取時先扣掉這份父累積再入帳，分支視窗只算分支之後的量，夥伴合計不把父 thread 算兩次；分支第一筆缺本輪數字、算不出父累積時不入帳並寫記錄，不全額重複算（#5084，真機查證 codex-cli 0.160.1）。子代理的 thread 不在名單上，用量加進叫它的那個視窗的「其中子代理」（#6426）。Codex 沒有自動交接，也沒有壓縮次數可讀：後台放行表（`relay.usage_field_allow`）不放行 `compact`、`compact_limit`，名單用量不帶這兩個鍵，卡片不出現壓縮區，明細也不套用自動交接說明（#5083、#5535） |
| Gemini（agy／ACP） | 有 | 無 | 有（只有 ASN 開的背景 Gemini） | 有（同左） | 有（帳號額度讀取） | 走 ACP 的代理（Gemini、Grok 等）送的 `session/update`（`usage_update` 的 `used`、`size`）進名單三欄（`bridge/engines/acp_client.rs`）：小數四捨五入；數字不合理（負數、不是數字、缺欄、上限 0）就清掉那段對話的值，不繼續顯示舊數字，並在 log 記一次原文；驅動程序結束或重開、新驅動還沒送用量時，名單沿用同一段對話最後的值，接不回舊對話而改開新對話時不沿用（`acp_worker.rs` 的 `remember_context`）。agy 原生（非 ACP）由背景工作者讀 stream-json：每一步做完（`step_update` 的 `state` 是 `DONE`）帶那一步的 `usage`，目前上下文是最新一次回話的 `input_tokens` 加 `cache_read_tokens`，沒有上限（#6492）；累積 token 是每一步相加（`vendors/gemini/agy_totals.rs` 的 `count_step`，壓縮那一步也算），新送出是 `input_tokens`（不含快取）、輸出是 `output_tokens`（含思考）、快取讀取是 `cache_read_tokens`；同一輪裡同一步重送只算一次，別段對話編號的步驟記在子代理。不用 `result.usage`：它是整段累計，接回舊對話後會不會歸零沒有驗過，用它可能算兩次。巡檢時併進帳（`vendors/gemini/agy_usage.rs`），存檔成功才扣掉還沒存的量，ASN 重開從帳上接著加；ASN 當掉最多少算最後一輪巡檢（30 秒）那段。使用者自己開的 agy 視窗、Grok 等走 ACP 的代理沒有累積來源（#3322、#6422）；`vendors/gemini/agy_quota.rs` 讀的是帳號額度 |
| Grok | 無 | 無 | 無 | 無 | 有（帳號額度讀取） | `vendors/grok/grok_quota.rs` 讀帳號額度；非 ACP 的 Grok 沒有視窗層級的用量回報。走 ACP 時代理送了 `usage_update` 就照上一列進名單，Grok 代理實際有沒有送尚未查證 |
| pi | 有 | 無 | 有 | 有 | 依所接的模型帳號 | pi 擴充心跳時讀 `ctx.getContextUsage()` 的 `tokens`／`contextWindow`，寫進視窗登記檔的 `contextUsed`／`contextLimit`（`plugins/pi/inbox.mjs`），橋算出 `context_pct`／`context_used`／`context_limit`（`bridge/engines/pi.rs`）；`tokens` 是 null（壓縮後、下一輪回覆前）或讀不到就維持沒有、不放 0。累積 token 與快取讀取：擴充心跳時照 pi 頁尾的算法，把對話檔裡每則回覆、工具結果、用量紀錄、分支摘要與壓縮帶的 `usage` 加總（pi 的 `input` 不含快取），寫進登記檔的 `usageTotal`（`input`／`output`／`cacheRead`／`cacheWrite`，`inbox.mjs` 的 `usageTotalsOf`）；有一筆讀不準或全是零就整個不寫。橋讀登記檔時收下（`bridge/engines/pi.rs` 的 `usage_totals`），巡檢時記帳（`usage_targets` 也挑 `engine == "pi"`，接帳在 `vendors/pi/pi_usage.rs`）：新送出是 `input` 加 `cacheWrite`，快取讀取是 `cacheRead`，輸出是 `output`。舊擴充不帶這欄，用量列不出列、寫一次記錄。pi 沒有自動交接，跟 Codex 一樣：後台放行表不放行 `compact`、`compact_limit`，名單用量不帶這兩個鍵（#5083、#5535） |
| MiniMax | 有（只有用它自己的程式開的） | 無 | 有（同左） | 有（同左） | 有（帳號額度讀取） | quota readers 讀帳號額度；`mcode` 開的背景夥伴走 ACP，讀法同 Gemini 那一列，累積用量由程式每輪回報（#9228） |

「帳號額度」和「視窗用量」是兩件事：前者是這個帳號還剩多少額度（設定與帳號頁在用），後者是這一位夥伴的對話用了多少內容、累積多少 token（用量列與抽屜在用）。這份定的是後者的共用格式；前者不併進來。

## 共用格式：名單帶的用量

後台名單每一位夥伴可帶 `usage`（選填），畫面在 `ui/lib/roster/roster.mjs` 的 `usageOf` 正規化成 `friend.usage`，用量列與抽屜只吃正規化後的形狀，不再分廠牌寫死欄位。

後台送的欄位（全部選填，缺的不要送 0、不要送空字串充數）：

| 欄位 | 單位 | 意義 | 可缺 |
| --- | --- | --- | --- |
| `here` | token | 本視窗新送出＋輸出，含這段對話的子代理 | 可 |
| `before` | token | 其他視窗合計，含那些視窗的子代理 | 可 |
| `total` | token | `here + before`；沒送時畫面用兩者相加 | 可 |
| `cache_read` | token | 快取讀取，另列、不進 `total` | 可 |
| `sub` | token | 目前這段對話的子代理用量，已含在 `here` 與 `total` 裡，不再加一次 | 可 |
| `compact` | 次 | 已壓縮次數；沒有壓縮概念的廠牌不要送 | 可 |
| `compact_limit` | 次 | 自動交接次數設定；沒開就不要送 | 可 |
| `age_s` | 秒 | 這份資料多舊 | 可 |
| `device` | 文字 | 資料來自哪台設備 | 可 |
| `first_at` | ISO 時間 | 有用量記錄的第一天 | 可 |
| `since_at` | ISO 時間或 null | 最後一次「重新起算」；null＝從沒按過 | 可 |
| `since_total` | token | 起算後的量 | 可 |
| `custom_config` | 布林 | 這位用的是自訂設定 | 可 |
| `login` | `plan`、`key` | 經 pi 的夥伴現在用的是訂閱登入還是 API 金鑰；沒送＝不知道 | 可 |

內容用量不放在 `usage` 裡，走名單既有的三個欄位：`context_pct`（百分比，0～100 的整數）、`context_used`（token）、`context_limit`（token）。三個都沒有、但有 `usage` 時這一區仍在，寫「目前讀不到這個視窗的內容用量」；只有百分比沒有已用／上限時，畫面只寫百分比。已用或上限有送、但後台不收（超過 100,000,000、不是整數、負數、上限為 0）時，百分比也一起不收，三欄都空，照三個都沒有的規則顯示（有 `usage` 寫讀不到，沒有就是無用量資料），不出現有百分比沒數字的情形（後台名單整理 `supabase/functions/_shared/roster.ts` 的 `contextFields`，#2760）。

## 畫面規則

- 三區（內容用量、壓縮、累積 token）各自獨立判斷，`usageView` 看鍵在不在（`'compact' in u`），不是看有沒有值。原始用量沒帶 `compact`／`compact_limit` 時，`usageOf` 不帶壓縮鍵，壓縮區不出現；帶了 `compact: null`（有壓縮概念、次數不明）時壓縮顯示「—」、抽屜寫「壓縮次數目前不明」，不放 0。只送 `total` 時，內容用量區寫「目前讀不到這個視窗的內容用量」。累積 token 欄位缺時該區不出現。
- 某廠牌沒有某個概念（沒有壓縮、沒有快取、沒有累積記錄），就不送那個欄位，畫面那一區就不出現。後台由資料表 `relay.usage_field_allow`（廠牌、欄位）放行：`relay.partner_usage_json` 先組出全部可缺欄位（`cache_read`、`sub`、`compact`、`compact_limit`、`custom_config`、`login`），該廠牌在表上有任何一列，就只留表上列的欄位；該廠牌完全沒有列（新廠牌、廠牌不明）全部放行，跟以前一樣。目前表上有 `claude`（前五欄全放行）、`codex`、`pi`（`cache_read`、`sub`、`custom_config`，沒有壓縮與自動交接；`pi` 另有 `login`）。橋逐列送的 `compact_none` 旗標還在，兩邊任一邊說不放行就拿掉。接新廠牌時，在表上加那家的列，不用改函式；必送欄位（`here`、`before`、`total`、`age_s`、`device`、`first_at`、`since_at`、`since_total`）不進表、永遠送。
- 子代理用量（擁有者 2026-12-23 定案，#6416、#6420、#6430）：
  - 明細在「本視窗」下面多一行「其中子代理 N」，`sub` 大於 0 才出現；是 0、沒送、或沒有「本視窗」那一行時不出現（`app/ui/lib/usage/usage-since-view.mjs` 的 `sinceRows`）。電腦的明細浮層、手機抽屜與網頁用同一份列。pi 的 `sub` 一律是 0，所以不出現，資料表照舊放行這一欄；Codex 有用到子代理才有數字（#6426）。
  - 口徑是目前這段對話，跟「本視窗」相同，用後台給的數字（`relay.partner_usage_json` 取目前視窗的 `usage_sub`）。換過對話（例如自動交接、換班接手）之後，之前那幾段的子代理用量不在這一行裡。
  - 合計不變：子代理用量在橋記帳時就加進各視窗的新送出與輸出（`bridge/usage_totals.rs` 的 `WindowUsage::all`），「本視窗」「之前的視窗」、合計與起算後的量都已經含子代理。「之前的視窗」含那些視窗的子代理，但不另外拆出一行。
  - 夥伴在這台電腦上時，合計、本視窗、之前的視窗會換成本機帳本的數字，`sub` 不換：本機帳本 `UsageView` 的 `sub` 是各視窗加總，口徑不同。本機的「本視窗」比後台的小，或「之前的視窗」比後台的大（上一段已經併進去），代表本機已經換到新的對話、後台那份還是上一段的，這時不出現這一行，等名單更新（`app/ui/lib/usage/usage-model.mjs` 的 `mergeLocalUsage`）。
- `usage` 裡什麼數字都沒有（或格式不對）時，畫面走「無用量資料」，帳號那一區照樣顯示查得到的帳號。
- 數字一律是非負有限值；壞值在 `usageOf` 被丟掉，不會畫成 0。

## Codex 的子代理怎麼算（#6426）

0.180.0 實測，`vendors/codex/codex_usage_subs.rs`：

- 子代理是另一個對話檔，跟父對話放在同一個 `sessions`。第一筆 `session_meta` 的 `parent_thread_id` 是上一層；一層一層往上走得到這個視窗的，全部加進 `sub`，子代理再叫的子代理也算。
- 父對話的累積不含子代理，加上去不會重複算。
- 使用者自己分出去的對話只有 `forked_from_id`、沒有 `parent_thread_id`，不算子代理。
- 帶歷史開的子代理兩欄都有，自己的累積從 0 起算，檔案裡只抄來對話、沒有抄來舊數字；`fork_parent_usage` 照原本的算法扣出來是 0。
- 只找父對話那天和之後的資料夾。每個檔的第一行只讀一次，大小沒變就用上次的數字。
- 關掉再接回，檔案還在；再叫同一個子代理，累積往上加。

## 還沒做的（追蹤在 #2760）

- Gemini（agy）的視窗用量後端來源：對話記錄或事件裡有沒有，要查證後接進名單回報（`context_pct` 等三欄與 `usage`），畫面不用再改。Codex 內容用量已接（rollout `token_count`）、pi 內容用量已接（擴充 `getContextUsage()` 進登記檔）、ACP 內容用量已接（`usage_update`）；三家的百分比都用 `bridge/roster.rs` 的 `usage_pct` 四捨五入。狀態列的 `context_window` 只有互動 agy 視窗有、且不帶視窗對應。
- Grok（非 ACP）只有帳號額度、沒有視窗用量來源的證據；查證前不假裝有。
- 沒有壓縮概念的廠牌，壓縮區要消失或改名、不放空欄位（#2760 的寫法）：前端照鍵判斷（原始用量沒帶 `compact`／`compact_limit` 就不畫壓縮區），後台由 `relay.usage_field_allow` 放行欄位（#5535），Codex、pi 已不送這兩個鍵。接其他廠牌時在表上加那家放行的欄位。
- `usage_targets` 目前巡 Claude、Codex、pi、背景 Gemini，以及代理每輪有回報用量的背景工作者（現在是 Grok（#7808）和 MiniMax 自己的程式（#9228）），清單是 `bridge/core/usage_tick.rs` 的 `USAGE_VENDORS`（一家一列：引擎名、巡不巡、有沒有自動交接；`acp` 這一列是「記得到用量的那段對話才巡」，背景 Gemini 自己記，Grok 和 MiniMax 由程式每輪回報：Grok 寫在 `_meta.usage`，MiniMax 寫在標準的 `usage`）。其他廠牌接上時改這張表，測試要證明那家的視窗也會被巡到。
