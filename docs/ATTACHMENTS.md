# 附件（傳照片、傳檔案）設計

狀態：已上線（最後一節是當初的部署步驟，重建後台時參考）。對應 [ROADMAP.md](ROADMAP.md) 第 5 項。

## 原則

- 照片**不進信件內文**：檔案放後台 Supabase Storage 的私有 bucket，信裡只帶「附件編號＋縮圖資訊」。
- 寄件端在本機壓縮（長邊 2048，但短邊不足 1280 的長圖以短邊保底不縮，總像素 ≤ 8 MP、長邊 ≤ 8192；webp、≤ 5 MB），向 `relay` 函式要一次性上傳網址，傳完確認，再寄信。
- 只有寄件的一方與收件的一方（群組信＝群組現任成員）能換到下載網址，算哪幾台設備見「授權」；短效（5 分鐘），拿到編號的別人打不開。
- 預設保存 30 天，之後檔案與縮圖都刪；信的文字仍依訊息規則保存 90 天。每台設備有總量上限。
- 金鑰只在各端的程式裡（ASN 的 Rust、`send/recv` 腳本）；網頁介面與模型拿不到。
- 照片不帶拍攝資訊（#4399、#5998）：ASN 電腦版、手機與網頁選圖後用畫布重畫成 webp，原圖的 EXIF（含拍攝位置）不會跟過去；後台在 `attach_commit` 再讀回整個檔，先確認檔頭真的是 webp（不是就刪檔、回 `unsupported_type`），再把 `EXIF`／`XMP ` 區塊拿掉（同時改 RIFF 長度、清掉 VP8X 的 EXIF／XMP 旗標，影像區塊不動）寫回原路徑，照片照收、不退回；`attach_init` 的縮圖也一樣清掉再存。自己上傳 webp 的命令列與外掛（`asn-cli`、Muse）不用先去掉。清掉之後存下的檔變小，資料庫記的大小改成存檔大小、申報的 sha256 作廢（設成空值），下載端照常用記下的大小比對。「傳圖時保留位置」（安全性頁，全帳號一個開關，預設關，#5998）打開時：選圖重畫成 webp 後把原圖的拍攝地點（只有拍攝地點，相機型號等不帶）放回去（`app/ui/lib/photo/photo-location.mjs`，原圖是 JPEG、webp、PNG 才取得出來；安卓用系統選照片時系統會先拿掉位置，所以開關打開時手機外殼改用文件選擇器、對選到的照片要原檔〔`MediaStore.setRequireOriginal`，要「讀照片拍攝地點」權限，只在這台打開開關或傳照片時才問；沒給權限、或原檔讀不到，就照原本選到的檔送、不帶位置〕，開關關著時選照片的路完全不變，`PhotoPick.kt`，#7020），後台 `attach_commit` 問上傳那台的帳號設定（`asn_relay_account_flags` 的 security），明確開著就照收、不清；關著、讀不到、出錯一律照上面清掉。縮圖一律清掉。
- 型別用白名單：照片只收 webp（5 MB；夥伴用 `asn-cli send --file` 給的 png、jpg 先在本機轉成 webp，見「用戶端」）；一般檔案收 pdf、txt、md、json、csv、zip、docx、xlsx、pptx（25 MB，不壓縮、不轉檔），可執行檔一律擋。新增型別只要加白名單一列，不改流程。
- HEIC 照片（#8556）：取拍攝地點也認得 HEIC 檔裡的 Exif（`app/ui/lib/photo/heif-exif.mjs`，讀 `meta` 裡的 `iinf`／`iloc`，只收單一片段的 Exif 項目），所以解得開 HEIC 的 Mac 電腦版與 Safari，打開「傳圖時保留位置」就帶位置；Windows、安卓與用 Chrome／Edge 開的網頁版還解不開 HEIC，選了會說讀不了這個圖片檔（#8556 第 2 點）。

## 一般檔案（kind=file）

- 白名單（副檔名＝型別）：pdf、txt、md、json、csv、zip、docx、xlsx、pptx。單檔 ≤ 25 MB；每台設備未過期附件合計 ≤ 500 MB 且 ≤ 50000 個（照片與檔案共用；靠容量上限管，個數只當保險）。
- 額度依寄件人分開算（#1723）：每筆附件記「本人」或「AI」（`relay.attachments.sender_kind`；空值＝舊資料，只算設備總量）。本人以登入憑證判定，跟信件 owner_signed 是同一套規則：`attach_init` 帶標頭 `x-asn-user`，資料庫核對該使用者擁有這台設備才記本人，其餘（沒帶、擁有關係不符）記 AI。設備總量不變；另有「AI 上限」（300 MB／50000 個），讓 AI 視窗互寄的截圖擠不掉本人的空間。AI 上限由 Edge 常數 `AI_QUOTA_BYTES`／`AI_QUOTA_COUNT` 決定，2026-11-19 起啟用（本人各設備已換到 ≥0.2.32 帶憑證的版本）；帶本人憑證的上傳不計入 AI 桶。超額回 413 `quota_exceeded`，多帶 `scope`（`device`＝設備總量滿、`agent`＝AI 桶滿）。
- 不壓縮、不轉檔，位元組原樣上傳。三道檢查：ASN 的 Rust 端（副檔名、內容檔頭、大小）→ 後端 `attach_init`（副檔名與型別一致、大小）→ 後端 `attach_commit`（Storage 實際大小與型別）；下載端（ASN、`attach.mjs`）存檔前再比對一次內容檔頭（pdf＝`%PDF-`、zip／Office＝`PK`、文字檔不得含 NUL；開頭有 UTF-16 記號的，看有沒有兩個都是 0 的字）。
- 顯示：ASN 對話裡是檔案卡（檔名、大小、點一下下載並另存到 `下載\ASN`；md 檔點一下是在 ASN 裡預覽，見下面「文件預覽」）；Claude 視窗收到 `〔檔案〕檔名（2.5 MB）下載：<asn-cli 完整路徑> attach --id <編號>`，雲端代理收到的下載指令是 `node …/attach.mjs --id <編號>`。
- 授權、30 天保存、清理與照片完全相同。

## 可重用的送出介面（給之後的截圖標註功能）

- 前端：`photo-canvas.mjs` 的 `imageFromBlob(blob, name)`（任何圖片 Blob → 縮圖、轉 webp、附縮圖）、`fileFromBlob(blob, name)`、`attachmentFromFile(file)`；再交給 `core.sendAttachment(id, item, caption)`。截圖功能只要把標註後的 canvas 轉成 Blob 呼叫這兩步（已實作：`annotator.mjs` 輸出 PNG Blob → `imageFromBlob`，見 `app/README.md` 的「截圖與標註」）。
- 瀏覽器自己不會輸出 webp 時（Safari、iPhone 上的所有瀏覽器與 LINE，#7128）：`webp-canvas.mjs` 改用自帶的編碼器（`ui/vendor/webp-encoder.mjs`，用到才下載），送出的格式不變。網頁版與 LINE 入口的安全政策因此多一個 `'wasm-unsafe-eval'`，只准跑 WebAssembly，不准 `eval`。
- Rust：`relay_send_attachment`（payload 見 `attach.rs` 的 `parse_photo`）。
- 貼上（#7200、#8486）：剪貼簿裡只有一張圖就開標註；一次複製好幾個檔案、裡面有圖，就跟拖放、選檔走同一條（`sendFiles`），一次最多 10 個，照順序傳，打字框裡的字當第一個的說明，一起複製的文件也收。剪貼簿另外帶著文字、而且不只是檔名或網址（例如試算表的格子），照舊貼文字。前一批還在傳、或打字框正連著終端時，不送並說原因。

## 傳檔等多久（#8486）

- 上傳和下載都是 120 秒加上「檔案大小 ÷ 每秒 50 KB」，25 MB 最多約 10 分半；大小不明就是 120 秒。小檔案卡住時照舊兩分鐘左右就說失敗。畫面（網頁、LINE）在 `ui/lib/photo/attach-time.mjs` 的 `transferMs`，Rust（電腦、手機、`asn send --file`）在 `media/attach/transfer_time.rs` 的 `transfer_time`，兩邊讀同一份 `shared/test-vectors/attach-time.json` 對答案。
- 斷線後的重試也算在同一個時限裡，不會一次一次重新計時。
- 對話區與獨立對話視窗等結果的時間是 `attachWaitMs`：傳檔的時間再加 5 分鐘（要網址、確認、寄信各自的重試），所以一定是傳檔那一步先說原因，不會外面先說「等太久」。
- `asn-cli attach` 下載是 60 秒加同一段大小的時間。橋先替夥伴下載附件仍然最多等 45 秒，來不及就給下載指令。
- 後台的期限都比這長：上傳網址兩小時；還沒確認的上傳滿一小時才當成放棄。下載網址 5 分鐘內要開始下載，畫面拿到網址就馬上開始。要把每秒 50 KB 調低，先算 25 MB 的總時間仍在一小時內。

## 資料表與 bucket（migration `20261020000500_attachments.sql`）

bucket `attachments`：**私有**、單檔上限 25 MB、`allowed_mime_types` 為上述白名單（照片另外在表與函式限 5 MB）。`storage.objects` 加一條針對 `anon`、`authenticated` 的限制性政策，這個 bucket 的物件任何情況都不開給前端角色；只有函式用 service role 簽網址。

表 `relay.attachments`（RLS 開、不建 policy、收回前端角色權限，與其他表一致）：

| 欄位 | 說明 |
|---|---|
| `id` | 附件編號（uuid，函式產生） |
| `tenant_id`、`owner_node` | 租戶、上傳的節點（＝寄件人） |
| `kind` | `image`（照片）或 `file`（一般檔案；檔案沒有縮圖與尺寸） |

| `mime`、`bytes`、`name` | 內容型別、位元組數、檔名（去除控制字元與括號，≤ 80 字） |
| `width`、`height` | 圖片尺寸（可空） |
| `thumb` | 縮圖：`data:image/webp;base64,…`，≤ 12000 字（約 9 KB），可空 |
| `sha256` | 內容雜湊（可空，預留去重） |
| `storage_path` | `<租戶>/<節點>/<附件編號>.webp`（照片）；其他檔案是 `.bin` |
| `status` | `pending`（已要網址、未確認）→ `ready`（已確認）→ `expired` |
| `message_id` | 還沒搬進兩人對話的舊信；`room_id`＋`room_seq` 綁定的兩人對話或群組訊息 |
| `created_at`、`committed_at`、`expires_at`、`removed_at` | `expires_at` 預設建立後 30 天；`removed_at` 是檔案真的從 Storage 刪掉的時間 |

不改既有的信件資料表與函式：附件關聯放在這張表，後端在回信件時**附帶**查出來。

## API 動作（Edge Function `relay`，金鑰同其他動作）

| 動作 | 說明 |
|---|---|
| `POST attach_init` | 要上傳網址。body：`kind`（image）、`mime`、`name`、`bytes`、`width`、`height`、`thumb`、`sha256`（可空）。檢查白名單、大小、縮圖格式、**每台設備總量**（未過期的附件合計 ≤ 500 MB 且 ≤ 50000 個）、每分鐘 30 次；另可帶標頭 `x-asn-user` 表示本人（見上，額度依寄件人分開算）。回 `{id, upload_url, expires_in, expires_at}`；`upload_url` 是 Storage 的一次性簽名網址，用 `PUT` 傳檔案位元組（`content-type: image/webp`）。 |
| `POST attach_commit` | body：`id`。後端向 Storage 查實際大小與型別，一致才把 `pending` 改 `ready`；不一致刪檔並回 400。照片（webp）另外讀回整個檔，檔頭不是 webp 就刪檔並回 400 `unsupported_type`；帶 `EXIF` 或 `XMP ` 區塊（拍攝資訊，可能含拍攝位置）就拿掉後寫回同一路徑，再以原檔大小比對申報、把清掉後的大小以 `p_stored_bytes` 交給 `asn_relay_attach_commit` 記下（同時把 sha256 設成空值），照常 `ready`；寫回失敗回 500 `storage_unavailable`、不放行，原檔還在，直接重試（#5998）。寫回之後才出錯的也直接重試：再讀到的檔沒有拍攝資訊、比申報的小、檔頭記的長度等於實際長度，就當成上一次清好的，照常 `ready`；檔頭長度對不上的（沒傳完）照舊刪檔退回。申報大小由 `asn_relay_attach_commit` 查狀態時一起回（migration `20261228684300_attach_peek_bytes.sql`，#8684；還沒套用時重試照舊回 `size_mismatch`）。上傳那台的帳號開著「傳圖時保留位置」（`asn_relay_account_flags` 回的 `security.keep_photo_location` 明確是 true）時不清、不寫回，照常 `ready`。資料庫還沒套用 `20261223620000_attach_commit_stored_bytes.sql`（不認得 `p_stored_bytes`）時記不下新大小，照舊刪檔並回 400 `has_metadata`。`unsupported_type` 與這種 `has_metadata` 刪檔後也把那一筆作廢成 `expired`（`asn_relay_attach_reject`），不再佔額度，之後由清理收掉；後台還沒套用 `20261222410000_attach_reject.sql` 時照舊留在 `pending`、只寫 log（#5957）；讀不到檔回 500 `storage_unavailable`、不放行（#4399）。 |
| `GET attach_url&id=<編號>` | 換下載網址。回 `{url, expires_in, name, mime, bytes}`；不是寄件人、收件人（群組＝成員）一律 404（不分「不存在」與「沒權限」），過期回 410。 |
| `POST attach_sweep` | 只有 `owner` 角色節點能呼叫：把過期與放棄的上傳真的從 Storage 刪除。`attach_init` 也會順手清最多 20 筆；電腦回報名單時每三小時順手清一輪，不用等有人傳檔案。 |
| `POST send`（既有） | 新增選填 `attachment_ids`（uuid 陣列，最多 4）。寄出前驗：每個都是自己上傳、`ready`、尚未綁定、未過期；寄出後綁定到這封信。 |
| `POST room_post`（既有） | 同樣選填 `attachment_ids`；綁定到該群組訊息。 |
| `GET inbox`、`room_read`（既有） | 每封信多一個 `attachments` 陣列（沒有附件就不帶這欄）。 |

## 信件的附件欄位（向下相容）

```json
{
  "id": "…", "body": "〔照片〕cat.webp\n看這隻",
  "attachments": [
    { "id": "<附件編號>", "kind": "image", "name": "cat.webp", "mime": "image/webp",
      "bytes": 183422, "width": 1536, "height": 2048,
      "thumb": "data:image/webp;base64,…", "expires_at": "2026-11-19T…Z", "expired": false }
  ]
}
```

- 內文 `body` 照舊必填。寄件端在內文最前面放一行**可讀的替代文字** `〔照片〕檔名`，所以沒升級的用戶端（舊版 ASN、舊橋、舊腳本）看到的是「有一張照片，檔名是…」，不會看到亂碼，也不會壞。
- 新用戶端讀 `attachments`；舊用戶端不認得這個欄位就忽略。
- 信件資料表不動，也就不需要改 `asn_relay_send`／`asn_relay_inbox`／`asn_relay_room_*` 這幾個大函式。
- 過期後 `expired: true`、`thumb` 為 null。
- 型別白名單在 `_shared/attachments.ts` 的 `ATTACH_KINDS`／`FILE_TYPES`，要同時更新 migration 的 bucket `allowed_mime_types` 與表的 mime check（有守門測試比對兩邊）。檔案的副檔名必須在白名單且與型別一致（例如 `.exe` 標成任何型別都被擋）。

## 授權

- 上傳：金鑰決定寄件節點（`owner_node` 一律是金鑰所屬節點，body 不能指定）。
- 綁定：只有上傳者能把自己的附件綁到信上，且一個附件只能綁一次。
- 下載：`attach_url` 只在下列任一成立時發網址（判斷只在 `asn_relay_attach_access` 一支）。網址 300 秒失效，每次下載重新要。
  - 呼叫的設備就是上傳的那一台。
  - 一對一（兩人對話），而且和附件同一個帳號：對話兩端有一端現在在這台設備上。本人看帳號，AI 夥伴看他現在所在的那一台。
  - 還沒搬進兩人對話的舊信，而且和附件同一個帳號：這台是那封信的收件設備；或那封信同時送到好幾台，這台是其中一台；或信上記著本人，這台在本人名下。
  - 群組（可以跨帳號）：群組現任成員裡，有一位夥伴在這台設備上，或有一位真人的帳號就是這台設備的帳號。離開群組就換不到別人傳的。
- 簽名網址由 service role 產生，bucket 對前端角色完全關閉，所以沒有其他途徑能讀檔。

## 保存與清理

- `relay-purge-attachments`（pg_cron，每天 03:27 UTC，仿 `relay-purge-90d`）：把到期或放棄超過 1 小時的上傳標成 `expired` 並清掉縮圖；`removed_at` 已有值、而且建立滿 90 天的列刪除。
- 實體檔案**只能經 Storage API 刪**（直接刪 `storage.objects` 資料列不會刪到底層檔案），所以由函式的 `attach_sweep`（與 `attach_init` 的順手清理）真的刪檔並寫 `removed_at`。電腦回報名單（`roster`）時也會順手清，同一個執行個體三小時一輪，每輪最多 500 個（`attachments_sweep_tick.ts`），所以沒有人再傳檔案時，過期的也會被刪掉。到期的附件不論檔案是否已刪，下載一律回 410。

## 用戶端

- **ASN 電腦版**：選圖（或貼上）→ 前端畫布縮到長邊 2048（長圖以短邊 1280 保底、總像素 ≤ 8 MP；`fitPhoto`）並轉 webp（逐步降品質到 ≤ 5 MB，再不行逐輪縮小，最後退回只看長邊的舊規則）、另做 256 長邊縮圖 → 交 Rust 指令 `relay_send_attachment`。Rust 檢查檔頭是 webp、大小 ≤ 5 MB、縮圖格式，才依序 `attach_init` → `PUT` → `attach_commit` → `send`（金鑰只在 Rust）。對話裡顯示縮圖，點了放大（Rust 指令 `relay_attachment_fetch` 取回整張，轉成 data URL 顯示），可「另存」（`relay_attachment_save`，存到 `下載\ASN\`）。
- **命令列 `asn-cli send --file`（夥伴寄照片，#7927）**：webp 原檔寄出；png、jpg（原檔至多 25 MB）在本機解開、照拍攝方向轉正、縮到跟電腦版同一套尺寸，編成無損 webp，超過 5 MB 就換下一級尺寸（`src-tauri/src/cli/photo.rs`）。拍攝資訊不會帶過去；帶長寬，不帶縮圖。其他圖片格式擋下。
- **附件快取（#1493，電腦與手機都有）**：放大看與另存都先讀本機副本（`src-tauri/src/media/attach_cache.rs`），沒有才換網址下載；同一張第二次打開不再連線。
  - 位置：系統的 App 快取資料夾底下的 `attach-cache/<節點>/`（電腦＝`%LOCALAPPDATA%\tw.yooliang.asn`，手機＝App 的 cache，不在下載資料夾）。檔名只用附件編號（uuid，小寫），寄件人給的檔名只寫在旁邊的說明檔。
  - 只存下載後通過大小、型別、檔頭檢查的檔；讀出來時再驗一次，不對就刪掉重抓。
  - 上限 200 MB，超過先刪最久沒看的。保留到附件本身的到期時間（畫面從信件的 `expires_at` 帶來），最多存進來起算 30 天。
  - 帳號隔離：`attach-cache/.owner` 記著帳號的雜湊（不留 email 原文）。每次用快取前先對，換人登入、登入過期被登出都會整個清空；下載途中帳號換了就不寫回。登出、登入指令也直接清空。
  - 同一個行程內讀寫排隊（一把鎖），暫存檔名帶隨機尾碼；先寫暫存檔再改名。連結、junction 一律不跟著走。Linux／macOS 資料夾 0700、檔案 0600。
  - 前端在記憶體記住最近看過的照片（`shownPhotos`，最多 80 張、合計約 24 MB，畫面上看得到的不丟），同一個畫面再點同一張不必再跨到 Rust。登入、登出、Rust 發 `attach-cache-cleared` 事件時清掉（電腦版每個視窗各自清）。
- **存檔位置表（#2746，電腦與手機都有）**：附件另存成功之後，本機記一筆「附件編號 → 存到哪」（`src-tauri/src/media/saved_loc.rs`，記錄、修剪、查檔案在不在、取要開的資料夾都只走它）。擁有者 12-06：「記錄下來之後那個位置如果沒東西就應該可以被下載，如果東西存在那就是變成可以開啟資料夾，這樣應該很單純」。
  - 位置與上限：`saved-locations.json`，電腦放機器資料夾、手機放 App 資料夾；上限 1000 筆、90 天（以存檔時間計），只在加入新筆時修剪。**檔案不見了絕不刪筆**（那是「已被移動」，使用者可能之後搬回來）；換帳號不清；讀不到或壞掉就當空表繼續，原文寫進記錄。
  - 電腦存完整路徑，只拿來查在不在、開上一層資料夾；手機存的是給人看的文字（例如「下載/ASN/檔名」）與外殼匯出時拿到的項目位址（`uri`，系統下載清單裡那個項目的位址，格式只收 `content://media/external/downloads/<數字>`，不合格的當作沒有位址、不讓存檔失敗），兩者都只記下來、絕不拿來開任何東西，Rust 也不自己拿位址去查。前端從不帶路徑：查詢 `relay_attachment_saved_state`（一批最多 50 個編號，每個回 `here`＝檔案還在原位、`moved`＝被搬走或刪掉、`unknown`＝查不準；從沒存過的不會出現）、開資料夾 `relay_attachment_reveal`（只收附件編號）。手機的查詢先回有記錄的 `here`，記錄裡有位址的每筆多帶一個選用的 `uri`（電腦版沒有這個欄位），再由手機入口請外殼查（見下一條）；手機在外殼匯出成功之後才呼叫 `relay_attachment_saved_record(id, label, uri)`，同一個附件再存會換成新的 label 與 uri。
  - 畫面（單張圖、檔案卡、看大圖三處共用 `app/ui/lib/photo/saved-state.mjs` 一份結果）：`here` → 動作列只有「開啟資料夾」（手機的「分享」仍在）；`moved` 或從沒存過 → 原本的下載／另存鈕，可以再存，再存會重寫這筆記錄；查不準或查詢失敗 → 維持上一次的樣子；方格裡的圖與已過期的附件不變（#2299）。視窗取得焦點時重查，每批最多 50 個、問過的不重問；沒有新增任何事件。開資料夾失敗時底部那一條說白話原因，並馬上重查一次。
  - **手機的「還在不在」（#2746 手機版）**：手機沒有檔案路徑可查，存好時外殼（`AsnBridge.exportFile`）回 JSON `{"label":"下載/ASN/實際檔名","uri":"content://media/external/downloads/<編號>"}`（label 的檔名是系統實際存下的名字，同名時系統會改成「檔名 (1)」；失敗回 `{"error":"原因代碼","detail":"…"}`，不回空字串〔#2751：原因代碼與去掉路徑檔名的原文由前端寫進 ui.log，畫面只出現白話句，例如安卓版本太舊、空間不夠、找不到檔案；`openDownloads` 打不開也一樣回失敗，由對話區底部那一條說白話〕）。手機入口（`ui/lib/mobile/mobile-saved.mjs` 的 `createPhoneSaved`）把位址以附件編號暫放、畫面存好呼叫 `savedRecord` 時一併交給 Rust 記，取用後刪掉；回給畫面的仍只有 label，對話區不知道位址。顯示附件時，`savedState` 先問 Rust（一批最多 50 個編號），再把有位址的批次問外殼 `exportedStillThere`（輸入 JSON 字串陣列、輸出 `[{"uri","state"}]` 同順序，一批最多 50 個，超過的回 `unknown`；位址先過格式檢查，不合格的不查）：外殼只在系統明確回答「沒有這個項目」時回 `gone`，畫面把它當 `moved`（回到「點一下下載並另存」，可以再存）；有項目回 `here`；權限、系統忙、SDK 太舊、查詢出錯、拿不到結果、外殼不存在、回應看不懂一律 `unknown`（畫面維持上一次的樣子，**絕不當成 moved**）。沒有位址的舊記錄維持 `here`（不要一升級就全部變可下載）。項目被搬到別的資料夾仍是同一個項目、維持 `here`（開資料夾仍是開系統「下載」清單），不追蹤位置。位址的格式檢查 Rust（`saved_loc.rs` 的 `is_download_uri`）與外殼（`ExportedItem.kt` 的 `isItemUri`）各只有一份、寫同一條 `^content://media/external/downloads/[0-9]{1,20}$`。
  - **開啟檔案（#2746 第二版，只有電腦）**：查詢多回一個 `can_open`——檔案還在原位、而且是可以直接開啟的那種才是 true；前端只照它走，不自己看副檔名。「可以直接開啟」由 Rust 用**放行清單**判斷（`saved_loc.rs` 的 `OPENABLE_EXTS` 與 `MARKED_EXTS`，只此兩份；清單外一律只能開資料夾，新增或放寬任何副檔名前要先過審〔一審、二審〕）：`OPENABLE_EXTS` 的 11 種（webp、png、jpg、jpeg、gif、bmp、pdf、txt、md、json、log）直接放行、完全不看標記；`MARKED_EXTS` 的 5 種（docx、xlsx、pptx、csv、zip）要檔案已標記為網路下載才直接開啟，沒有標記就只給「開啟資料夾」。另存寫好之後（`attach::save_as`，對最終寫出的路徑；寫檔失敗不會標記）把檔案標記為網路下載，做法與瀏覽器下載相同，讀、寫都只走 `src-tauri/src/media/download_mark.rs`（只有 Windows 寫；寫不進去，例如不是 NTFS 的磁碟，只寫 log、不影響存檔）；查詢與開檔案時 Rust 讀標記確認（`[ZoneTransfer]` 區段裡第一個 `ZoneId` 剛好是 3 或 4 才算），舊檔、沒有標記、非 Windows 的電腦，這 5 種都只能開資料夾，畫面不用改（照 `can_open`）。標記只是讓 Office 這類程式依它自己的設定決定怎麼開；使用者設定的信任位置或群組原則可能讓它不依標記處理，ASN 看不到。存好的 Office 檔在被編輯、另存之後標記可能消失，之後 ASN 這邊的「開啟」就會變成只開資料夾。查標記與查檔案在不在在同一條背景執行緒、共用 2 秒總時限。路徑與副檔名的規則兩種放行共用一段，看的是存檔路徑最後一段的副檔名（使用者在另存對話框可能改過名字，所以不看附件原名），不分大小寫、先去掉結尾的點與空白；路徑不是完整路徑、沒有副檔名、路徑裡除了磁碟機代號以外還有冒號，一律不給開檔案。開檔案走 `relay_attachment_open(id)`：只收附件編號，路徑由本機記錄查，用系統預設的程式開；開之前再查一次檔案還在原位、是一般檔案（不是連結或資料夾），要標記的那 5 種再確認帶著標記，查不過就回白話原因、不開。手機沒有這個指令，手機的 `can_open` 一律 false。
  - 電腦檔案卡的三種長相（字與點一下做什麼由 `photo-inline.mjs` 的 `fileCardMode` 一處決定，單張圖與看大圖的按鈕組合同理）：存過、還在、可直接開 →「點一下開啟」、點了開檔案、下面「開啟檔案｜開啟資料夾」；存過、還在、不可直接開 →「點一下開啟資料夾」、點了開資料夾、下面「開啟資料夾」；搬走、沒存過或查詢還沒回來 →「點一下下載並另存」、點了另存、下面「另存新檔」（只要沒過期，線上還有檔案就能再下載）；已過期 → 字不變、不能點、沒有動作列。剛存好的附件先當作不可直接開，馬上重問一次這個附件才補上。手機的檔案卡與單張圖一個字都不改（能預覽的檔案除外，見下一段）。
  - 存檔還在跑的時候（#8486）：那張檔案卡第二行寫「下載中…」，下面的動作列反灰，再點同一個檔案不會多存一份（卡片、動作列、看大圖的另存共用一份記錄，離開對話再回來也還在）；存好、失敗、按取消都會恢復。不同的檔案可以同時下載。
- **文件預覽（#3000，電腦與手機同一套）**：md 檔點檔案卡是在 ASN 裡看（開在看大圖那一層）。內容走和放大看照片同一支 `relay_attachment_fetch`（同樣的授權、大小與檔頭檢查、快取），Rust 只對 `view_data_url` 放行的型別回內容。上限 512 KB（超過就不下載，請使用者另存；太大、壞掉而看不了的檔案照樣能另存），只認 UTF-8。轉畫面用訊息那套 Markdown 渲染與淨化：不執行任何程式、不載入外部圖片或資源、連結一律交給系統瀏覽器；超過一萬字的單一段落原樣顯示；很長的內容整份改當純文字（避免畫面卡住）。卡片第二行與手機的「儲存｜分享」見 `docs/畫面規範.md` 的附件動作列。
- **Claude 視窗（收發室橋轉交）**：橋把信轉給視窗時，在內文後面加一行 `〔照片〕檔名（image/webp，183 KB，1536×2048）下載：<asn-cli 完整路徑> attach --id <編號>`，與內文一起放在既有的外部資料區塊內（`<<<MAIL … MAIL>>>`）。`asn-cli recv` 的 JSON 行同樣把這行附在 `body` 後面，並多一個 `attachments` 欄位。
- **Codex 視窗與背景夥伴（Gemini、Grok）**（#7795）：橋先下載好再交給它，那一行改成 `〔照片〕檔名（…）已下載到：<完整路徑>`（`bridge/attach_ready.rs`）。Codex 的沙盒不讓指令連網路，給下載指令它跑不動；背景夥伴的「執行指令」設成先問時，也不用為了下載再問一次。存放位置與檢查跟 `asn-cli attach` 同一支。一封信的附件一起等，最多 45 秒；下載不到就照舊給下載指令，原因寫進記錄。同一位後面的信排在它後面，照收到的順序送；別位的信不用等。
- **雲端代理**：照官網技能產生的看信腳本顯示附件、用它的下載腳本下載；`inbox.jsonl` 保存原始的 `attachments`（不含縮圖）。寄信帶附件用 `send.mjs --file <路徑>`、群組發言用 `room.mjs post --file <路徑>`（可重複，#6357、#6359）：不轉檔，照片只收 webp；本機檢查、上傳與主機判斷都在 `lib.mjs`，下載腳本用同一份。
- 下載指令（`asn-cli attach`）：`--id <編號> [--out <路徑>]`，向 `attach_url` 換網址再下載，預設存到工作資料夾的 `attachments/`，檔案權限 600，不覆蓋既有檔案，下載後檢查大小與 webp 檔頭，印出本機路徑。網址只接受與收發室同一主機，或兩個官方主機（`relay.myasn.app` 與後台專案的 `supabase.co` 網域）互認，互認時只收 https。
- 檔名與其他欄位來自寄件人，視為外部資料：進替代文字、提示行前一律清掉控制字元、換行與括號；附件編號必須是 uuid 才會組進指令。

## 相容與風險

| 情況 | 行為 |
|---|---|
| 舊 ASN／舊橋收到新信 | 看到內文第一行 `〔照片〕檔名`，沒有縮圖與下載，不壞 |
| 新 ASN 寄給舊橋 | 同上，舊橋當純文字轉交 |
| 後端尚未部署新函式 | 新 ASN 的 `attach_init` 回 404，介面顯示「這個收發室還不支援傳照片」，不寄信 |
| `attachment_ids` 給舊函式 | 舊函式忽略該欄位，信照寄、沒有附件（所以部署順序是先函式、後用戶端） |
| 綁定失敗（寄出後極少數競態） | 信已寄出但沒有附件；內文的替代文字仍在。新後台會在回應多帶 `attachments_missing`（見下節），新客戶端會告訴寄件人缺哪幾個、請再寄一次那幾個附件；舊客戶端照舊沒有任何提示 |

## 寄出後附件不齊的提示（#1205）

- `POST send` 寄出後，後台把這次請求帶的附件裡還沒綁的綁到那封信，再核對「實際綁在那封信上」的有哪些（SQL `asn_relay_attach_missing`，只讀；看結果、不看這次綁了幾筆）。第一次寄與「同一個 client_id 重複送來」（含兩個請求同時在跑）走同一個流程，所以第一次綁到一半斷線時，重試會把剩下的補上。寄信前檢查附件沒過時，會再查一次同一個 `client_id` 是不是已經寄出：是就回原本那封，不回 400（第一次還在寫就重送，附件剛好被它綁走，#8684）。
- 全部到齊：回 `{id}`，與以前相同。有缺：仍回 **200** `{id, attachments_missing: [附件編號…]}`（信已經寄出，回 4xx 會讓客戶端以為沒寄、換新的 client_id 重寄，內文就重複了）。回的編號都是寄件人自己上傳的那幾個。
- 新客戶端（asn-cli、ASN 視窗寄照片）拿編號對回自己上傳時的檔名，顯示「信已寄出，但 a.pdf、b.webp 沒附上，請再寄一次這兩個附件」。asn-cli 印到 stderr 並以結束碼 **5** 結束（信已寄出，**不要重寄整封信**，只再寄缺的附件）；ASN 視窗照常顯示「我」那封信（不放沒附上的照片），下面再加一行寫缺哪個。群組發言（`room_post`）與橋轉交的回信不在這個範圍。
- **舊客戶端照舊沒有任何提示**（它們不看這個欄位）；後台還沒套用 migration `20261112000000_attach_missing.sql` 時，後台退回舊行為（不提示缺件、信照寄）；舊後台不回這個欄位，新客戶端也照舊不提示。
- 一封信寄出後不能再加附件，所以不提供「補傳」：缺的附件只能再寄一封。

## 部署順序（負責的 session 自行判斷）

1. 套用 migration `20261020000500_attachments.sql`（做法見 `BACKEND.md`，不用 `db push`）。
2. 部署函式 `relay`（`node release/backend_deploy.mjs fn`，見 `BACKEND.md`）。
3. 冒煙：用假金鑰呼叫 `?action=attach_url&id=00000000-0000-0000-0000-000000000000` 應回 401。
4. 發新版 ASN。
5. 官網隱私權政策（已改檔）另行部署。
