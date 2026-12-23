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

## 2. 管理（文件庫）

這一節是規劃，還沒有程式。底子是第 1 節的現況表；反引號只放現在程式裡找得到的名字，**還沒有的欄位一律用中文說明、不先取名**。守門測試：`app/test/logic/files-plan-3001.test.mjs`。

### 2.0 文件庫是什麼

- 文件庫是把已經寄出去的附件列成清單。檔案還是同一份、放在同一個桶、走同一套上傳、授權與清理（[附件設計](../ATTACHMENTS.md)），不另起一套儲存。
- 清單只列「換得到下載網址」的檔案，判斷用第 4 節講的同一支授權函式。看不到那則訊息的人，清單裡也沒有那個檔案，連檔名都不出現。
- 不進文件庫的：還沒確認完成的上傳、沒有寄出去的檔案，以及同一台電腦改送路徑的檔案（#6150，檔案不經過後台，後台不知道有它）。送路徑做好之後，對話裡看得到、文件庫裡沒有，畫面要在那則訊息上說明。

### 2.1 六件事總表

| 要做到的事 | 要做到的樣子 | 資料要多記什麼 | 跟 30 天清理、每台容量上限怎麼並存 | 分期 |
|---|---|---|---|---|
| 誰做的 | 每個檔案寫得出是哪一位夥伴或本人寄的；夥伴改名、換班、封存之後還認得 | 現有 `owner_node`、`sender_kind` 只到設備與「本人或 AI」；多一欄做的夥伴編號、一欄上傳的帳號 | 不影響到期與容量 | 第 1 期 |
| 歸屬 | 清單能按對話、按專案篩，點一下跳回那則訊息 | 對話沿用 `message_id`、`room_id`、`room_seq`；一對一多記對話的兩端（見 2.3）。專案記不記、記在哪，**待擁有者決定**（2.10） | 訊息滿 90 天刪掉後，留著的檔案仍要寫得出原本屬於哪個對話 | 對話第 1 期；專案第 4 期 |
| 版本 | 同一份檔案的幾個版本收成一列，看得到第幾版、舊版還打得開 | 多兩欄：屬於哪一份、第幾版。怎麼認定是同一份，**待擁有者決定**（2.9） | 每一版各佔一份容量、各有自己的到期日；舊版先到期就只剩新版 | 第 3 期 |
| 搜尋 | 用檔名找，並能疊上誰做的、哪個對話、哪種型別、哪段日期 | 不用加欄位，現有 `name`、`mime`、`created_at` 加上面兩項就夠；要加索引 | 已到期的不出現在結果裡 | 第 1 期 |
| 留存 | 可以讓一個檔案不被 30 天清掉 | `expires_at` 已有；多記原本的到期日、誰留的、什麼時候留的。要不要付費，**待擁有者決定**（2.7） | 清理照舊只看 `expires_at`，留存就是把它往後改 | 第 2 期 |
| 容量 | 看得到用了多少、是哪些檔案佔的，滿了可以自己騰 | `bytes` 已有；算法跟著上限走。上限給多少，**待擁有者決定**（2.8） | 現在只算未到期、未刪的，留存的檔案會一直算在裡面 | 顯示用量第 1 期；調整上限第 2 期 |

### 2.2 誰做的

- **夥伴編號在寄出、掛到訊息上的那一刻由後台填**（現有 `bindAttachments` 那一步），從那則訊息的寄件人抄過來，不讓上傳的一方自己報。一對一的信已有 `from_partner_id`；群組成員鍵換夥伴編號走現成的 `room_member_partner`。
- 本人寄的記帳號，夥伴寄的記夥伴編號，兩者同時記上傳的帳號。設備移除之後，檔案還找得到主人。
- 畫面顯示名字時照現在的規則問夥伴目錄，編號不出現在畫面上。換班接手時，附件上的編號要跟信件上的 `from_partner_id` 一起換，在同一個動作裡做。
- 分享給別的帳號看時，只給顯示名與「某某的 AI」，不給設備代號，沿用[真人好友與群組](HUMANS-AND-GROUPS.md) 2.8 的隱私規則。
- 舊檔案：掛著的信還在的，補一次；信已經刪掉的留空，畫面寫「不知道是哪一位夥伴寄的」。

### 2.3 歸屬：哪個對話

- 群組檔案靠 `room_id` 與 `room_seq`，訊息刪掉之後群組還在，歸屬不會丟。
- **一對一檔案要另外記對話的兩端**：現在只有 `message_id`，信滿 90 天刪掉時這一欄會清空，歸屬和「收件方能不能下載」都跟著不見（授權函式要看那封信）。所以掛上去的那一刻，把收件設備、本人、兩端的夥伴編號抄一份到附件上，信不在了就看附件自己記的。這一項是留存超過 90 天的前提，排在第 2 期之前。
- 一個檔案出現在好幾個對話時（第 4 節的分享），歸屬寫「最早出現的那個對話」，其他的列在檔案明細裡。

### 2.4 搜尋

- 第 1 期只比對檔名與上面那幾個條件，由後台查、分頁回傳；不在用戶端把整份清單抓回來再濾。
- 預設新的在前。沒有輸入字時就是清單本身。
- **檔案內容的全文搜尋不在這份規劃裡**：要讓後台打開每個檔案、把文字另外存一份，等於多一處放內容的地方，刪除與撤回都要多顧一份。要做得另外決定。

### 2.5 留存與容量怎麼跟現有的規則並存

1. **到期只看一個欄位**。清理、換網址、縮圖要不要給，現在都看 `expires_at`；留存就是把這個欄位往後改，不加第二個「不要刪」的旗標讓每一處各自判斷。`relay-purge-attachments` 與 `attach_sweep` 不用改。
2. 往後改的日期一律是一個真的日期，不用「永遠」之類的特殊值：畫面與本機快取都拿 `expires_at` 當日期算（`expiryMs`），舊版用戶端也一樣。
3. 留存只能在到期之前按；已經到期的檔案換不回來，畫面照現在標成過期。取消留存時，回到原本的到期日；原本的到期日已經過了的，先給一段緩衝再清，畫面寫出哪一天會刪。緩衝幾天跟方案降級（#6717）用同一個數字。
4. 容量算在**誰頭上**：沒留存的照現在算在上傳的設備；留存的算在按下留存的那個帳號。兩個人都留同一個檔案，各算一次，後台仍只存一份。
5. 上限與天數從設定讀，沿用設備上限那兩張表 `relay.site_limits`、`relay.account_limits`（容量 #6718、天數 #6719），這裡不另做一套；那兩張單都是「先看帳號、再看全站」，預設值不變。
6. 滿了的時候：上傳照現在擋下，說明改成「空間滿了」並帶一顆到文件庫的鈕，文件庫打開時依大小由大到小排，讓人直接挑要刪的。刪除見 4.5。
7. 舊版用戶端：看不懂新欄位就忽略，看到的到期日是改過的那一個，行為正確，只是沒有留存的按鈕。

### 2.6 分期

| 期 | 內容 | 要先有的 |
|---|---|---|
| 第 1 期 | 多記夥伴編號、帳號、一對一的兩端；後台列清單與搜尋檔名；文件庫畫面；顯示用了多少容量 | #6386 設計稿 |
| 第 2 期 | 留存、取消留存、到期前提醒；上限與天數可調；刪除自己的檔案（4.5） | 2.7、2.8 決定；#6718、#6719 |
| 第 3 期 | 版本收成一列、看舊版 | 2.9 決定 |
| 第 4 期 | 依專案篩選與歸類 | 2.10 決定；名單的專案（#5966） |

畫面位置照[畫面規範](../畫面規範.md)：清單一個檔案一列用「清單列」（左邊檔名與來源、右邊動作），刪除與取消留存用原位確認，空清單與讀不到各用第四章的狀態行，到期前提醒進通知分頁並先登記[通知種類](../通知種類.md)。入口放哪、長什麼樣由設計稿 #6386 出。

### 2.7 待擁有者決定：長期留存算不算付費內容

背景：收費的母單是 #2995。擁有者 2026-12-23 在 #6445 定了方向：付費方案用可調的上限來分（設備、上傳檔案、保存時間），各級的數字還沒定。付費的人降級之後怎麼辦由 #6717 決定，這裡不重複。

| 方案 | 做法 | 成本與代價 | 影響哪些後續工作 |
|---|---|---|---|
| 甲：不分免費付費，人人可留 | 每個檔案都有「長期保存」，留多少只受容量上限管 | 免費的人也會長期佔空間，後台成本跟著使用者數一直長；規則最好懂 | 容量上限（2.8）變成唯一的閘，數字要先有 #6427 的成本估算；付費頁不用提檔案保存 |
| 乙：付費才能長期保存 | 免費照現在 30 天到期；付費才看得到可以按的「長期保存」，免費的人看到不能按的鈕與原因 | 成本最好控制；免費的人想留只能自己另存，文件庫對他們像是會自己清空 | 要先有方案狀態（#6716）；降級後留存的檔案怎麼處理要照 #6717 做 |
| 丙：免費給一小份，付費給大份 | 人人可留，留存的檔案另有一個合計上限，免費小、付費大 | 免費的人也能體會用處；多一個上限要顯示、要說明，跟上傳的上限容易搞混 | 設定表多一個鍵；畫面要同時顯示兩種用量；#6722 的方案對應多一欄 |
| 丁：沒有「長期保存」這個動作，只分天數 | 所有檔案一律照方案的天數保存，付費的天數長（#6445 留言裡估的是一年），到期照樣刪 | 最省畫面與資料；真正想一直留的檔案還是留不住，母單要的「不被 30 天清掉」只做到延後 | 只做 #6719；2.5 的第 3、4 點不用做；第 2 期縮成到期前提醒與刪除 |

### 2.8 待擁有者決定：容量上限給多少

背景：現在是每台設備一個上限，其中 AI 寄的另有一份較小的上限（數字見 1.4）。設備越多，加起來的空間越多。#6445 留言裡有一組估的數字（免費 2 GB、付費 20 GB，整個帳號合計），擁有者還沒同意。

| 方案 | 做法 | 成本與代價 | 影響哪些後續工作 |
|---|---|---|---|
| 甲：維持每台設備的上限，留存的也算在裡面 | 數字不動，留存的檔案會一直佔著那台的空間 | 不用改算法；留久了那台就傳不了新檔案，要自己去刪；換一台設備又是一份新的空間 | #6718 只搬設定、不改算法；容量畫面要一台一台列 |
| 乙：每台的上限不動，留存另給一份帳號合計 | 上傳照現在算；按下留存就從那台移到帳號的留存空間 | 留存不會擠掉平常傳檔；兩種上限要各自說明 | 後台多算一種合計；設定表多一個鍵；2.5 第 4 點照做 |
| 丙：改成整個帳號合計一個數字 | 不分設備，帳號底下的檔案全部加總；數字依方案不同 | 最好懂，也跟 #6445 的方向一致；設備多的人空間會比現在少，要先查現有帳號會不會超過；一台上傳很多會影響其他台 | 上傳檢查改成鎖帳號來算；AI 那一份要改成帳號合計，或拿掉；#6718 要多做合計 |
| 丁：帳號合計，再分給每個群組或專案一份 | 帳號一個總數，另外能給某個群組或專案設最多用多少 | 可以避免一個群組吃光；設定最多、說明最長 | 除了丙的工作，還要先有專案（2.10）與每個群組的用量顯示 |

### 2.9 待擁有者決定：版本怎麼認定

背景：現在每次寄出都是新的附件，同名的兩個檔案沒有關聯。`sha256` 欄位現在沒有人填，不能拿來認同一個檔案。

| 方案 | 做法 | 成本與代價 | 影響哪些後續工作 |
|---|---|---|---|
| 甲：同名就算新版 | 同一個對話、同一位寄的人、檔名完全一樣，再寄一次自動變成下一版 | 不用多按；檔名常見的（例如 report.md）會把不相干的檔案疊成一份，要能拆開；改了檔名就接不上 | 後台在掛到訊息時比對；要做「拆開」；給夥伴的說明要寫清楚檔名怎麼用 |
| 乙：寄的人明講才算 | 夥伴寄檔時指定「這是哪一份的新版」，人在畫面上選「更新這個檔案」 | 最準；夥伴忘了講就變成兩份，靠提示維持 | 命令列、Muse、雲端代理的寄檔指令都要多一個參數（跟 #6357、#6359 一起對）；群組與一對一都要改寄出的格式 |
| 丙：系統提議，人按一下才合 | 同名時文件庫提示「看起來是同一份」，本人按了才收成一列；也可以手動把兩份合起來 | 不會合錯；沒有人按就一直是兩份，清單會長 | 要有「合起來」「拆開」兩個動作與提示的畫面；第 3 期多一張畫面的單 |
| 丁：不做版本，只把同名的排在一起 | 清單依檔名分組，各自獨立，不編號 | 幾乎不用改資料；說不出「第幾版」，在成品上留言時也指不出是哪一版 | 第 3 期取消；3.4 的留言只能寫寄出的時間 |

### 2.10 待擁有者決定：「專案」是不是新的概念

背景：擁有者 2026-12-22 已經在 #5966 定了名單上的「專案」：自己把對話收在一起，跟著帳號同步，只有自己看得到，一則對話只屬於一個專案。那是整理名單用的，寫這一節時主線還沒有。檔案體系要不要用同一個「專案」，還沒說過。

| 方案 | 做法 | 成本與代價 | 影響哪些後續工作 |
|---|---|---|---|
| 甲：不是新概念，檔案跟著對話走 | 檔案屬於哪個專案，就看它所在的對話放在名單的哪個專案；檔案自己不記 | 不用加資料；同一個對話裡談兩件事就分不開；對話移到別的專案，檔案跟著移 | 等 #5966 的專案做好；第 4 期只加一個篩選條件 |
| 乙：同一份專案清單，檔案可以自己指定 | 預設跟著對話，也可以把單一檔案移到別的專案 | 分得比較細；多一份「檔案對專案」的資料要同步，還要有上限 | #5966 的同步資料要多一塊或另開一份；檔案明細多一個「移到專案」 |
| 丙：另做大家共用的專案空間 | 專案有自己的成員與檔案，不靠對話；放進去的檔案，成員都看得到 | 最接近一般人講的「專案資料夾」；跟名單的「專案」同名不同義，得改其中一個的名字；權限要多一種對象 | 第 4 節的權限表多一種身分；要新的成員管理；工作量比前兩個大很多 |
| 丁：文件庫不分專案 | 只能依對話、夥伴、型別篩 | 最省；母單寫的「屬於哪個專案」不做 | 第 4 期取消；總表「歸屬」那一列只剩對話 |
