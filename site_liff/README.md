# ASN 的 LINE 入口站台

受邀者在 LINE 裡打開 ASN 的站台資料夾（#4409）。這一片只有不畫畫面的部分：LINE SDK 打包、站台設定與安全政策、建置骨架，以及入口邏輯。入口頁和加入頁等 #4375 改版後一起做，所以現在建出來的 `dist/` 沒有 HTML，還不能部署。

## 建

在要看的分支上（先在 `app` 裝好相依套件，`release/prep.mjs` 會產 `vendor/liff.mjs`）：

```sh
node site_liff/build.mjs                  # 目前分支（只收 git 追蹤的檔，含尚未提交的修改）
node site_liff/build.mjs --with <分支>    # 目前分支的最新提交＋那支分支
```

輸出在 `site_liff/dist/`（不進版控）：

- 入口模組（`lib/liff/` 三支）沿著相對路徑引入找到的檔，原樣複製，其他畫面程式一律不收。
- `vendor/liff.mjs`：只打包初始化、看是不是在 LINE 裡、登入、看登入狀態、取 ID token 幾個模組（`build/liff-entry.mjs`）。
- `vendor/web-config.mjs`：後端網址、公開金鑰與版號，和網頁版同一份產法。

## LINE SDK

`@line/liff` 2.32.0，版號寫死。套件寫明使用 LIFF 就受 LINE Developers Agreement 約束，見 `THIRD_PARTY_NOTICES.md`。SDK 會連 `https://api.line.me`，初始化時也會從 `https://liffsdk.line-scdn.net` 抓自己的多語系字（沒開的話 SDK 的錯誤提示會變成原始鍵名）；登入時整頁轉到 LINE 的登入頁，回來再換 ASN 憑證。`vendor/liff.mjs` 由三邊共用的 `release/prep.mjs` 產生，電腦版與手機版的 `ui/vendor` 也會有這一份（約 83 KB），不會被載入。

## 安全政策

`firebase.json` 的安全政策：`script-src 'self'`；`connect-src` 只有後台的 `https://` 與 `wss://` 主機加 `https://api.line.me`、`https://liffsdk.line-scdn.net`；`frame-ancestors 'none'`、`object-src 'none'`、`base-uri 'self'`、`form-action 'none'`。測試 `app/test/tools/site-liff-4409.test.mjs` 逐項比對。

站台名 `asn-liff` 還沒在 Firebase 建；部署流程等入口頁做好再加。
