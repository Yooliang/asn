# 後台與各端改用一條雙向 WebSocket：評估（#6187）

狀態：評估稿第二版，不改任何程式。擁有者 2026-12-22 的方向：後台與每個端之間一條雙向 WebSocket，收信、寄信、下指令都走它；現在打 HTTPS 的方式降為斷線時的備援。「做是一定要的」。同日擁有者定了四件事與一個容量目標，第二版照這些改：

1. Supabase 是付費方案（Pro）。
2. 下行與上行一起做，一開始就建常駐層，Supabase 只當資料庫。
3. 下行直接帶內文。
4. 網頁當第一個接上的端。
5. 容量目標：撐 10 萬個使用者。
6. #3069（一對一改成兩人聊天室，和群組同一套）與 #5162（信件收發共用層加統一帳本）已排進 0.4，要和這張一起做；第三節與第六節照它們對接。

基準：`origin/main`（2026-12-23）。逐項往來取自 [輪詢盤點-2161.md](../輪詢盤點-2161.md)（該文件基準 `e4d19a1a8`，行號之後可能位移，找位置以檔名加常數名為準）。身分驗證與權限的細節不在這份公開文件，另寄擁有者；這份只寫結構。

## 一、結論先講

1. **一開始就建常駐層，Supabase 只當資料庫。** 理由是容量：目標 10 萬個使用者、每人 2～4 條連線（本文統一用這個範圍；費用估算取中間值 3 條），同時在線最多 20～40 萬條。Supabase Realtime 的 Pro 方案同時連線上限是 1 萬條（官方限制頁，原文表見 5.1），官方說付費方案可請客服調高、沒寫能調到多少；超出額度的連線費，官方計價頁寫每 1,000 條另收 10 美元（見 5.1），20～40 萬條光連線費約每月 2,000～4,000 美元，而且不保證放行。Cloudflare Durable Objects 的官方限制頁沒有列「每帳號同時連線總數」，不等於沒有上限，要實測；照每個帳號一個物件的分法，月費估算在 10～30 美元量級；#6201 實測（5.2）單一物件掛 2 萬條、心跳不算請求、閒置時不收時長費，結論是**可行，不改走方案 D**（還沒量的三項見 5.2 結論）。
2. **連線層寫一份共用的，各端只換「收下來怎麼處理」。** 現在門鈴的 Phoenix 協定有三份各自寫的用戶端（Rust、網頁、雲端代理腳本），訊息格式、重連、補漏的規則要改三次。改成雙向時先把這層抽成一份純邏輯（格式、確認、順序、重連、備援），各端用工廠換掉兩塊：怎麼連（傳輸）與收到後怎麼處理（落地）。
3. **後台資料庫是唯一的真相，WebSocket 是加速管道。** 信、群組訊息、指令照現在寫進資料庫；常駐層負責「連線、推送、上行轉呼叫」。斷線、漏推、版本不合，一律退回現在的 HTTPS 路徑，所以每一步都能單獨回退。HTTPS 永遠留著，是備援也是舊版用戶端的路。
4. **下行直接帶內文**（擁有者決定）：端收到就能顯示，不必再拉一次。因為內文會經過常駐層，這層不存內文、不記內文，細節在私下附件。
5. **網頁第一個接上。** 只有一端、最容易觀察與回退，也順便處理 #6028（網頁訊息要切分頁才出現）。
6. **每台每天的定時請求預估少約 93%～97%**（基準：電腦在畫面開著時每天 7,488 次，降到每天 200～500 次；估算，算式與其他基準見第五節）。
7. **和 #3069、#5162 對齊：** 一對一改成兩人聊天室後，一對一與群組是同一種「房間訊息」，連線層的下行只需要處理一種訊息事件；#5162 的共用收信層與本機帳本，就是連線層的「收下來怎麼處理」那一塊，兩邊要定同一個入口（見 3.6）。

## 二、現在的往來：哪些走 HTTPS、哪些走門鈴

先講共同點：所有端打的是同一個後台函式 `relay`，用 `?action=` 區分動作（見 [BACKEND.md](../BACKEND.md)）；門鈴是後台寫入新信後，對收件節點的專屬頻道廣播一次、不帶內容，端一響就去拉。門鈴會掉，所以每個端另外有定時補拉。

| 往來類別 | 動作（`?action=`） | 現在怎麼走 | 定時補漏 |
|---|---|---|---|
| 收信 | `inbox`、`ack` | 門鈴響了才拉；拉完回確認 | 每 120 秒全拉一次（電腦 R20／U2、雲端代理 recv） |
| 寄信 | `send`（帶 `client_id` 去重）、`attach_*` | 純 HTTPS，一封一次 | 無 |
| 群組 | `room_list`、`room_read`、`room_post` | 門鈴帶「群組」種類；拉信時順便讀 | 每 60 秒重抓群組清單（U15） |
| 在線與名單 | `whoami`、`roster`、`asn_presence` | 純 HTTPS 定時回報 | 在線 60 秒（R1）、名單 60 秒（R20）、帳號與額度 300 秒（R2） |
| 後台下指令給本機 | 帳號切換（R3）、權限回答（R10）、終端核准（R11）、看畫面（R12）、指紋核對（R13）、遠端密碼（R9） | 後台寫入待辦、敲帶種類的門鈴；本機被叫醒後 HTTPS 去領取 | 各自 30～60 秒保底輪詢 |
| 已讀與狀態 | `read_sync`、`sent_status` | 純 HTTPS | 已讀 15 秒（手機 M2）、送達狀態 15 秒（U5） |
| 帳號層設定 | 設備順序、釘選（`account_*`） | 純 HTTPS | 各 120 秒（U28、U29） |
| 推播（手機進背景） | FCM | 後台直接推給系統，不走這條 | 不動 |

逐端看：

| 端 | 實作語言與位置 | 門鈴 | 其餘往來 |
|---|---|---|---|
| 電腦版 | Rust（`app/src-tauri/src/mailroom/bell.rs`、`relay/`）＋畫面（`app/ui`） | Rust 連一條，收到後發 `relay-bell` 事件給畫面，並叫醒各迴圈 | 畫面經 `transport` 叫 Rust 指令，Rust 再打 HTTPS；縮到系統匣時 Rust 迴圈照跑（R1～R12 多數不能停） |
| 手機（Android） | 同一份 Rust 與同一份畫面（Tauri） | 同上 | 同上；進背景靠系統凍住程序、推播補（`PUSH-FCM.md`）；前景另有 M2、M9、M11 三條 15～30 秒輪詢 |
| 網頁 | 純 JS（`app/ui/lib/web/`），沒有 Rust | `web-bell.mjs` 自己連一條，發同名的 `relay-bell` | `web-backend.mjs` 直接 `fetch`；`web-commands.mjs` 把畫面的指令名對到 `?action=`；在線回報 60 秒（`web-presence.mjs`） |
| 雲端代理 | 技能文件內嵌的 Node 腳本（`site_official/public/skill/asn-cloud-agent.md`，`recv.mjs`） | 腳本自己連一條 | 每 2 分鐘補拉；名單與心跳 60 秒；信先寫本地檔並 fsync 才確認 |
| 無畫面 Linux | Rust（`headless.rs`、`inbox_mode.rs`，執行檔 `asn-bridge`） | 與電腦版同一份 `bell.rs` | 補拉 120 秒、名單 60 秒；信先寫 `inbox.jsonl` 才確認 |

另有一條已存在的 WebSocket：忙閒狀態頻道（`presence_conn.rs`、`presence_run.rs`，電腦版與無畫面版都已接線；後台那端的憑證動作預設關著，見 BACKEND.md「忙閒頻道的短效憑證」）。它證明三件事：Rust 端已有可重用的「連線、加入、心跳、重連」殼（`run_channel`）；後台已有「短效憑證＋頻道權限規則」的做法；網頁節點目前被排除在外，要補。

## 三、改成雙向後的樣子

### 3.1 共用介面（擁有者的方向）

擁有者的說法：本質是網頁，三端只有「收下來怎麼處理」不同，所以連線層做成共用介面，各端用工廠換掉自己那一塊。照這個寫：

連線層（一份，純邏輯）對外只有這幾件事：

| 項目 | 內容 |
|---|---|
| 建立 | `makeLink({ transport, sink, store, clock })`，四個零件都由各端的工廠提供 |
| 開關 | `start()`、`stop()`、`state()`（連線中、已連線、備援中） |
| 上行 | `request(action, body)`：一次請求等一次回應，回應與現在 HTTPS 的回應同形；連線不可用時自動走備援 |
| 下行 | 收到的每個訊息交給 `sink`，連線層不管內容怎麼處理 |
| 游標 | `store` 存「最後處理到哪」，重連時用來補漏 |

四個零件各端要換的實作：

| 零件 | 做什麼 | 電腦、手機（Rust） | 網頁（JS） | 雲端代理（Node） | 無畫面（Rust） |
|---|---|---|---|---|---|
| `transport` | 開 WebSocket、送收文字、心跳 | `tokio-tungstenite`（`bell.rs` 的 `run_channel` 升級） | 瀏覽器 `WebSocket` | Node 22 內建 `WebSocket` | 同電腦 |
| `sink` | 收到後怎麼處理 | 發 `relay-bell` 事件、叫醒指令迴圈、寫本機狀態 | 發同名事件給畫面；網頁沒有本機指令，指令類訊息直接忽略並記一行 | 先寫 `inbox.jsonl` 並 fsync，成功才確認 | 同雲端代理的寫檔規則，另叫醒橋 |
| `store` | 游標與去重 | 本機設定檔 | `sessionStorage`（分頁關了就從歷史補） | `relay.env` 旁的狀態檔 | 同雲端代理 |
| `clock` | 計時與退避 | `tokio::time` | `setTimeout` | `setTimeout` | 同電腦 |

連線層本身（訊息格式編解碼、確認、順序、重連、備援切換）寫一份。語言上有兩個執行環境：Rust（電腦、手機、無畫面共用同一份）與 JS（網頁、雲端代理）。建議做法：

- **JS 一份、Rust 一份、共用測試向量。** 一份放 `app/ui/lib/link/`（網頁直接用；雲端代理的腳本由官網技能文件內嵌同一份，現在就是這個做法）；Rust 一份放 `mailroom/`。兩邊吃同一個 JSON 測試向量檔（輸入訊息序列、預期的游標與動作），兩邊測試都過才算一致。不選 WebAssembly 把 Rust 編給網頁：多一條建置鏈、雲端代理的單檔腳本也用不上，不划算。
- 這樣門鈴協定從現在的三份各自實作，變成兩份加一份向量檔守門，少一份手寫的第三方客戶端。

### 3.2 現在三端已經共用到哪裡

| 已共用 | 說明 |
|---|---|
| 畫面程式 | 電腦、手機、網頁載入同一份 `app/ui`；畫面只呼叫 `transport.xxx`，不管底下是 Rust 還是 `fetch` |
| 動作名稱 | 網頁的 `WEB_BACKEND_COMMANDS` 把畫面指令名對到同一組 `?action=`，後台只有一個 `relay` 函式 |
| 事件名稱 | Rust 與網頁都發 `relay-bell`，畫面的處理一份 |
| Rust 整份 | 電腦、手機（Android 是同一份 Rust）、無畫面共用 `bell.rs`、`relay/`、`presence_run` |
| 後台 | 一個函式、一組資料表；門鈴、忙閒頻道都在同一個 Realtime |
| 備援網址機制 | `relay/entry.rs` 已有「主要入口壞了切備用入口、定時探測回來」的做法，連線備援可以比照 |

還沒共用的：門鈴協定的解析（Rust `bell_kind`、網頁 `classify`、雲端代理腳本各一份）；退避與重連常數（Rust 1～30 秒，網頁 5～60 秒、失敗 8 次放棄，雲端代理 1～30 秒）；「收下來怎麼處理」目前散在各端各迴圈裡，沒有單一入口。

### 3.3 訊息格式

一個信封，文字 JSON，欄位：`v`（協定版本）、`t`（種類）、`id`（請求與回應對應用）、`seq`（下行順序）、`a`（動作名）、`q`／`b`（查詢與內文，與現在 HTTPS 的 query、body 同形）、`ok`／`err`（回應）。

- 上行請求另有兩個選填欄位：`s`（登入憑證，等於 `x-asn-user`）與 `d`（網頁設備代號，等於 `x-asn-web`），要本人簽章的動作與網頁節點才用；回應另帶 `status`（HTTPS 的狀態碼）。
- 上行請求的動作名**直接沿用 `?action=` 的名字**。後台寫一個派發函式，WebSocket 與 HTTPS 兩個入口都呼叫它：兩條路徑行為一定相同，備援切換時不會出現「走 WebSocket 能做、走 HTTPS 不能做」。依 [唯一出口.md](../唯一出口.md)，這是新增一類共用出口，實作時要登記。
- 下行種類：`msg`（房間訊息，帶內文，見 3.6）、`cmd`（本機指令，取代 R3、R9～R13 的領取輪詢；只下發給電腦、手機、無畫面這類有本機動作的端）、`bell`（沿用，只給舊用戶端，新常駐層不再需要它）、`ping`／`pong`。
- 每個種類的未知欄位一律忽略，未知種類一律當作 `bell`（保守叫醒去拉），與現在 `bell_kind` 的保守規則一致。

### 3.4 確認、順序、補漏

| 問題 | 做法 |
|---|---|
| 對方收到怎麼確認 | 兩層。傳輸層：每個上行請求等對應 `id` 的回應，逾時（初定 8 秒）只對「已證實可安全重送」的動作重送一次、再改走 HTTPS，其餘動作逾時不自動重送、直接回報失敗給畫面（白話）；每個動作能不能重送見 3.5。應用層：收件確認仍是現在的 `ack`，蓋 `delivered_at`／`acked_at`，不改 |
| 順序怎麼保證 | 後台是唯一的序號來源：群組訊息已有群組內的 `seq`；一對一信用「收件節點＋寫入時間＋編號」的固定排序（現在的 `inbox` 就是舊到新）；#3069 做完後一對一也是房間序號，這一列就只剩一種。下行帶 `seq`，端只收比游標新的；發現跳號就整批重拉，不自己補洞 |
| 斷線重連怎麼補漏 | 重連後第一件事是 `resume`：帶游標，後台回游標之後所有未確認的信，等於做一次現在的 `inbox` ＋ `room_read`。補完才開始處理新的下行，避免新舊交錯。因此補漏不依賴任何「中間漏了哪幾則」的記憶，漏多少都能補 |
| 靜默漏推 | 連線活著但沒推到（後台異常、頻道換主）：保底輪詢留著，頻率從 2 分鐘降到 10 分鐘（降頻要等步驟 7，且用旗標逐台放） |
| HTTPS 備援何時接手 | 任一成立就接手：連線建不起來連續 3 次；心跳連續 2 次沒回（約 60 秒）；收到後台的「請退回輪詢」訊息；版本不合。接手後各迴圈回到現在的節奏，連線層在背景用退避（1 秒到 30 秒）重試；重連成功先 `resume` 補漏，再停掉輪詢。畫面對使用者只在備援超過 5 分鐘時講白話（「即時通知暫時不通，新信會稍晚才到」），原因寫進 log |

### 3.5 上行逾時重送：哪些動作可以重送

規則：**逾時預設不自動重送；只有證明過「重送一次的結果與送一次完全相同」的動作，才重送一次再改走 HTTPS。** 沒有證據的一律列「不重送」。

清單只有一份：`supabase/functions/_shared/action_retry.json`（`safe` 是可重送，`keyed` 是帶鍵才可重送與它認的欄位，`unless` 是可重送的動作帶了哪幾欄就會寫、不能重送），判斷用同資料夾 `action_retry.ts` 的 `retryRuleOf`、`canResend`。動作總表沿用 `web_session.ts` 的放行與禁止清單，不另抄一份：總表裡有、這份沒列的就是「不重送」；總表沒登記的新動作沒有類別，而且 `web_session_test.ts` 會紅。

證據在 `supabase/test/action_retry_sql.test.mjs`：把線上的進入點 `relay/index.ts` 整支載入，接上套完全部 migration 的 PGlite，同一請求連送兩次，逐表比對資料庫。每個動作要同時成立：第一次真的有結果（寫入類真的寫到該寫的表）；第二次不改任何一張表（唯一例外是每個請求驗金鑰都會更新的 `nodes.last_seen_at`）；第二次不敲門鈴、不推播、不連外；第二次的回應與第一次相同，不同的欄位逐一寫在測試裡。清單多列一個沒有證據的動作，測試就紅。

逐一讀過程式與它呼叫的資料庫函式之後的現況（2026-12-24）：

| 類別 | 動作 | 逾時處理 | 證據與理由 |
|---|---|---|---|
| 可重送：純讀取 | `whoami`、`list`、`account_flags`、`avatar`、`partner_avatar`、`tts_voices`、`inbox_peek`、`sent_status`、`chat_history`、`room_list`、`room_pin_get`、`group_confirm_list`、`group_note_list`、`group_card_empty_list`、`group_card_find`、`partner_list`、`partner_ops`、`launchers`、`report_get`、`usage_list`、`acct_roster`、`device_replace_candidates`、`device_web_sessions`、`web_sessions_list`、`cloud_node_list`、`node_setup_status`、`node_update_status`、`node_device_key`、`attach_url` | 重送一次 | 實跑：一次、兩次都不改任何表 |
| 可重送：讀寫共用一個動作名，這次沒帶寫入欄位（#8857） | `account_name`、`account_settings`、`account_device_prefs`、`account_chat_pins`、`account_projects`、`account_notice_prefs` | 沒帶寫入欄位（或帶 `null`）才重送一次；帶了就直接回報失敗 | 哪幾個欄位算寫入，列在 `action_retry.json` 的 `unless`。實跑：沒帶時一次、兩次都不改任何表，帶了就真的會寫（`account_notice_prefs` 的 `topic`、`level` 要一起帶）。例外是 `account_name`：還沒取過名字、又沒帶 `fill_default: false` 時，第一次會補預設名，第二次不再動，也不蓋掉後來改的名字 |
| 可重送：讀取時順便把過期的收掉 | `acct_switch_status`、`term_req_list`、`perm_req_list`、`fp_show_status`、`secret_pending`、`cloud_channel_list` | 重送一次 | 實跑：第一次把過期的標掉，第二次沒有東西可標（`cloud_channel_list` 那支順便清的是過期的邀請碼） |
| 可重送：只往前、第二次不再動的寫入 | `inbox`（`delivered_at` 只在空的時候蓋）、`resume`（游標在請求裡，信與群組都照游標讀；信的 `delivered_at` 只在空的時候蓋，群組帶 `since` 不推進已讀）、`ack`（`acked_at` 只在空的時候蓋；第二次回 `acked: 0`）、`read_sync`（取較大的）、`room_card_use`（同一則同一種卡只扣一次；第二次多帶 `repeat: true`）、`attach_commit`（已就緒就直接回成功） | 重送一次 | 實跑：第二次不改任何表。中間夾了別的寫入也不會被蓋回去 |
| 帶鍵才可重送 | `send`（`client_id`）、`room_post`（`client_id`，2026-12-24 補上）、`partner_claim`（`claim_key`）、`room_read`（`since`） | 帶了那個欄位才重送一次，重送沿用同一個值；沒帶就不重送 | 實跑。`room_post` 重送回第一次的序號、點名與對不到的名字，不敲門鈴、不記叫醒、不推 LINE、不動卡片，另有一支專測（`supabase/test/room_post_client_id_sql.test.mjs`）。`room_read` 的 `since` 沒帶、或不是後台認得的非負整數，都會推進已讀，第一次的回應丟了就讀不回來，也有對照測試 |
| 不重送：覆蓋式寫入 | `set_name`、`set_avatar`、`set_partner_avatar`、`device_rename`、`window_rename`、`cloud_node_rename`、`group_rename`、`group_allow_others`、`group_member_update`、`group_card_default_set`、上面「讀寫共用一個動作名」那六個有帶寫入欄位的那次、`partner_archive`、`partner_usage_since`、`push_register`、`push_unregister`、`device_key_publish`、`roster`、`report`、`usage_report`、`cloud_channels_report`、`acct_report`、`partner_sync` | 直接回報失敗 | 寫的是整份新值，中間夾一次新的寫入，重送的舊內容就會把新的蓋掉（對照測試用 `set_name`）；其中改名類還會多留一筆群組小字或帳號紀錄。定時回報的那幾個下一輪本來就會再送，不需要重送 |
| 不重送：領取類 | `asn_presence`（回應順便把「安裝並登入」的要求交出去）、`launch_pending`、`partner_op_pending`、`acct_switch_pending`、`term_req_take`、`perm_req_take`、`fp_show_take`、`term_view_pending`、`secret_fetch`、`node_setup_code_fetch`、`device_code_poll`、`room_confirm_status` | 直接回報失敗 | 多數一領就標成已取走，第二次拿不到（對照測試用 `term_req_take`）；`fp_show_take`、`term_view_pending` 讀起來不會取走，但沒有證據測試，先照預設；`acct_switch_pending`（#8513）、`launch_pending`、`partner_op_pending`、`perm_req_take`、`asn_presence` 的更新要求（#8683）帶 `again: true` 時，取走了還沒回報的下一輪會再給，這一層一樣不重送 |
| 不重送：回報結果與做決定 | `acct_switch_result`、`launch_result`、`launch_cancel_result`、`partner_op_result`、`partner_op_progress`、`term_req_result`、`perm_req_result`、`fp_show_ack`、`fp_show_end`、`asn_setup_result`、`asn_setup_code_put`、`asn_update_result`、`term_view_accept`、`term_view_stop`、`term_view_report`、`term_req_decide`、`perm_req_decide`、`perm_req_reply`、`secret_reply`、`group_confirm_decide`、`group_card_submit`、`device_code_approve`、`acct_switch_cancel`、`launch_cancel` | 直接回報失敗 | 資料多半不會重複，但第二次常回「找不到」或「已處理」，用戶端會把成功當失敗（對照測試用 `partner_op_result`） |
| 不重送：計次與限流 | `acct_list`（名字像讀取，每次多記一筆通過方式）、`quota_read`、`device_code_peek`、`group_invite_preview`、`presence_token`、`link_token`、`tts`、`jev_pair` | 直接回報失敗 | 第二次會多算一次額度或多記一筆（對照測試用 `acct_list`） |
| 不重送：新增一筆、發通知、換金鑰、移除 | `chat_note`、`system_alert`、各種 `*_notice`、`acct_login_alert`、`device_key_alert`、`invite`、`register`、`reissue`、`leave`、`liff_login`、`launch`、`partner_op`、`partner_succeed`、`secret_request`、`term_req_create`、`perm_req_create`、`fp_show_request`、`term_view_start`、`term_view_notice`、`attach_init`、`attach_sweep`、`acct_switch`、`acct_share_create`、`acct_share_revoke`、`device_replace`、`device_replace_dismiss`、`device_code_start`、`device_key_bind_start`、`node_create`、`node_claim`、`node_rotate_key`、`node_setup_request`、`node_update_request`、`cloud_node_create`、`cloud_node_revoke`、`cloud_channel_invite`、`account_bootstrap`、`group_create`、`group_upgrade`、`group_leave`、`group_ai_add`、`group_ai_remove`、`group_member_remove`、`group_invite_create`、`group_invite_accept`、`group_invite_revoke`、`group_card_grant`、`room_confirm_request`、`room_card_request`、`device_web_logout`、`device_web_logout_all`、`web_logout`、`web_logout_all`、`web_logout_node`、`site_*` | 直接回報失敗，由使用者決定要不要再送 | 第二次會多一筆、多寄一次、換掉剛發的金鑰，或回「找不到」。要升級得先補鍵、後台去重、加證據測試，做法比照 `send` 與 `room_post` |
| 不重送：節點金鑰本來就不准做 | `room_create`、`room_add`、`room_remove`、`room_pin_set` | 直接回報失敗 | 後台一律回 403 |

結果：上行只對有證據的動作重送一次；其餘逾時就失敗，行為與現在 HTTPS 逾時相同。

`room_confirm_request`、`room_confirm_status` 已經可以帶 `client_id`（#8512），現在只給 `asn-cli` 由人或 AI 照原樣再跑時用；上面的分類沒改，連線逾時照舊不自動重送。

後台與常駐層那一半（#6205 第三片）：物件等後台 15 秒，比用戶端的 8 秒長，用戶端重送時第一次的回應晚到也收得到；同一條連線上同編號還在途，重送的那一個不再送進後台。`timeout`、`unreachable` 這兩種回應代表「不知道有沒有做成」，用戶端要當成逾時，照上表決定能不能重送。只走 HTTPS 的動作回 `https_only`，用戶端直接改走 HTTPS（後台什麼都還沒做，任何動作都可以改走）。

網頁那一半（#6205 第四片）：清單由 `node ci/gen-action-retry.mjs` 產生 `app/ui/lib/web/action-retry.mjs`（只留網頁能用的動作），兩份對不上測試會紅。一次沒回應，五分鐘內不再用連線送上行（重新接上就恢復），避免常駐層那邊關掉時每個動作都等到逾時。

電腦與手機那一半（#6205）：兩者同一份 Rust。連線接上不代表常駐層開了上行，所以每次接上先送一個 `whoami` 問候，有回才把請求改走連線；沒回就照舊走 HTTPS。後台還沒動手就退回的（`https_only`、401、`too_large`、`busy`）任何動作都改走 HTTPS。等不到結果一次，先停用、再問候一次。逾時沿用呼叫端原本的上限：短於 8 秒的（關閉時回報離線、取消推播）與長於 20 秒的不走連線。

雲端代理那一半（#6206）：挑路的規則和網頁同一份（`link-line.mjs` 的 `createLinkUplink`），接在 `lib.mjs` 的 `api()` 前面，跟著 `ASN_CLOUD_LINK`，沒有另一支開關。常駐層有沒有開上行不看旗標，照電腦的做法：每次接上先送一個 `whoami` 問候，有回才改走連線。問候沒回、送到一半等不到結果、或回 5xx，都先停用，5 分鐘後再問候一次，連線還在就一直這樣試；電腦是逾時後立刻再問候一次、沒回就等下次續期，雲端代理沒有人在畫面前等，用網頁那個 5 分鐘。不能重送的動作最多等 8 秒（原本 HTTPS 是 20 秒），沒等到算這次沒成功，下一輪再送。只有常駐收信的 `recv.mjs` 這樣送；`send.mjs`、`room.mjs` 等一次性的指令照舊走 HTTPS，因為一個節點只能有一條連線，它們自己再連會把 `recv` 那條擠掉。

### 3.6 和 #3069、#5162 怎麼接

兩張單的規劃（以單上與設計文件為準，以下是對接點，不是它們的內容）：

- **#3069：** 一對一改成兩人聊天室，和群組同一套：訊息一筆、對話內有序號，每個成員有自己的已讀位置，每台設備有收取游標。現在一對一存 `relay.messages`、群組存 `relay.room_messages`，兩套函式沒有交集。對連線層的好處：下行只有一種訊息事件（房間編號、序號、內文），補漏的游標也統一成「每個房間一個序號」，不再區分信與群組訊息。這件事會改後台資料模型，所以連線層的訊息格式要等它的設計定案，避免做兩套。
- **#5162：** 收信共用層加統一帳本：每台機器每個對話一個熱檔，編號用雲端序號；本機帳本記「寫進熱檔、領取、注入、處理完、回覆」；通知只是提示，真相是後台的最新序號與本機書籤的差。對連線層的對接：連線層的 `sink` 就是「寫進熱檔並 fsync」，`store` 就是這份書籤；連線層不再自己存一份游標。#5162 的初稿沒有明列寄信入口，連線層的上行 `send` 要和它對齊，這要在實作單裡先問清楚。
- **共同原則：** 序號只有一個來源（後台的房間序號）；各端的「已送達、已領取、已處理」是本機帳本的事，連線層只保證「依序、不漏、不重複地把訊息交給 sink」。
- **順序：** 連線層的訊息格式與游標，要在 #3069 的資料模型定案之後才能定稿；但連線、驗身分、心跳、重連、備援這些不依賴訊息內容的部分，可以先做（見第六節）。

## 四、後台怎麼承接

核心限制：Supabase Realtime 的 `broadcast` 是「用戶端把訊息送給同頻道的其他用戶端」，它不會呼叫我們的函式，所以只能做下行；而且連線數上限與費用隨連線線性成長，撐不到 10 萬使用者。擁有者決定一開始就建常駐層，Supabase 只當資料庫。

| 方案 | 做法 | 優點 | 缺點 |
|---|---|---|---|
| **B. Cloudflare Durable Objects（建議）** | 現有的 `relay.myasn.app` Worker 已在最前面；加一條 `/link` 轉給 Durable Object（每個帳號一個物件，帳號底下所有設備與網頁連到同一個物件）；用 WebSocket Hibernation 讓閒置連線不計時長、心跳用自動回應不喚醒物件；物件收到上行請求就呼叫現有的派發函式，後台寫入新訊息就通知對應物件推下行 | 真雙向；連線數不受 Supabase 限制；同一帳號的各端在同一物件，群組與一對一的推送、已讀同步、同帳號多端互通都是物件內的事；與現有前置 Worker 同一個平台 | 要新寫並維運一個服務；寄給別的帳號的訊息要跨物件呼叫；物件是單一執行緒，單一帳號的訊息量有上限（官方軟上限每物件每秒 1,000 次請求） |
| C. Supabase Edge Function 自己做 WebSocket 伺服器 | 在函式內升級 WebSocket | 不加新平台 | 單條連線有存活時間上限、函式無狀態，推下行要另外靠 Realtime，容量與費用與現在的 Realtime 相同，撐不到目標 |
| D. 另租 VM 跑 Node 或 Rust 服務 | 自管 | 最自由；單機可撐大量連線 | 要自己管機器、憑證、擴充、容錯與跨機推送（要自己加訊息匯流排），維運成本最高 |
| A. 只用現有 Realtime（下行） | 後台廣播帶序號與內容，上行維持 HTTPS | 不加機器 | 不是真雙向、撐不到 10 萬使用者；第一版評估時的建議，已被擁有者的決定取代，只留作並存期間舊用戶端的門鈴 |

結論：**採 B。** C、D 不選。若 Durable Objects 的實測結果（第一張實作單）顯示單物件連線數、心跳計費或延遲不符，退路是 D（自管服務，同一個訊息格式，端只換網址）。

常駐層與資料庫的關係：
- 物件不存內文。收到上行請求時呼叫現有的 `relay` 派發函式寫入資料庫（同一份授權與去重邏輯，`send` 的 `client_id` 冪等照用）；寫入成功後把「帶內文的下行」推給收件人所在的物件，再由物件推給各連線。
- 物件只存「這個帳號現在有哪些連線、各自的游標」這種可重建的狀態；全部丟掉也能由端重連後的 `resume` 從資料庫補回。
- 物件與資料庫之間走哪一條呼叫（現有 Edge Function，或直接連資料庫），是第二張實作單要定的事；原則是不另寫一份授權邏輯。

## 五、量化：少多少請求、多少連線

**請求量（估算）。** 公式：每個定時往來每天次數 ＝ 86,400 秒 ÷ 週期。下表是「條件全部成立時」的上限，實際因登入狀態、有沒有開遠端管理、看不看得到畫面而少；表中編號是輪詢盤點的項目。

| 項目 | 週期 | 每天次數 | 何時才跑 |
|---|---|---|---|
| 在線回報 R1 | 60 秒 | 1,440 | 一律（縮到系統匣也跑） |
| 名單回報 R20 | 60 秒 | 1,440 | 一律 |
| 補拉 R20／U2 | 120 秒 | 720＋720 | 一律（Rust 一份、畫面一份） |
| 帳號與額度回報 R2 | 300 秒 | 288 | 一律 |
| 帳號切換指令 R3 | 60 秒 | 1,440 | 開了遠端管理 |
| 遠端密碼 R9 | 60 秒 | 1,440 | 已登入 |
| 看畫面請求 R12 | 30 秒 | 2,880 | 開了遠端管理 |
| 畫面讀名單 U1 | 60 秒 | 1,440 | 畫面看得到（看不到放慢到 5 分鐘） |
| 群組清單 U15 | 60 秒 | 1,440 | 畫面看得到 |
| 選項框 U34 | 30 秒 | 2,880 | 畫面看得到 |
| 手機前景：已讀 M2 | 15 秒 | 5,760 | 手機前景 |
| 手機前景：密碼與終端詢問 M9、M11 | 30 秒各一 | 2,880＋2,880 | 手機前景 |

- **每台電腦（三個基準，算式）：**
  - 一律跑的五項：R1 1,440＋R20 名單 1,440＋R20 補拉 720＋U2 補拉 720＋R2 288＝**4,608**。
  - 加畫面開著的兩項（U1 1,440、U15 1,440）：4,608＋2,880＝**7,488**。
  - 表中電腦會跑的列全開（再加 R3 1,440、R9 1,440、R12 2,880、U34 2,880）：7,488＋8,640＝**16,128**，約 1.6 萬。
- **每支手機：** 一律項同電腦（4,608）；前景再加 M2、M9、M11，每天前景 2 小時是 12 分之 1：(5,760＋2,880＋2,880)÷12＝960。合計 4,608＋960＝5,568；再加畫面兩項約 8,448。
- **改成 WebSocket 後：** 定時往來換成「連線建立一次＋游標補漏＋保底輪詢」。保底降到 10 分鐘是每天 144 次；加上重連補漏（行動網路約每天數次到數十次）、使用者操作觸發的請求（寄信、翻歷史，這類不會少，只是改走 WebSocket 省下連線握手）。**每台電腦、每支手機每天預期剩約 200～500 次**（組成：保底 144＋重連補漏約 10～50＋使用者操作約 50～300；後兩項是假設，用步驟 0 的計數校準）。**少掉的比例（同一個算法）：** 以 4,608 為基準少 89%～96%；以 7,488 為基準少 93%～97%（本文對外講這個）；以全開 16,128 為基準少 97%～99%。
- 這是用週期推算的上限估算，不是實測。上線第一步（第六節的第 0 步）要先在後台與端各加計數，用真實數字校準這張表；沒有校準前，不拿這張表的數字當對外承諾。

**同時連線數與容量目標（10 萬個使用者）。** 現在每個在線端 1 條門鈴連線（電腦、手機、無畫面、雲端代理各 1 條，網頁每個分頁 1 條）；忙閒頻道開啟的端再加 1 條；看畫面時另有暫時的連線。改成雙向後目標是每個端 1 條（把門鈴、忙閒、指令合併到同一條），網頁每個瀏覽器 1 條（分頁之間推舉一個分頁連線，其他分頁用 `BroadcastChannel` 取，避免分頁數乘上去）。

| 規模 | 假設 | 同時連線（全部同時在線的上限） |
|---|---|---|
| 現況量級 | 20 個帳號，各 2 台電腦、1 支手機、1 個網頁 | 約 80 |
| 中 | 300 個帳號，同上 | 約 1,200 |
| 目標 | 10 萬個使用者，每人 2 到 4 條 | 20～40 萬（費用估算取每人 3 條，共 30 萬） |

同時在線的比例沒有數據，上限以全員在線算；步驟 0 的計數會給出真實的同時在線峰值。

#### 5.1 外部上限與費用的查證紀錄（2026-12-23）

狀態欄的意思：「已讀原頁」是我直接下載官方頁面、讀頁面原文，數字與引文和頁面一致（2026-12-23 讀；第一版標「摘要轉述」的項目已在 #6201 逐頁核對完）；「查不到」就是原頁沒寫，不補，要靠實測。Cloudflare 頁面會改版，引文以讀取當日為準。

| 項目 | 數字 | 出處 | 狀態 |
|---|---|---|---|
| Supabase Realtime 同時連線（Free／Pro／Team／Enterprise） | 200／10,000／10,000／10,000＋ | https://supabase.com/docs/guides/realtime/limits | 已讀原頁 |
| Supabase Realtime 每秒訊息、每秒加入頻道（Free／Pro） | 100／2,500 與 100／2,500 | 同上 | 已讀原頁 |
| Supabase 付費方案可調高上限 | 頁面寫「All limits are configurable per project. On any paid plan, including Pro, contact support to increase them.」；沒寫能調到多少 | 同上 | 已讀原頁 |
| Supabase 超出額度的連線與訊息費 | 每 1,000 條峰值連線 10 美元（Pro 含 500 條）；每百萬則訊息 2.5 美元（Pro 含 500 萬則）；頁面標示更新日 2025-03-18 | https://supabase.com/docs/guides/realtime/pricing | 已讀原頁 |
| Supabase 超過 10 萬條要用什麼 | 查不到 | 上列兩頁 | 查不到 |
| Durable Objects 物件總數 | 不限（原文「Unlimited (within an account or of a given class)」） | https://developers.cloudflare.com/durable-objects/platform/limits/ | 已讀原頁 |
| Durable Objects 單物件每秒請求 | 原文「An individual Object has a soft limit of 1,000 requests per second.」、「Each individual Object is inherently single-threaded.」；沒說明含不含 WebSocket 訊息 | https://developers.cloudflare.com/durable-objects/platform/limits/ | 已讀原頁 |
| Durable Objects 單物件同時 WebSocket 條數 | 沒有數字；最佳實務頁只寫「Durable Objects can act as WebSocket servers that connect thousands of clients per instance.」 | https://developers.cloudflare.com/durable-objects/best-practices/websockets/ | 已讀原頁，查不到數字，要實測 |
| Durable Objects 每帳號同時 WebSocket 總數、單物件記憶體上限 | 限制頁沒有這兩項；計價頁只寫時長以 128 MB 計：「Duration billing charges for the 128 MB of memory your Durable Object is allocated, regardless of actual usage.」，且同類別多個物件可能共用同一個 isolate 的 128 MB | https://developers.cloudflare.com/durable-objects/platform/limits/ 與 https://developers.cloudflare.com/durable-objects/platform/pricing/ | 已讀原頁，查不到，要實測 |
| Durable Objects 請求費與時長費 | 請求：付費方案每月含 100 萬次，每百萬加 0.15 美元；時長：每月含 400,000 GB 秒（每日 13,000 GB 秒），每百萬 GB 秒加 12.5 美元；超出部分進位到計費單位 | https://developers.cloudflare.com/durable-objects/platform/pricing/ | 已讀原頁 |
| Durable Objects WebSocket 計費 | 原文：「A request is needed to create a WebSocket connection. There is no charge for outgoing WebSocket messages, nor for incoming WebSocket protocol pings.」「a 20:1 ratio is applied to incoming WebSocket messages … 100 WebSocket incoming messages would be charged as 5 requests」 | https://developers.cloudflare.com/durable-objects/platform/pricing/ | 已讀原頁 |
| Hibernation 與自動回應 | 原文：「Durable Objects that are idle and eligible for hibernation are not billed for duration, even before the runtime has hibernated them.」「Application level auto-response messages handled by state.setWebSocketAutoResponse() will not incur additional wall-clock time, and so they will not be charged.」「Calling accept() on a WebSocket in an Object will incur duration charges for the entire time the WebSocket is connected.」 | https://developers.cloudflare.com/durable-objects/platform/pricing/ | 已讀原頁 |
| 心跳算不算一次請求 | 兩種心跳要分開看：(1) WebSocket 協定層的 ping：原文明講「no charge for … incoming WebSocket protocol pings」，不收費；(2) 應用層的自動回應訊息：原文只說不增加 wall-clock 時間所以不收費（指時長），沒有明說請求數算不算。結論：心跳改用協定層 ping 可以避開這個費用風險；若要用應用層自動回應，要實測請求數 | https://developers.cloudflare.com/durable-objects/platform/pricing/ | 已讀原頁；應用層部分原文沒明講，要實測 |
| Workers 轉送 WebSocket | 原文：「WebSocket connections made to a Worker are charged as a request」「WebSocket messages routed through a Worker do not count as requests.」；付費方案每月含 1,000 萬次請求、每百萬加 0.30 美元 | https://developers.cloudflare.com/workers/platform/pricing/ | 已讀原頁 |
| Workers 客戶端同時連線總數 | 限制頁只列「Each Worker invocation can have up to six connections simultaneously waiting for response headers.」，且說明收到回應標頭後不再占用這六條；沒有客戶端連線總數的上限 | https://developers.cloudflare.com/workers/platform/limits/ | 已讀原頁，查不到總數上限，要實測 |

由這張表得到的判斷（標「查不到」的項目只是估算前提，不是事實）：
- Supabase Realtime 的 Pro 方案在 20～40 萬條連線下，連線費約每月 2,000～4,000 美元（算式：(連線數－500)÷1,000×10 美元；費率已核對原頁），而且官方沒說能調高到哪裡，因此不採用。
- 官方原文核對完後，費率與計費規則都已確認；常駐層方案成不成立，取決於仍「查不到」的幾項（單物件連線條數、每帳號連線總數、單執行緒延遲、跨物件與區域），要靠 #6201 的實測。實測結果見 5.2：單物件連線條數、心跳計費、廣播與跨物件延遲都量到了，結論改寫在 5.2 開頭「結論」。

必須實測的事（#6201 的實測部分）：單物件實際能掛幾條連線；每帳號或每區域同時連線總數有沒有隱性上限；應用層自動回應的心跳算不算請求（協定層 ping 原文已明講不收費，優先用它，這項風險已降低；若用應用層自動回應而且算請求，30 萬條連線每 30 秒一次，一個月約 259 億次，算式：30 萬×每天 2,880 次×30 天；請求費會爆炸）；單物件單執行緒在高訊息量帳號（大群組）時的延遲；跨物件呼叫（寄給別的帳號）的延遲與費用；Worker 與物件之間的區域放置。

**費用估算（假設都標明，數字只是量級；單價已對 5.1 表的原文核對；2026-12-28 依 5.2 實測更新時長）：** 假設 10 萬個物件、每物件 3 條連線共 30 萬條，每條每天 4 則上行訊息、重連 1 次，每人每天收 5 封信，一個月約 6,000 萬次喚醒。請求合計約 2,580 萬次，扣掉含的額度約 2,480 萬次，每百萬 0.15 美元約 3.7 美元；前置 Worker 約 2,400 萬次請求，扣掉含的額度後約 4.2 美元；加每月 5 美元基本費。時長原本抓每次喚醒活躍 100 毫秒、以 128 MB 計（0.0125 GB 秒），約 75 萬 GB 秒、4.4 美元；5.2 實測空的處理函式每則約 1.8×10⁻⁵ GB 秒，6,000 萬次約 1,100 GB 秒，真的處理程式就算每則 10 毫秒（0.00125 GB 秒）也是約 7.5 萬 GB 秒，都在每月含的 40 萬 GB 秒內，時長費是 0。合計每月約 13 美元，合理範圍仍寫 10～30 美元。敏感的假設：真的處理程式每則超過約 50 毫秒才開始收時長費（每次喚醒抓 1 秒，時長費約 50 美元）；行動網路頻繁重連會拉高連線請求；物件不能休眠的情況見 5.2；心跳已實測不算請求。

#### 5.2 實測結果（#6201，2026-12-23）

做法：在現有 relay 的 Cloudflare 帳號另開一支測試 Worker（名稱 `asn-ws-probe-` 開頭，只含一個休眠式 WebSocket 的 Durable Object，程式在 `tools/ws-probe/cf/`），由 DGX 上的 `tools/ws-probe/load.mjs`、`fanout.mjs` 加壓；部署、讀用量、刪除由工作機用已登入的後台做，DGX 這邊沒有任何 Cloudflare 憑證。讀數取自 Cloudflare 的 GraphQL 分析（`durableObjectsInvocationsAdaptiveGroups`、`durableObjectsPeriodicGroups`、`workersInvocationsAdaptive`）。花費上限：擁有者定的上限是 20 美元；帳單頁的「支出上限（測試版）」可以分開設 Workers 與 Durable Objects，第一段小量實測（1,000 條、10 分鐘）之後、放大之前，由工作機把 Durable Objects 設成 10 美元（2026-12-23 台北 12:53，記在 #6201 的留言；第一段是在設上限之前跑的；Workers 沒設，因為正式 relay 也算在裡面），後面各段都在這個上限之下，沒有碰到。

| 實驗 | 設定 | 結果（DGX 端量到的） | 結果（Cloudflare 端讀到的） |
|---|---|---|---|
| 單物件連線數 | 同一房間，心跳用自動回應，每條每 5 秒一次 | 1,000／10,000（兩個行程各 5,000）／20,000（四個行程各 5,000）條都全部連上，期間被關的只有 1～3 條；連線建立 p50 約 450、p95 約 530 毫秒；往返 p50 約 160～170、p95 約 400～480 毫秒（20,000 條時其中一個行程較慢，p95 744 毫秒） | 最大連線 1,000／10,000／20,000；記憶體約 2.6／15／24.6 MB（約每條 1.2 KB）；CPU 與記憶體超限 0、內部錯誤 0。沒有找到上限：DGX 本機連接埠上限（約 2.8 萬）先到了 |
| 心跳計不計請求 | 1,000 條、10 分鐘，三種 | 協定層 ping 與自動回應的往返都是 p50 約 140～157 毫秒；應用層訊息（要物件處理）p50 259、p95 379 毫秒 | 協定層 ping 與自動回應：物件休眠，每分鐘只有連上與斷開幾列資料，`duration` 約 0.07～0.1 GB 秒；Worker 請求 994～1,014 次＝每條連線 1 次升級請求，心跳沒有增加請求。應用層訊息：每則訊息叫醒物件一次（119,000 則＝119,000 次呼叫），`duration` 2.11 GB 秒（約每則 1.8×10⁻⁵ GB 秒，處理函式是空的，真的處理要加上 I/O 時間） |
| 單物件廣播 | 100 條接收者，目標每秒 1、10、50 則（每秒則數是目標值，本機量 50 則實際約 48 則，所以每秒約 4,800 則送達） | 全部送達、0 遺失；最後一條收到的 p50 約 176～200、p95 約 224～328 毫秒（含到美西的往返約 150 毫秒） | 最大記憶體約 19.7 MB，CPU 與記憶體超限 0 |
| 跨物件呼叫 | 一個物件呼叫另一個物件推給 100 條，每秒 1、10 則 | 全部送達、0 遺失；最後一條 p50 約 188～199、p95 約 397～493 毫秒（兩個物件在同一地區附近，沒有量到跨區） | 呼叫紀錄有 334 次 `jsrpc` 成功，沒有錯誤 |
| 區域與往返 | 從 DGX 連到測試 Worker | 導到美西資料中心（cf-ray 為 LAX、SJC），TCP 連線約 132 毫秒、握手後首位元組約 445 毫秒 | 物件的實際位置從紀錄看不出來；往返與美西一致 |

**結論（2026-12-28）：常駐層可行，不改走方案 D。** 單一物件掛 2 萬條、記憶體約 25 MB，沒碰到上限；協定層 ping 與應用層自動回應的心跳都不增加請求、物件照常休眠；100 條接收者每秒約 4,800 則全部送達；費用照上面的估算約每月 13 美元。上線前還要守住兩件事：心跳只走協定層 ping 或自動回應、閒置時物件一定能休眠（各要一支測試）。還沒量的三項（每帳號多個物件的總上限、台灣使用者的往返、真實的同時在線與每個動作次數）不擋這個結論，另開 #8557 追。

由實測得到的判斷：
- **單物件一次掛幾萬條沒有問題**：20,000 條時記憶體只有約 25 MB、CPU 超限為 0。單物件連線數不是瓶頸；仍要守的是官方寫的「每秒約 1,000 個請求」軟限制與單執行緒（大群組廣播要注意，見 5.2 的廣播列：每秒約 4,800 則送達仍全部送達）。
- **心跳一定要走協定層 ping 或應用層自動回應，不能走要物件處理的訊息**：前兩種物件休眠、不增加請求、時長趨近 0；應用層訊息每則都叫醒物件，量大時請求與時長都會變成主要費用。這項證實了上面「心跳算不算一次請求」那列的判斷，並把「應用層自動回應也不算請求」從待查變成已量到。
- **連線的存在成本趨近 0，成本主要來自事件**：每條連線一生要 1 次升級請求，加上關閉時 1 次呼叫；20,000 條的 10 分鐘全部時長只有 1.7 GB 秒（約每條 8.7×10⁻⁵ GB 秒），所以第五節的費用估算裡「每次喚醒活躍 100 毫秒」是偏保守的假設（空的處理函式量到的是遠低於 1 毫秒），實際值取決於真正的處理程式，要在步驟 2 之後用真的處理程式再量一次。
- **前置 Worker 轉送沒碰到上限**：上面 2 萬條全部經過測試 Worker 轉送到物件，沒有被拒或被關；限制頁只寫每次呼叫同時等回應標頭最多六條，收到標頭後不占用，和量到的一致。
- **「物件醒著不休眠」才是花錢的情況**：若物件一直有未完成的非同步工作而不能休眠，時長以 128 MB 計約每秒 0.125 GB 秒，一個月約 32 萬 GB 秒；10 萬個物件都不休眠的話約 3.2×10¹⁰ GB 秒，費用會是天文數字。因此上線時要有一個測試守住「閒置時物件能休眠」。

這次實測沒量到、仍待查：
- **每帳號多個物件的隱性總上限**：只量了單一物件 2 萬條，沒有量 500 個物件各掛 20 條；
- **跨區與台灣使用者**：DGX 被導到美西，物件位置看不到；要用台灣的使用者網路另外量，或用區域提示再驗；
- **真的處理程式的時長**：這次的處理函式是空的；
- **心跳間隔**：這次是 5 秒，正式的間隔（30 秒）只會讓數字更小，沒有另外量；
- **客戶端本機限制**：單一 Node 行程在 8,000 條以上開始大量被關與延遲變大（兩個行程各 5,000 條就沒事），所以這個量測工具要多行程才量得到大數字；這不是 Cloudflare 的限制。
- 「錯誤」欄：Cloudflare 把長連線的升級請求記成 `clientDisconnected` 並計入錯誤數，這是紀錄方式，不是真的錯誤；讀用量時不要拿它當錯誤率。

超過承載怎麼辦，由輕到重：
1. 網頁每個瀏覽器只留一條（上面已算進去）。
2. 隱藏分頁超過 10 分鐘就主動斷線、回前景再連，隱藏期間靠保底輪詢；手機進背景本來就會被系統斷線，推播補。
3. 常駐層拒絕或過載時，端不重連風暴：退避加隨機抖動，上限拉到 5 分鐘，並維持 HTTPS 輪詢，等於現在的行為。
4. 單物件過載（大帳號）：把「推送」與「連線登記」拆成兩層，或把大群組的訊息扇出交給獨立的物件。
5. 向 Cloudflare 申請提高限制，或改走方案 D。

## 六、分幾步上線

每一步都能單獨驗收、單獨回退；新舊版並存靠「協定版本、後台旗標、HTTPS 永遠保留」。這一版因為一開始就建常駐層，步驟重排如下，並標出和 #3069、#5162 的相依。

| 步驟 | 內容 | 驗收 | 回退 | 相依 |
|---|---|---|---|---|
| 0. 查證與量測 | 查常駐層的連線上限與費用（做實驗：在 Durable Object 掛大量測試連線、確認心跳計不計請求）；後台與端加計數（每個動作每天的次數、同時在線峰值）；不改行為 | 取得真實基準，校準第五節的表；決定常駐層可行 | 拿掉計數 | 無 |
| 1. 共用連線層 | 寫 JS 與 Rust 兩份純邏輯加共用測試向量：連線、驗身分框架、心跳、重連、備援切換；訊息內容只當不透明資料 | 兩份對同一份向量結果一致；覆蓋重連、逾時、備援切換 | 沒有東西接上，直接不用 | 無（不依賴 #3069 資料模型） |
| 2. 常駐層骨架 | Worker `/link` 加 Durable Object：接連線、驗身分（細節見私下附件）、心跳自動回應、登記連線；先不處理訊息 | 測試端能連上、斷線重連、心跳不喚醒物件；旗標關掉時無影響 | 路由旗標關掉 | 步驟 0、1 |
| 3. 下行帶內文，網頁先接 | 後台寫入新訊息後通知物件推下行（帶內文、帶序號）；網頁換上共用連線層，收到就顯示；舊門鈴照發 | 網頁不切分頁就收得到新信（解 #6028）；斷網再連能補漏；備援能接手；舊版用戶端完全不受影響 | 帳號層旗標關掉，網頁回到現在的門鈴 | 步驟 2；訊息格式要與 #3069 對齊 |
| 4. 上行搬上 WebSocket | 物件收到 `send`、指令等請求，呼叫共用的派發函式；HTTPS 入口與 WebSocket 入口各跑同一組測試 | 兩個入口行為一致；逾時只對 3.5 的白名單動作重送，其餘直接回報失敗；`room_post` 等先補冪等鍵才能進白名單；`send` 重送不重複（`client_id`）；白名單動作逾時自動改走 HTTPS | 切回 HTTPS | 步驟 3 |
| 5. 無畫面與雲端代理接 | 無畫面版（Rust）與雲端代理（技能文件的腳本版本升級）換上共用連線層；`sink` 對接 #5162 的熱檔寫入 | 先寫檔才確認的規則不變；斷線重連不丟信不重複 | 各自旗標與技能版本回退 | 步驟 4；#5162 的 `sink` 入口 |
| 6. 電腦與手機接 | 兩者共用同一份 Rust，一次接；`sink` 叫醒現有各迴圈，迴圈本身不刪 | 縮到系統匣仍能即時收信；進背景後推播仍有效 | 用戶端旗標關掉 | 步驟 4 |
| 7. 降輪詢 | 保底輪詢 2 分鐘改 10 分鐘，指令類保底也放慢，帳號與額度回報 5 分鐘改 10 分鐘（#6956）；旗標逐台放 | 請求量降到第五節預估的範圍；無漏信 | 旗標改回 | 步驟 5、6 |
| 8. 收斂 | 舊門鈴與各端自寫的 Phoenix 用戶端退場（照退場清單處理） | 守門測試確認沒有人再直接連門鈴 | 保留舊路徑到下一版 | 步驟 7 穩定一版以後 |

並存期間的相容規則：連線時 `hello` 帶 `v`，常駐層依 `v` 決定推哪些種類；新後台必須永遠還能服務只會 HTTPS 加空門鈴的舊用戶端；新用戶端遇到舊後台（連不上 `/link` 或 `hello` 無回應）退回現在的做法，不報錯。降輪詢（步驟 7）之前，所有端的節奏都和現在一樣，所以步驟 2～6 任一出問題都不會造成漏信。

## 七、會變快、變省的地方與風險

變快、變省：
- 信從寫入到端上：現在是門鈴＋一次 HTTPS 往返，之後是一次推送；少一次握手與一次資料庫往返。
- 後台請求量與資料庫讀取量：第五節的 93%～97%（以 7,488 為基準）；Edge Function 呼叫次數與冷啟動也跟著少。
- 手機與筆電的電：少掉定時喚醒網路。
- 指令類（帳號切換、權限回答、看畫面）：現在最慢要等保底輪詢的 30～60 秒，之後幾乎即時。
- 一條連線合併門鈴、忙閒、指令，維護面縮小。

風險與對策：
| 風險 | 對策 |
|---|---|
| 連線數或單物件撞到常駐層的上限 | 第五節的五道緩衝；步驟 0 先實測；超過時退回輪詢，不會漏信 |
| 心跳被算成請求，費用暴增 | 步驟 0 先實測；若會算，改用較長的心跳間隔或應用層心跳，並設費用告警 |
| 靜默漏推（連線活著但沒送到） | 保底輪詢不拿掉，只放慢；跳號偵測；`resume` 以游標補漏 |
| 重複投遞 | 寄信用 `client_id` 冪等；收信用 `seq` 去重；`ack` 本來就是冪等 |
| 備援與主線行為不一致 | 兩個入口共用同一個派發函式，測試兩邊各跑一次 |
| 長連線被中間設備（行動網路、公司防火牆、前置 Worker）無預警切斷 | 應用層心跳（不靠 TCP）；退避重連；備援 |
| 憑證過期或被撤銷後連線還活著 | 私下附件詳述；結構上是定期續憑證與後台可主動關連線 |
| 手機進背景被系統殺連線 | 本來就靠推播（`PUSH-FCM.md`），不動；回前景先 `resume` |
| 三份門鈴客戶端改成兩份加向量檔的過程中引入退步 | 步驟 1 只寫不接；各端接上時舊路徑保留到步驟 7 |
| 要新維運一個常駐服務 | 步驟 0 先證明可行；訊息格式與傳輸分開，必要時換成自管服務、端只換網址 |
| 帶內文後內文經過常駐層 | 物件不存、不記內文；連線授權與撤銷見私下附件 |
| #3069 資料模型晚於連線層定案 | 步驟 1、2 不依賴訊息內容；訊息格式到步驟 3 才定稿 |
| 網頁每分頁一條連線把連線數乘上去 | 瀏覽器內推舉單一連線 |

## 八、決定與待查

擁有者已決定（2026-12-22）：Supabase 是付費方案；下行、上行一起做、一開始就建常駐層、Supabase 只當資料庫；下行直接帶內文；網頁第一個接上；容量目標 10 萬個使用者；#3069、#5162 提前到 0.4 一起做。

仍待查（第一張實作單處理）：
1. 常駐層實測（#6201 已量完單物件連線數、心跳計費、廣播、跨物件，結論是可行，見 5.2 開頭）；仍待查、不擋結論：每帳號多個物件的隱性總上限、台灣使用者的區域放置、真實的同時在線峰值與每個動作次數，另開 #8557 追；真的處理程式的時長在步驟 2 之後再量。
2. #3069 的資料模型定案時程，決定步驟 3 的訊息格式何時能定稿；連線層先做不依賴內容的部分。
3. #5162 的寄信入口：初稿沒有明列，要與連線層的上行 `send` 對齊。
4. 帶內文後的資安要求（內文不存在常駐層、不進記錄、私有連線授權），見私下附件，要隨擁有者的第 3 項決定更新。
5. 物件與資料庫之間走哪一條呼叫（現有函式或直連），原則是不另寫一份授權邏輯。

拆實作單時，每一步各開一張，編號與第六節對應，掛 0.4；步驟 0 的查證是第一張。
