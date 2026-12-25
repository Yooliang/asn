# ASN 的 LINE 入口站台

受邀者在 LINE 裡打開 ASN 的站台資料夾（#4409）。畫面程式在 `app/ui`（入口頁 `pages/liff/liff.html`、`lib/liff/`），這裡只放建置與站台設定。目前有載入畫面、第一次使用的同意並建立帳號頁、加入群組頁、協作群組清單、對話頁、無法使用頁；部署流程還沒做（#4411）。

## 網址

LINE 後台的 LIFF endpoint URL 設成站台根網址。LIFF 連結後面的路徑會接到這個網址後面：

- `https://liff.line.me/〈LIFF ID〉/i/〈邀請碼〉`：加入群組頁。
- `https://liff.line.me/〈LIFF ID〉/c/〈群組代號〉`：那個群組（#4408 的推播用這個）。
- `https://liff.line.me/〈LIFF ID〉`：協作群組清單。

`firebase.json` 把所有不是檔案的路徑改寫到 `pages/liff/liff.html`，建置時在頁面加 `<base href="/pages/liff/">`，頁內的相對網址才不會跟著 `/i/…` 跑掉。

## 建

在要看的分支上（先在 `app` 裝好相依套件，`release/prep.mjs` 會產 `vendor/liff.mjs`）：

```sh
node site_liff/build.mjs                  # 目前分支（只收 git 追蹤的檔，含尚未提交的修改）
node site_liff/build.mjs --with <分支>    # 目前分支的最新提交＋那支分支
```

輸出在 `site_liff/dist/`（不進版控）：

- 入口頁 `pages/liff/liff.html`，以及從 `pages/liff/liff.js` 沿著相對路徑引入找到的模組，原樣複製，其他畫面程式一律不收。
- 入口頁用到的樣式與圖：沿著頁面的 `link`、`img` 與樣式裡的 `url()` 收。
- `lib/web/web-templates.js`：樣板在建置時預先編譯（和網頁版同一套），`vendor/vue.global.prod.js` 換成不含編譯器的版本，安全政策不用開 `unsafe-eval`。
- `vendor/liff-config.mjs`：LIFF ID，建置時從環境變數 `ASN_LIFF_ID` 讀；沒設或格式不對就是空的，打開會顯示無法使用頁。
- `vendor/liff.mjs`：只打包初始化、看是不是在 LINE 裡、登入、看登入狀態、取 ID token、讀 ID token 內容（看過期沒）、開外部網址幾個模組（`build/liff-entry.mjs`）。
- `vendor/web-config.mjs`：後端網址、公開金鑰與版號，和網頁版同一份產法。

## 開網址與存檔案

LINE 自己的瀏覽器不支援 `<a download>`（LINE 官方文件列在不支援的項目）。在 LINE 裡點訊息裡的網址、按附件的下載，都用 `liff.openWindow({ external: true })` 交給手機的瀏覽器；附件交出去的是後台給的短效下載網址，先核對過主機與型別。不在 LINE 裡打開入口時，照網頁版的做法開新分頁、直接下載。

## LINE SDK

`@line/liff` 2.32.0，版號寫死。套件寫明使用 LIFF 就受 LINE Developers Agreement 約束，見 `THIRD_PARTY_NOTICES.md`。SDK 會連 `https://api.line.me`，初始化時也會從 `https://liffsdk.line-scdn.net` 抓自己的多語系字（沒開的話 SDK 的錯誤提示會變成原始鍵名）；登入時整頁轉到 LINE 的登入頁，回來再換 ASN 憑證。`vendor/liff.mjs` 由三邊共用的 `release/prep.mjs` 產生，電腦版與手機版的 `ui/vendor` 也會有這一份（約 83 KB），不會被載入。

## 安全政策

`firebase.json` 的安全政策：`script-src 'self' 'wasm-unsafe-eval'`（後者只給轉照片的編碼器，見 `app/ui/lib/photo/webp-canvas.mjs`）；`connect-src` 只有後台的 `https://` 與 `wss://` 主機加 `https://api.line.me`、`https://liffsdk.line-scdn.net`；`frame-ancestors 'none'`、`object-src 'none'`、`base-uri 'self'`、`form-action 'none'`。測試 `app/test/tools/site-liff-4409.test.mjs` 逐項比對。

站台名 `asn-liff` 還沒在 Firebase 建；部署流程在 #4411。
