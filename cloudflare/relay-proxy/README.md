# relay.myasn.app 轉發

Cloudflare Worker `asn-relay-proxy`，把 `relay.myasn.app` 的請求轉到 Supabase 專案 `asn`。`worker.js` 就是後台正在跑的那一份。

- `/auth/v1`、`/realtime/v1`（含 WebSocket）、`/storage/v1`、`/rest/v1`、`/graphql/v1` 原樣轉同路徑，其餘轉 `relay` 函式。
- `/skill/asn-cloud-agent.md`、`/skill/version.json`、`/link/config.mjs` 三條只收 GET 與 HEAD，原樣轉給官網 `https://myasn.app` 的同路徑（保留查詢字串，狀態與標頭照官網）；其他方法回 405。轉出去只帶 accept、accept-encoding、if-none-match、if-modified-since、range、user-agent，不帶金鑰、授權、cookie 與內部標頭。目標主機寫死，路徑只比對這三條完整路徑，`/skill/` 底下別的檔不轉（#5117）。
- 轉發時覆寫 `x-asn-entry-host: relay.myasn.app`，給後台決定附件簽名網址用哪個主機（#5116）。直連後台的客戶端也能自己帶這個標頭，不可以拿它做身分或權限判斷。

## 改法

由開發團隊在 Cloudflare 後台部署。

1. 改這裡的 `worker.js`，測試通過後併進主線。
2. 把後台現行程式另存一份，和主線改之前的 `worker.js` 對過；不一樣就先弄清楚誰在後台改過。
3. 在後台貼上新的 `worker.js` 部署。
4. 部署前後不帶金鑰各打一次上列路徑，回應要相同；`/?action=whoami` 這類既有路徑部署前後的回應也要不變。出問題就在後台的版本紀錄退回上一版。
   - 部署後再不帶金鑰打 `relay.myasn.app` 的 `/skill/asn-cloud-agent.md`、`/skill/version.json`、`/link/config.mjs`，各和 `myasn.app` 同路徑比對：狀態碼、內容、快取標頭都要一致。部署前這三條會進 relay 函式，拿不到文件，屬預期。
   - 對這三條送 POST，要回 405。
5. 上面的打法驗不到 WebSocket 升級：部署後另外帶公開金鑰，用 wss 連一次 `/realtime/v1/websocket`，要連得上。

這裡沒有 `wrangler.toml`：後台現行的相容日期與網域綁定還沒有抄回來，拿猜的設定部署會改掉線上的網域綁定。
