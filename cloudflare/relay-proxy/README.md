# relay.myasn.app 轉發

Cloudflare Worker `asn-relay-proxy`，把 `relay.myasn.app` 的請求轉到 Supabase 專案 `asn`。`worker.js` 就是後台正在跑的那一份。

- `/auth/v1`、`/realtime/v1`（含 WebSocket）、`/storage/v1`、`/rest/v1`、`/graphql/v1` 原樣轉同路徑，其餘轉 `relay` 函式。
- `/skill/asn-cloud-agent.md`、`/skill/claude-duet.md`、`/skill/version.json`、`/link/config.mjs` 四條只收 GET 與 HEAD，原樣轉給官網 `https://myasn.app` 的同路徑（保留查詢字串，狀態與標頭照官網）；其他方法回 405。轉出去只帶 accept、accept-encoding、if-none-match、if-modified-since、range、user-agent，不帶金鑰、授權、cookie 與內部標頭。目標主機寫死，路徑只比對這四條完整路徑，`/skill/` 底下別的檔不轉（#5117）。
- `/link`（#6209，常駐層骨架）：環境變數 `ASN_LINK_ENABLED` 恰好為 `1` 才開，沒設或別的值都回 404、不轉去後台；開著時只收 WebSocket 升級（其餘回 426），轉給每帳號一個的 Durable Object `AccountLink`（綁定名 `ASN_LINK`）。升級前先驗短效憑證（#6210）：憑證放 WebSocket 子協定標頭，用戶端送兩個值（固定名稱 `asn-link.v1` 與憑證），回應只選 `asn-link.v1`；沒帶、格式錯、簽章錯、用途不對、過期、效期超過兩分鐘、沒帶編號、欄位型別不對一律回同一個空的 401，不說原因。物件名取自驗過的憑證，不取自請求；憑證不再往物件傳。升級通過就是已驗證，連線本身 30 分鐘（憑證帶了登入期限 `asn_until` 而且比較早時，取登入期限，#6843），用 `{"t":"renew","token":…}` 在同一條連線內續期（同帳號同節點、到期更晚），續期失敗或到期未續就斷線。一張憑證只收一次（#6939）：後台簽的時候帶編號（`jti`），物件先記下編號與到期才接連線或續期，連線用過的不能拿來續期、續期用過的不能拿來連線，再來一次回同一個空的 401（續期則斷線）；用戶端每次連線與續期都要現拿一張。編號留到到期後一分鐘，由現有的鬧鐘與下一次連線順手清掉，不另外排鬧鐘；每個帳號最多記 1000 個，滿了就拒絕新的並記一行 `link used_full`，等舊的過期自己空出來。心跳（#6211）由平台自動回：收到恰好 `{"v":1,"t":"ping"}` 就回 `{"v":1,"t":"pong"}`，不喚醒物件，差一個字元都不算（字串與兩份用戶端核心一起釘在 `shared/test-vectors/link-core.json` 的 `heartbeat`）。連線登記（節點、帳號、連線編號、憑證簽發與到期、連線到期）只放連線附掛資料，休眠醒來直接從附掛資料重建，不另存。同節點新連線取代舊連線：舊的先收到 `{"v":1,"t":"replaced"}` 再以 4409 關閉，用戶端核心看到任一個就改走備援、十分鐘後才再連。版本（#6219）：連上後端先送 `{"v":1,"t":"hello","kind":端的種類,"ver":端的版本}`，`v` 是協定版本；認得就回 `{"v":1,"t":"hello"}`，並照 `worker.js` 的 `LINK_TAKES` 記在連線附掛資料：電腦、手機（`app`）與無畫面（`headless`）收內文與指令，網頁（`web`）與雲端代理（`cloud-agent-node`）收內文、指令改推門鈴，沒列到的種類一律推門鈴。沒報版本的舊端照舊全部原樣推。不認得的協定版本先送 `{"v":1,"t":"fallback","reason":"version","why":…}`（`too_new`、`too_old`、`mismatch`）再以 4426 關閉，端改走備援、十分鐘後才再試；白話說明在共用向量的 `versionNotes`。協定改版時在 `LINK_TAKES` 加一列，舊的那列留到沒有端在用為止。旗標開但綁定或驗證機密 `ASN_LINK_TOKEN_SECRET` 沒設回 503。
- `/link/internal`（#6212）：只給我們自己的後台用，兩件事：把下行推給指定節點的已驗證連線並回送達幾條、撤銷某個節點或整個帳號的連線。`ASN_LINK_ENABLED` 沒開或 Worker 機密 `ASN_LINK_INTERNAL_SECRET` 沒設時回 404，不轉去後台（旗標沒開但內部憑證對時，會順便關掉那個帳號還留著的連線，見「關掉常駐層」）；內部憑證不過一律回同一個空的 401。物件名取自驗過的內部憑證。推送的內容只經過、不存不記；物件只存撤銷時間與用過的憑證編號（過了憑證效期就清掉），和斷線的節點與時間（說完、接回或十二分半後清掉）。撤銷後，撤銷前簽的連線憑證不能再拿來連；同一個撤銷再送來一次時，撤銷之後才簽的憑證連上或續期的那條不關（#6940）。`app/test/tools/link-no-content-6212.test.mjs` 守著：這支 Worker 與後台呼叫端的記錄函式只准收固定字串與核可的欄位，先放進變數、包一層函式這類間接寫法也算；後台進入點 `supabase/functions/relay/index.ts` 原有的記錄寫法列在 `app/test/golden/link-log-baseline.json`，只准減少（`app/test/tools/link-log-guard-6940.test.mjs`）。
  - 推送有兩種（#8821）：`op: "push"` 給指定節點的每一條連線（不收內文的端改成門鈴）；`op: "news"` 只給 `hello` 選填的數字 `news`（級數）報過、而且 `LINK_NEWS` 表上那一級那一種端有收這個種類的連線，其他連線什麼都不送。級數比表上高的照最高一級。級數是打招呼當下記在連線上的，改了表要等端重連才算。已經有端在用的級數不能再加種類，新種類開新級數，先部署 Worker，端再報。
- 上行（#6205）：`ASN_LINK_UPLINK_ENABLED` 恰好為 `1` 而且設了機密 `ASN_LINK_UPLINK_SECRET` 才開，沒開時 `req` 框照舊當作看不懂、不處理。開著時物件把框轉給後台（簽一張 30 秒、綁內文、帶編號、只給這個方向用的內部憑證），等到結果再回 `res`；後台怎麼處理見 `docs/BACKEND.md`「常駐層：上行」。上限：整包 256 KB（回 `too_large`；整則超過約 100 萬字才斷線）、每條連線同時 16 個、整個帳號同時 64 個、每節點每分鐘 240 個、回應 1000 KB、等後台 15 秒。每分鐘的次數放連線附掛資料，休眠醒來、被同一節點的新連線取代時都接著算；在途清單只在記憶體。同一條連線上同編號還在途時，再來的那一個不處理。等待期間連線被撤銷或斷掉，回應丟掉。內文與登入憑證只經過，不存不記。
- 斷線回報（#8822）：設了 `ASN_LINK_INTERNAL_SECRET` 才做，沒有另外的旗標。連線關掉或到期後，物件把那台與時間存在儲存裡的 `gone`，一分鐘後的鬧鐘響時還沒接回，就告訴後台一次；接回了就清掉，不說。斷電、拔網路不會有關閉訊號，所以有連線時每四分鐘另排一次鬧鐘，看平台自動回心跳的時間：超過兩分鐘沒有心跳就以 4401 關閉（各端當成一般斷線、馬上重連），並且馬上告訴後台，斷線時間算最後一次心跳後一分鐘。最晚約六分鐘發現；還沒送出第一次心跳就消失的，從憑證到期起算，最晚約七分半。後台怎麼處理見 `docs/BACKEND.md`「常駐層：斷線就算離線」。有連線的帳號一天約多 360 次鬧鐘；鬧鐘只喚醒物件一下，沒有斷線就不打後台、不讓物件醒著；沒有連線、也沒有等著說的斷線時不排。
- 轉發時覆寫 `x-asn-entry-host: relay.myasn.app`，給後台決定附件簽名網址用哪個主機（#5116）。直連後台的客戶端也能自己帶這個標頭，不可以拿它做身分或權限判斷。

## 改法

由開發團隊用 `wrangler` 在這個資料夾部署，設定在 `wrangler.toml`。登入的帳號底下有多個 Cloudflare 帳戶時，用環境變數 `CLOUDFLARE_ACCOUNT_ID` 指定「侑良科技」。

1. 改這裡的 `worker.js`，測試通過後併進主線。
2. 把後台現行程式另存一份，和主線改之前的 `worker.js` 對過；不一樣就先弄清楚誰在後台改過。
3. 先 `npx wrangler deploy --dry-run`，列出的綁定要與線上相同；再 `npx wrangler deploy`。部署前確認 `wrangler.toml` 的相容日期、網域綁定、記錄設定與線上相同：設定檔會蓋掉線上的值。
4. 部署前後不帶金鑰各打一次上列路徑，回應要相同；`/?action=whoami` 這類既有路徑部署前後的回應也要不變。出問題就在後台的版本紀錄退回上一版。
   - 部署後再不帶金鑰打 `relay.myasn.app` 的 `/skill/asn-cloud-agent.md`、`/skill/claude-duet.md`、`/skill/version.json`、`/link/config.mjs`，各和 `myasn.app` 同路徑比對：狀態碼、內容、快取標頭都要一致。部署前還沒加進來的路徑會進 relay 函式，拿不到文件，屬預期。
   - 對這四條送 POST，要回 405。
5. 上面的打法驗不到 WebSocket 升級：部署後另外帶公開金鑰，用 wss 連一次 `/realtime/v1/websocket`，要連得上。用 curl 打 WebSocket 升級要加 `--http1.1`，走 HTTP/2 驗不到升級。

`wrangler.toml` 只放非機密設定。機密用 `npx wrangler secret put` 設，部署不會清掉既有的機密：`ASN_PROXY_KEY`、`ASN_LINK_TOKEN_SECRET`、`ASN_LINK_INTERNAL_SECRET`、`ASN_LINK_UPLINK_SECRET`。

## 限流用的連線來源

後台的四處限流（註冊、裝置授權登入、額度查詢、LIFF 登入）原本只看請求標頭裡的位址；經本入口轉進去時，後台看到的是轉發出口，大家會被算成同一個來源。現在本入口把 Cloudflare 給的連線來源放進 `x-asn-client-ip`，並附上共用金鑰 `x-asn-proxy-key`；後台（`supabase/functions/_shared/client_ip.ts`）金鑰相符才採用，否則照原本取法；取到 IPv6 時只取前 64 位元，同一網段算同一個來源。

- 要在 Worker 與後台函式各設一個同名機密 `ASN_PROXY_KEY`，值一樣、至少 32 個隨機字元，由負責部署的人產生，不進版控、不進紀錄。
- 兩邊都沒設時行為與以前完全相同；只設一邊也等於沒設。
- 轉發時一律先刪掉請求自帶的這兩個標頭，再依上面的條件設定。

## 常駐層設定（#6209）

2026-12-27 起線上已開 `ASN_LINK_ENABLED`，2026-12-30 起上行（`ASN_LINK_UPLINK_ENABLED`）也開了。

1. Worker 綁定 Durable Object：綁定名 `ASN_LINK`、類別 `AccountLink`，migration `v1`。之後新增類別時 tag 往後編。
2. `ASN_LINK_ENABLED` 沒設時 `/link` 回 404。要開之前，後台簽發連線憑證的動作（#6787）要先上線，而且要是簽出來帶編號（`jti`，#6939）的版本：先部署後台、再部署這支 Worker。順序反了，沒帶編號的憑證會全部回 401。要退版時反過來，先退 Worker、再退後台。用戶端也要是每次連線都現拿憑證的版本（電腦與手機見 #7001），沒進之前旗標不要開。接著設好 Worker 的機密 `ASN_LINK_TOKEN_SECRET`（跟後台簽發那邊同名同值、至少 32 個隨機字元、不要跟忙閒頻道那把共用、不進版控與記錄）。憑證放在子協定標頭，Cloudflare 的即時記錄與 Workers 記錄不會遮掉這個標頭，所以 `wrangler.toml` 把 `invocation_logs` 關著，部署前確認記錄設定不留請求標頭；所以升級用的憑證效期很短（不超過兩分鐘），用戶端每次連線現拿。
3. 內部介面的機密 `ASN_LINK_INTERNAL_SECRET`（#6212）另開一把，至少 32 個隨機字元，不跟 `ASN_LINK_TOKEN_SECRET` 共用、不進版控與記錄；Worker 與後台兩邊同名同值，後台另設網址 `ASN_LINK_INTERNAL_URL`。先部署 Worker 並設好機密，再設後台那兩個；後台沒設時不會呼叫。
4. 上行的機密 `ASN_LINK_UPLINK_SECRET`（#6205）再另開一把，至少 32 個隨機字元，不跟前兩把共用；後台先設、Worker 再設，最後才在 `wrangler.toml` 的 `[vars]` 加 `ASN_LINK_UPLINK_ENABLED = "1"` 再部署。只在後台加的純文字變數，下次 `wrangler deploy` 會被刪掉。打開前確認這支 Worker 與後台都是內部憑證帶編號（#6940）的版本、資料庫的 `20261224430000_link_uplink_once.sql` 也套用了，少一樣上行會回 401 或 500。網頁要另外設後台的 `ASN_LINK_WEB_UPLINK` 才會從連線送，要停掉時先清那個、再拿掉這個旗標。
5. 部署後驗證（旗標開著、不帶憑證）：`/link` 不升級回 426、WebSocket 升級回 401，`/link/internal` 回 401；旗標沒開時這三個都回 404。既有路徑與 `/realtime/v1/websocket` 照「改法」第 4、5 步驗。

## 關掉常駐層（#6843）

改旗標只擋新的連線與續期，不會自己切斷已經連上的：能休眠的連線在部署新版後仍然留著（Cloudflare 2026-10-30 起的行為），不處理最長 30 分鐘後到期。要當下斷就照這裡做。

- 整個關：把 `wrangler.toml` `[vars]` 的 `ASN_LINK_ENABLED` 改掉再部署（只在後台改，下次部署會被設定檔蓋回 `1`），後台的 `ASN_LINK_INTERNAL_SECRET`、`ASN_LINK_INTERNAL_URL` 與 Worker 的 `ASN_LINK_INTERNAL_SECRET` 先留著至少 35 分鐘。這段期間後台下一次推送或撤銷、用戶端來訊息或鬧鐘響，都會關掉那個帳號的全部連線，而且不再送任何內容；完全沒有動靜的帳號等到期。
- 只關網頁：後台拿掉 `ASN_LINK_WEB`，再在資料庫跑一次 `update relay.tenants set link_off_at = now() where features->'link_push' = 'true'::jsonb;`。之後 35 分鐘內，帳號裡任何一個網頁來請求，後台就關掉那個帳號所有網頁的連線（每筆登入最多 30 秒一次），電腦與手機不斷。35 分鐘內要再打開，先把 `link_off_at` 設回 null。
- 只關一個帳號：把 `relay.tenants.features` 的 `link_push` 拿掉或改成別的值，資料庫會自己記下時間，效果同上一條，不用另外跑。

## 常駐層連線憑證換機密（#6794）

第一次部署只設 `ASN_LINK_TOKEN_SECRET` 一把就好，這段是之後要換機密時用。Worker 另外認一個選用的機密 `ASN_LINK_TOKEN_SECRET_PREVIOUS`：有設時，升級與續期的憑證用 `ASN_LINK_TOKEN_SECRET` 或它簽的都收；沒設或是空字串時只認 `ASN_LINK_TOKEN_SECRET` 一把，跟沒有這個變數時完全一樣。只設它、沒設 `ASN_LINK_TOKEN_SECRET` 時照舊回 503。後台簽發只讀 `ASN_LINK_TOKEN_SECRET`，後台不用設 `_PREVIOUS`，設了也不會拿來簽。

換法（順序不能顛倒，先換後台會讓 Worker 不認新憑證）：

1. 產生新機密（規格同上：至少 32 個隨機字元、不跟忙閒頻道共用、不進版控與記錄）。
2. Worker：先把現在用的值設成 `ASN_LINK_TOKEN_SECRET_PREVIOUS`，再把 `ASN_LINK_TOKEN_SECRET` 改成新值。這時後台還用舊值簽，Worker 靠 `_PREVIOUS` 照收。
3. 後台：把 `ASN_LINK_TOKEN_SECRET` 改成新值。之後簽出的都是新的。
4. 等所有後台執行個體都換上新值，再多等超過憑證最長效期（兩分鐘），然後刪掉 Worker 的 `ASN_LINK_TOKEN_SECRET_PREVIOUS`。已經連上的連線不受影響，下次續期用的是後台現簽的新憑證。
5. 驗證：用戶端現拿的憑證連得上；舊值簽的憑證回 401。

中途要退回：第 3 步之前把 Worker 的 `ASN_LINK_TOKEN_SECRET` 改回舊值並刪掉 `_PREVIOUS`；第 3 步之後先把後台改回舊值，再照同一順序處理 Worker。
