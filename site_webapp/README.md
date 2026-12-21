# ASN 網頁版站台

網頁版本體的站台資料夾：把 `app/ui` 的清單頁（整合模式）建成只靠靜態託管就能開的網站。這裡只管建置、安全政策與 CI 守門；不部署（部署在 #4412），不接後台（指令接後台在 #4394，登入在 #4400）。

## 和示範站（`site_demo/`）的差別

| | 示範站 `site_demo/` | 網頁版 `site_webapp/` |
|---|---|---|
| 主機 | 假後台加假主機，畫面全是假資料 | 網頁啟動模組（#4388）注入的網頁主機，不帶假主機、冒煙程式與模擬模式 |
| 頁面 | 目錄頁加每個狀態一份副本 | 只有 `pages/list/list.html`，根網址轉到它 |
| Vue | 含編譯器，安全政策帶 `unsafe-eval` | 不含編譯器，樣板在建置時預先編譯，安全政策沒有 `unsafe-eval` |
| 站外網址 | 換成 `https://example.com` | 原樣保留（後端網址、外部連結都要用真的） |
| 站台 | Firebase `asnmessenger-app` | Firebase `asn-message`（web.myasn.app） |

## 建與檢查

在要看的分支上（先在 `app` 裝好相依套件）：

```sh
node site_webapp/build.mjs                  # 目前分支（只收 git 追蹤的檔，含尚未提交的修改）
node site_webapp/build.mjs --with <分支>    # 目前分支的最新提交＋那支分支
node site_webapp/check.mjs                  # 無頭瀏覽器打開建好的頁面
node site_webapp/serve.mjs 5060             # 本機用站台設定的標頭開起來看
```

輸出在 `site_webapp/dist/`（不進版控）。共用的暫存、換名、掃描走 `build/lib/site-build.mjs`；樣板預先編譯在 `build/lib/precompile-templates.mjs`。

## 樣板怎麼預先編譯

1. 在子行程裡載入 `app/ui/lib`、`app/ui/parts` 下寫了 `template` 的模組，把匯出的元件（含工廠函式產的、帶變數組出來的）收成一張樣板清單；程式裡每一個純字串寫法的 `template:` 都要在清單裡，少一份建置就停。
2. 清單與 `list.html` 的根畫面一起用 Vue 附的編譯器編成函式，輸出 `lib/web/web-templates.js`，用 `Vue.registerRuntimeCompiler` 接上：執行期的樣板編譯只查這張表，查不到就丟「網頁版沒有預先編譯這份畫面樣板」。
3. `pages/list/list.js` 的根元件加上 `render`，`list.html` 的 `#app` 清空。`vendor/vue.global.prod.js` 換成套件附的執行期版本。

## 安全政策與檢查

`firebase.json` 的安全政策：`script-src 'self'`（沒有 `unsafe-eval`）；`connect-src` 只有後台的 `https://` 與 `wss://` 主機（取自 `shared/backend-config.mjs`）；`img-src` 只有自己、`data:`、`blob:` 與後台主機；`frame-ancestors 'none'`、`object-src 'none'`、`base-uri 'self'`。測試 `app/test/tools/site-webapp-4395.test.mjs` 逐項比對。

`check.mjs` 打開建好的頁面：安全政策違規、站外連線、沒預期的錯誤都算失敗，並確認預先編譯的元件畫得出來、沒編進表的樣板會被拒絕。沒登入時還要看到登入畫面（Google 與 GitHub 兩顆按鈕）；任何未捕捉的錯誤（包括「網頁版還沒有這個功能」）都算失敗。

沒在真的瀏覽器裡開過完整畫面；CI 的無頭瀏覽器檢查是目前唯一的實跑。
