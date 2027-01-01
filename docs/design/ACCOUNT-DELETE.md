# 刪除帳號時要清哪些資料（#6468 盤點）

只列「有哪些資料、現在會不會跟著刪」，不寫刪除功能，也不替下面四件事做決定：

- 多久生效、能不能反悔：#6471
- 寄給別人的訊息與群組發言：#6474
- 群組唯一的管理員刪帳號：#6478
- 網頁上的入口放哪：#6481

各表平常的用途看 [BACKEND.md](../BACKEND.md)，這裡不重寫。母單 #2996。

**怎麼查的**：2027-01-01，主線 `a36c433c3`。第一版是 2026-12-26 照 `464218b3b` 全部套進資料庫查的；這次新增的 9 張表與改過的外鍵、欄位，由守門測試讀全部 migration 對出來，再逐支讀過。第一版的做法：把 `supabase/migrations/` 全部照檔名順序套進一個本機的空白 Postgres 16，再從資料庫目錄讀出最後的表、欄位、外鍵與排程，所以後來改過的外鍵、加的欄位、刪掉的表都算進去了。正式庫沒有連過。每一項標「讀程式確認」或「推測」。

## 一、現況

- 使用者沒有自己刪帳號的入口。隱私權政策第七節寫的是來信要求刪除（`site_official/public/privacy.html`）。讀程式確認。
- 後台唯一會刪登入帳號的地方，是 LINE 登入綁定失敗時把剛建的帳號收掉（`supabase/functions/_shared/liff_login.ts`、`supabase/functions/relay/index.ts` 的 `auth.admin.deleteUser`）。沒有給使用者叫的刪除動作。讀程式確認。
- 只刪登入帳號（`auth.users` 那一列）時，資料庫會自動處理的只有 6 張表，其他都原樣留著。讀程式確認：在本機資料庫建一個假帳號實際刪過一次，結果相同。

| 會自動處理的表 | 結果 |
|---|---|
| LINE 代號 `relay.line_identities` | 整列跟著刪，LINE 顯示名稱和註冊時同意條款的版本、時間都在這一列，一起消失 |
| 別人給這個人的卡片 `relay.ai_cards` | 整列跟著刪 |
| LINE 通知到哪一則 `relay.line_push_state` | 整列跟著刪 |
| LINE 通知的傳送紀錄 `relay.line_push_log` | 整列跟著刪 |
| 網頁版的 PIN `relay.web_pins` | 整列跟著刪 |
| 設備 `relay.nodes` | 列留著，只有 `owner_user` 變空；名稱、頭像、金鑰雜湊與狀態都不變 |

- 帳號的主檔 `relay.tenants` 存了使用者代號，但對 `auth.users` 沒有外鍵，刪登入帳號時不會動。
- 要刪 `relay.tenants` 或 `relay.nodes` 的列，得先清掉指著它們的表，不然資料庫會擋下。哪些會擋，看第三節外鍵欄寫「擋下」的那些。這兩張表還互相指著（帳號的 `character_node` 指到設備，設備的 `tenant_id` 指到帳號），要先把 `character_node` 清空才刪得動設備。

## 二、資料是用哪一種代號連到人的

刪帳號不能只拿使用者代號去找，下面每一種都要走過。讀程式確認。

| 代號 | 出現在哪 | 找法 |
|---|---|---|
| 使用者代號 | 名字像 `user_id`、`owner_user`、`decided_by` 的欄位 | 直接比對；只有上面 6 張表有外鍵，其餘是單純存著 |
| 帳號（租戶）代號 `tenant_id` | 設備、訊息、附件、群組、各種請求 | `relay.tenants.owner_user` 找到帳號，再往下找 |
| 節點代號 | `node`、`from_node`、`requester_node` 這類欄位 | 帳號底下所有設備，包含已退出、已撤銷的，還有每次網頁登入建立的網頁節點 |
| 夥伴代號 `partner_id` | 夥伴、對話段落、群組成員、卡片 | 帳號底下 `relay.partners` 的列；超過 180 天沒更新的夥伴已被清掉，別張表上可能還留著它的代號 |
| 成員鍵（文字） | 群組相關的表 | 真人是 `~u:` 加使用者代號，AI 是「節點代號~視窗名」，舊群組的擁有者是 `~owner`；沒有外鍵，要用文字比對 |
| 人代號（文字） | 一對一訊息的寄件、收件視窗名 | `u:` 加十二碼，由 `public.asn_person_alias` 從使用者代號算出來 |
| 對話身分（文字） | 兩人對話：`relay.rooms` 的 `pair_a`、`pair_b`，`relay.room_members`、`relay.room_cursors` 的 `identity`，`relay.room_messages` 的 `from_identity` | 人是 `u:` 加完整使用者代號，夥伴是 `p:` 加夥伴代號，其他視窗是 `n:` 加節點代號與視窗名；沒有外鍵，要用文字比對 |

## 三、後台資料表

共 91 張（`relay` 與 `public` 兩個區），每張一列。

- **外鍵欄**：`欄位`→`指到哪張表`，後面是「被指的那一列刪掉時」這張表會怎樣。「跟著刪」是整列刪掉，「變空」是只清空那個欄位，「擋下」是資料庫不准刪被指的那一列。
- **刪登入帳號時**：只刪 `auth.users` 那一列、其他什麼都不做的結果。
- **自己會不會到期**：現在就有的清理。「每天清」是排程；「順手清」是有人用到那個功能時才清，跟這個人有沒有刪帳號無關。

### 帳號與登入

| 表 | 連到使用者的欄位與內容 | 外鍵（被指的那一列刪掉時） | 刪登入帳號時 | 自己會不會到期 | 依據（migration） | 怎麼查的 |
|---|---|---|---|---|---|---|
| `relay.tenants` | `owner_user` 是帳號本人；`owner_name` 是顯示名稱；`features` 放帳號設定 | `id, character_node`→`relay.nodes` 擋下 | 留著 | 不會 | `20261020000100_relay_schema.sql` | 讀程式確認 |
| `relay.line_identities` | `user_id`；`line_user_id`（LINE 代號原文）、`line_name`（LINE 顯示名稱）、`auth_email`；`consent_version`、`consent_at` 是註冊時同意條款的紀錄 | `user_id`→`auth.users` 跟著刪 | 跟著刪 | 不會 | `20261221610000_line_identities.sql`、`20261224140900_liff_signup_consent.sql`、`20261226493000_line_name_follow.sql` | 讀程式確認 |
| `relay.account_events` | `user_id`、`node`；`detail` 會記設備改名前後的名字 | 沒有 | 留著 | 不會 | `20261021030000_account_login.sql` | 讀程式確認 |
| `relay.account_limits` | `user_id` | 沒有 | 留著 | 不會 | `20261221400000_limit_tables.sql` | 讀程式確認 |
| `relay.account_projects` | `tenant_id`；`value` 是專案清單：專案名稱、哪些對話放在哪個專案 | `tenant_id`→`relay.tenants` 跟著刪 | 留著 | 不會，每個帳號一列 | `20261224486000_account_projects.sql` | 讀程式確認 |
| `relay.asn_user_accounts` | `user_id`；`account` 是各家 AI 帳號（多半是信箱）、`nodes`、`seen_node`；`share_hash` 是額度查詢代碼 | 沒有 | 留著 | 不會，每人最多留 100 筆 | `20261029100000_acct_roster.sql`、`20261030100000_acct_reset_times.sql`、`20261110100000_acct_quota_share.sql` | 讀程式確認 |
| `relay.read_marks` | `user_id` | 沒有 | 留著 | 90 天沒動就清，但只在本人下次同步時才清 | `20261023080000_read_sync.sql` | 讀程式確認 |
| `relay.web_sessions` | `user_id`、`node_id`、`browser`、`device_hash` | `node_id`→`relay.nodes` 跟著刪 | 留著 | 登出 90 天後，每天清 | `20261119200000_web_sessions.sql` | 讀程式確認 |
| `relay.web_ledger_keys` | 沒有使用者欄位，只有登入編號 `web_session`；`secret` 是這次網頁登入用來加密瀏覽器帳本的鑰匙 | `web_session`→`relay.web_sessions` 跟著刪 | 留著 | 登出就刪；帳號停用時也刪 | `20261231162000_web_ledger_key.sql` | 讀程式確認 |
| `relay.web_session_retired` | 沒有使用者欄位，只有登入編號 `session_id`（relay.web_sessions 刪列時由觸發器寫入） | 沒有 | 留著 | 不會 | `20261218100000_web_session_retired.sql` | 讀程式確認 |
| `relay.web_pins` | `user_id`；`pin_hash`（PIN 的雜湊） | `user_id`→`auth.users` 跟著刪 | 跟著刪 | 不會 | `20261225310000_web_pin.sql` | 讀程式確認 |
| `relay.device_codes` | `approved_user`、`node_id`、`for_node`；`claim_account`、`bind_account` 可能是 AI 帳號信箱 | 沒有 | 留著 | 過期 1 天後，有人配對時順手清 | `20261024120000_device_code.sql`、`20261214020000_cloud_claim.sql`、`20261215050000_cloud_claim_self_report.sql`、`20261216060000_device_key_bind_code.sql` | 讀程式確認 |
| `relay.device_code_attempts` | `user_id` | 沒有 | 留著 | 1 天後，有人配對時順手清 | `20261024120000_device_code.sql` | 讀程式確認 |

### 設備

| 表 | 連到使用者的欄位與內容 | 外鍵（被指的那一列刪掉時） | 刪登入帳號時 | 自己會不會到期 | 依據（migration） | 怎麼查的 |
|---|---|---|---|---|---|---|
| `relay.nodes` | `owner_user`、`tenant_id`；`name`、`machine`、`avatar`、`key_hash` 都在這一列，移除或退出後另留 `revoked_key_hash` | `tenant_id`→`relay.tenants` 擋下；`owner_user`→`auth.users` 變空 | 留著，`owner_user`變空 | 不會，設備退出只改狀態、不刪列 | `20261020000100_relay_schema.sql`、`20261020000300_nodes_owner_user.sql`、`20261226481000_revoked_key_mark.sql` | 讀程式確認 |
| `relay.device_keys` | `node`、`tenant_id`、`signed_by` | `node`→`relay.nodes` 跟著刪；`tenant_id, node`→`relay.nodes` 跟著刪 | 留著 | 不會 | `20261107100000_device_keys.sql`、`20261216050000_device_key_signed.sql` | 讀程式確認 |
| `relay.device_key_alerts` | `node`、`peer` | `node`→`relay.nodes` 跟著刪；`peer`→`relay.nodes` 跟著刪 | 留著 | 2 天後，下次提醒時順手清 | `20261107130000_device_key_alert.sql` | 讀程式確認 |
| `relay.node_key_rotations` | `node` | `node`→`relay.nodes` 跟著刪 | 留著 | 7 天後，下次換金鑰時順手清 | `20261113300000_node_key_rotate.sql` | 讀程式確認 |
| `relay.push_tokens` | `node`；`token` 是手機推播權杖 | `node`→`relay.nodes` 跟著刪 | 留著 | 60 天沒更新，每天清 | `20261109100000_push_tokens.sql` | 讀程式確認 |
| `relay.asn_presence` | `node`、`window_name` | `node`→`relay.nodes` 擋下 | 留著 | 90 天沒更新，每天清 | `20261021020000_asn_presence.sql` | 讀程式確認 |
| `relay.asn_accounts` | `node`；`accounts` 是這台登入的 AI 帳號 | `node`→`relay.nodes` 擋下 | 留著 | 90 天沒更新，每天清 | `20261021040000_asn_account_switch.sql` | 讀程式確認 |
| `relay.reports` | `node`；`payload` 是這台最新的狀態與名單 | `node`→`relay.nodes` 跟著刪 | 留著 | 不會 | `20261125100000_report_bus.sql` | 讀程式確認 |
| `relay.report_rate` | `node` | `node`→`relay.nodes` 跟著刪 | 留著 | 下次回報時順手清 | `20261125100000_report_bus.sql` | 讀程式確認 |
| `relay.roster` | `node`、`partner_id`；`name`、`cwd_label`（視窗名、資料夾名） | `node`→`relay.nodes` 擋下 | 留著 | 整份換新，設備停用後最後一份會留著 | `20261020000100_relay_schema.sql`、`20261130500000_roster_partner_id.sql` | 讀程式確認 |
| `relay.roster_bells` | `tenant_id`；`pending_nodes` | `tenant_id`→`relay.tenants` 跟著刪 | 留著 | 不會 | `20261219120000_roster_bell_merge.sql` | 讀程式確認 |
| `relay.node_usage_hourly` | `node` | 沒有 | 留著 | 不會 | `20261024100000_node_usage_hourly.sql` | 讀程式確認 |
| `relay.jev_pair_usage` | `node_id` | 沒有 | 留著 | 3 天後，有人用到時順手清 | `20261207160000_jev_pair_usage.sql` | 讀程式確認 |
| `relay.inbox_watch` | `node` | `node`→`relay.nodes` 跟著刪 | 留著 | 不會 | `20261102130000_inbox_watch.sql` | 讀程式確認 |
| `relay.inbox_watch_log` | `node` | `node`→`relay.nodes` 跟著刪 | 留著 | 30 天後，巡檢時清（每 5 分鐘跑一次） | `20261102130000_inbox_watch.sql` | 讀程式確認 |
| `relay.cloud_channels` | `parent_node`、`joined_node`；`channel_name` | `parent_node`→`relay.nodes` 跟著刪；`joined_node`→`relay.nodes` 變空 | 留著 | 下次回報時，不在清單上的清掉 | `20261216030000_cloud_channels.sql` | 讀程式確認 |
| `relay.link_seq` | `node` | `node`→`relay.nodes` 跟著刪 | 留著 | 不會，每台一列 | `20261224300000_link_push.sql` | 讀程式確認 |
| `relay.link_log` | `node`；`mail_id`、`room_id`、`room_seq` 記推過哪幾則，不存內容 | `node`→`relay.nodes` 跟著刪 | 留著 | 3 天後，下次推內容給這台時順手清 | `20261224300000_link_push.sql` | 讀程式確認 |
| `relay.screen_reads` | `owner_user`、`node`、`reader`（節點）；`screen` 是送給自己另一台電腦幫忙看的終端畫面文字，`reading` 是看的結果 | `node`→`relay.nodes` 跟著刪；`reader`→`relay.nodes` 跟著刪 | 留著 | 1 分鐘到期，每分鐘清 | `20261231071000_screen_read.sql` | 讀程式確認 |
| `relay.screen_read_counts` | `node`；每小時問了幾次 | `node`→`relay.nodes` 跟著刪 | 留著 | 1 天後，下次有人問時順手清 | `20261231071000_screen_read.sql` | 讀程式確認 |
| `relay.old_send_daily` | `node`、`sender`（夥伴代號、人代號或「節點代號/視窗名」）；`version`、`route`、`n` 只記每天有幾封走舊的寄法 | 沒有 | 留著 | 不會 | `20261231941500_old_send_count.sql` | 讀程式確認 |
| `relay.site_write_log` | `node`、`tenant_id` | 沒有 | 留著 | 不會 | `20261027200000_site_write.sql` | 讀程式確認 |
| `relay.site_writers` | `tenant_id`；`note` | `tenant_id`→`relay.tenants` 跟著刪 | 留著 | 不會 | `20261027200000_site_write.sql` | 讀程式確認 |
| `relay.site_record_keys` | `tenant_id`；`note` | `tenant_id`→`relay.site_writers` 跟著刪 | 留著 | 不會 | `20261216070000_site_record_key.sql` | 讀程式確認 |

### 夥伴

| 表 | 連到使用者的欄位與內容 | 外鍵（被指的那一列刪掉時） | 刪登入帳號時 | 自己會不會到期 | 依據（migration） | 怎麼查的 |
|---|---|---|---|---|---|---|
| `relay.partners` | `partner_id`、`tenant_id`、`node`；`current_name`、`avatar` | `node`→`relay.nodes` 擋下 | 留著 | 180 天沒更新，每天清 | `20261022000100_partner_id.sql`、`20261028220000_partner_avatar.sql` | 讀程式確認 |
| `relay.partner_names` | `partner_id`；`name`（用過的名字） | `partner_id`→`relay.partners` 跟著刪 | 留著 | 90 天後，每天清 | `20261022000100_partner_id.sql` | 讀程式確認 |
| `relay.partner_sessions` | `partner_id`、`usage_node` | `partner_id`→`relay.partners` 跟著刪 | 留著 | 每位夥伴最多留 50 段已結束的對話 | `20261022000100_partner_id.sql`、`20261205100000_usage_on_partner_sessions.sql` | 讀程式確認 |
| `relay.partner_handovers` | `partner_id`、`by_user`、`from_node`、`to_node`；`from_name`、`to_name` | `partner_id`→`relay.partners` 跟著刪 | 留著 | 跟著 `relay.partners` 走 | `20261022060000_partner_succession.sql` | 讀程式確認 |
| `relay.partner_avatar_sets` | `partner_id` | `partner_id`→`relay.partners` 跟著刪 | 留著 | 1 天後，下次換頭像時順手清 | `20261028220000_partner_avatar.sql` | 讀程式確認 |
| `relay.partner_archives` | `tenant_id`、`node`、`archived_by`；`name` | `node`→`relay.nodes` 擋下；`archived_by`→`relay.nodes` 擋下 | 留著 | 夥伴重新出現才清 | `20261023010000_partner_archive.sql` | 讀程式確認 |
| `relay.partner_claims` | `node`、`partner_id` | `node`→`relay.nodes` 擋下 | 留著 | 不會 | `20261208100000_partner_claim.sql` | 讀程式確認 |
| `relay.partner_ops` | `tenant_id`、`node`、`requested_by`（節點）、`partner_id`；`name`、`note`、`result` | `requested_by`→`relay.nodes` 擋下；`node`→`relay.nodes` 擋下 | 留著 | 列不會；附註 `note` 滿 90 天每天清掉 | `20261022120000_partner_ops.sql`、`20261130600000_partner_ops_partner_id.sql`、`20261224486700_purge_text_90d.sql` | 讀程式確認 |

### 一對一訊息與附件

| 表 | 連到使用者的欄位與內容 | 外鍵（被指的那一列刪掉時） | 刪登入帳號時 | 自己會不會到期 | 依據（migration） | 怎麼查的 |
|---|---|---|---|---|---|---|
| `relay.messages` | 舊的一對一訊息，新的寫進下面群組那一節的訊息表；`tenant_id`、`from_node`、`to_node`、`person_user`、`from_partner_id`、`to_partner_id`、`about_partner_id`；`body`、`forwarded_from` | `from_node`→`relay.nodes` 擋下；`tenant_id, from_node`→`relay.nodes` 擋下；`tenant_id`→`relay.tenants` 擋下；`to_node`→`relay.nodes` 擋下；`tenant_id, to_node`→`relay.nodes` 擋下；`reply_to`→`relay.messages` 變空 | 留著 | 90 天後，每天清 | `20261020000100_relay_schema.sql`、`20261022000100_partner_id.sql`、`20261022020000_account_me.sql`、`20261022060000_partner_succession.sql`、`20261209000000_notice_about_partner.sql`、`20261219020000_relay_purge_reply_fk.sql` | 讀程式確認 |
| `relay.attachments` | `tenant_id`、`owner_node`；`name`、`thumb`、`storage_path` | `tenant_id`→`relay.tenants` 擋下；`tenant_id, owner_node`→`relay.nodes` 擋下；`message_id`→`relay.messages` 變空 | 留著 | 30 天到期清縮圖；實體檔刪掉、且建立滿 90 天才刪列 | `20261020000500_attachments.sql` | 讀程式確認 |
| `relay.room_cursors` | `identity`（對話身分，寫法見第二節）、`node`；兩人對話收到、確認到第幾則 | `room_id`→`relay.rooms` 跟著刪；`node`→`relay.nodes` 跟著刪 | 留著 | 不會，每個人在每台設備一列 | `20261227500000_dm_room_schema.sql` | 讀程式確認 |
| `relay.dm_legacy_ids` | 沒有使用者欄位；`legacy_id` 是舊信編號，對到兩人對話的第幾則 | `room_id, seq`→`relay.room_messages` 跟著刪 | 留著 | 跟著 `relay.room_messages` 走 | `20261227500000_dm_room_schema.sql` | 讀程式確認 |
| `relay.mail_tips` | `partner_id`（收信的夥伴）；`mail_id`、`room_id`、`room_seq` 指到哪一封；`status` 是寄件人與收件夥伴當時的額度、忙閒 | `mail_id`→`relay.messages` 跟著刪；`room_id, room_seq`→`relay.room_messages` 跟著刪；`v`→`relay.mail_tip_texts` 擋下 | 留著 | 跟著那封信走，最多 90 天 | `20261228150000_mail_tips.sql` | 讀程式確認 |

### 群組

| 表 | 連到使用者的欄位與內容 | 外鍵（被指的那一列刪掉時） | 刪登入帳號時 | 自己會不會到期 | 依據（migration） | 怎麼查的 |
|---|---|---|---|---|---|---|
| `relay.rooms` | `tenant_id`、`created_by_user`、`created_by`（成員鍵）；`origin`；兩人對話也在這張表（看 `kind`），另有 `pair_a`、`pair_b` | `tenant_id`→`relay.tenants` 擋下 | 留著 | 不會，結束的群組只標封存 | `20261020000100_relay_schema.sql`、`20261023170000_groups_p1a_schema.sql`、`20261227500000_dm_room_schema.sql` | 讀程式確認 |
| `relay.room_members` | `user_id`、`identity`（兩人對話）、`invited_by`、`consent_by`、`partner_id`、`member`（成員鍵）；`display_name`、`left_name`、`ai_note` | `room_id`→`relay.rooms` 擋下 | 留著 | 不會，退出、被移出都只記時間、不刪列；只有接手夥伴時，合併出來的重複成員列會刪 | `20261020000100_relay_schema.sql`、`20261023170000_groups_p1a_schema.sql`、`20261204110000_room_partner_id.sql`、`20261221920000_invite_perm.sql`、`20261222000000_room_left_name.sql`、`20261224460000_partner_succeed_rooms.sql`、`20261227500000_dm_room_schema.sql` | 讀程式確認 |
| `relay.room_messages` | `from_user`、`from_member`、`mentions`、`suppressed`（成員鍵）、`client_node`；兩人對話的訊息另有 `from_identity`、`from_node`；`body`、`wake_info` | `room_id`→`relay.rooms` 擋下 | 留著 | 90 天後，每天清 | `20261020000100_relay_schema.sql`、`20261023170000_groups_p1a_schema.sql`、`20261024150000_wake_info.sql`、`20261224120500_room_post_client_id.sql`、`20261227500000_dm_room_schema.sql` | 讀程式確認 |
| `relay.room_pins` | `updated_by`（成員鍵）；`body` | `room_id`→`relay.rooms` 擋下 | 留著 | 不會 | `20261020000100_relay_schema.sql` | 讀程式確認 |
| `relay.room_wakes` | `from_tenant`、`target`、`from_member`（成員鍵）、`partner_id` | 沒有 | 留著 | 不會 | `20261023170000_groups_p1a_schema.sql`、`20261204110000_room_partner_id.sql`、`20261222600000_card_wake_limit.sql` | 讀程式確認 |
| `relay.room_confirms` | `host_user`、`requester_user`、`decided_by_user`、`requester`（成員鍵）；`summary` | `room_id`→`relay.rooms` 擋下 | 留著 | 列不會；摘要 `summary` 滿 90 天每天清掉 | `20261023170000_groups_p1a_schema.sql`、`20261224486700_purge_text_90d.sql` | 讀程式確認 |
| `relay.room_card_log` | `actor_user`、`actor`、`member`（成員鍵）、`ai_node`、`ai_partner` | `room_id`→`relay.rooms` 跟著刪 | 留著 | 不會 | `20261222110000_room_card_use.sql` | 讀程式確認 |
| `relay.room_card_requests` | `user_id`、`member`（成員鍵）、`requester`（成員鍵）、`ai_node`、`ai_partner` | `room_id`→`relay.rooms` 跟著刪 | 留著 | 列不會，24 小時後失效只是不再有效；摘要 `summary` 滿 90 天每天清掉 | `20261222300000_card_request.sql`、`20261224486700_purge_text_90d.sql` | 讀程式確認 |
| `relay.ai_cards` | `user_id`（拿到卡片的人）、`ai_partner`、`ai_node` | `ai_partner`→`relay.partners` 跟著刪；`user_id`→`auth.users` 跟著刪 | 跟著刪 | 跟著 `relay.partners` 走 | `20261222100000_invite_cards.sql` | 讀程式確認 |
| `relay.person_invites` | `created_by_user`、`used_by_user`、`consent_by`、`source_node`；`ai_note` | `room_id`→`relay.rooms` 擋下 | 留著 | 沒用過的，過期 90 天後每天清；用過的留著 | `20261023170000_groups_p1a_schema.sql`、`20261221920000_invite_perm.sql`、`20261224486700_purge_text_90d.sql` | 讀程式確認 |
| `relay.invite_attempts` | `user_id` | 沒有 | 留著 | 不會 | `20261023170000_groups_p1a_schema.sql` | 讀程式確認 |
| `relay.line_push_state` | `user_id`、`room_id`；`pushed_seq`、`pushed_at` 記 LINE 通知到哪一則 | `room_id`→`relay.rooms` 跟著刪；`user_id`→`auth.users` 跟著刪 | 跟著刪 | 不會，每個人在每個群組一列 | `20261223100000_line_push.sql` | 讀程式確認 |
| `relay.line_push_log` | `user_id`、`room_id`；`seq`、`prev_seq`、`at`、`result`、`error` | `user_id`→`auth.users` 跟著刪；`room_id`→`relay.rooms` 跟著刪 | 跟著刪 | 35 天後，每天清 | `20261223100000_line_push.sql`、`20261224171500_line_push_keep.sql` | 讀程式確認 |

### 邀請與短期請求

| 表 | 連到使用者的欄位與內容 | 外鍵（被指的那一列刪掉時） | 刪登入帳號時 | 自己會不會到期 | 依據（migration） | 怎麼查的 |
|---|---|---|---|---|---|---|
| `relay.invites` | `tenant_id`、`created_by`（節點）；`for_name`、`note` | `created_by`→`relay.nodes` 擋下；`tenant_id`→`relay.tenants` 擋下 | 留著 | 過期 1 天後，下次產生邀請時順手清 | `20261020000100_relay_schema.sql` | 讀程式確認 |
| `relay.launches` | `tenant_id`、`node`、`requested_by`（節點）、`partner_id`、`cancel_by`；`cwd`、`first_message` | `node`→`relay.nodes` 擋下；`tenant_id, node`→`relay.nodes` 擋下；`requested_by`→`relay.nodes` 擋下；`tenant_id, requested_by`→`relay.nodes` 擋下；`tenant_id`→`relay.tenants` 擋下 | 留著 | 列不會；第一句話 `first_message` 滿 90 天每天清掉 | `20261020000100_relay_schema.sql`、`20261208120000_launch_partner_id.sql`、`20261215090000_launch_cancel.sql`、`20261224486700_purge_text_90d.sql` | 讀程式確認 |
| `relay.account_switches` | `tenant_id`、`node`、`requested_by`（節點）；`email`（要切換的 AI 帳號） | `node`→`relay.nodes` 擋下；`tenant_id, node`→`relay.nodes` 擋下；`requested_by`→`relay.nodes` 擋下；`tenant_id, requested_by`→`relay.nodes` 擋下；`tenant_id`→`relay.tenants` 擋下 | 留著 | 90 天後，每天清 | `20261021040000_asn_account_switch.sql` | 讀程式確認 |
| `relay.asn_update_requests` | `node`、`requested_by`（使用者） | `node`→`relay.nodes` 擋下 | 留著 | 1 天後，每天清 | `20261021070000_asn_remote_update.sql` | 讀程式確認 |
| `relay.setup_requests` | `node`、`requested_by`（使用者）、`requester_phone`、`req_p_node` | `node`→`relay.nodes` 擋下；`requester_phone`→`relay.nodes` 變空 | 留著 | 1 天後，每天清 | `20261102140000_setup_requests.sql`、`20261112400000_setup_device_login.sql`、`20261117100000_secret_target.sql` | 讀程式確認 |
| `relay.secret_requests` | `owner_user`、`tenant_id`、`requester_node`、`responder_node`、`target_node` | `requester_node`→`relay.nodes` 跟著刪 | 留著 | 過期 1 小時後，每分鐘清；密文一過期就先清空 | `20261023060000_secret_remote.sql`、`20261117100000_secret_target.sql` | 讀程式確認 |
| `relay.perm_requests` | `tenant_id`、`node`、`decided_by`、`partner_id`；`prompt_text`、`window_name` | `node`→`relay.nodes` 擋下；`tenant_id, node`→`relay.nodes` 擋下 | 留著 | 1 天後，下次有請求時順手清 | `20261105130000_perm_requests.sql`、`20261130740000_term_perm_notice_partner_id.sql` | 讀程式確認 |
| `relay.term_requests` | `tenant_id`、`node`、`decided_by`；`preview`、`folder_label` | `node`→`relay.nodes` 擋下；`tenant_id, node`→`relay.nodes` 擋下 | 留著 | 不會，逾時的只清掉預覽文字，列留著 | `20261026400000_term_requests.sql` | 讀程式確認 |
| `relay.term_views` | `from_node`、`to_node`、`partner_id`；`window_name` | `from_node`→`relay.nodes` 跟著刪；`to_node`→`relay.nodes` 跟著刪 | 留著 | 結束 1 天後，下次有請求時順手清 | `20261107110000_term_views.sql`、`20261130740000_term_perm_notice_partner_id.sql` | 讀程式確認 |
| `relay.fp_show_requests` | `tenant_id`、`node`、`requested_by`（使用者）、`requester_node` | `node`→`relay.nodes` 擋下；`tenant_id, node`→`relay.nodes` 擋下 | 留著 | 1 天後，下次有請求時順手清 | `20261125320000_fp_show_requests.sql` | 讀程式確認 |

### 跟使用者代號無關的表

列在這裡是為了讓每張表都有交代。

| 表 | 連到使用者的欄位與內容 | 外鍵（被指的那一列刪掉時） | 刪登入帳號時 | 自己會不會到期 | 依據（migration） | 怎麼查的 |
|---|---|---|---|---|---|---|
| `relay.register_attempts` | 沒有，只有來源位址的雜湊 `ip_hash` | 沒有 | 留著 | 1 天後，下次有人註冊時順手清 | `20261020000100_relay_schema.sql` | 讀程式確認 |
| `relay.line_login_hits` | 沒有外鍵；`line_hash` 是 LINE 代號的雜湊、`ip_hash` 是來源位址的雜湊 | 沒有 | 留著 | 1 小時後，下次有人用 LINE 登入時順手清 | `20261221610000_line_identities.sql` | 讀程式確認 |
| `relay.asn_quota_read_hits` | 沒有，只有來源位址的雜湊 `ip_hash` | 沒有 | 留著 | 1 小時後，下次有人查額度時順手清 | `20261110100000_acct_quota_share.sql` | 讀程式確認 |
| `relay.auth_observe` | 沒有使用者欄位；`node_hash` 是節點的雜湊 | 沒有 | 留著 | 180 天後，每天清 | `20261122100000_auth_observe.sql` | 讀程式確認 |
| `relay.link_uplink_used` | 沒有，只有用過的一次性代碼 `jti` | 沒有 | 留著 | 過期後，下次有人從連線送資料時順手清 | `20261224430000_link_uplink_once.sql` | 讀程式確認 |
| `relay.site_limits` | 沒有，全站設定 | 沒有 | 留著 | 不適用 | `20261221400000_limit_tables.sql` | 讀程式確認 |
| `relay.notice_priority` | 沒有，全站設定 | 沒有 | 留著 | 不適用 | `20261216130000_notice_priority.sql` | 讀程式確認 |
| `relay.report_kinds` | 沒有，全站設定 | 沒有 | 留著 | 不適用 | `20261125100000_report_bus.sql` | 讀程式確認 |
| `relay.mail_tip_texts` | 沒有，全站共用的提示文字，只增不刪 | 沒有 | 留著 | 不適用 | `20261228150000_mail_tips.sql` | 讀程式確認 |
| `relay.roster_bell_conf` | 沒有，全站設定 | 沒有 | 留著 | 不適用 | `20261219120000_roster_bell_merge.sql` | 讀程式確認 |
| `relay.usage_field_allow` | 沒有，全站設定 | 沒有 | 留著 | 不適用 | `20261221200000_usage_field_allow.sql` | 讀程式確認 |
| `public.asn_site_lanes` | 沒有，官網公開內容 | 沒有 | 留著 | 不適用 | `20261027100000_site_content.sql` | 讀程式確認 |
| `public.asn_site_matrix_cells` | 沒有，官網公開內容 | `row_key`→`public.asn_site_matrix_rows` 跟著刪；`column_key`→`public.asn_site_matrix_columns` 跟著刪 | 留著 | 不適用 | `20261027100000_site_content.sql` | 讀程式確認 |
| `public.asn_site_matrix_columns` | 沒有，官網公開內容 | 沒有 | 留著 | 不適用 | `20261027100000_site_content.sql` | 讀程式確認 |
| `public.asn_site_matrix_rows` | 沒有，官網公開內容 | 沒有 | 留著 | 不適用 | `20261027100000_site_content.sql` | 讀程式確認 |
| `public.asn_site_releases` | 沒有，官網公開內容 | 沒有 | 留著 | 不適用 | `20261027100000_site_content.sql` | 讀程式確認 |
| `public.asn_site_roadmap_items` | 沒有，官網公開內容 | `section, lane`→`public.asn_site_lanes` 擋下 | 留著 | 不適用 | `20261027100000_site_content.sql` | 讀程式確認 |
| `public.asn_site_meetings` | 沒有外鍵；`attendees` 是手寫的與會名單，官網公開內容 | 沒有 | 留著 | 不適用 | `20261027100000_site_content.sql` | 讀程式確認 |

已經刪掉、不用處理的表：`relay._backup_xisu_20261023_` 開頭的五張備份表，由 `20261023150000_drop_xisu.sql` 建立、`20261214700000_drop_xisu_backups.sql` 刪除。讀程式確認。

## 四、資料表以外的後台資料

| 項目 | 存在哪 | 現在會不會跟著刪 | 怎麼查的 |
|---|---|---|---|
| 附件的實體檔（照片、檔案） | Storage 的私有空間 `attachments`，路徑是「帳號代號／節點代號／附件編號」（`20261020000500_attachments.sql`） | 不會。平常 30 天到期，由 `attach_sweep` 經 Storage API 刪檔，`attach_init` 也會順手清最多 20 筆（`supabase/functions/_shared/attachments.ts`）。直接刪資料列不會刪到實體檔，而後台是照 `relay.attachments` 記的路徑去刪檔，所以要先刪檔、再刪列 | 讀程式確認 |
| 設備頭像、夥伴頭像 | 不在 Storage，是直接存在 `relay.nodes`、`relay.partners` 的 `avatar` 欄位的小圖 | 跟著那一列走；只刪登入帳號時會留著 | 讀程式確認 |
| 推播權杖 | `relay.push_tokens`，一台手機一列 | 只刪登入帳號時不會；設備那一列刪掉時跟著刪；登出或關掉推播時刪；60 天沒更新也會清 | 讀程式確認 |
| 網頁登入紀錄 | `relay.web_sessions`；每筆登入另有一個網頁節點在 `relay.nodes` | 只刪登入帳號時不會。清掉登入紀錄後，網頁節點仍留著，而且 `relay.web_session_retired` 會多一列登入編號 | 讀程式確認 |
| LINE 代號 | `relay.line_identities` | 會，跟著登入帳號刪，LINE 顯示名稱與同意紀錄也在同一列（說明在 [BACKEND.md](../BACKEND.md)，測試是 `supabase/test/line_identities_sql.test.mjs`） | 讀程式確認 |
| 登入帳號的個人資料（信箱、顯示名稱、大頭貼網址） | Supabase 的登入系統 `auth.users` | 會，就是被刪的那一列 | 讀程式確認（程式會讀這些欄位） |
| 登入方式、登入中的工作階段、更新憑證 | Supabase 登入系統自己的表，不在這個倉庫的 migration 裡 | 會跟著登入帳號刪 | 推測（平台行為，沒有在正式專案驗過） |
| 平台備份、函式紀錄、轉發入口的紀錄 | Supabase 與 Cloudflare | 不會立刻消失，照平台自己的保留期限 | 推測（隱私權政策第四節也寫依平台預設） |

## 五、在別人那邊的資料

這些刪不刪、怎麼顯示，由 #6474、#6478 決定，這裡只列有哪些。

**一對一訊息都在自己的帳號裡**：舊的在 `relay.messages`，寄件與收件節點都有外鍵要求跟訊息同一個帳號；新的寫進兩人對話（`relay.rooms` 的 `kind` 是 `pair`，訊息在 `relay.room_messages`，#3069），開對話時要求兩邊是同一個帳號（`20261227500600_pair_api.sql`）。所以跨帳號的往來全部是群組訊息，沒有「寄給別人的一對一訊息」。讀程式確認。

| 別人看得到什麼 | 存在哪 | 現況 | 怎麼查的 |
|---|---|---|---|
| 這個人和他的 AI 在群組的發言 | `relay.room_messages` | 90 天到期；附件 30 天到期 | 讀程式確認 |
| 別人引用、轉述他的話，系統訊息裡的名字（例如「某某加入了群組」） | `relay.room_messages` 的內文 | 名字是寫死在文字裡的，只能照整則訊息的規則處理 | 讀程式確認（系統訊息）；推測（別人轉述） |
| 發言者的名字 | 顯示時先看 `relay.room_members` 的 `display_name`，沒有才看帳號的 `owner_name` | 退出群組後成員列留著，名字仍查得到 | 讀程式確認 |
| 群組成員清單裡的他和他的 AI | `relay.room_members` | 別的帳號看到的是「夥伴名（帳號主人名）」；設備名稱、節點代號不給別的帳號 | 讀程式確認 |
| 群組置頂 | `relay.room_pins` | 沒有到期，記著最後是誰改的 | 讀程式確認 |
| 他傳到群組的照片與檔案 | `relay.attachments` 與 Storage | 群組現有成員都能下載，到期為止 | 讀程式確認 |
| 他發出、還沒用的邀請 | `relay.person_invites` | 打開邀請的人看得到邀請者的名字；24 小時過期，沒用過的再過 90 天清掉 | 讀程式確認 |
| 他給別人的卡片、別人給他的卡片 | `relay.ai_cards`、`relay.room_card_log` | 別人給他的會跟著登入帳號刪；他給別人的跟著他的夥伴走；使用紀錄沒有到期 | 讀程式確認 |
| 待主持人確認的請求 | `relay.room_confirms` | 摘要 90 天後清掉；列沒有到期，記著提出的 AI、AI 的主人與主持人 | 讀程式確認 |
| 額度查詢代碼查到的內容 | `relay.asn_user_accounts` | 拿到代碼的人看得到廠牌、方案與剩餘額度，看不到是誰；帳號超過 30 天沒回報就查不到 | 讀程式確認 |
| 已經送到別人設備上的群組訊息、存下來的檔案 | 別人的設備 | 後台刪不到 | 讀程式確認（用戶端會存本機快取） |

設備與夥伴的頭像只有同一個帳號讀得到，不會出現在別人那邊（`supabase/functions/relay/index.ts` 的 `avatar`、`partner_avatar`）。讀程式確認。

## 六、留在各設備本機的資料（後台刪不到）

後台目前沒有叫設備清掉這些的指令，刪帳號之後要清，得在那台設備上刪。下表是程式寫檔的地方，沒有打開過任何人的實際檔案。

| 資料 | 位置 | 現在登出時會不會清 | 依據 | 怎麼查的 |
|---|---|---|---|---|
| 登入憑證 | `login.bin`（電腦、手機） | 會 | `app/src-tauri/src/accounts/auth/token_store.rs` | 讀程式確認 |
| 節點金鑰 | 「節點代號.key」 | 不會，登出後照常收發信 | `app/src-tauri/src/device/device_login.rs`、`app/src-tauri/src/accounts/account.rs` | 讀程式確認 |
| 設備金鑰、記住的電腦 | `device_key.bin`、`device_known.json` | 不會 | `app/src-tauri/src/device/device_id.rs`、`app/src-tauri/src/accounts/account.rs` | 讀程式確認 |
| 對話紀錄 | `asn-chats.json` | 不會 | `app/src-tauri/src/settings/raw.rs`、`app/src-tauri/src/accounts/account.rs` | 讀程式確認 |
| 外觀、名單、通知等設定 | `asn-me.json` 與其他設定檔，逐項看 [設定值清單](../設定值清單.md) | 不會 | `app/src-tauri/src/settings/docs.rs` | 讀程式確認 |
| 附件快取 | `attach-cache` 資料夾 | 會，換人登入也會清 | `app/src-tauri/src/media/attach_cache.rs` | 讀程式確認 |
| 上次登入的方式與頭像 | `last-login.json` | 不會，刻意保留 | `app/src-tauri/src/accounts/lastlogin.rs` | 讀程式確認 |
| 這台存的 AI 帳號登入資料 | `claude-accounts`、`grok-accounts` 資料夾 | 不會 | `app/src-tauri/src/vendors/claude/claude_accounts.rs`、`app/src-tauri/src/vendors/grok/grok_accounts.rs` | 讀程式確認 |
| 夥伴目錄 | `partner-directory.json` | 不會 | `app/src-tauri/src/partner/store.rs` | 讀程式確認 |
| 還沒寄成功的回信 | `reply-outbox.json` | 不會 | `app/src-tauri/src/bridge/core/outbox.rs` | 讀程式確認 |
| 還沒交給新夥伴的第一句話 | `first-lines.json`，最多留一天 | 不會 | `app/src-tauri/src/bridge/core/first_line.rs` | 讀程式確認 |
| 畫面沒開時先收著的信 | `window-spool.json` | 不會 | `app/src-tauri/src/relay.rs` | 讀程式確認 |
| 收件匣模式收到的信 | `inbox.jsonl`、`done.jsonl` | 不適用，這種電腦沒有畫面登出 | `app/src-tauri/src/inbox_mode.rs` | 讀程式確認 |
| 記錄檔 | `ui.log`、`bridge.log` 等 | 不會 | `app/src-tauri/src/logging/ui_log.rs`、`app/src-tauri/src/bridge/mod.rs` | 讀程式確認 |
| 另存下來的照片與檔案 | 下載資料夾裡的 ASN 資料夾 | 不會 | `app/src-tauri/src/lib/relay_ui_cmds.rs`、[ATTACHMENTS.md](../ATTACHMENTS.md) | 讀程式確認 |
| 網頁版的登入憑證 | 瀏覽器的 `asnBrowserCredential` | 會 | `app/ui/lib/account/browser-credential.mjs` | 讀程式確認 |
| 帳號列表快取 | 本機的 `asnRosterCache`（電腦、手機） | 會 | `app/ui/lib/account/roster-cache.mjs`、`app/ui/lib/account/login-panel.mjs` | 讀程式確認 |
| 網頁版的設定與對話紀錄、瀏覽器代號 | 瀏覽器的 `asnWebStore`、`asnWebDevice` | 不會 | `app/ui/lib/web/web-host.mjs`、`app/ui/lib/web/web-session.mjs`、`app/ui/lib/web/web-login.mjs` | 讀程式確認 |
| 網頁版打到一半的字 | 瀏覽器分頁暫存的 `asnWebDrafts`，關掉分頁就沒了 | 會 | `app/ui/lib/web/web-drafts.mjs`、`app/ui/lib/web/web-boot.mjs` | 讀程式確認 |
| 雲端代理的節點金鑰 | 雲端代理那一邊的金鑰檔 | 不適用 | `plugins/cloud-agent/node/claim.mjs` | 讀程式確認 |
| 各家 AI 工具自己的對話紀錄 | 該工具自己的資料夾，不是 ASN 的檔 | 不會 | `app/src-tauri/src/launch/resume.rs` | 讀程式確認（ASN 會讀它來接回對話） |

## 七、第三方那一邊

| 對象 | 有什麼 | 怎麼查的 |
|---|---|---|
| Google、GitHub、LINE | 使用者授權 ASN 登入的紀錄；要由使用者到那一家的帳號設定移除 | 推測 |
| LINE 的官方帳號通知 | 群組有沒讀的新訊息時，後台把 LINE 使用者代號、固定文字「ASN 有新回覆」和群組連結送給 LINE；後台設了 `ASN_LINE_PUSH_TOKEN` 和 LINE 入口的網址才會送 | 讀程式確認（送出的內容在 `supabase/functions/_shared/line_push.ts`）；推測（對方保留多久） |
| Google 的推播服務 | 手機的推播權杖由它發出；通知內容只有固定文字，最多多一個電腦名稱 | 讀程式確認（送出的內容在 `supabase/functions/_shared/push_fcm.ts`）；推測（對方保留多久） |
| 微軟的語音合成 | 只有維護者開啟「念出訊息」時，訊息文字會經 Cloudflare 送過去 | 推測（隱私權政策第二節，對方保留多久沒有查） |
| 使用者自己接的 AI 服務 | 送給 AI 的訊息內容，照各家與使用者的設定 | 推測 |

## 八、四張決定單各自要看的資料

只整理事實，不代表建議。

| 決定單 | 相關的資料與現況 |
|---|---|
| #6471 多久生效 | `relay.tenants` 的 `status` 欄位允許 `active`、`suspended`、`deleting` 三種值，目前沒有任何程式寫入 `deleting`；設備驗證身分時，帳號不是 `active` 就不放行（`public.asn_relay_auth`）。短期資料照第三節自己到期，但帳號、設備、群組成員、開夥伴紀錄（`relay.launches`）、夥伴操作紀錄（`relay.partner_ops`）、帳號動作紀錄（`relay.account_events`）沒有到期 |
| #6474 訊息與發言 | 跨帳號的內容只有群組訊息，全部在第五節。自己帳號內的一對一訊息不影響別人。訊息 90 天、附件 30 天到期；確認請求與卡片請求的摘要 90 天後清掉，沒用過的邀請過期 90 天後清掉；成員列、置頂、用過的邀請、卡片使用紀錄沒有到期 |
| #6478 唯一管理員 | 現在每個群組只有一位主持人（`relay.rooms` 的 `created_by_user`；舊群組是帳號擁有者）。成員角色雖然允許 `admin`，沒有程式會設成它。主持人退出時，群組還有別的真人就擋下，要先轉讓，但目前沒有轉讓的動作；沒有別的真人就封存群組，不刪資料（`public.asn_relay_group_leave`）。主持人可以把別的真人移出群組（`public.asn_relay_group_member_remove`），也只記退出時間。群組對帳號有外鍵、會擋下，所以群組還掛在這個帳號底下時，帳號那一列刪不掉 |
| #6481 網頁入口 | 網頁版已有登入、登出單筆與登出全部。官網原本會用 ASN 帳號登入的設備核准頁已經拿掉（#4161），現在官網沒有要登入的頁。不管入口放哪，要清的後台資料都一樣，本機資料都清不到 |

## 九、清單怎麼保持正確

`app/test/logic/account-delete-inventory-6468.test.mjs` 會重讀全部 migration，跟第三節逐列比對：多一張表、少一張表、外鍵改了、多了存使用者代號的欄位，清單沒跟著改就會紅；文件裡寫的張數（第三節的總數、刪登入帳號時會自動處理的幾張）也從表格列數算出來比。「自己會不會到期」那一欄與第四到第八節的說明沒有自動比對，改到相關程式時要人工對。
