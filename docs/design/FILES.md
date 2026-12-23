# 檔案體系規劃（#3001）

這份文件給檔案體系的規劃用，一節一張單：第 1 節是現況（#6379），「管理」「查看與成品頁」「權限」三節分別由 #6380、#6382、#6384 寫。

## 1. 現況

依據：主線 `fe30d28b1`（2026-12-23）讀程式的結果，沒有連線上後台查證。資料庫函式照 `supabase/migrations/` 裡最新一次定義寫，不照第一支。

### 1.0 結論

- 檔案現在只有一種身分：掛在某一則訊息上的附件。照片只收 webp，一般檔案收 9 種；照片一張 5 MB、檔案一個 25 MB。
- 在 ASN 裡看得到內容的只有兩種：照片（webp）與 md。**pdf 現在不能在 ASN 裡看**，要另存之後用別的程式開；母單「md／pdf 之外的類型」那一句是以 pdf 已經能看為前提，和現況不同。
- 建立起 30 天到期，沒有延長、沒有長期保存。
- 換不換得到下載網址，看的是「設備」：一對一看信件的收寄設備與本人名下的設備，群組看現在的成員。一對一的信只能在同一個帳號裡寄，所以好友、客戶現在只能在群組裡拿到檔案。
- 檔案清單、檔案搜尋、版本、專案歸屬、收回、刪除、分享連結：逐項查過，都沒有。

### 1.1 怎麼讀這些表

- 「依據」欄：**讀程式確認**＝這一列的說法在「檔案與函式」欄列的程式裡讀得到；**推測**＝程式裡看不出來、照外部行為或缺席推論，格子裡會寫明推測的是哪一段。
- 「檔案與函式」欄的反引號只放從倉庫根目錄起算的路徑，或同一格檔案裡找得到的名字。
- 附件的資料庫函式最早以 `irori_relay_` 開頭，`supabase/migrations/20261023040000_asn_relay_rename.sql` 起改名成 `asn_relay_`，內容不變。改名之後沒有再改過的，這裡寫舊名，才找得到定義。
- 要用哪個出口，以 [唯一出口](../唯一出口.md) 為準，對照在 1.7；格式與流程細節以 [附件設計](../ATTACHMENTS.md) 為準，這裡不重抄。
- 守門測試：`app/test/logic/files-current-state-6379.test.mjs`。路徑或函式不在了、型別或上限改了、附件的資料庫函式有更新的定義、附件表多了欄位，這份沒跟著改就會紅。

### 1.2 傳送

| 能力 | 現在怎麼做 | 檔案與函式 | 限制 | 依據 |
|---|---|---|---|---|
| 收哪些照片 | 選圖、拍照、貼上、截圖標註都先用畫布重畫成 webp 再傳，拍攝資訊不會跟過去；後台確認上傳時再讀回整個檔檢查一次 | `app/ui/lib/photo/photo-canvas.mjs` 的 `imageFromBlob`；`supabase/functions/_shared/attachments.ts` 的 `ATTACH_KINDS`、`handleAttachAction`、`webpMetaChunks` | 只收 webp，壓縮後 5 MB 內；選進來的原圖 30 MB 內；動畫圖重畫後只剩一格（這一點是推測，沒有實測） | 讀程式確認（動畫那一點是推測） |
| 收哪些一般檔案 | 副檔名白名單，原樣上傳，不壓縮、不轉檔；電腦與手機在 Rust、網頁在瀏覽器先擋一次，後台要上傳網址時再擋一次 | `app/ui/lib/photo/photo.mjs` 的 `FILE_TYPES`、`FILE_MAX_BYTES`；`app/src-tauri/src/media/attach.rs` 的 `FILE_TYPES`、`parse_photo`；`app/ui/lib/web/web-attach.mjs` 的 `parsePhoto`；`supabase/functions/_shared/attachments.ts` 的 `FILE_TYPES`、`checkAttachInit` | 只收 pdf、txt、md、json、csv、zip、docx、xlsx、pptx；單檔 25 MB 內。HTML、影片、音訊、程式檔都不收 | 讀程式確認 |
| 內容和副檔名對不對得上 | 傳出前與下載後各比對一次檔頭：webp、pdf、zip 系各看自己的檔頭，文字類看前 8 KB 沒有空字元 | `app/src-tauri/src/media/attach.rs` 的 `content_ok`；`app/ui/lib/web/web-attach.mjs` 的 `contentOk` | 檔頭由傳出端與下載端比對；後台確認的是大小與型別，照片另外讀整個檔（見上面「收哪些照片」） | 讀程式確認 |
| 上傳的三步 | 要一次性上傳網址、直接把檔案傳到儲存空間、回來確認大小與型別，確認過才能掛到訊息上 | `supabase/functions/_shared/attachments.ts` 的 `handleAttachAction`；`supabase/migrations/20261119000000_attach_quota_per_sender.sql` 的 `asn_relay_attach_init`；`supabase/migrations/20261020000500_attachments.sql` 的 `irori_relay_attach_commit`；`supabase/migrations/20261222410000_attach_reject.sql` 的 `asn_relay_attach_reject` | 每台設備每分鐘最多要 30 次；要了網址、超過 1 小時還沒確認的，會被清理當成放棄 | 讀程式確認 |
| 網址發哪個主機 | 上傳與下載網址照請求從哪個入口進來換主機，路徑與查詢字串不動 | `supabase/functions/_shared/attachment_url.ts` 的 `signedUrlForEntry`；`supabase/functions/relay/index.ts` 的 `storageFor` | 只決定主機，不做身分或權限判斷 | 讀程式確認 |
| 一則訊息帶幾個 | 畫面上一次最多選 10 個，依序一個檔案寄一則；命令列一封最多帶 4 個 | `app/ui/lib/photo/photo.mjs` 的 `PICK_MULTI_MAX`、`sendInOrder`；`app/src-tauri/src/cli/upload.rs` 的 `MAX_FILES`；`supabase/functions/_shared/attachments.ts` 的 `MAX_PER_MESSAGE`、`parseAttachmentIds` | 後台一則最多 4 個；一個附件只能掛一次，不能再掛到第二則 | 讀程式確認 |
| 掛到一對一或群組 | 寄出前確認是自己傳的、已確認、沒掛過、沒過期；寄出後綁到那封信或那則群組訊息；一對一會回報哪幾個沒掛上 | `supabase/functions/_shared/attachments.ts` 的 `prepareAttachments`、`bindAttachments`、`reconcileAttachments`；`supabase/migrations/20261020000500_attachments.sql` 的 `irori_relay_attach_claim`、`irori_relay_attach_bind`；`supabase/migrations/20261112000000_attach_missing.sql` 的 `asn_relay_attach_missing` | 群組發言沒有「缺了哪幾個」的回報；寄出後不能再補附件 | 讀程式確認 |
| AI 夥伴怎麼寄檔案 | 夥伴視窗用命令列寄，一對一與群組都能帶檔；Muse 用自己的程式寄 | `app/src-tauri/src/cli/send.rs` 的 `prepare_files`；`app/src-tauri/src/cli/upload.rs` 的 `prepare_file`、`upload_items`；`plugins/muse/asn.py` 的 `upload_attachments` | 命令列不轉檔，照片要自己先轉成 webp，寄出去的照片沒有縮圖與尺寸；Muse 只能寄 webp；雲端代理的寄信範本 `plugins/cloud-agent/node/send.mjs` 不能帶檔 | 讀程式確認 |

### 1.3 查看

| 能力 | 現在怎麼做 | 檔案與函式 | 限制 | 依據 |
|---|---|---|---|---|
| 哪些型別能在 ASN 裡看 | 只放行照片（webp）與 md 兩種，其他請使用者另存 | `app/src-tauri/src/media/attach.rs` 的 `view_data_url`；`app/ui/lib/web/web-attach.mjs` 的 `VIEWABLE_TYPES`、`fetchAttachment`；`app/ui/lib/photo/doc-preview.mjs` 的 `previewKind` | pdf、txt、json、csv、zip、docx、xlsx、pptx 都不能在 ASN 裡看 | 讀程式確認 |
| 看照片 | 對話裡直接顯示，捲到才下載；點開放大、縮放、在同一個對話裡切上一張下一張 | `app/ui/lib/photo/photo-inline.mjs` 的 `inlineState`、`autoFetchOk`；`app/ui/lib/photo/photo-nav.mjs` 的 `photoSeq` | 超過 3 MB（手機 1.5 MB）不自動下載，要自己按；切換只在這個畫面已載入的訊息裡走，跳過已過期的，一般檔案不在裡面 | 讀程式確認 |
| 看 md | 和看大圖同一層，內容用訊息那套排版與淨化，不執行程式、不載外部圖片 | `app/ui/lib/photo/doc-preview.mjs` 的 `DOC_MAX_BYTES`、`docText`；`app/ui/lib/chat/markdown.mjs` 的 `renderDocument`；`app/ui/lib/chat/chatpane/pane-photo.mjs` 的 `openDoc` | 512 KB 內、只認 UTF-8；只能看，不能在上面留言或修改 | 讀程式確認 |
| 另存與開啟（電腦） | 跳出另存對話框；存過的附件記住位置，檔案還在就能開資料夾，部分型別能直接開檔案 | `app/src-tauri/src/media/attach.rs` 的 `save_as`；`app/src-tauri/src/media/saved_loc.rs` 的 `OPENABLE_EXTS`、`MARKED_EXTS`、`open_target`、`reveal_dir`；`app/ui/lib/photo/saved-state.mjs` 的 `createSavedStates` | 直接開啟的放行清單只看存檔後的副檔名；docx、xlsx、pptx、csv、zip 要檔案帶網路下載標記才直接開，沒有標記只能開資料夾；存檔位置只記在這台，1000 筆、90 天 | 讀程式確認 |
| 儲存與分享（手機） | 存進系統的「下載/ASN」；照片與 md 可以交給系統的分享 | `app/src-tauri/src/android/android.rs` 的 `relay_attachment_save`；`app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/AsnBridge.kt` 的 `exportFile`；`app/ui/pages/list/phone-photo.mjs` 的 `createPhonePhotoApi`；`app/ui/lib/photo/photo-inline.mjs` 的 `sharePhoto`、`previewFileItems` | 要 Android 10 以上才能匯出；「開啟資料夾」開的是系統的下載清單，不是那個檔案；手機沒有「開啟檔案」 | 讀程式確認 |
| 另存（網頁） | 交給瀏覽器下載 | `app/ui/lib/web/web-attach.mjs` 的 `downloadAttachment`、`triggerDownload`；`app/ui/lib/web/web-host.mjs` 的 `downloadAttachment` | 不記存到哪，沒有「開啟資料夾」「開啟檔案」 | 讀程式確認 |
| AI 夥伴怎麼看檔案 | 收到訊息時多一行檔名、大小與下載指令，自己執行才下載到本機 | `app/src-tauri/src/bridge/attach.rs` 的 `note_line`、`notes_for`；`app/src-tauri/src/cli/attach_cmd.rs` 的 `download`、`local_name`；`plugins/cloud-agent/node/attach.mjs` 的 `main` | 不自動下載；預設存在那台 ASN（或雲端代理）自己的附件資料夾，不蓋掉既有的檔 | 讀程式確認 |

### 1.4 保存與容量

| 能力 | 現在怎麼做 | 檔案與函式 | 限制 | 依據 |
|---|---|---|---|---|
| 存在哪 | 檔案放後台儲存空間裡一個私有的桶，路徑是「租戶／設備／附件編號」；資料放附件表 | `supabase/migrations/20261020000500_attachments.sql` 的 `attachments_no_client_access`、`storage_path`；`supabase/functions/relay/index.ts` 的 `ATTACH_BUCKET` | 桶的單檔上限 25 MB，型別白名單和 1.2 一樣；只有後台函式碰得到檔案，用戶端只能拿短效網址 | 讀程式確認 |
| 存多久 | 要上傳網址那一刻起算 30 天到期，到期就換不到網址，信上標成過期、縮圖拿掉；文字照訊息規則留 90 天 | `supabase/migrations/20261020000500_attachments.sql` 的 `expires_at`；`supabase/migrations/20261022020000_account_me.sql` 的 `irori_relay_attach_for`；`supabase/migrations/20261020000400_relay_purge_90d.sql` | 沒有延長、沒有「不要刪」，也沒有任何動作能改到期時間 | 讀程式確認 |
| 到期後什麼時候真的刪檔 | 每天 03:27（世界協調時間）的排程只標過期、清縮圖；檔案由清理動作刪，每次有人要上傳網址就順手清最多 20 個，管理身分的設備也能主動叫它清 | `supabase/migrations/20261020000500_attachments.sql` 的 `irori_relay_attach_sweep`、`irori_relay_attach_swept`；`supabase/functions/_shared/attachments.ts` 的 `sweepExpired` | 倉庫裡沒有定時叫清理動作的排程；線上有沒有另外排，這裡沒有查。刪檔後那筆資料在建立滿 90 天時移除 | 讀程式確認（線上排程沒有查） |
| 容量上限 | 以上傳的那台設備計算，未過期、未刪的照片與檔案加總；其中 AI 傳的另外有自己的上限，帶本人登入憑證傳的不算進 AI 那一份 | `supabase/functions/_shared/attachments.ts` 的 `QUOTA_BYTES`、`QUOTA_COUNT`、`AI_QUOTA_BYTES`、`AI_QUOTA_COUNT`；`supabase/migrations/20261119000000_attach_quota_per_sender.sql` 的 `asn_relay_attach_init`、`sender_kind` | 每台 500 MB、50000 個；AI 那一份 300 MB、50000 個。滿了只能等舊的到期，不能自己刪檔騰空間；沒有帳號層或群組層的總量，也沒有畫面顯示用了多少 | 讀程式確認 |
| 本機快取（電腦、手機） | 看過或另存過的附件在本機留一份，再看就不連線 | `app/src-tauri/src/media/attach_cache.rs` 的 `CAP_BYTES`、`KEEP`、`fetch`；`app/src-tauri/src/lib/relay_ui_cmds.rs` 的 `attach_cache_of`、`clear_attach_cache` | 200 MB，超過先刪最久沒看的；留到附件到期，最長 30 天；換帳號、登出、登入時整個清空。網頁只有畫面記憶體，沒有這份快取 | 讀程式確認 |

### 1.5 誰換得到下載網址

共同前提：附件要已確認、沒過期；網址 5 分鐘失效，每次下載重新換；換不到時一律回「找不到」，不分是不存在還是沒有權限；有權限但過期的，回「已過期」。一對一與群組的判斷都在同一支函式，最新定義是跨帳號群組附件那一支。

| 能力 | 現在怎麼做 | 檔案與函式 | 限制 | 依據 |
|---|---|---|---|---|
| 上傳的設備 | 換得到自己傳的，不管掛在一對一、群組或還沒掛 | `supabase/migrations/20261030010000_room_attach_external.sql` 的 `asn_relay_attach_access` | 認的是設備，不分那台上的哪個視窗 | 讀程式確認 |
| 一對一的收件方 | 收件設備換得到；寄給本人的信會送到本人的多台設備，那幾台都換得到；信上記著本人的，本人名下的設備都換得到，換一台看同一段往來也打得開 | `supabase/migrations/20261030010000_room_attach_external.sql` 的 `asn_relay_attach_access`、`fanout_id`、`person_user` | 只限和附件同一個帳號；兩個 AI 夥伴互寄的信沒有記本人，本人的其他設備換不到 | 讀程式確認 |
| 好友、客戶（一對一） | 不能寄。一對一的收件設備要和寄件設備同一個帳號 | `supabase/migrations/20261221910000_owner_mail_fallback_headless.sql` 的 `asn_relay_send_core`、`v_tenant` | 要給別的帳號檔案，現在只有群組這條路 | 讀程式確認 |
| 群組成員（真人） | 現任的真人成員，他帳號底下的每一台設備都換得到 | `supabase/migrations/20261030010000_room_attach_external.sql` 的 `asn_relay_attach_access`；`supabase/migrations/20261023170000_groups_p1a_schema.sql` 的 `member_tenant` | 附件和成員不必同一個帳號；沒有「只給某幾位」的設定 | 讀程式確認 |
| 群組成員（AI 夥伴） | 現任的夥伴成員所在的那台設備換得到 | `supabase/migrations/20261030010000_room_attach_external.sql` 的 `asn_relay_attach_access`、`room_members` | 認的是那台設備，不是那位夥伴 | 讀程式確認 |
| 外部成員 | 和同帳號的成員一樣：真人看帳號、夥伴看設備 | `supabase/migrations/20261030010000_room_attach_external.sql` 的 `asn_relay_attach_access`；`supabase/functions/relay/index.ts` 的 `bindAttachments` | 沒有「外部成員只能看、不能下載」的分別 | 讀程式確認 |
| 離開群組之後 | 自己退出或被主持人移出，本人與他帶進來的夥伴同時失去成員身分，換不到群組裡別人傳的檔案 | `supabase/migrations/20261023170200_groups_p1a_actions.sql` 的 `asn_relay_group_leave`；`supabase/migrations/20261223200000_group_member_remove.sql` 的 `asn_relay_group_member_remove`；`supabase/migrations/20261208210000_group_ai_remove_notice.sql` 的 `asn_relay_group_ai_remove`；`supabase/migrations/20261030010000_room_attach_external.sql` 的 `left_at` | 他傳進群組的檔案留著，其他成員照樣能下載到到期為止，他自己的上傳設備也還換得到；只移出夥伴、主人還在群組時，主人的設備仍換得到 | 讀程式確認 |
| 離開之前已經下載的 | 另存的檔案在他自己的電腦或手機上，不會動；本機快取沒有「離開群組就清」的程式，照 1.4 的規則到期 | `app/src-tauri/src/media/attach_cache.rs` 的 `clear_all`；`app/src-tauri/src/accounts/account.rs` 的 `clear_attach_cache` | 沒有收回已下載檔案的功能；離開之前剛換到的網址能用到 5 分鐘期滿，這一點是推測（簽名網址由儲存服務自己驗） | 讀程式確認（網址那一點是推測） |

### 1.6 管理：逐項確認有沒有

母單說「沒有檔案清單、搜尋、歸類、版本」。逐項查的結果如下，母單的說法成立。

| 能力 | 現在怎麼做 | 檔案與函式 | 限制 | 依據 |
|---|---|---|---|---|
| 檔案清單 | 沒有。後台的附件動作只有 `attach_init`、`attach_commit`、`attach_url`、`attach_sweep` 四個，沒有列出檔案的；附件資訊只跟著訊息一起回 | `supabase/functions/_shared/attachments.ts` 的 `ACTIONS`、`withAttachments`、`withRoomAttachments` | 要找以前的檔案，只能回到那個對話往上捲；最接近清單的是看大圖時切換同一個對話的照片（見 1.3） | 讀程式確認 |
| 搜尋檔名或內容 | 沒有。聯絡人與對話的搜尋只比對夥伴名字與群組名字 | `app/ui/lib/chat/search.mjs` 的 `friendMatchesQuery`；`app/ui/lib/roster/recent.mjs` 的 `filterChatRows` | 訊息文字也不能搜，所以搜不到帶檔名的那一行 | 讀程式確認 |
| 版本 | 沒有。每次上傳都是一個新的附件編號，同名的兩個檔案彼此沒有關聯 | `supabase/migrations/20261119000000_attach_quota_per_sender.sql` 的 `asn_relay_attach_init` | 附件表有 `sha256` 欄，但電腦、手機、網頁與命令列上傳時都不帶，現在不能拿來認同一個檔 | 讀程式確認 |
| 歸屬：誰做的 | 只記到設備，以及是本人還是 AI；哪一位夥伴要回頭看那則訊息的寄件人 | `supabase/migrations/20261020000500_attachments.sql` 的 `owner_node`；`supabase/migrations/20261119000000_attach_quota_per_sender.sql` 的 `sender_kind` | 附件表沒有夥伴欄；訊息滿 90 天刪掉後，一對一附件和訊息的關聯也跟著清空 | 讀程式確認 |
| 歸屬：哪個對話、哪個專案 | 對話有：一對一記信件編號，群組記群組與序號。專案沒有 | `supabase/migrations/20261020000500_attachments.sql` 的 `message_id`、`room_id`、`room_seq` | 一個附件只屬於一則訊息，沒有資料夾、標籤或專案欄 | 讀程式確認 |
| 收回、刪除 | 沒有。傳出去之後沒有任何動作能提早刪檔、收回訊息或改名 | `supabase/functions/_shared/attachments.ts` 的 `ACTIONS`；`app/ui/lib/chat/msg-menu.mjs` 的 `msgMenuItems` | 訊息選單只有回覆、標記別人、複製、選取文字、分享；傳錯只能等 30 天到期 | 讀程式確認 |
| 分享連結、轉給別人 | 沒有連結。要給另一個人，得下載後重新傳一次 | `supabase/functions/_shared/attachments.ts` 的 `prepareAttachments`；`supabase/migrations/20261020000500_attachments.sql` 的 `irori_relay_attach_claim` | 重新傳會再佔一份容量，是一個新的附件 | 讀程式確認 |

附件表目前的欄位：`id`、`tenant_id`、`owner_node`、`kind`、`mime`、`name`、`bytes`、`width`、`height`、`thumb`、`sha256`、`storage_path`、`status`、`message_id`、`room_id`、`room_seq`、`created_at`、`committed_at`、`expires_at`、`removed_at`、`sender_kind`。

### 1.7 對照唯一出口

要動下面的事，走 [唯一出口](../唯一出口.md) 那一列，這裡只標它對到上面哪幾列，不另列出口。

| 唯一出口的列 | 對到這裡 |
|---|---|
| 照片與檔案的規格 | 1.2 收哪些照片、收哪些一般檔案 |
| 傳圖片或檔案時，對話裡先放一則暫存的「我」 | 1.2 一則訊息帶幾個 |
| 附件簽名網址照入口換主機 | 1.2 網址發哪個主機 |
| 在 ASN 裡看附件 | 1.3 哪些型別能在 ASN 裡看、看照片、看 md |
| 附件存檔位置 | 1.3 另存與開啟（電腦）、儲存與分享（手機） |
| 網頁版附件另存成瀏覽器下載 | 1.3 另存（網頁） |

### 1.8 和附件設計文件對照

**一致**：型別白名單（照片 webp；檔案 pdf、txt、md、json、csv、zip、docx、xlsx、pptx）與大小上限（照片 5 MB、檔案 25 MB）、每台 500 MB 與 50000 個、AI 那一份 300 MB 與 50000 個、30 天保存、網址 5 分鐘、md 預覽 512 KB。畫面、Rust、網頁、後台函式、資料庫的桶與附件表都是同一組。

**不一致**：[附件設計](../ATTACHMENTS.md) 有下列幾處和程式不同，以程式為準：

1. 「授權」一節只寫上傳者、收件設備、群組成員三種。程式另外放行同一封寄給本人的信的其他收件設備、本人名下的設備，以及群組真人成員（含別的帳號）的每一台設備（見 1.5）。
2. 「附件快取」一節寫畫面記憶體記住最近看過的 5 張。程式現在是最多 80 張，另外有總量上限（`app/ui/lib/photo/photo.mjs` 的 `shownPhotos`）。
3. 「保存與清理」一節寫刪檔時間超過 90 天的列刪除。排程比的是建立時間滿 90 天，而且檔案已經刪掉。
4. 「一般檔案」一節寫 Claude 視窗收到的下載指令是 node 程式。Claude 視窗現在收到的是 ASN 自己的命令列，node 程式只剩雲端代理在用；同一份文件後面的「用戶端」一節是對的。
5. 開頭寫「已實作，尚未部署」，同一份的額度那一段又寫 2026-11-19 起啟用，兩句互相矛盾。線上實際狀態這裡沒有查。
