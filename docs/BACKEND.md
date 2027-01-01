# 後端（新 Supabase 專案 asn）

專案：Supabase `asn`，區域東京，專案代號 `etccgmkrosbzpltudlgt`。
函式網址：`https://etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay`
預設連線網址：`https://relay.myasn.app`（Cloudflare Worker 轉發，程式在 `cloudflare/relay-proxy/`：`/auth/v1`、`/realtime/v1`（含 WebSocket）、`/storage/v1`、`/rest/v1`、`/graphql/v1` 原樣轉 Supabase，其餘轉 relay 函式）。上面的舊網址照常可用，舊版 App 繼續打舊網址不受影響；沒有設定環境變數、也沒存網址的安裝，升級後預設就改走新網域（附件簽名網址照入口分流：經 relay.myasn.app 進來的請求，Worker 帶 `x-asn-entry-host: relay.myasn.app` 標頭，後台發 relay.myasn.app 主機的簽名網址；直連 Supabase 的舊版照舊拿 Supabase 主機，用戶端認這一對官方主機。標頭只決定簽名網址的主機，不做身分或權限判斷）。自己存的是舊預設網址的裝置，升級後自動改走新網域並記一行 log（雲端代理的 `relay.env` 由 `claim.mjs` 改寫）；自訂網址照舊不動。

入口請求量怎麼量（Cloudflare 當天數＋資料庫各動作次數，降量版本上線後照著量）：[relay/入口請求量量法.md](relay/入口請求量量法.md)。

入口備援（asn#4528）：用預設網址的安裝，遇到「入口自己壞」（連不上、沒有後台 JSON 的 5xx、內文是 Cloudflare 錯誤碼的 429）就自動改走上面的舊網址，寄信重送沿用同一個 client_id，後台去重；走備援期間每 60 秒背景探一次入口，好了換回。後台自己回的 429（寄太快）與 401 不切。登入網址與門鈴網址跟著換。自訂網址的安裝不動。判斷只寫在 `app/src-tauri/src/relay/entry.rs`，案例表在 `app/test/golden/relay-entry-cases.json`。Python 外掛與說明文字另案處理。

## 結構

```
supabase/
  config.toml                 [functions.relay] verify_jwt = false
  migrations/                 新後台的 migration（Supabase CLI 格式，已全部套用）
  functions/
    relay/index.ts            Edge Function（所有 HTTP 動作）
    _shared/*.ts              共用邏輯＋單元測試（房間、信箱、名單、啟動器、頭像、訊號、是否回信）
  rollback/                   migration 的回復檔
  tools/                      發 relay 函式前的對帳（唯讀）
  provision/provision_*.py    手動建立節點／邀請碼的備援腳本
```

### 資料表（schema `relay`，不暴露給 PostgREST）

| 表 | 用途 |
|---|---|
| `tenants` | 租戶（舊租戶序號 1＋每個登入帳號各一個，見 [AUTH.md](AUTH.md)）；含序號、`id_prefix` 與 `owner_user` |
| `account_events` | 帳號動作稽核（建租戶、建節點、認領、換金鑰；不含金鑰） |
| `nodes` | 節點：代號、名稱、`key_hash`、`bell_topic`、種類、角色（owner／member）、`can_invite`、`can_roster`、狀態（active／left）、`last_seen_at`、頭像、所在設備名稱、**`owner_user`**（對應 `auth.users`，可為空＝尚未認領）、`device_id`（登入建立的節點才有）、`created_via`、`presence_ready_at`（這台回報「已支援名單忙閒走新方式」的時間，超過名單鈴設定表的 `ready_seconds`（預設 180 秒）當沒支援，#5111） |
| `invites` | 一次性邀請碼（只存雜湊，15 分鐘失效） |
| `register_attempts` | 註冊限流計數 |
| `messages` | 一對一訊息：寄收節點與視窗、內文（≤ 20,000 字）、`reply_to`、`expects_reply`、`created_at／delivered_at／acked_at` |
| `roster` | 各節點回報的視窗名單 |
| `launches` | 遠端開視窗的請求與結果 |
| `rooms`／`room_members`／`room_messages`／`room_pins` | 群組、成員（含已讀序號、自動入群來源）、群組訊息（含 `mentions`、群組內遞增序號）、置頂現況（版本號樂觀鎖） |

所有表啟用 RLS、不建 policy，並收回 anon／authenticated 權限。

### 函式與權限

- `relay` 內部輔助函式（schema `relay`）與 `public.asn_relay_*`全部 SECURITY DEFINER，**只授權 service_role**。
- 改名（#14 R6）：函式原名 `irori_relay_*`，migration `20261023040000_asn_relay_rename.sql` 改為 `asn_relay_*`，並在舊名留同簽章的薄包裝（只呼叫新名），讓舊版 Edge Function 在部署空檔照常運作；Edge Function 只准用新名（守門 `_shared/rpc_names_test.ts`）。部署順序：先套 migration、再部署 Edge Function、確認沒有舊名呼叫後另開 migration 刪舊名包裝。部署前用 `supabase/migrate/list_irori_functions.sql` 對照線上清單。
- Edge Function `relay` 不驗 JWT（`verify_jwt = false`），自己用節點金鑰驗證；用 service role 呼叫上述函式。
- 動作一覽（`?action=`）：`register`、`whoami`、`list`、`roster`、`set_avatar`、`avatar`、`leave`、`invite`、`reissue`、`inbox`、`ack`、`resume`、`sent_status`、`send`、啟動器（`launch_*`）、群組（`room_list／room_read／room_post／room_pin_get` 等）。誰能用哪個動作以 `index.ts` 與 `_shared/` 為準。
- `send` 的收件人名字（`to_agent`）帶換行或其他控制字元時不收，回 400 `bad_request`。寄件人名字不能用系統通知的保留名（`_shared/reserved_sender.ts`）。
- `send` 寫進兩人對話時（帳號的 `dm_rooms` 開著），回應多 `room` 和 `seq`；重送時回原本那一則的。`inbox_peek` 每封也帶，寫法和 `inbox` 一樣。沒進對話的信沒有這兩欄（migration `20261231161000_send_room_place.sql`，#9409）；先套 migration 或先部署 Edge 都行。
- `send` 與 `room_post` 可帶 `client_id`（UUID，選填）：同一個節點重送時沿用同一個值，後台只收一次、回第一次的結果，不再敲門鈴、不再叫醒、不再推播。`room_post` 的鍵以「群組＋節點」為範圍，跟第一次的回應一起存在 `relay.room_messages` 的 `client_node`、`client_id`、`client_reply`（migration `20261224120500_room_post_client_id.sql`，#6205）；`room_post` 重送時，點名的 AI 因為額度用完沒收到，也照那一則記下的再回一次 `out_of_cards`（migration `20261224496000_room_post_lookup_missed.sql`，#8137）；格式不對回 400 `bad_client_id`，沒帶就照舊每次一則。部署順序：先套 migration 再部署 Edge，反過來也送得出去，只是還不會去重。
- `group_card_grant`（補卡）也可帶 `client_id`（UUID，選填；#8149）：同一個人在同一個群組重送時沿用同一個值，後台只加一次，記在 relay.room_card_log 的 `client_id`；重送時回第一次的 `remaining`，多帶 `repeat: true` 與第一次的 `kind`、`count`，不敲門鈴、不推播、群組不多一行。沒帶就照舊每次都加，格式不對回 400。部署順序：先套 migration，再發 relay 函式；要退回時先退 relay 函式，再套 `supabase/rollback/20261227120000_card_grant_once_down.sql`。
- `bridge_notice`（收發室自己說的話，由後台寄）除了 `reply_to` 和 `body`，也收 `to_node`、`to_agent`（選填；#9413，migration `20270101021500_bridge_notice_to.sql`）：找得到原信就照原信的寄件人，找不到或沒有原信編號才照帶來的寄。帶了收件人時寄不出去會回 429 `rate_limited` 或 422 `not_sent`；沒帶就跟以前一樣。部署順序：先套 migration，再發 relay 函式；要退回時先退 relay 函式，再套 `supabase/rollback/20270101021500_bridge_notice_to_down.sql`。
- `room_confirm_request`（請主人確認）與 `room_confirm_status`（查放行）也可帶 `client_id`（UUID，選填；#8512，migration `20261228140000_cli_retry_same_answer.sql`）。請主人確認：同一位夥伴在同一個群組重送時回原本那一張，群組不多一則、不敲門鈴；類別或摘要跟原本那張不一樣回 409 `id_taken`。查放行：把放行用掉的那個編號記在 relay.room_confirms 的 `consumed_client_id`，同一個編號再查還是 `approved`，別的編號或沒帶就是 `used`；過了 24 小時一律 `expired`。沒帶就照舊，格式不對回 400 `bad_client_id`。`room_card_request`（開執行卡）帶 `again: true` 時，同一位夥伴對同一則已經開過，回 200 與那一張的 `id`、`short`、`status`、`summary`，多帶 `repeat: true`；沒帶照舊回 409 `already_requested`。先套 migration 或先部署 Edge 都行，只套一半時照舊的行為。

### 斷線補漏（`resume`，#6215）

動作 `resume`（POST，JSON 內文），邏輯在 `_shared/resume.ts`。重連後第一件事呼叫它：帶游標，回游標之後所有還沒確認的一對一信與群組訊息，等於一次 `inbox` 加各群組的 `room_read`，兩段都直接呼叫既有的讀法（`readNodeInbox`、`handleNodeRoomAction`），不另寫查詢。

- 請求：`{ cursor?, exclude?, as_agent? }`。`exclude` 同 `inbox`，`as_agent` 同 `room_read`；沒帶游標等於全部重拉（信是全部還沒確認的，群組從看得到的第一則起）。
- 游標：`{ v: 1, mail: { at, id } | null, rooms: { 群組代號: 序號 } }`。一對一用 `inbox` 現在的排序鍵（寫入時間加編號），群組用各群組的 `seq`；版本不對或格式不對回 400 `bad_cursor`，用戶端丟掉游標重拉。#3069 定案後收斂成每個房間一個序號，屆時升 `v`。
- 回應：`{ v: 1, mail: [...], rooms: [{ room, messages, last_seq, ... }], cursor, has_more }`。`mail` 與 `inbox` 回的形狀相同（含附件），由舊到新；`rooms` 每一筆與 `room_read` 回的形狀相同，訊息依 `seq`，群組依代號排；下一次用回應裡的 `cursor`。
- 分批：信一次最多 `RESUME_MAIL_LIMIT`（50）封，每個群組一次最多 `RESUME_ROOM_LIMIT`（50）則，一次最多讀 `RESUME_ROOMS_PER_CALL`（10）個落後的群組；任一項滿了就回 `has_more: true`，用戶端拿新游標續拉到 `false`。
- 授權：跟 `inbox`、`room_read` 一樣。信只查金鑰所屬（或網頁閘道驗過）的節點；群組只讀呼叫者那把成員鍵所在的群組（帶 `as_agent` 是那扇視窗，帶本人簽章是本人，否則是節點自己），每個群組仍由 `room_read` 的資料庫函式再核對一次。網頁級別 A，已放行。
- 資料庫：`asn_relay_inbox` 多三個選填參數 `p_after_at`、`p_after_id`、`p_limit`（`20261224150000_inbox_resume_cursor.sql`，回復檔在 `supabase/rollback/`）；不帶就跟原本一模一樣，舊版 Edge 照常可用。
- 網頁怎麼用（旗標 `ASN_LINK_WEB` 開才有）：重連後第一件事打 `resume`，信一律不帶游標（後台本來就只回還沒確認的，這樣不會漏掉較晚寫入完成的那封），群組帶各自看到的序號；第一次連上沒有游標，先用 `room_list` 記下現在的序號。
- 推送直接顯示的信沒有經過 `inbox`，所以 `ack` 時 `asn_relay_ack` 會一併補上還空著的送達時間（`20261224320000_ack_delivered.sql`，回復檔在 `supabase/rollback/`）；拉過的信送達時間不動。
- 部署順序：先套 migration，再部署 relay；migration 套上之前部署的 relay 打 `resume` 會回 500（信的讀法不退回不帶游標的版本，避免補漏時重複）。

#### 一次答哪幾樣變了（`marks`，#8822）

用戶端十分鐘問一次就夠，其餘有變才拿。請求多帶選填的 `marks` 就會多答；不帶的話，回應和打資料庫的次數逐字跟原本一樣。邏輯在 `_shared/resume_marks.ts` 的 `handleResumeMarks`，外面包一層，補漏本身仍是 `handleResume`。

- `marks`：`{ roster, rooms, launchers, device_prefs, chat_pins, projects, accounts }`，每樣是上次拿到的版本字串，沒有就不放。名字跟常駐層「有變就說一聲」的種類相同。第一次給 `{}`，七樣都會給現在的版本。格式不對回 400 `bad_marks`。
- `known`：這一次後台認得、也讀得到的那幾樣，不管有沒有變，例如 `["roster", "rooms"]`。用戶端只看這一次的 `known` 決定哪幾樣可以改看補漏；沒有這一欄就是後台還不認得，照原節奏問。沒讀成的、本來就不能讀的不列。
- `only_marks`（請求，選填 `true`）：只要版本和待辦，不讀信箱、不讀群組訊息；`mail`、`rooms` 回空陣列，`cursor` 原樣放回，`has_more` 是 `false`，`presence`、`roster_names` 照做。要跟 `marks` 一起帶才有用。因為訊息沒有在這次補，群組有新訊息也算 `rooms` 變了；同一個用戶端別一次帶、一次不帶，兩種算出來的 `rooms` 版本不同，會多抓一次。群組清單讀失敗時只有 `rooms` 列進 `unsure`，其他照答。
- `changed`：跟用戶端的版本不同的那幾樣，附現在的版本，例如 `{ "roster": "3f…" }`；沒列在 `changed`、也沒列在 `unsure` 的，就是沒變（或這個節點本來就不能讀，見下）。用戶端真的拿到新內容之後才記下新版本，拿失敗就照舊的版本再問。版本是現在的內容取雜湊，內容走各自現有的讀法，不另寫查詢。
  - 一直在走的時間不算變：`last_seen_at`、`last_active_at`、`updated_at`、`launcher_at`、`age_s`。所以「最後活動時間」只跟著下一次真的有變時更新。夥伴工作時用量和上下文會一直變，名單就會算變，這是照實說。
  - 群組清單另外不看訊息那幾欄（最後一則、序號、未讀數）和先後，因為訊息在同一次回應裡已經補了；只有這次會補訊息的群組才這樣，這台別的視窗所在的群組照樣看。在別台讀過（`read_seq`）算變。
  - 名單的額度（`quota=1`）是另外帶的，不算在版本裡。
  - 帳號名單（`accounts`，就是 `acct_roster`）另外不看 `now`、`reported_at`；有額度數字的帳號也不看 `seen_at`、`seen_node`，同一次讀數再報一次不算變（沒有額度數字的，畫面上的「多久前」看的就是 `seen_at`，所以照算）。額度每一窗的讀取時間 `read_at` 算變：畫面靠它判斷數字舊了沒有，所以有設備在讀額度時，這一樣大約每次都會變。用戶端只在帳號看得到時才需要去拿；看不到時先記著，看得到再補拿。
- 本來就不能讀的不列：沒有本人簽章時的 `device_prefs`、`chat_pins`、`projects`、`accounts`，`launchers` 回 403 的節點，和網頁的 `accounts`（網頁本來就不能打 `acct_roster`）。
- `pending`：`{ launch, partner_op, acct_switch, secret_req, term_req, view_req, perm_req }`，各自有沒有在等，不帶內容。說有的，再用原本的動作去拿（`launch` 用 `launch_pending`，連取消要求一起；`term_req` 要 `term_req_list` 和 `term_req_take` 都打）；帶 `again: true` 的那三種，拿走了但結果還沒回來的也算有。只看不拿，資料庫是 `asn_relay_resume_waiting`。`term_req` 包含等本人核准的，和核准好了等這台去拿的。`perm_req` 是有等本人回答的權限框，跟 `perm_req_list` 的 `requests` 同一個條件（這台顯示不了的種類不算）。有種類的框要這台在線才算得出來，所以要在同一次帶 `presence`，或剛回報過在線再問；`presence` 失敗時，別把 `perm_req` 的 `false` 當成沒有。沒帶本人簽章時不回 `secret_req`、`perm_req`，`term_req` 只代表核准好了等這台拿的；網頁也不回這兩種，因為網頁本來就不能問。只看有沒有新的要處理：這台自己送出、還在等結果的終端請求，和正在被看的畫面，用戶端要照舊問。
- `unsure`：這次沒讀成的（上面七樣或 `pending`）。用戶端要當成可能變了，自己去拿；沒有這一欄就是都讀成了。本人簽章帶了卻沒驗過（憑證過期、驗證服務斷線）時，跟本人有關的 `rooms`、`device_prefs`、`chat_pins`、`projects`、`accounts`、`secret_req`、`term_req`、`perm_req`，和被拒的 `launchers`，都列在這裡，不會說成沒有。
- `presence`（請求，選填）：內容跟 `asn_presence` 一樣，後台就把它轉給那個動作，同一份檢查、同一個回應，放在回應的 `presence`（帶 `next_within` 就有 `live_seconds`，更新和安裝的要求也在裡面）。失敗時是 `{ error, status }`，補漏照樣回。補漏成功之後才做這一步和下一步：安裝的要求只交一次，補漏失敗就不先拿走。
- `roster_names`（請求，選填）：上次名單回報的全部名字。跟後台記的一樣就把那份名單的時間往後延，回 `roster_kept: true`；回 `false` 就照原本整份回報。電腦端只在自己的名單沒變時帶，資料庫是 `asn_relay_roster_keep`。
- 續拉（`has_more`）時不用每次都帶，第一次帶就好。帶了 `presence` 或 `roster_names` 的那次會寫東西，逾時不能自動重送（`_shared/action_retry.json` 的 `unless`）；只帶 `marks` 的可以。
- 部署順序：`20261229833000_resume_marks.sql` 和 relay 誰先都行。資料庫還沒有那兩支函式時，`pending` 不回、列進 `unsure`，`roster_kept` 回 `false`，用戶端就照舊。回復檔 `supabase/rollback/20261229833000_resume_marks_down.sql` 拿掉那兩支函式。

### 排程

- `relay-purge-90d`（pg_cron）：每天 03:17（UTC）刪除超過 90 天的 `messages` 與 `room_messages`；群組置頂不刪。migration `20261020000400`。

- `relay-purge-attachments`（pg_cron）：每天 03:27（UTC）把到期（30 天）與放棄的上傳標成 `expired` 並清掉縮圖；實體檔案由函式經 Storage API 刪除（電腦回報名單時每三小時清一輪、有人傳檔案時、或 `attach_sweep`）。migration `20261020000500`。

- `relay-purge-text-90d`（pg_cron）：每天 03:19（UTC）把超過 90 天的內容刪掉：開新夥伴的第一句話、夥伴動作附的交接說明、群組確認與補卡請求的摘要（那筆紀錄本身留著）；過期超過 90 天又沒人用過的群組邀請整筆刪，用過的留著。migration `20261224486700`。

### 少給已有的內文（`room_read` 的 `held_to`、`chat_history` 的 `held`，#5162）

`room_read` 可帶 `held_to`（正整數，選填）：從這次的 `since` 之後起，這一端的帳本連續有內文到第幾號。這一號以前的訊息照樣回，只少 `body`；沒帶或不是正整數時回應和原本逐字相同。邏輯在 `_shared/held_rows.ts`，用法見 [design/INBOX-LEDGER-5162.md](design/INBOX-LEDGER-5162.md) 第 9.5 節。`room_read` 讀兩人對話時、以及帶 `by_node` 時不看這個參數。

`chat_history` 可帶 `held`（`{ room, from, to }`，選填）：這一端的帳本有這個兩人對話的第 `from` 到第 `to` 號。落在裡面的信照樣回，只少 `body`；沒帶或三樣不齊就照給全文。`dm_rooms` 打開時，`chat_history` 從兩人對話來的信多帶 `room`、`seq`（和 `inbox` 一樣），舊版不認得就略過；關著時回應逐字不變（migration `20261229850000_chat_history_room_seq.sql`）。

### 附件（照片與檔案）

私有 Storage bucket `attachments`＋表 `relay.attachments`；動作 `attach_init`、`attach_commit`、`attach_url`、`attach_sweep`，`send`／`room_post` 可帶 `attachment_ids`，`inbox`／`room_read` 回的信多一個 `attachments` 欄位。設計、授權、型別白名單與部署順序見 [ATTACHMENTS.md](ATTACHMENTS.md)。

### 門鈴

函式在寫入訊息後，用服務金鑰呼叫 Realtime 的 broadcast REST（`/realtime/v1/api/broadcast`，event `bell`，非私有頻道，payload 為空）。新專案不需額外設定。用戶端訂閱時要用**新專案的 anon（公開）金鑰**。

### 常駐層下行推送（#6213，預設關）

敲門鈴的共用出口（`relay/index.ts` 的 `ring`）旁多掛一個背景工作 `_shared/link_push.ts` 的 `pushDownlink`：門鈴照發，另外把新的信與群組訊息推給收件節點所在帳號的常駐物件。兩道開關都開才會推：後台設了 Worker 內部介面的機密與網址（`ASN_LINK_INTERNAL_SECRET`、`ASN_LINK_INTERNAL_URL`，#6212），而且帳號的 `relay.tenants.features` 有 `"link_push": true`；第一道沒開時不多打任何資料庫呼叫。

- 挑哪幾則、給誰、第幾號，由 `public.asn_relay_link_take` 決定（migration `20261224300000_link_push.sql`）：信只給收件節點；群組內文只給還登入著的網頁，而且本人是群組成員。後台設了 `ASN_WEB_PIN` 時多帶 `p_pin: true`（migration `20261227200000_link_take_pin.sql`），只送給畫面開著的網頁，鎖住的解鎖後再補；先套 migration 再發 relay 函式，回復檔 `supabase/rollback/20261227200000_link_take_pin_down.sql`。電腦、手機、雲端節點的群組訊息照舊只有門鈴。
- 一則群組訊息不管有幾個收件節點，只呼叫 `asn_relay_link_take` 一次（掛在第一個門鈴，一次帶齊所有門鈴主題）；同一個人開幾個網頁也只讀一次內文，再配上各節點自己的序號分送。一個人讀失敗或送不到，不影響其他人。
- 框是 `{ v, t: 'msg', seq, kind, fmt, a, q, b }`：`a` 是對應的 HTTPS 動作（`inbox` 或 `room_read`），`b` 就是那個動作回的內文，只放一則；`fmt` 是內文格式版本。讀不到內容或整框超過 255 KB（Worker 內部介面收 256 KB）時改送沒有序號的 `{ v, t: 'bell', kind }`。
- 序號每個節點一串（`relay.link_seq`），從那一列建立當下的秒數往上、逐一加一；`relay.link_log` 記哪一號是哪一則（只有編號，沒有內文），保留 3 天。先配號再推，推失敗會留下缺口，端一看到跳號就整批重拉。整套回復再重套後從當下秒數重新起算，要不退回舊號，這段期間推給該節點的則數得少於建立到重套之間經過的秒數。
- 推送走 `_shared/link_internal.ts` 的 `pushLink`，逾時 3 秒；沒有連線或送不到就停在那一則。整段在背景跑，失敗只記 `link_push`、`link_internal` 加固定字樣，不影響寄信與發言。
- 沒有內文可推時改送 `{ v: 1, t: "bell", kind: "mail" }`，叫對方來收，走 `pushMailBell`。會走到這裡的是：信寫在兩人對話裡（`send`、`room_post`、換班結果這類小字 `chat_note`），或這一則已經收下、推過了，這時只是多收一次。`send` 和 `chat_note` 敲鈴時帶那一則的編號，查不到內文才改送；`room_post` 直接送。給誰：電腦、手機、無畫面節點問 `public.asn_relay_link_cmd_target`；查不到再問 `public.asn_relay_link_news_nodes`，還登入著（設了密碼的要開著）的網頁也敲得到（#9428）。沒有新的資料庫檔。
- 叫本機來領指令（#6222、#6223、#6224、#8821）：權限回答、終端核准、遠端密碼、帳號切換、看畫面、指紋核對、夥伴操作（叫停、換班、改名這類）、開新夥伴八種，`ring` 旁另走 `pushCommand`，推一個 `{ v: 1, t: "cmd", kind }`，只有種類、沒有序號與內容。`public.asn_relay_link_cmd_target`（migration `20261224350000_link_cmd.sql`，唯讀）只給電腦、手機、無畫面節點，網頁與雲端節點不推；開關與上面相同。本機收到後照舊用節點金鑰走 HTTPS 領取，授權檢查都在那裡。
- 選到別台時當場問登入狀態（#6956）：`acct_list` 帶 `ask: true`，授權照讀清單那一套（`asn_relay_acct_list`），過了才由 `askNode` 推一個 `{ v: 1, t: "cmd", kind: "acct_ask" }` 給那一台，那台立刻多回報一次帳號，不敲門鈴。給誰由 `public.asn_relay_link_cmd_node`（migration `20261224440000_link_cmd_node.sql`，唯讀，用設備代號查上一條那支函式）決定。回應是原本那份清單多一欄 `asked`：`true` 有送到、`false` 那台沒連著或送不到；後台或帳號沒開就沒有這一欄。部署順序：先套 migration，再發 relay 函式。回復檔 `supabase/rollback/20261224440000_link_cmd_node_down.sql`。
- 手機要電腦「安裝並登入」、本人要電腦「更新」（#8821）：請求照舊夾在 `asn_presence` 的回應裡交給那台。`node_setup_request`、`node_update_request` 成功後，另由 `askNode` 推一個 `{ v: 1, t: "cmd", kind: "presence_ask" }`，那台收到就馬上回報一次在線，把請求領走，不用等下一次定時。常駐層說沒送到就再叫一次（#8823）。給誰走同一支 `public.asn_relay_link_cmd_node`，沒有新的資料庫檔；沒連著或送不到就照定時領。舊版的電腦不認得這一種，會當成一般門鈴把該問的都問一次，請求照定時領。
- 別台夥伴正在做什麼（#9256）：手機、網頁、別台電腦開著那位背景夥伴的對話時送 `doing_watch`（`node`、`partner`、`fresh`），後台推 `{ v: 1, t: "cmd", kind: "doing_ask", partner, to, fresh }` 給夥伴所在那台；那台用 `doing_tell`（`to`、`partner`、`all`、`runs`）送步驟，後台只推給 `to` 那一台：`{ v: 1, t: "doing", node, partner, all, runs }`，沒有序號、不存、不寫進記錄。兩個動作都先問 `public.asn_relay_doing_link`（migration `20261231120000_partner_doing.sql`，唯讀）：同一個帳號、兩台都是帳號擁有者本人的設備、夥伴在那台、看的那台現在收得到推送（網頁要還登入著，設了 `ASN_WEB_PIN` 時要沒鎖住），有一項不合就回 404。邏輯在 `_shared/partner_doing.ts`。看的那邊每 30 秒續問一次，75 秒沒續就停；沒有人看就一則都不送，有變才送、最多兩秒一次。先套 migration，再發 relay 函式；沒套時兩個動作回 500，畫面照舊，只是看不到別台的步驟。
- 部署順序：先套 migration，再發 relay 函式。回復檔 `supabase/rollback/20261224300000_link_push_down.sql`。

### 常駐層：有變就說一聲（#8821，預設關）

別台改了東西，後台從常駐連線說一聲「哪一樣變了」，端就不用一直問。`roster` 是原本的名單門鈴照敲之外，連線多送一份；其他四種只走連線，不敲門鈴（舊版收到不認得的門鈴會整批重抓）。

| 種類 | 什麼時候說 | 給誰 | 框裡還帶什麼 | 端收到要做什麼 |
| --- | --- | --- | --- | --- |
| `roster` | 名單門鈴響的時候 | 名單門鈴要敲的那幾台 | 無 | 重拉名單；門鈴與連線會各來一次，合併成一次 |
| `launchers` | 這台回報的啟動設定摘要真的變了（型號清單的快取秒數 `age_s` 不算） | 同一個帳號底下的其他設備 | 無，不說是哪一台 | 重拉 `launchers` |
| `device_prefs`、`chat_pins` | 設備順序、對話釘選真的寫進去了；換機取代把舊的那台移出順序也算 | 本人登入的每一端，包括改的那一端 | `rev`：新的版次 | 手上的版次比較舊才拉 `account_device_prefs`、`account_chat_pins` |
| `room_seen` | 本人用 `room_read` 把群組往後讀了 | 本人登入的其他端 | `room`；`read_seq`：讀到群組第幾則 | 不用拉。紅點只消到第 `read_seq` 則，後面還有新的要留著；先後不保證，取比較大的 |

- **收得到的只有電腦、手機、網頁**，而且連上時在 `hello` 多帶了數字 `news`（電腦、手機帶 2，網頁帶 1）。無畫面主機、雲端代理、停用的設備、登出或鎖住的網頁都不給；沒帶 `news` 的一個字都不送。電腦、手機（`link_run.rs`，只有 `kind` 是 `app` 才帶）、網頁（`web-link.mjs`）連上時帶（#8823、#8901）；無畫面主機與雲端代理不帶。
- **會漏，不補送**：這種框沒有下行序號、不存。斷線時、剛連上還沒打完招呼時、送不到時都會漏。端每次連上要把上面幾樣各拉一次，也要留低頻的保底詢問，不能整個拿掉。
- 還不會通知的：一對一對話的已讀、發言時順便推進的已讀、成員還是設備代號的舊群組、只有「不開放開新夥伴的原因」變了。這些靠保底詢問。
- 開關跟上面推下行同一組：`ASN_LINK_INTERNAL_SECRET`、`ASN_LINK_INTERNAL_URL` 都設，帳號旗標 `link_push` 也開。沒開時不多查資料庫。沒有自己的開關，所以旗標已經開的帳號，部署後就會開始查名單、叫 Worker。
- 只從 `_shared/link_push.ts` 的 `pushNews` 送。有沒有變由資料庫函式說：`asn_relay_set_launcher`、`asn_account_device_prefs`、`asn_account_chat_pins` 真的寫了才回 `changed: true`，`asn_relay_group_read` 本人往後讀了才回 `seen_seq`；這兩個欄位不放進給用戶端的回應。
- 給誰由 `public.asn_relay_link_news_nodes` 決定（唯讀），一次最多 200 台，最近上線的優先。整段在背景跑，查不到或送不到都不影響那次寫入。
- 端怎麼接（#8823）：網頁 `link-core.mjs`、電腦 `link_core.rs` 收到 `t: "bell"` 時把合格的 `kind` 交出去，其他欄位（`rev`、`room`、`read_seq`）目前沒傳到畫面；畫面的 `bell-rooms.mjs` 用 `NEWS_KINDS` 把 `launchers`、`device_prefs`、`chat_pins`、`remote_update` 轉成只重抓那一樣，`room_seen` 重抓群組清單；電腦的 `bell.rs` 讓這五種只叫畫面、不叫醒收信與待辦。`hello` 在 `link-core.mjs` 的 `greeting` 與 `link_core.rs` 的 `with_news`。
- **第 2 級（#8901）**：電腦、手機多收 `remote_update`，網頁跟第 1 級一樣。`node_update_status` 的回應帶 `tells: true` 時，電腦才把「遠端更新狀態」從每五分鐘問一次放慢到兩小時一次。這一欄由 `link_push.ts` 的 `newsReaches` 決定：開關開著，而且查得到至少一台收得到的設備。部署先 Worker 再 relay 函式，順序弄反時，更新要求的通知會漏，靠兩小時保底補上。
- **已經有端在用的級數不能再加種類**：新種類一律在 Worker 的 `LINK_NEWS` 開新級數，舊的那一列留著，先部署 Worker，端再報新的級數。端報的級數比 Worker 認得的高時，照認得的最高一級給。
- 部署順序：先套 migration（`20261229140000_link_news.sql`），再部署 Worker，最後發 relay 函式。順序弄反也不會壞，只是每次通知多一行記錄：Worker 還沒更新是 `link_internal news rejected 400`，migration 還沒套是 `link_push news_failed`。
- 退回：先退 relay 函式，再跑 `supabase/rollback/20261229140000_link_news_down.sql`，Worker 可以不退。回復檔會把五支函式整支換回這一版之前的樣子，之後若有別的 migration 改過同一支，先看過再跑。

### 忙閒狀態頻道的權限規則

migration `20261219130000_presence_channel_policy.sql` 在 `realtime.messages` 建兩條只放行不拒絕的規則：`asn_presence_receive`（select）與 `asn_presence_send`（insert）。條件是 extension 為 presence、憑證宣告 `asn_scope` 為 presence、`asn_tenant` 非空、頻道名等於 `asn-pres-` 加 `asn_tenant`。門鈴與看畫面頻道是公開頻道，不受這兩條影響。只有我們發的憑證帶這些宣告，一般登入憑證不符。這支只加規則，用它的是桌面版與無視窗版的忙閒頻道（見下面 `presence_token`）；回復檔 `supabase/rollback/20261219130000_presence_channel_policy_down.sql` 只刪這兩條。這種規則 `schema-check` 看不到，套完要自己查 `pg_policies`。電腦加入忙閒頻道被 Realtime 拒（讀權不過）後，`20261224170000_presence_receive_broadcast.sql` 把 `asn_presence_receive` 的 extension 改成 broadcast 與 presence 兩種都放行（加入時 Realtime 也會查 broadcast 讀權；這是推論，部署後看電腦能不能加入來驗），送出規則 `asn_presence_send` 仍只放 presence；回復檔 `supabase/rollback/20261224170000_presence_receive_broadcast_down.sql` 換回只放 presence 的原條件。

### 念出訊息（TTS）

動作 `tts`（POST，轉給 Cloudflare Worker 合成 MP3，限 1000 字、每節點每分鐘 12 次）與 `tts_voices`（GET，列可選聲音與是否啟用），邏輯在 `_shared/tts.ts`。兩個秘密變數 `ASN_EDGE_TTS_URL`、`ASN_EDGE_TTS_SECRET` 都設了才啟用，沒設回 503。無資料庫變更。部署步驟、風險與隱私見 [VOICE.md](VOICE.md)。

### 忙閒頻道的短效憑證（#5111，預設關）

動作 `presence_token`（POST，不讀請求內文），邏輯在 `_shared/presence_token.ts`。身分只取自節點金鑰查到的節點（帳號代號、設備代號都不來自請求）；網頁節點、沒有帳號的節點一律 403，網頁級別 D。環境變數 `ASN_PRESENCE_JWT_SECRET` 沒設時回 404，且在金鑰驗證與任何資料庫呼叫之前就回，行為與動作不存在相同；設了才用 HS256 簽憑證。憑證宣告：`role`（authenticated）、`sub` 與 `asn_node`（設備代號）、`asn_tenant`（帳號代號）、`asn_scope`（presence）、`iat`、`exp`（三十分鐘），不放 `nbf`。回應 `{ token, expires_in, topic }`，不准快取；頻道名是 `asn-pres-` 加帳號代號。每節點每分鐘 6 次、每小時 60 次，超過回 429（記憶體限流，實例之間不共用，是軟限）。log 只記節點代號與結果（`presence_token ok`、`rate_limited`、`no_tenant`、`sign_failed`），不記憑證與秘密。

動作 `link_token`（POST，不讀請求內文，#6787），邏輯在 `_shared/link_token.ts`，簽法沿用 `presence_token` 的 `signHs256`。身分只取自節點金鑰查到的節點，網頁則取自這筆網頁登入查到的節點；沒有帳號的節點一律 403。網頁級別 B（#6214），而且要環境變數 `ASN_LINK_WEB` 恰好是 `1` 才發給網頁，沒開回 403 `web_forbidden`（預設關）。環境變數 `ASN_LINK_TOKEN_SECRET` 沒設時回 404，且在金鑰驗證與任何資料庫呼叫之前就回；這把機密跟忙閒頻道那把不同，不沿用專案的 JWT 驗證金鑰，只放後台與 `relay.myasn.app` 的 Worker 兩邊的機密變數，不進 repo、log、文件。憑證宣告只有 `asn_scope`（link）、`asn_tenant`、`asn_node`、`jti`（每張不同的編號，Worker 靠它讓一張只收一次，#6939）、`iat`、`exp`（九十秒，Worker 只收效期不超過一百二十秒的）；上行開著時設備節點另帶 `asn_key`（金鑰標記，#6205），網頁節點另有 `asn_until`（登入滿 14 天的時間，取自 `asn_relay_web_touch` 回的 `node.ends_at`；Worker 把連線到期設成 30 分鐘與它取早，沒有這一欄就是 30 分鐘；閒置最短一檔 1 小時，比連線壽命長，不用帶，#6843），沒有 `role` 與 `sub`，所以不能拿去連忙閒頻道，忙閒憑證也過不了 Worker。回應 `{ token, expires_in }`，不准快取；電腦、手機、雲端節點領的時候（#8817），帳號的 `features.link_push` 開著、而且後台設好推下行的 `ASN_LINK_INTERNAL_SECRET` 與 `ASN_LINK_INTERNAL_URL` 才發憑證並多帶 `push: true` 與 `push_cmds`（會從連線推的指令種類，就是 `link_push.ts` 的 `LINK_COMMANDS`；電腦只對列到的種類改成有通知才去領，雲端節點不會收到指令、也不看這一欄，#8860）；帳號沒開、沒設內部機密、查不到都回 403 `link_off`，用戶端照「後台沒有開放這台的即時連線」退避（電腦 5 分鐘起倍增到 30 分鐘），保底輪詢照舊；查旗標本身出錯回 503 `unavailable`：電腦版當暫時不通、照一般失敗重試；雲端代理與網頁共用的連線層（`app/ui/lib/link/link-line.mjs`）看到任何帶錯誤代號的回應都當被拒絕，一樣歇 5 分鐘再試（#8817 之後的雲端代理那張再看要不要只認 401、403、404）。鑰匙已被換掉的 401 排在這道檢查前面。這樣帳號旗標管得住所有端，要全關就拿掉 `ASN_LINK_TOKEN_SECRET`（`link_token` 回 404）。每節點每分鐘 12 次、每小時 120 次，超過回 429（記憶體限流）。log 只記節點代號與結果，不記憑證。換機密時 Worker 另外認選用的 `ASN_LINK_TOKEN_SECRET_PREVIOUS`（兩把並存、簽發只用 `ASN_LINK_TOKEN_SECRET`），步驟見 `cloudflare/relay-proxy/README.md`「常駐層連線憑證換機密」（#6794）。

設備用節點金鑰領連線憑證時，後台多問一次 `asn_relay_link_key_until`（`20261226500000_link_key_until.sql`，回復檔在 `supabase/rollback/`，只給 `service_role`）這把是不是現用的（#6187）：現用的照舊；換鑰後還在十分鐘寬限的，憑證帶 `asn_until`＝寬限結束的時間，換鑰後，舊的連線在寬限結束時一起收掉。查不到（例如 migration 還沒套）先發最長十分鐘的連線，不擋。網頁不問這一支，`link_token` 沒開時也不會呼叫。

網頁怎麼知道要不要連（#6214）：兩個環境變數都設好、推下行的機密與網址也設好（#6187）、帳號旗標也開（#6216），`whoami` 對網頁節點多回 `web_link: true`；沒開就完全不帶這個欄位，回應與以前相同，電腦與手機的 `whoami` 永遠不帶。網頁沒看到這個欄位就只用舊門鈴，不領憑證、不打 `/link`。打開的順序：先部署後台、再部署 Worker 並設 `ASN_LINK_ENABLED`，最後才設 `ASN_LINK_WEB`；要關就清掉 `ASN_LINK_WEB`，新開的網頁馬上不連，已經連著的在續期（最長三十分鐘內）被拒後斷線，退回舊門鈴。電腦與手機看自己設定檔的 `link_enabled`，預設關（#6221）。

網頁怎麼知道能不能從連線送上行（#6205）：上面幾個旗標都開、後台設了 `ASN_LINK_UPLINK_SECRET`、再加 `ASN_LINK_WEB_UPLINK` 恰好是 `1`，`whoami` 才多回 `web_uplink: true`；沒看到就照走 HTTPS。連線接上時，網頁打後台的每個動作先走連線，連線不可用、內容太大、回的不是 JSON、或後台回 `https_only`、`busy`、`rate_limited`、`too_large`、401 就改走 HTTPS（那幾種後台都還沒做）；逾時、`timeout`、`unreachable`、`response_too_large` 照 `_shared/action_retry.json` 決定改走 HTTPS 或回報失敗。沒占到連線的分頁一律走 HTTPS。打開的順序：後台與 Worker 的上行都開好、驗過，最後才設 `ASN_LINK_WEB_UPLINK`；要關先清掉它，已經開著的網頁要等重新載入或下次問身分才停用，之後才關 Worker 那邊。

秘密變數的值與專案的 JWT 驗證金鑰相同，只能由有權限的人另設（不進 repo、log、文件）；憑證要等 `realtime.messages` 的權限規則（#5250）部署後才有用，部署順序是規則、Edge、用戶端。本張只有後台與用戶端的純邏輯，用戶端尚未接線。

### 常駐層：推下行與撤銷連線（#6212，預設關）

後台要叫常駐層做事只走 `_shared/link_internal.ts`：`pushLink`（把下行推給指定節點，回送達幾條）、`newsLink`（同樣是推，但只給報過 `news` 級數的端，#8821）與 `revokeLink`（撤銷一個節點，不給節點就是整個帳號）。兩個環境變數 `ASN_LINK_INTERNAL_SECRET`、`ASN_LINK_INTERNAL_URL` 任一個沒設就安靜略過，不連線、不多查資料庫。呼叫逾時 3 秒，失敗只記固定詞彙，不擋主動作，也不會讓回應變成失敗。

撤銷的觸發點都在動作成功之後，只呼叫、不改授權：網頁登出一筆（`web_logout`、`web_logout_node`、`device_web_logout`）撤那個網頁節點；全部登出（`web_logout_all`、`device_web_logout_all`）只撤這次登出的網頁節點（資料庫函式回傳的 `nodes`，含 35 分鐘內已登出的，最多 20 個），電腦與手機不斷；舊版資料庫沒回清單、清單形狀不對或太長時，退回撤整個帳號，電腦與手機會斷幾秒再自己連回來；金鑰重發兌換（`register` 帶 `reissue`）、設備換金鑰（`node_rotate_key`）、同一台重新登入換金鑰（`node_create` 回 `rotated`）撤那台；設備自己離開（`leave`）、移除雲端設備（`cloud_node_revoke`）、新設備取代舊設備（`device_replace`）撤被移除的那台。閒置過久、滿期限或被同一個瀏覽器的新登入取代而由資料庫收掉的網頁登入（#6843）：`asn_relay_web_touch` 把這次收掉的網頁節點放在回傳的 `ended`（`{ tenant, nodes }`），`gateWebRequest` 拿到就用 `revokeLinks` 撤那幾個；每天的清理收掉的，35 分鐘內那個網頁再來請求時一樣交出來；`ended` 只在後台用，不回給網頁。帳號的 `features.link_push` 被拿掉時，資料庫在 `relay.tenants.link_off_at` 記下時間（觸發器 `tenants_link_off`），之後 35 分鐘內同帳號的網頁來請求，`ended` 會帶這個帳號所有還有效的網頁節點（每筆登入最多 30 秒一次），請求本身照常成功；要一次關掉所有網頁連線見 `cloudflare/relay-proxy/README.md` 的「關掉常駐層」。金鑰重發兌換與移除雲端設備手上沒有帳號代號，用 `asn_relay_node_tenant`（migration `20261224310000_node_tenant.sql`，唯讀、只授權 service_role）查。

部署順序：migration、Edge、Worker（`cloudflare/relay-proxy/README.md`），最後才設機密：這兩個環境變數要等 Worker 那邊先設好才設。

### 常駐層：上行（#6205，預設關）

端可以把請求從 WebSocket 送進來，後台做的事跟打 HTTPS 完全一樣。常駐物件收到 `{ v: 1, t: 'req', id, a, q, b, s, d }`，簽一張短效內部憑證放在 `x-asn-link-uplink`，POST 到 `relay` 函式；`relay/index.ts` 最外層的 `serveRelay`（`_shared/link_uplink.ts`）驗過憑證後，把框轉成等價的 HTTPS 請求，交給同一個 `handle`。後台沒有第二份分派。

- 框的欄位：`a` 是 `?action=` 的動作名，`q` 是查詢，`b` 是內文（有內文就當 POST，沒有或 null 就當 GET），`s` 是登入憑證（等於 `x-asn-user`，帳號類動作也拿它當 `authorization`；不加 `Bearer`），`d` 是網頁的設備代號（等於 `x-asn-web`）。
- 回應 `{ v: 1, t: 'res', id, ok, status, b }`，失敗另帶 `err`。`status` 與 `b` 就是 HTTPS 那邊的狀態碼與內文；物件自己產生的失敗是 `too_large`（413）、`busy` 與 `rate_limited`（429）、`unreachable` 與 `response_too_large`（502）、`timeout`（504）、`bad_request`（400）。
- 身分：電腦、手機、雲端節點用連線憑證裡的金鑰標記，經 `public.asn_relay_auth_link`（migration `20261224340000_link_uplink_auth.sql`）回到同一支 `asn_relay_auth`，每一則都重查，所以撤銷、停用、換金鑰立刻生效。網頁節點每一則都要帶登入憑證與設備代號，走原本的網頁閘道，查出來的節點還要跟這條連線是同一個。
- 每個請求的內部憑證都帶一個編號（`jti`，#6940），沒帶就是 401。依 `_shared/action_retry.json` 不能安全重送的動作，分派前先用 `public.asn_relay_link_uplink_once`（migration `20261224430000_link_uplink_once.sql`）把編號記進 `relay.link_uplink_used`；同一個編號再來回 409 `duplicate_call`，記不下來回 500，都不分派。能安全重送的動作不記、不多查。表裡只有編號與保留期限（憑證到期後兩分鐘），過期的在下次記的時候清，一次最多一百筆。用戶端看到 `duplicate_call` 代表前一次已經收下，不要自動再送。
- 只走 HTTPS 的動作（`LINK_HTTPS_ONLY_ACTIONS`，回 403 `https_only`）：發憑證、換金鑰、登記新節點或新設備、看連線來源限流的、回音檔的、會關掉自己這條連線的、網頁 PIN 的。
- 開關有兩道：後台的 `ASN_LINK_UPLINK_SECRET`；Worker 的同名機密加 `ASN_LINK_UPLINK_ENABLED` 恰好為 `1`。後台沒設時不認這個標頭，連線憑證也不多帶金鑰標記。雲端代理沒有自己的上行旗標：這兩道一開，設了 `ASN_CLOUD_LINK=1` 而且範本是 0.4.26 以後的就會跟著走上行（#6206）。
- 部署順序：migration、Edge、Worker，最後才設機密與旗標（先後台、再 Worker）。

### 常駐層：斷線就算離線（#8822）

說好十分鐘才回報一次的端，連線斷了就不能再等有效期過完。常駐物件發現一台的連線斷了、一分鐘內沒接回，就打一次 `link_gone`（POST），後台把那台的有效期收回，回到最後一次回報後五分鐘的規則；最後一次回報已經超過五分鐘的，當下就算離線。

- 只收常駐層：憑證放在 `x-asn-link-gone`，用 `ASN_LINK_INTERNAL_SECRET` 簽、綁帳號與內文、三十秒內有效，用途是 `link-gone`，別種內部憑證不能拿來用。不過一律回 401，後台沒設這把機密也是 401。邏輯在 `_shared/link_gone.ts`，驗憑證跟上行共用 `_shared/link_uplink.ts` 的 `readLinkClaims`。
- 內文 `{ v: 1, nodes: [{ node, at_ms }] }`，一次最多 200 台；帳號只看憑證，不看內文。
- 資料庫函式 `public.asn_relay_link_gone`（`20261230062000_link_gone.sql`）只清 `live_until`，不改狀態、不改回報時間。斷線時間之後又回報過的那台不動，所以改走 HTTPS 的端不會被誤判。
- 沒有帶有效期的端（舊版）本來就是五分鐘，不受影響。這一步不敲名單鈴（有效期自己過完也不敲），別台下一次拿名單才看到。
- 部署順序：migration、Edge、Worker，最後才是會帶十分鐘的用戶端（#8823）。Worker 先上也不會壞：舊後台回 4xx，Worker 不再試，那台照原本的有效期離線。回復檔 `supabase/rollback/20261230062000_link_gone_down.sql` 只拿掉這支函式；退版先退 Worker。

### 選用的環境變數（Edge Function secrets）

`ASN_LINK_UPLINK_SECRET`：認常駐層轉來的上行請求（見上一節）。跟 Worker 那邊同名同值，至少 32 個隨機字元，不跟其他常駐層機密共用；沒設就是關。

`ASN_LINK_INTERNAL_SECRET`、`ASN_LINK_INTERNAL_URL`：叫常駐層推下行與撤銷連線（見上面「推下行與撤銷連線」）；同一把機密也用來認常駐層回報的斷線（見上面「斷線就算離線」）。機密跟 Worker 那邊同名同值，網址是 `https://relay.myasn.app/link/internal`；沒設就是關，任一個沒設時電腦領憑證不帶 `push`、網頁也不連（#6187）。

`ASN_EDGE_TTS_URL`、`ASN_EDGE_TTS_SECRET`：念出訊息（見上）。

`ASN_LINK_WEB`：網頁連常駐層的旗標（#6214），恰好是 `1` 才開，沒設就是關。見上面的 `link_token`。

`ASN_LINK_WEB_UPLINK`：網頁從連線送上行的旗標（#6205），恰好是 `1` 才開，沒設就是關；要跟 `ASN_LINK_WEB`、`ASN_LINK_UPLINK_SECRET` 一起設才有作用。見上面的 `link_token`。

網頁連常駐層的帳號旗標（#6216）：後台旗標之外，帳號的 `relay.tenants.features` 裡 `link_push` 要是 `true`（跟 #6213 推內文用同一個），`whoami` 才帶 `web_link`、`link_token` 才發給網頁；由 `asn_relay_link_account` 判斷（`20261224330000_link_account.sql`，回復檔在 `supabase/rollback/`），沒設、查詢出錯都當沒開。把它拿掉，那個帳號新開的網頁就回到只用門鈴；已開著的馬上收不到推送、靠門鈴，連線最長三十分鐘內斷。

`ASN_WEB_ORIGINS`：網頁版的網域（逗號分隔，確切網址，例如 `https://網頁版網域`）。沒設就是空：網頁版的網域不放行（帶 `x-asn-web` 回 403，不寫登入記錄、不建節點、不發通知），也不回跨來源許可。LINE 入口的來源（下面的 `ASN_LIFF_ORIGINS`）走同一條網頁分支、另外算，要整個停用得兩邊都不設。站點建好、設了網域才打開。見 [AUTH.md](AUTH.md) 的「網頁登入」。

`ASN_WEB_PIN`：設成 `1` 才要求網頁版的 PIN（#7891）；沒設就跟原本一樣。順序：先套 migration，再部署 Edge，網頁版的 PIN 畫面上線後才打開，不然網頁會停在要 PIN 卻沒地方輸入。見 [AUTH.md](AUTH.md) 的「網頁登入」。

`ASN_LIFF_ORIGINS`、`ASN_LINE_LOGIN_CHANNEL_ID`：LINE 裡的 LIFF 登入（#4386）。前者是 LIFF 網頁的網域（逗號分隔，確切網址），後者是 LINE Login channel 的 ID；任一個沒設，`liff_login` 回 403、LIFF 來源的預檢與請求都不放行（新入口預設關）。兩個都設了，只認清單裡的來源，網頁版的網域不能打 `liff_login`。LIFF 登入後走網頁路線，所以清單裡的來源也算網頁來源。正式環境什麼時候設，見 #4411。

`ASN_LIFF_ID`：LIFF app 的 ID（#4392）。跟上面兩個都設好，`group_invite_create` 才收「邀請 LINE 用戶」，回 `https://liff.line.me/〈LIFF ID〉/i/〈邀請碼〉`；三個缺一個就回 `line_invite_off`，`whoami` 的 `line_invite` 是 false，畫面把那個選項變灰。#5911 起邀請只有一個入口：建立時不用再送 `invitee`，回應的 `link` 一律是 `https://myasn.app/i/〈邀請碼〉`，LINE 邀請開著時另外帶 `line_link`（LIFF 連結，同一個碼、同一份邀請；哪條先被用掉另一條就失效，撤銷一次兩條都失效），關著時沒有 `line_link`。舊版用戶端送 `invitee=line` 照舊：LINE 開著 `link` 是 LIFF 連結，關著回 `line_invite_off`。

`ASN_LINE_PUSH_TOKEN`：LINE 官方帳號 Messaging API 的 channel access token（#4408），只放 Edge 秘密。這個和 `ASN_LIFF_ID` 那三個都設了，群組有新回覆時才用 LINE 推一則「ASN 有新回覆」加 `https://liff.line.me/〈LIFF ID〉/c/〈群組代號〉` 給有綁 LINE 的成員；任一個沒設就整條不推，連「要推給誰」都不問資料庫。帳號停用的人不推。誰會收到、未讀期間只推一則、每人最近 24 小時（滾動）上限、失敗不重試，見 `supabase/functions/_shared/line_push.ts` 與 `asn_relay_line_push_claim`。推播失敗或本月額度用完時，`asn_relay_line_push_result` 把那個人在那個群組的推送進度退回上一次，下一則還能推；推播紀錄 `relay.line_push_log` 每天 03:57（UTC）由排程 `asn-line-push-log-prune` 刪 35 天前的。額度用完之後（#4408 第三片，`supabase/migrations/20261229912000_line_push_quota.sql`）：不另開資料表。用完沒有看現有的推播紀錄 `relay.line_push_log`：這個月（台北時間）有真的撞到（`quota`、`monthly_limit`），之後又沒有送成功的，就算用完。`asn_relay_line_push_gate` 讓用完期間同一個小時只真的試打一次，其餘不打，記成 `quota`、`paused`（停推的不算試過）。每位主持人（`relay.room_host`）同一個月只收一則 `line_push_quota` 通知，有沒有寄過看現有的通知記錄（`relay.messages` 這個月有沒有這一種）；通知沒寄出去就沒有記錄，下一則停推時再寄。

LINE 使用者代號（userId）：同一個 provider 底下才一致，LINE Login channel 與官方帳號要放在同一個 provider，之後不要換，換了所有用 LINE 登入的人都會對不上。0.6 其他入口的 LINE 登入（#5197）也要用同一個 channel 或同一個 provider。代號以原文存在 `relay.line_identities`（只有服務端讀得到），`user_id` 對 `auth.users` 有外鍵、帳號刪除時這一筆跟著刪（有測試）；另外備好 `asn_relay_line_identity_unbind`，日後做「只解除 LINE 綁定、不刪帳號」時呼叫它，目前沒有呼叫端。LINE 官方文件寫明 userId 在每個 provider 裡各自唯一，與上面的做法一致。登入時沒有驗 ID token 的 nonce：這條路線沒有「先發 nonce、再比對」的往返，防重放靠 ID token 本身的有效期限與每個 LINE 使用者、每個來源的限流。LINE 回 5xx 或 429 時登入回 503 `line_unavailable`，回 4xx 才是 401。

LINE 註冊同意（#4409，擁有者 12-24 定「先勾同意，才建立 ASN 帳號」）：這個 LINE 使用者還沒有 ASN 帳號時，`liff_login` 要帶 `consent`（現行版本字串 `SIGNUP_CONSENT_VERSION`，在 `supabase/functions/_shared/liff_login.ts`）才建帳號；沒帶或版本不對回 409 `signup_consent_required`，不建帳號、不記身分、不交憑證。已經有帳號的人照舊登入，不看 `consent`。同意版本與時間記在 `relay.line_identities` 的 `consent_version`、`consent_at`（之前就建好的帳號這兩欄是空的）。改同意文字或隱私權政策要換版本字串，前端 `app/ui/lib/liff/liff-login.mjs` 的 `LIFF_SIGNUP_CONSENT_VERSION` 一起改（有測試比對兩邊一樣）。唯一的例外是還沒有任何人同意過：#7149 補上 LINE 那一段時 LINE 登入還沒開放，`relay.line_identities` 是空的，所以沿用 `4409-v1`；#8152 改 LINE 顯示名稱那一句時也還沒開放，同樣沿用。

LINE 裡打開太頻繁（#7802，擁有者 12-27 定）：同一個 LINE 使用者五分鐘內超過 `LIFF_LINE_MAX_PER_5_MIN`（10）次就擋五分鐘，`liff_login` 回 429 `line_too_often`，畫面寫請五分鐘後再來。擋著的時候再試不加時間。每個 IP 一小時的上限另外算，回 `rate_limited`。

換到憑證後要先過網頁閘道才算登入（#8458）：閘道回 403 或 429 時，`liff_login` 把狀態和代碼原樣回（`tenant_inactive`、`web_full`），畫面各說各的原因；閘道的其他回應一律回 500 `internal`，不當成 LINE 登入無效。

LINE 改名後跟著換（#8152）：每次 `liff_login` 都把 LINE 給的名字送進 `asn_relay_line_name_follow`。帳號名還是上次從 LINE 帶來的那個（`relay.line_identities.line_name`）才換成新的，群組裡同一個舊名字的那幾列一起換；自己取過別的名字就不換，只把新的 LINE 名字記下來。自己取的名字剛好和新的 LINE 名字一樣時連記都不記，下次 LINE 再改名才不會蓋掉它。`line_name` 是空的（以前的帳號，遷移也補不出來）時，帳號名和這次的 LINE 名字一樣、或還是預設的「朋友」才算是 LINE 帶來的，其他分不出來的不換、從這次開始記。LINE 名字是空的或不能用的，什麼都不動。這一步失敗只寫 log，不擋登入。

用 LINE 登入的人來信要求查詢、更正或刪除（#7149）：他沒有登入用的信箱，照下面核對，全部符合才處理。隱私權政策第七節寫的是同一套做法，改一邊要一起改。

1. 兩個時間只寫在回信裡，由我們指定，彼此隔開幾小時，不讓對方自己挑。
2. 每個時間的前一分鐘先看一次那個帳號的 `relay.line_identities.last_login_at`，要比約定時間早三十分鐘以上，不到三十分鐘代表那個人正在用 ASN，看不出是不是約好的那一次，要重約；約定時間後五分鐘內再看一次，要落在這五分鐘內。這一欄只留最近一次，錯過就看不出來，也要重約。
3. 兩次都符合才算確認；約好了卻沒有落在那五分鐘內，就算一次不成功。重約不算不成功。
4. 同一個帳號兩次確認不成功，七天內不再受理，不管是從哪個信箱來信。
5. 刪除帳號不能復原，動手前再看一次來信寫的名稱和群組，跟那個帳號對得上。

不需登入的邀請預覽 `liff_invite_preview`（#4409）：還沒有帳號的人在 LINE 打開邀請連結，同意頁要先說「誰邀請你加入哪個群組」。只收 LIFF 來源（同 `liff_login`，沒設 LIFF 環境變數一律 403），每個來源一小時上限 `LIFF_PREVIEW_IP_MAX_PER_HOUR`（記在 LINE 登入的限流表，用另一個鍵）。只回 `valid`、`inviter_name`、`room_name` 三樣；沒這個碼、用過、過期、撤銷一律只回 `valid: false`，不分原因，不回群組代號、成員、期限、權限。資料庫函式 `asn_relay_group_invite_peek` 只授權 service_role。

`IRORI_FIREBASE_DB_URL`、`IRORI_FIREBASE_SA`：Firebase 訊號（設計見 `docs/relay/SIGNAL.md`），兩者都設才啟用，未設則該功能關閉。新專案目前未設。

### 帳號設定裡的網頁閒置登出

`web_idle_minutes`：網頁登入閒置多久鎖住畫面、要重新登入，存在 `relay.tenants.features`，用 `account_settings` 讀寫。可選 60、240、720、1440、4320、10080（分鐘），沒設或值不在名單就用 240。只能在手機或電腦改，網頁只能讀。不是環境變數，部署不用設。總時長上限 14 天是固定值，不能改。名單在 `_shared/web_idle.ts` 與 `relay.web_idle_options()`，兩邊要一起改。判定與收掉登入的時機見 [AUTH.md](AUTH.md) 的「網頁登入」。

## 部署與 migration（負責的 session 自行判斷）

2026-10-22 擁有者授權：部署與套用 migration 由負責的 session 自行判斷執行，不需再徵求同意；部署前先跑完全套測試並確認舊版用戶端不會壞。花錢與不可回復的資料刪除仍要先問。

工具：Supabase CLI 和對帳用的 pglite，版本寫死在 `supabase/tools/package.json`、附鎖檔，照鎖檔裝、用裝好的那一份。需先 `node supabase/tools/node_modules/supabase/dist/supabase.js login`（個人存取權杖，不進 repo）。

```
# 裝工具（倉庫根目錄）
npm ci --prefix supabase/tools

# 連結專案
node supabase/tools/node_modules/supabase/dist/supabase.js link --project-ref etccgmkrosbzpltudlgt

# 部署只走這一支（詳見下面「部署指令與部署紀錄」）
node release/backend_deploy.mjs db supabase/migrations/<檔名>.sql
node release/backend_deploy.mjs fn

# 臨時查詢（只讀為原則）
node supabase/tools/node_modules/supabase/dist/supabase.js db query --linked "select count(*) from relay.messages"
```

### 自動部署（2026-12-18 起）

資料庫與 relay 函式平常不用人部署：發版常駐程式帶 `--release-pr` 時，每 5 分鐘跑一次主線上最新的 `release/backend_auto.mjs`。

- **什麼時候部署**：主線上有比部署紀錄新的 migration 或函式改動，而且那個提交的整套主線檢查全綠（最新提交還在跑就往回找最近一個全綠、含改動的提交）。不看合併包數與發版間隔。
- **怎麼做**：在暫時工作樹裝相依、`supabase link`，照下面的指令先套 migration（照檔名順序）、再部署函式，最後不帶金鑰與假金鑰各呼叫一次 relay，都要回 401。部署紀錄照舊。
- **停下來等人的情況**：會刪資料的 migration（清掉資料表、欄位、型別，改欄位型別，整欄改寫，刪資料列，建立定期清除的排程；判斷在 `release/migration_risk.mjs`，函式本體裡的刪除不算）、舊 migration 被改或刪、部署紀錄不完整。連兩輪同一個原因就在群組講一次。會刪資料的要先問擁有者，同意後照下面的指令人工部署，紀錄完成後自動發版自然放行。
- **失敗**：停在那裡，群組貼一次固定句，原因在 `auto-publish.log`。套到一半的紀錄只有開始沒有完成，之後不會自動重套；查清楚正式庫狀態後由人用 `--take-over` 接手。部署完的煙測沒過（或呼叫不到 relay）也一樣：這次部署的那幾邊紀錄會撤銷成未完成（同 `revoke`），自動發版因此停住；確認線上正常後用 `fn --take-over`、`db --record-only --take-over` 補記。撤銷本身也失敗時，群組改貼另一句「自動發版可能照常放行」（貼不出去下一輪再貼）：先停發版，再手動 `revoke`。
- **自動發版**照舊檢查後台有沒有部署好，是最後一道。
- **跑常駐程式的那台**要先做過 `supabase login`。
- **關掉**：把 `release/backend_auto.mjs` 的 `BACKEND_AUTO_ENABLED` 改成 `false` 併進主線。

### 部署指令與部署紀錄（#4143）

資料庫與 relay 函式的部署**只走 `release/backend_deploy.mjs`**。它照順序跑指令，並在遠端留紀錄：標籤 `backend-db/<UTC 時間>/start|done`、`backend-fn/<UTC 時間>/start|done`，指向部署的提交。紀錄只新增，不搬移、不刪除；不在本機建標籤；這些標籤不會觸發發版流程。自動發版檢查（`release/release_gate.mjs`）讀這份紀錄。

準備（在要部署的那個提交的工作目錄裡做一次）：

```
npm ci --prefix supabase/tools
node supabase/tools/node_modules/supabase/dist/supabase.js link --project-ref etccgmkrosbzpltudlgt
git fetch origin main
```

| 要做什麼 | 指令 |
|---|---|
| 套新增的 migration | `node release/backend_deploy.mjs db <檔…>`（路徑從倉庫根算）：清單要剛好等於上一次完成之後新增的那幾支，照檔名順序一支一支跑；套完再對帳，通過才記完成 |
| 已經套過、只補紀錄 | `node release/backend_deploy.mjs db --record-only <檔…>`：清單規則相同，另外要對帳通過 |
| 部署 relay 函式 | `node release/backend_deploy.mjs fn`：先對帳，部署後不帶金鑰呼叫一次，回 401 才記完成 |
| 建第一筆基準 | 見下面「建第一筆基準」 |
| 回退函式 | 在舊提交的工作目錄裡跑新版工具：`node <新版目錄>/release/backend_deploy.mjs fn --rollback <舊提交>`。不對帳（資料庫仍是新的，舊提交一定對不上），部署後一樣要回 401 |
| 回退資料庫 | `node release/backend_deploy.mjs db --rollback <舊提交> supabase/rollback/<回復檔>.sql`：照列出的順序跑，記完舊提交後自動撤銷，資料庫那邊變成「無法確認」 |
| 線上和紀錄對不起來 | `node release/backend_deploy.mjs revoke db`（或 `fn`）：讓那一邊變成「無法確認」 |

#### 建第一筆基準

和回退一樣：紀錄要指向實際部署的那個提交，不是 `main`（主線可能已有還沒部署的改動）。舊提交裡沒有這支工具時，在舊提交的工作目錄裡跑新版目錄的腳本。以下在新版目錄（倉庫根）開始，目前的 relay 與 migration 對應提交 `e60016bc`：

```
git fetch origin main
npm ci --prefix supabase/tools
git worktree add --detach ../asn-baseline e60016bc
cd ../asn-baseline
node <新版目錄>/supabase/tools/node_modules/supabase/dist/supabase.js link --project-ref etccgmkrosbzpltudlgt
npm i --prefix . --no-save --no-package-lock @electric-sql/pglite@0.5.13
node <新版目錄>/release/backend_deploy.mjs db --record-only
node <新版目錄>/release/backend_deploy.mjs fn --record-only
```

舊提交沒有 `supabase/tools/package.json` 時（函式回退同理），命令列用新版目錄裝好的那一份。

不用列檔案。`<新版目錄>` 換成含這支工具的工作目錄路徑。

- 工具只部署已經在 `origin/main` 上、而且是上一次完成那個提交的後代；`supabase/` 有沒提交的改動就拒絕。
- 最新一筆只有 `start`（有人正在部署、上次失敗，或撤銷過）就拒絕；查清楚之後加 `--take-over`。
- migration 套到一半失敗，或套完對帳不過：已經套上的那幾支不會自動還原。先查正式庫，能重跑就加 `--take-over` 重跑；不能重跑的，處理到對帳通過後用 `db --record-only --take-over <這次全部新增的檔>`。
- 舊的 migration 被改或刪掉時 `db` 會拒絕，查清楚後用 `--record-only`。
- 不鎖寫入的建索引、刪索引（`create index concurrently`、`drop index concurrently`）不能在交易裡跑（#5192，範例見 #5186）：migration 和回復檔都一支只放這一句，不包 `begin`／`commit`（回復檔一般的寫法有包，這種要拿掉）。建索引不寫 `if not exists`：寫了的話，建到一半失敗留下的無效索引在重跑時會被跳過，看起來像成功；不寫，重跑會報已存在，才會發現。
- 這種 migration 出錯時：報「不能在交易裡跑」（`cannot run inside a transaction block`）時，這支什麼都沒建，先看檔裡是不是只有那一句；只有一句還報，就停下來回報領隊修部署工具，不要自己另外送。報已存在或建到一半失敗時，正式庫會留下無效索引（`select indexrelid::regclass from pg_index where not indisvalid` 查得到；對帳目前看不出來，見 #5184），用 `npx supabase db query --linked -f <回復檔>` 刪掉它再重套。兩種情況同一批前面的檔都已經套上，接著照上面「套到一半失敗」那條加 `--take-over` 處理。
- 紀錄不包含念出訊息的 Cloudflare Worker，也不包含函式的環境變數。

守則：
- **正式庫不要用 `supabase db push`，也不要用 `db pull`、`migration repair`**：記錄表 `schema_migrations` 不完整（只到 2026-10-20），`migration list` 和 push 看到的狀態都不準。要上哪一支就用部署指令跑那一支，跑完查實際結果（函式、欄位是否如預期）。
- **發 relay 函式之前一定對帳**：部署指令會先跑 `node supabase/tools/schema-check.mjs`（回退除外；要先 `supabase link`、裝 pglite，見上面的準備）。結束碼 0 才發；1＝它列出是哪幾支 migration 沒套齊，處理完重跑；2＝沒對成，一樣不發。它比 `public`、`relay` 的函式（本體、回傳型別、security definer、函式層級的設定）、欄位、索引、約束；索引連有沒有建好也比，建到一半失敗留下的無效索引會列成「正式庫的索引無效（建到一半失敗），要刪掉重建」（#5184）；只改資料、排程、觸發器、權限、RLS 的 migration 它看不到，那幾種套完自己查。
- 套一支 migration 之後，在對應的 PR 或單上留一行「已套用（時間、驗證結果）」。
- migration 只新增檔案，已套用的不改；每個 migration 盡量附回復做法（見 `supabase/rollback/` 的寫法）。
- 名單鈴分流（#5111，`20261219140000_roster_bell_split.sql`）：開關在名單鈴設定表的 `status_skip_ready`，預設關；要關回現況，把它改回 false 即可，不用發版也不用回復檔。回復檔 `supabase/rollback/20261219140000_roster_bell_split_down.sql` 把兩支函式逐字換回 `20261219120000_roster_bell_merge.sql` 的版本並拿掉新欄位；回復後 Edge 的 `asn_relay_set_presence_ready` 會找不到函式，只記 log，不影響在線回報。
- 名單鈴多敲幾種變動（#8821，`20261229821000_roster_bell_more.sql`）：ASN 在線回報的狀態、說明、版本、種類、更新狀態真的變了，或剛上線、正常關閉，在線回報函式自己敲名單鈴，回應多 `bell_topics`（和 `bell_due_ms`）；只換前景、同樣內容再報不敲。設備頭像、夥伴頭像、設備改名寫入成功後，Edge 再呼叫新函式 `asn_relay_roster_ring` 敲同一個名單鈴。都走名單鈴原本的 30 秒合併，只敲同帳號別台、不敲送出的那台；分流開著也照敲，因為分流頻道只帶夥伴忙閒，不帶 ASN 自己的狀態。部署順序反過來：**先發 relay 函式、再套 migration**。新 relay 配舊資料庫完全照舊（在線回報沒有 `bell_topics` 就不敲，`asn_relay_roster_ring` 找不到只記 log）；舊 relay 配新資料庫不行，在線回報會把別台名單變動留下的待敲領走、回給不會敲的舊 relay，那些變動就沒人敲了。要退回只套回復檔，relay 函式不用退。回復檔 `supabase/rollback/20261229821000_roster_bell_more_down.sql` 把在線回報函式逐字換回 `20261227500700_pair_hooks.sql` 的版本並拿掉新函式。
- 名單鈴：夥伴停住或恢復也敲（#9086，`20261230093000_roster_bell_stuck.sql`）：`asn_relay_roster` 判斷要不要敲時，多問 `relay.roster_stuck_mark(狀態, 說明)`。Claude 停在權限框、登入、額度畫面時只有說明會變，看說明；Codex、pi 和背景夥伴是狀態直接變成額度用完、要登入、已停止，看狀態。變成、離開、換成另一種都敲，分流開著也敲，因為即時忙閒只帶忙碌、閒置、等你回答三種；其他說明變了照舊不敲。說明的字由測試逐字比電腦端產出的 `app/ui/lib/launch/stuck-screens.mjs`：**新增或改一種停住的畫面，要跟著補一支 migration 換掉這支函式**。只動資料庫，不用發 Edge，回應形狀不變；跟 `20261229914000_roster_state_source.sql`（#6339）誰先套都行。關回現況跑 `supabase/rollback/20261230093000_roster_bell_stuck_down.sql`。
- 在線有效期（#8822，`20261229832000_presence_live.sql`）：`asn_presence` 可多帶選填的 `next_within`（秒），意思是「我下次最晚多久後再報」。後台把它限在 30～600 秒，寫完在線再呼叫 `asn_relay_presence_live` 記下 `relay.asn_presence.live_until`（現在加上秒數再多兩分半，最少五分鐘，所以帶短秒數也不會比舊版早離線），回應多帶 `live_seconds`。沒帶的照五分鐘，回應逐字不變；每次回報都會先把有效期清掉，所以改回不帶，下一次回報就回到五分鐘。判斷在線一律走 `relay.presence_live(updated_at, live_until)`，名單的在線走 `relay.roster_live(node, seen_at)`（這台的在線回報還有效，而且名單是在那段有效期內報的，就算在線；太舊的名單不跟著復活），名單鈴敲給誰走 `relay.bell_reachable(node, last_seen_at)`（還在有效期內，或十分鐘內來過）。不要再直接拿 `updated_at`、`seen_at` 跟 `relay.online_window()` 比，守門在 `supabase/test/presence_live_sql.test.mjs`。部署順序：這一支兩種順序都可以，新 relay 配舊資料庫找不到 `asn_relay_presence_live` 只記 log、照五分鐘；但如果跟上面 #8821 那支一起上，照 #8821 的順序，先發 relay。回復檔 `supabase/rollback/20261229832000_presence_live_down.sql` 把每支函式逐字換回上一版。
- 兩人對話的表（#3069，`20261227500000_dm_room_schema.sql`）與群組發言冪等鍵（#6825，`20261224120500_room_post_client_id.sql`）共用 `relay.room_messages.client_id`，誰先套都行。回退時先退兩人對話那一整串，再退群組冪等鍵：兩人對話的回復檔看到群組那邊的 `client_node` 還在，就留著共用欄位；群組冪等鍵的回復檔一律刪掉這一欄，兩人對話還在時先退它，會連兩人對話的唯一索引一起刪掉。
- `supabase/.temp/` 是 CLI 的本機暫存，已列入 `.gitignore`。
- 後端單元測試：`cd supabase/functions && deno test -A _shared/`。
- 型別檢查（CI 也跑）：`cd supabase/functions && deno check */index.ts`。
- 冒煙測試：用假金鑰與不帶金鑰呼叫 `?action=whoami`，兩者都應回 401。
- 不要在 SQL 查詢或 log 中輸出 `key_hash`、金鑰或訊息內文。

### 打開與關回 `dm_rooms`（一對一改走兩人聊天室，#3069）

全部帳號預設就是開（擁有者 2026-12-31 定，migration `20270101004500_dm_rooms_default_on.sql`），舊信不搬：改預設那一刻還沒收的信照樣收得到，往來記錄兩段接在一起。平常不用做下面的事，出事要關回來才用。

**部署這支 migration 的前後**（只讀，只看數字）：

1. 部署前後各看一次有沒有帳號明寫關：`select count(*) from relay.tenants where features -> 'dm_rooms' = 'false'::jsonb;`。不是 0 的，用下面「打開」第 3 步逐一打開。
2. 部署後看每個帳號都開了：`select count(*) from relay.tenants t where t.owner_user is not null and not relay.dm_rooms_on(t.owner_user);`，要是 0。

**全部關回去**：套 `supabase/rollback/20270101004500_dm_rooms_default_on_down.sql`，再**馬上**對每個變成關的帳號做下面「關回」的第 2、3 步；哪些帳號變成關：`select owner_user from relay.tenants where owner_user is not null and not relay.dm_rooms_on(owner_user);`。明寫開的帳號（擁有者自己的）不受影響，也要關的話另外做第 1 步。

在正式環境關回、搬舊信，都要先問擁有者。下面用部署的那個後台角色跑，`帳號` 是使用者的 uuid。搬信、寫回那兩支一次只做一批：把回傳的 `next` 原樣帶進下一次，直到 `done` 是 `true`；中途停掉就從頭再跑，不會重複。

打開一個明寫關的帳號（不搬舊信就只做第 3 步）：

1. 開關還關著時搬舊信：`select relay.dm_migrate_step('帳號');`，之後 `select relay.dm_migrate_step('帳號', '上一次的 next');`。
2. 核對：`select * from relay.dm_migration_check('帳號');`，`missing_letters` 要是 0 才往下。
3. 打開：`select public.asn_relay_dm_rooms_set('帳號', true);`。
4. 馬上照第 1 步再搬一次，補上搬完到打開之間寄的信，再核對一次。

關回（兩步當成同一個動作，中間不要停）：

1. 關掉：`select public.asn_relay_dm_rooms_set('帳號', false);`。
2. **馬上寫回舊表**：`select relay.dm_rollback_step('帳號');`，一樣帶 `next` 跑到 `done`。開關還開著時它會回 `still_on`，不會動。
3. 核對：`relay.dm_migration_check('帳號')` 的 `unreturned_letters` 要是 0。

只關開關、沒寫回的話，打開期間寄出、還沒收的信只在新表，收信端看不到，也不會報錯。之後補跑寫回就會收到。

## 與舊後台的差異

- 函式名稱由 `irori-relay` 改為 `relay`，網址路徑跟著變。
- 不帶 Irori 專用的函式（讀寫 Irori 自己資料表的 inbound／outbound／mark_read、`account_view`）。
- 無參數的 `asn_relay_room_auto_rules()` 內含租戶 1 的固定識別碼，之後可移除。
- 新增 `nodes.owner_user`。
