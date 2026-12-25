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

- `relay` 內部輔助函式（schema `relay`）與 `public.asn_relay_*`（69 支）全部 SECURITY DEFINER，**只授權 service_role**。
- 改名（#14 R6）：函式原名 `irori_relay_*`，migration `20261023040000_asn_relay_rename.sql` 改為 `asn_relay_*`，並在舊名留同簽章的薄包裝（只呼叫新名），讓舊版 Edge Function 在部署空檔照常運作；Edge Function 只准用新名（守門 `_shared/rpc_names_test.ts`）。部署順序：先套 migration、再部署 Edge Function、確認沒有舊名呼叫後另開 migration 刪舊名包裝。部署前用 `supabase/migrate/list_irori_functions.sql` 對照線上清單。
- Edge Function `relay` 不驗 JWT（`verify_jwt = false`），自己用節點金鑰驗證；用 service role 呼叫上述函式。
- 動作一覽（`?action=`）：`register`、`whoami`、`list`、`roster`、`set_avatar`、`avatar`、`leave`、`update`、`invite`、`reissue`、`inbox`、`ack`、`resume`、`sent_status`、`send`、啟動器（`launch_*`）、群組（`room_list／room_read／room_post／room_pin_get` 等）。誰能用哪個動作以 `index.ts` 與 `_shared/` 為準。
- `send` 與 `room_post` 可帶 `client_id`（UUID，選填）：同一個節點重送時沿用同一個值，後台只收一次、回第一次的結果，不再敲門鈴、不再叫醒、不再推播。`room_post` 的鍵以「群組＋節點」為範圍，跟第一次的回應一起存在 `relay.room_messages` 的 `client_node`、`client_id`、`client_reply`（migration `20261224120500_room_post_client_id.sql`，#6205）；格式不對回 400 `bad_client_id`，沒帶就照舊每次一則。部署順序：先套 migration 再部署 Edge，反過來也送得出去，只是還不會去重。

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

### 排程

- `relay-purge-90d`（pg_cron）：每天 03:17（UTC）刪除超過 90 天的 `messages` 與 `room_messages`；群組置頂不刪。migration `20261020000400`。

- `relay-purge-attachments`（pg_cron）：每天 03:27（UTC）把到期（30 天）與放棄的上傳標成 `expired` 並清掉縮圖；實體檔案由函式的 `attach_sweep` 經 Storage API 刪除。migration `20261020000500`。

### 附件（照片與檔案）

私有 Storage bucket `attachments`＋表 `relay.attachments`；動作 `attach_init`、`attach_commit`、`attach_url`、`attach_sweep`，`send`／`room_post` 可帶 `attachment_ids`，`inbox`／`room_read` 回的信多一個 `attachments` 欄位。設計、授權、型別白名單與部署順序見 [ATTACHMENTS.md](ATTACHMENTS.md)。

### 門鈴

函式在寫入訊息後，用服務金鑰呼叫 Realtime 的 broadcast REST（`/realtime/v1/api/broadcast`，event `bell`，非私有頻道，payload 為空）。新專案不需額外設定。用戶端訂閱時要用**新專案的 anon（公開）金鑰**。

### 常駐層下行推送（#6213，預設關）

敲門鈴的共用出口（`relay/index.ts` 的 `ring`）旁多掛一個背景工作 `_shared/link_push.ts` 的 `pushDownlink`：門鈴照發，另外把新的信與群組訊息推給收件節點所在帳號的常駐物件。兩道開關都開才會推：後台設了 Worker 內部介面的機密與網址（`ASN_LINK_INTERNAL_SECRET`、`ASN_LINK_INTERNAL_URL`，#6212），而且帳號的 `relay.tenants.features` 有 `"link_push": true`；第一道沒開時不多打任何資料庫呼叫。

- 挑哪幾則、給誰、第幾號，由 `public.asn_relay_link_take` 決定（migration `20261224300000_link_push.sql`）：信只給收件節點；群組內文只給還登入著的網頁，而且本人是群組成員。電腦、手機、雲端節點的群組訊息照舊只有門鈴。
- 一則群組訊息不管有幾個收件節點，只呼叫 `asn_relay_link_take` 一次（掛在第一個門鈴，一次帶齊所有門鈴主題）；同一個人開幾個網頁也只讀一次內文，再配上各節點自己的序號分送。一個人讀失敗或送不到，不影響其他人。
- 框是 `{ v, t: 'msg', seq, kind, fmt, a, q, b }`：`a` 是對應的 HTTPS 動作（`inbox` 或 `room_read`），`b` 就是那個動作回的內文，只放一則；`fmt` 是內文格式版本。讀不到內容或整框超過 255 KB（Worker 內部介面收 256 KB）時改送沒有序號的 `{ v, t: 'bell', kind }`。
- 序號每個節點一串（`relay.link_seq`），從那一列建立當下的秒數往上、逐一加一；`relay.link_log` 記哪一號是哪一則（只有編號，沒有內文），保留 3 天。先配號再推，推失敗會留下缺口，端一看到跳號就整批重拉。整套回復再重套後從當下秒數重新起算，要不退回舊號，這段期間推給該節點的則數得少於建立到重套之間經過的秒數。
- 推送走 `_shared/link_internal.ts` 的 `pushLink`，逾時 3 秒；沒有連線或送不到就停在那一則。整段在背景跑，失敗只記 `link_push`、`link_internal` 加固定字樣，不影響寄信與發言。
- 叫本機來領指令（#6222、#6223、#6224）：權限回答、終端核准、遠端密碼、帳號切換、看畫面、指紋核對六種，`ring` 旁另走 `pushCommand`，推一個 `{ v: 1, t: "cmd", kind }`，只有種類、沒有序號與內容。`public.asn_relay_link_cmd_target`（migration `20261224350000_link_cmd.sql`，唯讀）只給電腦、手機、無畫面節點，網頁與雲端節點不推；開關與上面相同。本機收到後照舊用節點金鑰走 HTTPS 領取，授權檢查都在那裡。
- 選到別台時當場問登入狀態（#6956）：`acct_list` 帶 `ask: true`，授權照讀清單那一套（`asn_relay_acct_list`），過了才由 `askNode` 推一個 `{ v: 1, t: "cmd", kind: "acct_ask" }` 給那一台，那台立刻多回報一次帳號，不敲門鈴。給誰由 `public.asn_relay_link_cmd_node`（migration `20261224440000_link_cmd_node.sql`，唯讀，用設備代號查上一條那支函式）決定。回應是原本那份清單多一欄 `asked`：`true` 有送到、`false` 那台沒連著或送不到；後台或帳號沒開就沒有這一欄。部署順序：先套 migration，再發 relay 函式。回復檔 `supabase/rollback/20261224440000_link_cmd_node_down.sql`。
- 部署順序：先套 migration，再發 relay 函式。回復檔 `supabase/rollback/20261224300000_link_push_down.sql`。

### 忙閒狀態頻道的權限規則

migration `20261219130000_presence_channel_policy.sql` 在 `realtime.messages` 建兩條只放行不拒絕的規則：`asn_presence_receive`（select）與 `asn_presence_send`（insert）。條件是 extension 為 presence、憑證宣告 `asn_scope` 為 presence、`asn_tenant` 非空、頻道名等於 `asn-pres-` 加 `asn_tenant`。門鈴與看畫面頻道是公開頻道，不受這兩條影響。只有我們發的憑證帶這些宣告，一般登入憑證不符。這支只加規則，沒有任何程式會去用；回復檔 `supabase/rollback/20261219130000_presence_channel_policy_down.sql` 只刪這兩條。這種規則 `schema-check` 看不到，套完要自己查 `pg_policies`。電腦加入忙閒頻道被 Realtime 拒（讀權不過）後，`20261224170000_presence_receive_broadcast.sql` 把 `asn_presence_receive` 的 extension 改成 broadcast 與 presence 兩種都放行（加入時 Realtime 也會查 broadcast 讀權；這是推論，部署後看電腦能不能加入來驗），送出規則 `asn_presence_send` 仍只放 presence；回復檔 `supabase/rollback/20261224170000_presence_receive_broadcast_down.sql` 換回只放 presence 的原條件。

### 念出訊息（TTS）

動作 `tts`（POST，轉給 Cloudflare Worker 合成 MP3，限 1000 字、每節點每分鐘 12 次）與 `tts_voices`（GET，列可選聲音與是否啟用），邏輯在 `_shared/tts.ts`。兩個秘密變數 `ASN_EDGE_TTS_URL`、`ASN_EDGE_TTS_SECRET` 都設了才啟用，沒設回 503。無資料庫變更。部署步驟、風險與隱私見 [VOICE.md](VOICE.md)。

### 探索頁的顯示與點擊次數（#6904）

動作 `explore_count`（POST，內文 `{ items: [{ key, shows, clicks }] }`，要登入）：每次最多 100 個編號、同一個編號不能重複、顯示和點擊各最多 5 次，有一筆不對就整批不收；同一個來源每分鐘 6 次、每小時 60 次。邏輯在 `_shared/explore_count.ts`，資料庫函式 `asn_relay_explore_count` 只收 `relay.explore_items` 裡有的編號，照台北時間的日期加進 `relay.explore_daily`。

- 只有總數：兩張表都沒有帳號、設備、網路位址。來源的次數上限只記在函式的記憶體裡，不寫進資料庫；函式重開或同時跑好幾份時，上限會比上面寫的寬。
- 發佈內容時，由發佈的那一端呼叫 `asn_relay_explore_items_set`，把這一版全部的編號整份換上去；沒換過就什麼都不收。下架的編號不再收，以前的次數留著。
- 後台看次數用 `asn_relay_explore_stats(從哪天, 到哪天)`。三支函式都只有 `service_role` 能叫。

### 探索頁的內容檔（#7404）

App 與網頁版從 `https://relay.myasn.app/explore/content.json` 拿，圖從同一個網址的 `/explore/img/` 拿，寫法見 `cloudflare/relay-proxy/README.md`。那個網址背後是動作 `explore_content`（GET，不用登入，內容本來就公開；網頁版不直接打這個動作），邏輯在 `_shared/explore_content.ts`：同一時間很多人來問只查一次資料庫，結果記 5 秒。

- 每發佈一次在 `relay.explore_releases` 多一列（版本 `rev`、整份內容 `doc`、時間），`asn_relay_explore_content` 永遠回版本最大的那一列。`doc` 裡的 `rev` 要跟那一列一樣，一份最多 256 KB（跟 App 的上限一樣）。退回上一版是把舊內容當新的一版再存一次。這張只有讀，寫入由發佈（#7405）做。
- 沒發佈過時回一份空的，不是錯誤：第 1 版固定是空的，寫在 `EXPLORE_EMPTY`；真的內容從第 2 版開始。
- 圖放在儲存區 `explore`：公開可讀、單檔 300 KB、只收 webp、png；一般登入與公開金鑰列不到也寫不進，只有後台函式能放。
- 發佈後多久看得到：Cloudflare 60 秒加後台 5 秒。

### 忙閒頻道的短效憑證（#5111，預設關）

動作 `presence_token`（POST，不讀請求內文），邏輯在 `_shared/presence_token.ts`。身分只取自節點金鑰查到的節點（帳號代號、設備代號都不來自請求）；網頁節點、沒有帳號的節點一律 403，網頁級別 D。環境變數 `ASN_PRESENCE_JWT_SECRET` 沒設時回 404，且在金鑰驗證與任何資料庫呼叫之前就回，行為與動作不存在相同；設了才用 HS256 簽憑證。憑證宣告：`role`（authenticated）、`sub` 與 `asn_node`（設備代號）、`asn_tenant`（帳號代號）、`asn_scope`（presence）、`iat`、`exp`（三十分鐘），不放 `nbf`。回應 `{ token, expires_in, topic }`，不准快取；頻道名是 `asn-pres-` 加帳號代號。每節點每分鐘 6 次、每小時 60 次，超過回 429（記憶體限流，實例之間不共用，是軟限）。log 只記節點代號與結果（`presence_token ok`、`rate_limited`、`no_tenant`、`sign_failed`），不記憑證與秘密。

動作 `link_token`（POST，不讀請求內文，#6787），邏輯在 `_shared/link_token.ts`，簽法沿用 `presence_token` 的 `signHs256`。身分只取自節點金鑰查到的節點，網頁則取自這筆網頁登入查到的節點；沒有帳號的節點一律 403。網頁級別 B（#6214），而且要環境變數 `ASN_LINK_WEB` 恰好是 `1` 才發給網頁，沒開回 403 `web_forbidden`（預設關）。環境變數 `ASN_LINK_TOKEN_SECRET` 沒設時回 404，且在金鑰驗證與任何資料庫呼叫之前就回；這把機密跟忙閒頻道那把不同，不沿用專案的 JWT 驗證金鑰，只放後台與 `relay.myasn.app` 的 Worker 兩邊的機密變數，不進 repo、log、文件。憑證宣告只有 `asn_scope`（link）、`asn_tenant`、`asn_node`、`jti`（每張不同的編號，Worker 靠它讓一張只收一次，#6939）、`iat`、`exp`（九十秒，Worker 只收效期不超過一百二十秒的）；上行開著時設備節點另帶 `asn_key`（金鑰標記，#6205），網頁節點另有 `asn_until`（登入滿 14 天的時間，取自 `asn_relay_web_touch` 回的 `node.ends_at`；Worker 把連線到期設成 30 分鐘與它取早，沒有這一欄就是 30 分鐘；閒置最短一檔 1 小時，比連線壽命長，不用帶，#6843），沒有 `role` 與 `sub`，所以不能拿去連忙閒頻道，忙閒憑證也過不了 Worker。回應 `{ token, expires_in }`，不准快取。每節點每分鐘 12 次、每小時 120 次，超過回 429（記憶體限流）。log 只記節點代號與結果，不記憑證。換機密時 Worker 另外認選用的 `ASN_LINK_TOKEN_SECRET_PREVIOUS`（兩把並存、簽發只用 `ASN_LINK_TOKEN_SECRET`），步驟見 `cloudflare/relay-proxy/README.md`「常駐層連線憑證換機密」（#6794）。

網頁怎麼知道要不要連（#6214）：兩個環境變數都設好、帳號旗標也開（#6216），`whoami` 對網頁節點多回 `web_link: true`；沒開就完全不帶這個欄位，回應與以前相同，電腦與手機的 `whoami` 永遠不帶。網頁沒看到這個欄位就只用舊門鈴，不領憑證、不打 `/link`。打開的順序：先部署後台、再部署 Worker 並設 `ASN_LINK_ENABLED`，最後才設 `ASN_LINK_WEB`；要關就清掉 `ASN_LINK_WEB`，新開的網頁馬上不連，已經連著的在續期（最長三十分鐘內）被拒後斷線，退回舊門鈴。電腦與手機看自己設定檔的 `link_enabled`，預設關（#6221）。

網頁怎麼知道能不能從連線送上行（#6205）：上面幾個旗標都開、後台設了 `ASN_LINK_UPLINK_SECRET`、再加 `ASN_LINK_WEB_UPLINK` 恰好是 `1`，`whoami` 才多回 `web_uplink: true`；沒看到就照走 HTTPS。連線接上時，網頁打後台的每個動作先走連線，連線不可用、內容太大、回的不是 JSON、或後台回 `https_only`、`busy`、`rate_limited`、`too_large`、401 就改走 HTTPS（那幾種後台都還沒做）；逾時、`timeout`、`unreachable`、`response_too_large` 照 `_shared/action_retry.json` 決定改走 HTTPS 或回報失敗。沒占到連線的分頁一律走 HTTPS。打開的順序：後台與 Worker 的上行都開好、驗過，最後才設 `ASN_LINK_WEB_UPLINK`；要關先清掉它，已經開著的網頁要等重新載入或下次問身分才停用，之後才關 Worker 那邊。

秘密變數的值與專案的 JWT 驗證金鑰相同，只能由有權限的人另設（不進 repo、log、文件）；憑證要等 `realtime.messages` 的權限規則（#5250）部署後才有用，部署順序是規則、Edge、用戶端。本張只有後台與用戶端的純邏輯，用戶端尚未接線。

### 常駐層：推下行與撤銷連線（#6212，預設關）

後台要叫常駐層做事只走 `_shared/link_internal.ts`：`pushLink`（把下行推給指定節點，回送達幾條）與 `revokeLink`（撤銷一個節點，不給節點就是整個帳號）。兩個環境變數 `ASN_LINK_INTERNAL_SECRET`、`ASN_LINK_INTERNAL_URL` 任一個沒設就安靜略過，不連線、不多查資料庫。呼叫逾時 3 秒，失敗只記固定詞彙，不擋主動作，也不會讓回應變成失敗。

撤銷的觸發點都在動作成功之後，只呼叫、不改授權：網頁登出一筆（`web_logout`、`web_logout_node`、`device_web_logout`）撤那個網頁節點；全部登出（`web_logout_all`、`device_web_logout_all`）只撤這次登出的網頁節點（資料庫函式回傳的 `nodes`，含 35 分鐘內已登出的，最多 20 個），電腦與手機不斷；舊版資料庫沒回清單、清單形狀不對或太長時，退回撤整個帳號，電腦與手機會斷幾秒再自己連回來；金鑰重發兌換（`register` 帶 `reissue`）、設備換金鑰（`node_rotate_key`）、同一台重新登入換金鑰（`node_create` 回 `rotated`）撤那台；設備自己離開（`leave`）、移除雲端設備（`cloud_node_revoke`）、新設備取代舊設備（`device_replace`）撤被移除的那台。閒置過久、滿期限或被同一個瀏覽器的新登入取代而由資料庫收掉的網頁登入（#6843）：`asn_relay_web_touch` 把這次收掉的網頁節點放在回傳的 `ended`（`{ tenant, nodes }`），`gateWebRequest` 拿到就用 `revokeLinks` 撤那幾個；每天的清理收掉的，35 分鐘內那個網頁再來請求時一樣交出來；`ended` 只在後台用，不回給網頁。帳號的 `features.link_push` 被拿掉時，資料庫在 `relay.tenants.link_off_at` 記下時間（觸發器 `tenants_link_off`），之後 35 分鐘內同帳號的網頁來請求，`ended` 會帶這個帳號所有還有效的網頁節點（每筆登入最多 30 秒一次），請求本身照常成功；要一次關掉所有網頁連線見 `cloudflare/relay-proxy/README.md` 的「關掉常駐層」。金鑰重發兌換與移除雲端設備手上沒有帳號代號，用 `asn_relay_node_tenant`（migration `20261224310000_node_tenant.sql`，唯讀、只授權 service_role）查。

部署順序：migration、Edge、Worker（`cloudflare/relay-proxy/README.md`），最後才設機密：這兩個環境變數要等 Worker 那邊先設好才設。

### 常駐層：上行（#6205，預設關）

端可以把請求從 WebSocket 送進來，後台做的事跟打 HTTPS 完全一樣。常駐物件收到 `{ v: 1, t: 'req', id, a, q, b, s, d }`，簽一張短效內部憑證放在 `x-asn-link-uplink`，POST 到 `relay` 函式；`relay/index.ts` 最外層的 `serveRelay`（`_shared/link_uplink.ts`）驗過憑證後，把框轉成等價的 HTTPS 請求，交給同一個 `handle`。後台沒有第二份分派。

- 框的欄位：`a` 是 `?action=` 的動作名，`q` 是查詢，`b` 是內文（有內文就當 POST，沒有或 null 就當 GET），`s` 是登入憑證（等於 `x-asn-user`，帳號類動作也拿它當 `authorization`；不加 `Bearer`），`d` 是網頁的設備代號（等於 `x-asn-web`）。
- 回應 `{ v: 1, t: 'res', id, ok, status, b }`，失敗另帶 `err`。`status` 與 `b` 就是 HTTPS 那邊的狀態碼與內文；物件自己產生的失敗是 `too_large`（413）、`busy` 與 `rate_limited`（429）、`unreachable` 與 `response_too_large`（502）、`timeout`（504）、`bad_request`（400）。
- 身分：電腦、手機、雲端節點用連線憑證裡的金鑰標記，經 `public.asn_relay_auth_link`（migration `20261224340000_link_uplink_auth.sql`）回到同一支 `asn_relay_auth`，每一則都重查，所以撤銷、停用、換金鑰立刻生效。網頁節點每一則都要帶登入憑證與設備代號，走原本的網頁閘道，查出來的節點還要跟這條連線是同一個。
- 每個請求的內部憑證都帶一個編號（`jti`，#6940），沒帶就是 401。依 `_shared/action_retry.json` 不能安全重送的動作，分派前先用 `public.asn_relay_link_uplink_once`（migration `20261224430000_link_uplink_once.sql`）把編號記進 `relay.link_uplink_used`；同一個編號再來回 409 `duplicate_call`，記不下來回 500，都不分派。能安全重送的動作不記、不多查。表裡只有編號與保留期限（憑證到期後兩分鐘），過期的在下次記的時候清，一次最多一百筆。用戶端看到 `duplicate_call` 代表前一次已經收下，不要自動再送。
- 只走 HTTPS 的動作（`LINK_HTTPS_ONLY_ACTIONS`，回 403 `https_only`）：發憑證、換金鑰、登記新節點或新設備、看連線來源限流的、回音檔的、會關掉自己這條連線的。
- 開關有兩道：後台的 `ASN_LINK_UPLINK_SECRET`；Worker 的同名機密加 `ASN_LINK_UPLINK_ENABLED` 恰好為 `1`。後台沒設時不認這個標頭，連線憑證也不多帶金鑰標記。
- 部署順序：migration、Edge、Worker，最後才設機密與旗標（先後台、再 Worker）。

### 選用的環境變數（Edge Function secrets）

`ASN_LINK_UPLINK_SECRET`：認常駐層轉來的上行請求（見上一節）。跟 Worker 那邊同名同值，至少 32 個隨機字元，不跟其他常駐層機密共用；沒設就是關。

`ASN_LINK_INTERNAL_SECRET`、`ASN_LINK_INTERNAL_URL`：叫常駐層推下行與撤銷連線（見上一節）。機密跟 Worker 那邊同名同值，網址是 `https://relay.myasn.app/link/internal`；沒設就是關。

`ASN_EDGE_TTS_URL`、`ASN_EDGE_TTS_SECRET`：念出訊息（見上）。

`ASN_LINK_WEB`：網頁連常駐層的旗標（#6214），恰好是 `1` 才開，沒設就是關。見上面的 `link_token`。

`ASN_LINK_WEB_UPLINK`：網頁從連線送上行的旗標（#6205），恰好是 `1` 才開，沒設就是關；要跟 `ASN_LINK_WEB`、`ASN_LINK_UPLINK_SECRET` 一起設才有作用。見上面的 `link_token`。

網頁連常駐層的帳號旗標（#6216）：後台旗標之外，帳號的 `relay.tenants.features` 裡 `link_push` 要是 `true`（跟 #6213 推內文用同一個），`whoami` 才帶 `web_link`、`link_token` 才發給網頁；由 `asn_relay_link_account` 判斷（`20261224330000_link_account.sql`，回復檔在 `supabase/rollback/`），沒設、查詢出錯都當沒開。把它拿掉，那個帳號新開的網頁就回到只用門鈴；已開著的馬上收不到推送、靠門鈴，連線最長三十分鐘內斷。

`ASN_WEB_ORIGINS`：網頁版的網域（逗號分隔，確切網址，例如 `https://網頁版網域`）。沒設就是空：網頁分支整個停用（帶 `x-asn-web` 一律 403，不寫登入記錄、不建節點、不發通知），也不回任何跨來源許可。站點建好、設了網域才打開。見 [AUTH.md](AUTH.md) 的「網頁登入」。

`ASN_LIFF_ORIGINS`、`ASN_LINE_LOGIN_CHANNEL_ID`：LINE 裡的 LIFF 登入（#4386）。前者是 LIFF 網頁的網域（逗號分隔，確切網址），後者是 LINE Login channel 的 ID；任一個沒設，`liff_login` 回 403、LIFF 來源的預檢與請求都不放行（新入口預設關）。兩個都設了，只認清單裡的來源，網頁版的網域不能打 `liff_login`。LIFF 登入後走網頁路線，所以清單裡的來源也算網頁來源。正式環境什麼時候設，見 #4411。

`ASN_CONSOLE_ORIGINS`：管理後台網頁的網域（#7393，逗號分隔，確切網址）。沒設就是空：後台動作一律回「沒有權限」（新入口預設關）。跟 `ASN_WEB_ORIGINS`、`ASN_LIFF_ORIGINS` 分開設；同一個網址同時寫在那兩個裡，後台就不收它。

`ASN_LIFF_ID`：LIFF app 的 ID（#4392）。跟上面兩個都設好，`group_invite_create` 才收「邀請 LINE 用戶」，回 `https://liff.line.me/〈LIFF ID〉/i/〈邀請碼〉`；三個缺一個就回 `line_invite_off`，`whoami` 的 `line_invite` 是 false，畫面把那個選項變灰。#5911 起邀請只有一個入口：建立時不用再送 `invitee`，回應的 `link` 一律是 `https://myasn.app/i/〈邀請碼〉`，LINE 邀請開著時另外帶 `line_link`（LIFF 連結，同一個碼、同一份邀請；哪條先被用掉另一條就失效，撤銷一次兩條都失效），關著時沒有 `line_link`。舊版用戶端送 `invitee=line` 照舊：LINE 開著 `link` 是 LIFF 連結，關著回 `line_invite_off`。

`ASN_LINE_PUSH_TOKEN`：LINE 官方帳號 Messaging API 的 channel access token（#4408），只放 Edge 秘密。這個和 `ASN_LIFF_ID` 那三個都設了，群組有新回覆時才用 LINE 推一則「ASN 有新回覆」加 `https://liff.line.me/〈LIFF ID〉/c/〈群組代號〉` 給有綁 LINE 的成員；任一個沒設就整條不推，連「要推給誰」都不問資料庫。誰會收到、未讀期間只推一則、每人最近 24 小時（滾動）上限、失敗不重試，見 `supabase/functions/_shared/line_push.ts` 與 `asn_relay_line_push_claim`。推播失敗或本月額度用完時，`asn_relay_line_push_result` 把那個人在那個群組的推送進度退回上一次，下一則還能推；推播紀錄 `relay.line_push_log` 每天 03:57（UTC）由排程 `asn-line-push-log-prune` 刪 35 天前的。

LINE 使用者代號（userId）：同一個 provider 底下才一致，LINE Login channel 與官方帳號要放在同一個 provider，之後不要換，換了所有用 LINE 登入的人都會對不上。0.6 其他入口的 LINE 登入（#5197）也要用同一個 channel 或同一個 provider。代號以原文存在 `relay.line_identities`（只有服務端讀得到），`user_id` 對 `auth.users` 有外鍵、帳號刪除時這一筆跟著刪（有測試）；另外備好 `asn_relay_line_identity_unbind`，日後做「只解除 LINE 綁定、不刪帳號」時呼叫它，目前沒有呼叫端。LINE 官方文件寫明 userId 在每個 provider 裡各自唯一，與上面的做法一致。登入時沒有驗 ID token 的 nonce：這條路線沒有「先發 nonce、再比對」的往返，防重放靠 ID token 本身的有效期限與每個 LINE 使用者、每個來源的限流。LINE 回 5xx 或 429 時登入回 503 `line_unavailable`，回 4xx 才是 401。

LINE 註冊同意（#4409，擁有者 12-24 定「先勾同意，才建立 ASN 帳號」）：這個 LINE 使用者還沒有 ASN 帳號時，`liff_login` 要帶 `consent`（現行版本字串 `SIGNUP_CONSENT_VERSION`，在 `supabase/functions/_shared/liff_login.ts`）才建帳號；沒帶或版本不對回 409 `signup_consent_required`，不建帳號、不記身分、不交憑證。已經有帳號的人照舊登入，不看 `consent`。同意版本與時間記在 `relay.line_identities` 的 `consent_version`、`consent_at`（之前就建好的帳號這兩欄是空的）。改同意文字或隱私權政策要換版本字串，前端 `app/ui/lib/liff/liff-login.mjs` 的 `LIFF_SIGNUP_CONSENT_VERSION` 一起改（有測試比對兩邊一樣）。唯一的例外是還沒有任何人同意過：#7149 補上 LINE 那一段時 LINE 登入還沒開放，`relay.line_identities` 是空的，所以沿用 `4409-v1`。

用 LINE 登入的人來信要求查詢、更正或刪除（#7149）：他沒有登入用的信箱，照下面核對，全部符合才處理。隱私權政策第七節寫的是同一套做法，改一邊要一起改。

1. 兩個時間只寫在回信裡，由我們指定，彼此隔開幾小時，不讓對方自己挑。
2. 每個時間的前一分鐘先看一次那個帳號的 `relay.line_identities.last_login_at`，要比約定時間早三十分鐘以上，不到三十分鐘代表那個人正在用 ASN，看不出是不是約好的那一次，要重約；約定時間後五分鐘內再看一次，要落在這五分鐘內。這一欄只留最近一次，錯過就看不出來，也要重約。
3. 兩次都符合才算確認；約好了卻沒有落在那五分鐘內，就算一次不成功。重約不算不成功。
4. 同一個帳號兩次確認不成功，七天內不再受理，不管是從哪個信箱來信。
5. 刪除帳號不能復原，動手前再看一次來信寫的名稱和群組，跟那個帳號對得上。

不需登入的邀請預覽 `liff_invite_preview`（#4409）：還沒有帳號的人在 LINE 打開邀請連結，同意頁要先說「誰邀請你加入哪個群組」。只收 LIFF 來源（同 `liff_login`，沒設 LIFF 環境變數一律 403），每個來源一小時上限 `LIFF_PREVIEW_IP_MAX_PER_HOUR`（記在 LINE 登入的限流表，用另一個鍵）。只回 `valid`、`inviter_name`、`room_name` 三樣；沒這個碼、用過、過期、撤銷一律只回 `valid: false`，不分原因，不回群組代號、成員、期限、權限。資料庫函式 `asn_relay_group_invite_peek` 只授權 service_role。

`IRORI_FIREBASE_DB_URL`、`IRORI_FIREBASE_SA`：Firebase 訊號（設計見 `docs/relay/SIGNAL.md`），兩者都設才啟用，未設則該功能關閉。新專案目前未設。

### 帳號設定裡的網頁閒置登出

`web_idle_minutes`：網頁登入閒置多久自動登出，存在 `relay.tenants.features`，用 `account_settings` 讀寫。可選 60、240、720、1440、4320、10080（分鐘），沒設或值不在名單就用 240。只能在手機或電腦改，網頁只能讀。不是環境變數，部署不用設。總時長上限 14 天是固定值，不能改。名單在 `_shared/web_idle.ts` 與 `relay.web_idle_options()`，兩邊要一起改。判定與收掉登入的時機見 [AUTH.md](AUTH.md) 的「網頁登入」。

### 管理後台

動作 `console`（POST，#7393），內文 `{do, args}`，登入憑證放 `x-asn-user`。邏輯在 `_shared/console_gate.ts`：先看來源網址、再驗憑證，然後一律呼叫資料庫的 `asn_relay_console`。沒登入、沒角色、角色不夠、動作不存在，都回同一句 403 `no_permission`「沒有權限」。

- 角色記在 `relay.console_roles`（帳號、角色），可以有好幾種，現在用到的名字是 `owner`、`ops`、`support`。這張表沒有後台動作能改，第一個 `owner` 由有資料庫權限的人自己加一列；真的帳號不寫進 repo。
- 每個動作在 `relay.console_actions` 登記「哪些角色能做、會不會改資料」，沒登記就沒有人能做，每個動作都要包含 `owner`。
- 紀錄在 `relay.console_log`：誰、什麼時候、哪個動作、哪一筆、改前改後。只能新增，改、刪、清空都會被資料庫擋下。
- 現在有兩個動作：`me`（自己的角色和做得到的動作）、`log_list`（看紀錄，由新到舊一次 50 筆，帶 `before_id` 往前翻）。

新增一個管理動作：

1. 在新的 migration 寫 `relay.console_do_〈動作〉(p_user uuid, p_args jsonb)`，收回所有人的執行權限，不加 `security definer`。
2. 會改資料的回 `{target, before, after, result}`，入口替它寫紀錄，少一樣整個動作作廢；要拒絕就回 `{error}`，做到一半的修改會一起退回。
3. 在 `relay.console_actions` 加一列。`writes` 寫 `false` 的動作跑在只讀交易裡，改不了資料。

漏掉第 1 或第 3 步，或在別處另開後台入口，`supabase/test/console_roles_sql.test.mjs` 會紅。

探索頁的內容（#7396）存在四張表：`relay.explore_categories`（消息、商品各一組分類）、`explore_news`、`explore_products`、`explore_ads`。欄位名稱跟內容檔（`app/ui/lib/explore/explore-content.mjs`）一樣，另加後台自己用的狀態與時間；商品多分潤平台和分潤代號，這兩欄不進內容檔。內容檔多讀或少讀一個欄位，`supabase/test/explore_content_tables_sql.test.mjs` 會紅，要補一支 migration。

- 編號 `key` 三種內容共用一組，建立後不能改，點擊次數靠它對。
- 狀態只有 `draft`、`listed`、`unlisted`；上架過的退不回草稿，也刪不掉。排好時間、過期由起訖時間算，不另存。

內容的動作（#7397），`kind` 是 `news`、`products`、`ads`，現在只有 `owner` 能做（`explore_mark` 之後是 #7405，`explore_pull` 是 #7403，再後面三個是 #7407）：

| 動作 | 參數 | 說明 |
|---|---|---|
| `explore_list` | `kind`、`category`、`status`、`q`、`page` | 後三個篩選可省略；新的在前，一頁 50 筆，另回 `total` |
| `explore_get` | `kind`、`key` | 讀一筆 |
| `explore_create` | `kind`、`key`、`item` | 建一筆草稿；沒給 `key` 就產一個 |
| `explore_update` | `kind`、`key`、`updated_at`、`item` | 只改 `item` 裡有寫的欄位，寫 `null` 是清掉；`updated_at` 要是上次讀到的，不同就回 `changed_by_other`、不存 |
| `explore_copy` | `kind`、`key` | 複製成新編號的草稿，不帶分潤代號 |
| `explore_delete` | `kind`、`key`、`updated_at` | 只刪得掉從來沒上架過的草稿，其他回 `was_listed` |
| `explore_mark` | `kind`、`status`、`items` | 上架（`listed`）或下架（`unlisted`），一次最多 100 筆，`items` 是 `[{key, updated_at}]`；有一筆不行就全部不動。只是標好，按發佈才會換到線上 |
| `explore_check` | 無 | 看這次要發的：`changes`（消息、商品、廣告各新增、修改、下架哪幾筆，分類有沒有變）、`problems`、`same`（跟線上一樣）、`live_rev`、`digest`，還有整份 `doc` |
| `explore_publish` | `live_rev`、`digest` | 發佈，兩個參數照 `explore_check` 回的帶；那之後內容或線上版本變過就回 `changed_by_other` |
| `explore_pull` | `kind`、`key` | 立即下架：按了就發佈一次，線上只少這一件，還沒發佈的其他修改不會跟著出去；線上沒有這一件就回 `not_live` |
| `explore_import` | 無 | 把線上那一份搬進後台（#7411）：後台還沒有的才加，已經有的不動，範例不搬。回 `added`、`kept`、`samples`、`same`（`true` 表示後台要發的跟線上一樣）；有一筆搬不進去就全部不搬 |
| `explore_releases` | `before_rev`（可省） | 發佈紀錄，新的在前，一次 20 筆：編號、時間、誰、怎麼來的（`action`；用指令發的是 `null`）、`from_rev`（退回哪一版）、`changes`；`live_rev` 是線上那一版 |
| `explore_rollback_check` | `rev` | 看退回那一版會變什麼：`changes`、`same`、`live_rev`、`doc`，還有 `back`（那一版裡有、後來下架的東西，`pulled` 是立即下架的） |
| `explore_rollback` | `rev`、`live_rev`、`back` | 退回。`back` 有東西時，要把每一個 `target` 都帶回來才算確認過，少一個就回 `needs_confirm` |

刪除和 `explore_check` 之後的都不一樣，其他都回 `{kind, cats, entries}`。每一筆是 `{item, status, state, created_at, updated_at, affiliate_network, affiliate_code, problems}`：`item` 就是內容檔的那一筆，`problems` 是還不能上架的原因，空的就是欄位都齊。`problems` 由 Edge 用 `_shared/explore_rules.mjs` 算，那支跟 `app/ui/lib/explore/explore-content.mjs` 一字不差；改了 App 那一支，要整支複製過來，不然測試會紅。

上架和下架時間（#7403）就是 `item` 的 `start` 和 `end`，`end` 可以不填。寫到幾點幾分時要帶時區，例如 `2026-12-25T09:30+08:00`；只寫日期就照台灣時間算，從那天零點上架、過完結束那天才下架。`state` 是照現在的時間算出來的：`draft` 草稿、`scheduled` 排好時間、`live` 上架中、`ended` 過期、`unlisted` 已下架。App 讀內容檔用同一支 `timePhase` 自己過濾，所以時間到了不必再按發佈，沒有網路也一樣。

換掉線上內容的動作只有發佈（#7405）、立即下架（#7403）和退回（#7407）。發佈時，`_shared/console_publish.ts` 先用 `publishProblems` 查整份，有一筆不對就回 400 `has_problems` 和 `problems`，不叫資料庫發；資料庫只收跟剛查過的那份一樣的內容（`checked`，由後台函式自己填，呼叫端帶的不算）。過了就在 `relay.explore_releases` 加一列、把計次的編號整份換上、在 `relay.console_log` 記誰發的和改了哪些，三件一起成功或一起退回。其他拒絕：`nothing_to_publish`（跟線上一樣）、`too_big`（超過 256 KB）。三個動作都走 `relay.explore_release`，不直接寫那張表；那張表只能加，改和刪都會被擋。

退回只換線上那一份，後台正在編的內容不動，所以退回之後 `explore_check` 會列出兩邊的差別，下一次發佈就會照後台的內容再換一次。要讓發錯的東西不再出去，後台那一筆也要改掉或下架。

圖片（#7398）用同一個入口的 `explore_image_add`，`args` 是 `{large, small}`：同一張圖的大小兩份，瀏覽器先縮好，用 base64 送。大的長邊最多 1200、300 KB，小的長邊最多 480、60 KB；只收 webp、png，兩份格式要一樣。順序是先查角色、再檢查圖、存進儲存區 `explore`、最後留紀錄，邏輯在 `_shared/console_image.ts` 與 `_shared/explore_image.ts`。

- 照片裡的拍攝位置和其他附加資料，存之前一律拿掉。
- 檔名由內容算出來，回應的 `image` 直接填進內容檔；小的那份檔名多 `-s`。同一張圖再傳一次還是同一個檔，換圖就是新網址。
- 沒有刪圖的動作：以前發佈過的版本都還找得到自己的圖。
- 拒絕的原因：`image_bad`（不是圖片或檔案壞了）、`image_too_big`（檔案太大）、`image_too_wide`（尺寸太大）、`image_pair`（兩份不是同一張）、`image_not_saved`（沒存成，再傳一次就好）。

商品的分潤（#7418）：

- 每件商品一建好就有自己的代號 `affiliate_code`（英文小寫和數字，10 個字），之後不能改。到蝦皮後台產生分潤連結時，把這個代號填進 Sub_id 的第一格，再把產生好的連結貼進 `url`。代號只認商品，不放任何使用者的資料。
- `explore_create`、`explore_update` 可以多帶 `affiliate_network`（跟 `item` 並排）。選項用 `explore_networks` 列出，現在是 `shopee`（蝦皮）和 `none`（沒有分潤）。選了平台，內容檔的 `affiliate` 就跟著平台走，不用另外標。
- 別件商品用過的分潤連結回 `link_taken`；沒有這個平台回 `bad_network`。標了有分潤卻沒選平台，不能上架。
- 加一家新平台：在 `relay.affiliate_networks` 加一列（代號、名稱、`pays` 有沒有分潤），不用改資料表也不用改程式。

分類的動作（#7399），`list` 是 `news` 或 `products`，也只有 `owner` 能做：

| 動作 | 參數 | 說明 |
|---|---|---|
| `explore_cats` | `list` | 全部分類，照順序，停用的也列 |
| `explore_cat_add` | `list`、`key`、`label`、`sub` | 加在最後；`key` 可省略，`label` 最多 12 個字，`sub` 最多 24 個字、可省略 |
| `explore_cat_edit` | `list`、`key`、`updated_at`、`label`、`sub`、`active` | 改名、改說明、停用或重新啟用，只改有寫的 |
| `explore_cat_order` | `list`、`keys` | 整份順序；跟現有的分類對不上就回 `changed_by_other` |
| `explore_cat_delete` | `list`、`key`、`updated_at` | 底下還有東西回 `in_use` |

都回 `{list, entries}`，每個分類的 `used` 是底下有幾件。一組最多 12 個啟用的，多了回 `too_many`。改完要按發佈才生效。

### 收入（#7419）

`relay.income_entries` 一列是一張訂單裡的一件商品（`kind` 是 `order`）、入帳後被扣回的一筆（`clawback`，金額是負的，`of_id` 指向原本那筆），或店家直接付的廣告（`ad`）。買家的資料沒有欄位可以放，匯入時多帶一欄就整份不收。

金額分四種，不混著加：`estimated` 預估、`completed` 已完成、`approved` 已核定、`paid` 已入帳。「賺了多少」是 `earned`，等於已核定加已入帳。商品照代號 `code` 對 `explore_products.affiliate_code`，對不到也收，`product` 是 `null`。

| `do` | `args` | 做什麼 |
|---|---|---|
| `income_preview` | `source`、`reported_at`、`rows` | 只看不存：`new`、`changed`、`clawback`、`same`、`older`、`unmatched` 各幾筆，`problems` 是 `[{row, order_no, problem}]` |
| `income_import` | 同上 | 存。有一筆不對就回 `bad_rows`，整份不存；一次最多 500 筆 |
| `income_list` | `from`、`to`、`state`、`product`、`order_no`、`unmatched`、`skip`（都可省） | 一筆一筆看，新的在前，一次 50 筆 |
| `income_totals` | `from`、`to`（可省） | `totals`、`months`、`products` 三種加總，不同幣別分開；`reported` 是每個來源最後一份報告的時間 |
| `income_ad_save` | `ad`、`amount`、`currency`、`tax_included`、`runs_from`、`runs_to`、`received_on`，改的時候再加 `id`、`updated_at` | 記一筆店家直接付的廣告（#7421）。`ad` 是廣告的 `key`，建好不能換；`received_on` 是 `null` 就算 `completed`，填了收到的日期才算 `paid` |
| `income_ad_delete` | `id`、`updated_at` | 刪掉記錯的那一筆，只能刪廣告 |

`rows` 每一筆是 `{order_no, line, code, bought, same_item, order_amount, amount, currency, state, reason, ordered_at, completed_at}`；`line` 分開同一張訂單的幾件商品，`same_item` 是 `false` 表示客人買的是別件，時間要帶時區。同一筆以 `source`、`order_no`、`line` 認，`reported_at` 比較新的才蓋得過去。

- 有 `reason` 就是取消或退貨：金額歸零、列留著，原本的金額放在 `voided`。
- 已入帳的那一列不會再改。之後的報告金額變少，就另記一筆扣回，算在報告那個月；金額變多會回 `more_than_paid`，要人先查。
- 月份照台灣時間切。
- 廣告照走載的天數分到每一天再加總，所以跨月的廣告每個月各算一部分，加起來等於總額；`from`、`to` 只切到一段時，只算那幾天。只做記錄，不收款、不開發票。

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
- `supabase/.temp/` 是 CLI 的本機暫存，已列入 `.gitignore`。
- 後端單元測試：`cd supabase/functions && deno test -A _shared/`。
- 型別檢查（CI 也跑）：`cd supabase/functions && deno check */index.ts`。
- 冒煙測試：用假金鑰與不帶金鑰呼叫 `?action=whoami`，兩者都應回 401。
- 不要在 SQL 查詢或 log 中輸出 `key_hash`、金鑰或訊息內文。

## 與舊後台的差異

- 函式名稱由 `irori-relay` 改為 `relay`，網址路徑跟著變。
- 不帶 Irori 專用的函式（讀寫 Irori 自己資料表的 inbound／outbound／mark_read、`account_view`）。
- 無參數的 `asn_relay_room_auto_rules()` 內含租戶 1 的固定識別碼，之後可移除。
- 新增 `nodes.owner_user`。
