# 收費模式調查（#2995）

狀態：只是調查，不選方案、不下「該訂多少」的結論。決定在各張待擁有者決定的單。各節分別由 #6419、#6423、#6427、#6431、#6435、#6438 寫入。

讀這份之前先知道三件事：

- **查的日期除了另外標的，都是 2026-12-23**，只用官方來源。查的工具有時拿到保存的副本，副本比查的日期舊超過一週的，在那一格寫明副本日期。查不到的寫「未確認」。
- **條款只做摘要、引用很短的一句，不是法律意見。** 條款與價格會改，定案前要再打開連結看一次。
- **收費方式擁有者 2026-12-30 定了（#6445）**：ASN 全部免費，大家同一組上限，沒有付費方案；只有 LINE 加購要付費，由群組主持人付，每月新台幣 600、3,000、6,000 元三檔，金流用綠界（#6454）。全站上限先抓設備 40 台、AI 夥伴不限、整個帳號檔案合計 2 GB、檔案留 30 天、訊息伺服器留兩年而畫面看得到一年。取代 12-24 定的「免費 10 台、付費每月 300 元 40 台」。下面各節是定案前查的資料，跟定案對不上的地方都在原處註明；LINE 加購的三項上限（客人數、群組數、每月提醒）不在這份的範圍，看 #9058、#9059、#9060。

## 一、各模型廠商條款（#6419）

要回答的問題：個人訂閱的帳號，能不能讓第三人（客戶、群組成員）透過 ASN 叫用。廠商清單以 [USAGE-VENDORS.md](USAGE-VENDORS.md) 為準。

比對時用的 ASN 實際做法：夥伴是使用者自己電腦上、用自己帳號登入的原廠命令列工具；別人在群組提問，主人同意後，由主人的夥伴回答，回答貼回群組。ASN 不供應模型、不替別人登入。

分兩種情況寫結論：「共用」是把帳號或登入資料交給別人用、或把訂閱轉賣；「代問」是上面那種別人提問、主人自己的夥伴回答。

| 廠商 | 共用或轉賣 | 代問 | 條文重點與看不出來的那一句 | 對「誰的夥伴誰付、外部的人要有每人上限與紀錄」的影響 | 官方連結 | 查的日期 |
|---|---|---|---|---|---|---|
| Claude | 不行 | 條文沒寫清楚 | 個人條款禁止把帳號給別人用，也禁止轉賣。看不出來的是「make your Account available to anyone else」：別人的問題由主人自己的工具回答，算不算「給別人用」，條文沒有定義。說明頁另有一句，不准第三方開發者「route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users」；同頁又寫不妨礙使用者用自己的訂閱登入沒改過的 Claude Code。別人的提問經 ASN 送到主人的 Claude Code，屬於前一句還是後一句，看不出來。說明頁也寫訂閱的用量是以「ordinary, individual usage」估的 | 主人自己用自己的訂閱，跟草案一致。外部的人叫用屬於沒寫清楚的部分，每人上限與紀錄能壓低用量，但不能讓條文變清楚。說明頁叫做產品的開發者改用 API 金鑰 | [個人條款](https://www.anthropic.com/legal/consumer-terms)（2025-10-08 生效）、[Claude Code 法律與合規](https://code.claude.com/docs/en/legal-and-compliance) | 2026-12-23 |
| Codex | 不行 | 條文沒寫清楚 | 使用條款寫「You may not share your account credentials or make your account available to anyone else」，也不准出租、販售服務。看不出來的同樣是「make your account available」包不包括代問。Codex 說明頁建議程式化的流程用 API 金鑰，並寫「Don't expose Codex execution in untrusted or public environments」；群組算不算「untrusted」，沒有定義 | 同 Claude。外部的人能讓 Codex 執行動作的情形，比只回答問題更接近說明頁提醒的那一句 | [使用條款](https://openai.com/policies/row-terms-of-use/)（2026-01-01 生效）、[Codex 登入方式](https://learn.chatgpt.com/docs/auth) | 2026-12-23 |
| Gemini（agy／ACP） | 不行 | 條文沒寫清楚 | Antigravity 附加條款第 6 節禁止「sharing, pooling, or reselling individual entitlements across multiple users」，也禁止在第三方軟體裡直接用它的登入憑證。同一節明文允許執行沒改過的原廠程式，包括無畫面模式、用第三方介面包起來。看不出來的是：主人自己一個人的額度回答多個人的提問，算不算「across multiple users」的共用 | 這一家對「由別的介面叫原廠程式」寫得最明白，是可以的；沒寫清楚的只剩多人提問這一塊。違反時可能停用 Antigravity 使用權 | [Antigravity 附加條款](https://antigravity.google/terms)、[Antigravity 常見問題](https://antigravity.google/docs/faq) | 2026-12-23 |
| Grok | 不行 | 條文沒寫清楚 | 個人條款寫「You may not share your account credentials or make your account available to anyone else」，看不出來的跟 Codex 那一句相同。使用政策另禁止「unauthorized automated or non-human means」的存取，沒說原廠命令列工具的無畫面用法算不算已授權；也禁止出租、轉賣服務 | 同 Codex | [個人條款](https://spacexsi.com/legal/terms-of-service)（2026-10-27 更新）、[使用政策](https://spacexsi.com/legal/acceptable-use-policy)（2026-08-14 生效）。x.ai 的條款網址會轉到這個網域 | 2026-12-23 |
| pi | 看所接的帳號 | 看所接的帳號 | pi 是工具，不是模型廠商；它的說明頁列出可接的訂閱，並寫「Check the provider's own terms」。接哪一家的帳號就看哪一家的條款。它的訂閱清單沒有列 Claude 訂閱 | 這一列不能單獨下結論：同一位 pi 夥伴換了帳號，適用的條款就跟著換，紀錄裡要看得出用的是哪一家的帳號 | [pi 訂閱說明](https://docs.earendil.com/pi/latest/subscriptions) | 2026-12-23 |
| MiniMax | 金鑰不准分享；轉賣未確認 | 條文沒寫清楚 | M Plan 問答講金鑰時寫「Keep it secure; do not share it or commit it to a code repository.」。總條款只要求保管好登入資料，沒有共用或轉賣的句子；開放平台自己的條款與付費協議讀不到內文，未確認。M Plan 問答寫「M Plan is designed for individual, interactive developer use」，看不出來的是「individual」指一個人付費，還是只准回答一個人的問題。同公司另一項產品 MiniMax Code 的訂閱條款明文不准把帳號借給或分享給別人，適不適用 M Plan 沒寫 | 依用量盤點，ASN 對這一家只讀帳號額度，沒有它自己的視窗；要用它回答別人之前先把讀不到的那兩份看完 | [總條款](https://www.minimax.io/terms-of-service-v2.html)（2026-04-15 更新，副本 2026-10-26）、[M Plan 問答](https://platform.minimax.io/docs/m-plan/faq)（副本 2026-10-27）、[MiniMax Code 訂閱條款](https://code.minimax.io/doc/en/payment-policy.html)、[讀不到內文的開放平台條款](https://platform.minimax.io/protocol/terms-of-service) | 2026-12-23 |

### 整理

- 把帳號交給別人、或把個人訂閱拿去轉賣：Claude、Codex、Gemini、Grok 四家的條文都寫了不行。MiniMax 只寫金鑰不准分享，轉賣沒查到。
- 主人自己的夥伴回答別人的問題：沒有一家明文寫可以，也沒有一家明文點名這種做法不行。不清楚的都是同一件事，「把帳號給別人用」沒有定義到這種情況。
- 想得到確定答案，只能問廠商。Claude 的說明頁寫明「permitted authentication methods for your use case」請聯絡業務；其他各家的詢問窗口未確認。
- 對方案二（ASN 統一提供 AI 用量，見 #6448）的影響：Claude 的說明頁寫把 Claude Code 裝進自己產品時，不准替終端使用者付費、轉賣或居中代理 Claude 用量，每位終端使用者要用自己的帳號或金鑰。改用 API 自己做產品適用的是商業條款，這次沒有查。

## 二、手機商店的抽成與規定（#6423）

目前的決定是第一版只在電腦與網頁收款、手機 App 不顯示購買相關內容（#6457）。iPhone 原生 App 定在 0.8 做並公開上架（#6390），所以兩家商店都查。查的日期都是 2026-12-23。

| 問題 | Google Play | App Store |
|---|---|---|
| App 內賣數位訂閱，一定要走商店內購嗎 | 要。說明頁寫數位商品與服務在 App 內購買要用 Google Play 的帳單系統，例外是實體商品與另外列出的幾類。[付款政策說明](https://support.google.com/googleplay/android-developer/answer/10281818?hl=en) | 要。審查規定 3.1.1 寫解鎖功能「you must use in-app purchase」，不准用序號、QR Code 等自己的方式解鎖。[審查規定](https://developer.apple.com/app-store/review/guidelines/)（2026-10-16 更新） |
| 抽成與小型開發者優惠 | 現在：自動續訂的訂閱 15%；其他項目每年前 100 萬美元 15%、超過的部分 30%。[現行費率](https://support.google.com/paymentscenter/answer/112622?hl=en-uk)（副本 2026-12-10）。新制：訂閱 10%，另加帳單費，已上線的市場帳單費是 5%，其他地區的帳單費還沒公布。[新費率說明](https://support.google.com/googleplay/android-developer/answer/16954621?hl=en) | 訂閱第一年開發者拿 70%（抽 30%），同一訂戶滿一年後拿 85%（抽 15%）。[訂閱說明](https://developer.apple.com/app-store/subscriptions/)。加入小型開發者計畫一律抽 15%，條件是前一年與當年所得都不超過 100 萬美元，新開發者也可以，要自己申請加入。[小型開發者計畫](https://developer.apple.com/app-store/small-business-program/) |
| 能不能在 App 內引導使用者到網頁付款 | 一般不行：「developers may not lead users to a payment method other than Google Play's billing system」。加入開放付款方式計畫的地區可以連到自己的網站，但仍要付服務費、仍要同時提供商店內購。[付款方式計畫](https://support.google.com/googleplay/android-developer/answer/17161464)。只供使用不賣東西的 App 可以說明有哪些購買方式，但不能放直接連結 | 美國商店可以放按鈕與連結。其他地區在 App 內不能鼓勵用別的方式付款，要另外申請連結權限，而且只有特定地區有；App 以外（例如寄信）可以通知使用者。依據是審查規定 3.1.1(a) 與 3.1.3。[審查規定](https://developer.apple.com/app-store/review/guidelines/) |
| 只在網頁賣、App 內不提供購買入口，可以嗎 | 可以：「Google Play allows any app to be consumption-only, even if it is part of a paid service」。在別處買的方案可以在 App 內登入使用。[付款政策說明](https://support.google.com/googleplay/android-developer/answer/10281818?hl=en) | 有條件，ASN 符不符合沒寫清楚。3.1.3(b) 准許使用者在 App 裡用網站上買的訂閱，但接著寫「provided those items are also available as in-app purchases within the app」。3.1.3(f) 准許付費網頁工具的免費搭配 App 不提供內購，但只點名網路電話、雲端儲存、電子郵件、網站代管四類，沒有通訊協作這一類。[審查規定](https://developer.apple.com/app-store/review/guidelines/) |
| 台灣有沒有不同 | 說明頁沒有點名台灣。付款方式計畫列出的地區沒有台灣；新費率的時程表把沒點名的地區放在「Rest of World」，2027-09-30 起適用，在那之前是現行費率。把台灣算進「Rest of World」是照這張表推的，不是官方點名。[新費率說明](https://support.google.com/googleplay/android-developer/answer/16954621?hl=en) | 審查規定全文沒有提到台灣，所以適用一般規定，美國商店那幾項放寬用不到。可申請連結權限的地區清單，官方文件讀不到內文，台灣在不在裡面未確認。[外部購買文件](https://developer.apple.com/documentation/storekit/external_purchase) |

### 整理

- 「手機 App 不顯示購買相關內容」在 Google Play 這邊有明文准許。
- 在 App Store 這邊，如果 iPhone App 裡看得到、用得到在網頁買的付費方案，3.1.3(b) 會要求 App 內也能買。定案是只有 LINE 加購要付費（#6445），買了的群組主持人在 iPhone 上登入，群組就裝得下更多 LINE 客人，算不算「在別處買的功能」，條文沒有針對這種情況的說明。0.8 還沒有付費方案，碰不到；0.9 開始收費前要在 #6457 再看一次。
- 3.1.3(c) 對只直接賣給公司行號的 App 另有放寬，但同一條寫明個人、單人使用要走內購，個人付費方案不適用。
- 遠端操作電腦的審查條件在 4.2.7，由 #6392 調查，這裡不寫。

## 三、免費版成本估算（#6427）

這一節只估算，不定上限；上限數字看 #6445。**下面沒有任何正式環境的實際用量**，全部用倉庫裡公開寫明的限制與程式裡的間隔去算，再加上標明「假設」的使用方式。Supabase 正式專案買的是哪個方案沒有查；Cloudflare 已是付費方案（[入口請求量量法](../relay/入口請求量量法.md)）。這裡用 Supabase Pro 與 Cloudflare Workers 付費方案的價目算。

### 價目

查的日期都是 2026-12-23，金額是美元。

| 項目 | 每月含量 | 超過的單價 | 官方連結 |
|---|---|---|---|
| Supabase Pro 月費 | 25 元，含一台最小的資料庫主機 | 更大的主機另計 | [價目](https://supabase.com/pricing) |
| 函式呼叫 | 200 萬次 | 每 100 萬次 2 元，不滿 100 萬以 100 萬計，失敗的也算 | [計算方式](https://supabase.com/docs/guides/platform/manage-your-usage/edge-function-invocations) |
| 資料庫容量 | 8 GB | 每 GB 0.125 元 | [價目](https://supabase.com/pricing) |
| 檔案儲存 | 100 GB | 每 GB 0.0213 元 | [價目](https://supabase.com/pricing) |
| 流出流量 | 250 GB | 每 GB 0.09 元，函式回應與檔案下載都算 | [計算方式](https://supabase.com/docs/guides/platform/manage-your-usage/egress) |
| 即時連線 | 同時 500 條 | 每 1,000 條 10 元 | [價目](https://supabase.com/pricing) |
| 即時訊息 | 500 萬則 | 每 100 萬則 2.5 元 | [計算方式](https://supabase.com/docs/guides/platform/manage-your-usage/realtime-messages) |
| Cloudflare Workers | 月費 5 元，含 1,000 萬次請求 | 每 100 萬次 0.3 元，流量不另計 | [價目](https://developers.cloudflare.com/workers/platform/pricing/) |
| 推播（FCM） | 免費 | 免費 | [價目](https://firebase.google.com/pricing) |

### 一台電腦一天打幾次後台

門鈴會提早叫醒，所以這是「什麼事都沒發生」時的底量。假設一輪算一次請求；一輪打兩次以上的，實際會更多。次數是 86,400 秒除以間隔。

| 定時工作 | 間隔（秒） | 一天次數 | 間隔寫在哪裡 |
|---|---|---|---|
| 在線回報 | 60 | 1440 | `app/src-tauri/src/relay/presence_loop.rs` |
| 帳號與額度回報 | 300 | 288 | `app/src-tauri/src/lib/setup.rs` |
| 取帳號切換指令 | 60 | 1440 | `app/src-tauri/src/accounts/acct_remote/incoming.rs` |
| 查遠端密碼請求 | 60 | 1440 | `app/src-tauri/src/secret_remote/desktop.rs` |
| 查手機核准的終端請求 | 60 | 1440 | `app/src-tauri/src/view/term_remote.rs` |
| 查觀看請求 | 30 | 2880 | `app/src-tauri/src/view/view_wake.rs` |
| 橋補拉信 | 120 | 720 | `app/src-tauri/src/bridge/core.rs` |
| 橋回報名單 | 60 | 1440 | `app/src-tauri/src/bridge/core.rs` |
| 畫面補拉信 | 120 | 720 | `app/ui/lib/core/core.mjs` |
| 畫面讀名單（看不到時） | 300 | 288 | `app/ui/lib/core/core-timers.mjs` |
| 畫面讀群組（看不到時） | 300 | 288 | `app/ui/pages/list/core-roster.mjs` |
| 畫面讀啟動設定（看不到時） | 300 | 288 | `app/ui/lib/launch/launcher-poll.mjs` |
| 畫面查新設備要不要取代舊設備（看不到時） | 1800 | 48 | `app/ui/pages/list/launch-state.mjs` |

合計一台整天開著的電腦每天 12,720 次。

畫面看得到的時候，電腦另外多打一些；手機只算 App 開著的時候。下表是每小時次數，3,600 秒除以間隔；電腦那一欄只算比上表多出來的部分。

| 看得到時的定時工作 | 間隔（秒） | 手機每小時 | 電腦每小時多 | 間隔寫在哪裡 |
|---|---|---|---|---|
| 在線回報 | 60 | 60 | 0 | `app/src-tauri/src/relay/presence_loop.rs` |
| 讀名單 | 60 | 60 | 48 | `app/ui/lib/core/core.mjs` |
| 讀群組 | 60 | 60 | 48 | `app/ui/pages/list/core-roster.mjs` |
| 讀啟動設定 | 60 | 60 | 48 | `app/ui/lib/launch/launcher-poll.mjs` |
| 補拉信 | 120 | 30 | 0 | `app/ui/lib/core/core.mjs` |
| 查寄出狀態 | 15 | 240 | 240 | `app/ui/lib/core/core.mjs` |
| 拉設備順序 | 120 | 30 | 30 | `app/ui/lib/device/device-sync.mjs` |
| 拉對話釘選 | 120 | 30 | 30 | `app/ui/lib/core/merge-sync.mjs` |
| 拉專案 | 120 | 30 | 30 | `app/ui/lib/core/merge-sync.mjs` |
| 查密碼請求 | 30 | 120 | 0 | `app/ui/lib/notice/secret-ask.mjs` |
| 查終端請求 | 30 | 120 | 0 | `app/ui/lib/term/term-ask.mjs` |
| 查遠端更新狀態 | 300 | 12 | 12 | `app/ui/lib/update/remote-update.mjs` |
| 查新設備要不要取代舊設備 | 600 | 6 | 4 | `app/ui/pages/list/launch-state.mjs` |

合計手機每小時 858 次，電腦畫面看得到時每小時多 490 次。沒有算進去的：

- 有未讀的時候，手機每 15 秒另外同步一次已讀，最多每小時多 240 次。
- 有未讀的時候，電腦畫面看不到也每 60 秒讀一次群組，不是 300 秒，最多每小時多 48 次。
- 查寄出狀態只在有訊息還沒讀到、沒回的時候才打，寄出超過一小時的改成三分鐘以上才查一次；這裡當成一直有剛寄出的，是往多的算。
- 即時連線正常時放慢保底（#6208）預設關著，所以照原本的間隔算；打開之後電腦的底量會變少，另外每十分鐘多一次補漏。

哪些工作會出網路，照 [輪詢盤點](../輪詢盤點-2161.md)。

### 兩種使用方式的估算

都是假設，不是量到的。

| 假設 | 一般使用 | 重度使用 |
|---|---|---|
| 電腦 | 1 台，一天開 8 小時 | 2 台，整天開 |
| 畫面看得到 | 一天 4 小時 | 一天 4 小時 |
| 手機 App 開著 | 一天 1 小時 | 一天 1 小時 |
| 訊息 | 一天 300 則，每則連索引 2 KB | 同左 |
| 附件 | 用滿 #6445 定的整個帳號 2 GB，每個檔案下載一次 | 同左 |
| 後台回應平均大小 | 2 KB | 2 KB |

每 100 位活躍使用者、一個月 30 天：

| 成本來源 | 一般使用 | 重度使用 | 算法 |
|---|---|---|---|
| 每人每天請求 | 7,058 次 | 28,258 次 | 一般：12,720 ÷ 3 ＋ 490 × 4 ＋ 858；重度：12,720 × 2 ＋ 490 × 4 ＋ 858 |
| 100 人每月請求 | 2,117.4 萬次 | 8,477.4 萬次 | 上一列 × 30 × 100 |
| 函式呼叫 | 40.00 美元 | 166.00 美元 | 減 200 萬次，不滿 100 萬進位，每 100 萬次 2 元 |
| 入口轉發（Workers） | 8.35 美元 | 27.43 美元 | 月費 5 元，加上超過 1,000 萬次的部分 |
| 附件儲存 | 2.13 美元 | 2.13 美元 | 200 GB 減 100 GB |
| 流出流量 | 0 美元 | 10.76 美元 | 附件 200 GB 加後台回應（一般 42.35 GB、重度 169.55 GB），減 250 GB |
| 資料庫容量 | 0 美元 | 0 美元 | 每人 300 × 2 KB × 90 天 ＝ 54 MB，100 人 5.4 GB，在 8 GB 內 |
| 即時連線與訊息 | 0 美元 | 0 美元 | 每台設備一條，最多 300 條；每則信算敲鈴 1 次加 2 台收到，一個月 270 萬則 |
| 推播 | 0 美元 | 0 美元 | FCM 不收費 |
| 念出訊息 | 併在上面 | 併在上面 | 每人一天 20 次，100 人一個月 6 萬次，不到請求量的 1% |
| 月費底 | 25.00 美元 | 25.00 美元 | Supabase Pro |
| 合計 | 75.48 美元 | 231.32 美元 | 平均每人 0.75 與 2.31 美元 |

### 哪一項最先碰到方案含量

| 項目 | 一般使用幾人就用完 | 重度使用幾人就用完 |
|---|---|---|
| 函式呼叫 200 萬次 | 約 9 人 | 約 2 人 |
| Workers 1,000 萬次 | 約 47 人 | 約 11 人 |
| 檔案儲存 100 GB（每人用滿 2 GB） | 50 人 | 50 人 |
| 流出流量 250 GB | 約 103 人 | 約 67 人 |
| 資料庫 8 GB | 約 148 人 | 約 148 人 |
| 即時連線 500 條 | 250 人 | 約 166 人 |

最先碰到的是函式呼叫次數，不是容量。這個成本跟「幾台設備開著」成正比，跟聊了多少關係不大。

### 對上限的意思

- 設備數影響最大。一台整天開著的電腦每月約 38 萬次請求，函式呼叫加入口轉發，超出含量後約 0.88 美元。#6445 定了每個帳號都是 40 台、而且免費：10 台全部整天開著每月約 8.78 美元，40 台全部整天開著約 35.11 美元，這筆沒有收入對應。這是最壞情況，而且是把每一台都當成電腦版算；雲端代理的節奏不同，沒有算。
- 附件容量影響小。現在每台設備 500 MB、最多 40 台，一個帳號最多 20 GB；100 個帳號都用滿是 2,000 GB，儲存 40.47 美元，每個檔案下載一次的流量 157.50 美元。流量比儲存貴，下載次數比容量重要。#6445 定的整個帳號合計 2 GB（#6718 要改）比現在少，100 個帳號都用滿是上表的 200 GB。
- 訊息保存影響最小。同樣假設下，每人一年約 219 MB。#6445 定的伺服器留兩年（#6720 要改，現在還是 90 天），累積滿兩年時每人約 438 MB，100 人 43.8 GB，超出含量的部分每月約 4.48 美元，之後不再增加。
- 念出訊息用的是微軟 Edge「大聲朗讀」的非公開介面，`cloudflare/edge-tts/README.md` 寫明「僅個人用」、沒有服務條款保證。放進收費方案之前，這一項要另外處理，成本數字不能代表換成正式語音服務之後的價錢。

### 估不出來的，缺的是哪個數字

| 項目 | 缺什麼 |
|---|---|
| 資料庫主機大小 | 每次請求用多少運算；底量一般使用約每秒 25 次（集中在 8 小時）、重度約 33 次，最小的主機夠不夠要實測 |
| 後台回應平均大小 | 名單類回應的實際大小；每差 1 KB，100 人每月差 21.17 GB（一般）或 84.77 GB（重度） |
| 即時訊息 | 名單變動敲鈴的次數；上面只算了信件的敲鈴 |
| 念出訊息的流量 | 每段語音的檔案大小 |
| 縮圖占的資料庫容量 | 每人每月傳幾張照片；單張縮圖上限 12,000 字，存在資料庫 |
| 實際使用方式 | 每人平均幾台設備、一天開幾小時。每日入口請求量已有現成檢查（`.github/workflows/asn-relay-usage-daily.yml`），由有權限的人對照，這裡不寫數字 |

目前程式裡的限制：附件每台設備 500 MB、其中 AI 300 MB（`supabase/functions/_shared/attachments.ts`；還沒合併的 PR #6765 會把這兩個數字搬到資料庫的設定，值不變），附件 30 天（`supabase/migrations/20261020000500_attachments.sql`），訊息 90 天（`supabase/migrations/20261020000400_relay_purge_90d.sql`），設備 40 台、其中雲端代理 30（`supabase/migrations/20261221400000_limit_tables.sql`），念出每分鐘 12 次、每小時 120 次（`supabase/functions/_shared/tts.ts`）。

## 四、市場價格（#6431）

只並排，不下「該訂多少」的結論。價格都取自官方價目頁，原幣別照寫、沒有換算。沒寫「年繳」的是月繳價。

| 產品 | 性質 | 免費版給到哪 | 付費級距與每人每月價格 | 依什麼計 | 新台幣定價 | 官方連結 | 查的日期 |
|---|---|---|---|---|---|---|---|
| Slack | 團隊通訊 | 訊息保留 90 天、最多 10 個應用程式、只能一對一語音與跨公司對話 | Pro 8.75 美元（年繳 7.25）；Business+ 18 美元（年繳 15）；Enterprise+ 洽業務 | 人數 | 價目頁只有美元 | [價目](https://slack.com/pricing) | 2026-12-23 |
| Microsoft Teams | 團隊通訊 | 有免費版，內容未確認 | Teams 基本版 130 元；Microsoft 365 商務基本版 225 元（都是年繳、未稅新台幣） | 人數 | 有 | [台灣價目](https://www.microsoft.com/zh-tw/microsoft-teams/compare-microsoft-teams-business-options-b) | 2026-12-23 |
| LINE WORKS | 團隊通訊 | 30 人、共用空間 5 GB、稽核紀錄 2 週 | スタンダード 540 日圓（年繳 450）；アドバンスト 960 日圓（年繳 800），都未稅。聊天保存最長 10 年是另外加購，360 日圓（年繳 300） | 人數，保存年限另計 | 未確認，查到的是日本價目 | [日本價目](https://line-works.com/line-works/pricing/) | 2026-12-23 |
| Notion | 文件協作加 AI 助理 | 單檔 5 MB、頁面歷史 7 天、AI 只有試用額度 | Plus 10 美元；Business 20 美元，含每人每月固定的 AI 點數；Enterprise 洽業務 | 人數，AI 點數可加購 | 價目頁只有美元 | [價目](https://www.notion.com/pricing) | 2026-12-23 |
| Warp | 終端機加 AI 代理 | 10 個座位，AI 用多少付多少 | Build 20 美元；Business 每人 50 美元；Max 200 美元。頁面另列一組較低的 18、45、180 美元，沒標明是年繳 | 個人月費或人數，再加 AI 用量 | 價目頁只有美元 | [價目](https://www.warp.dev/pricing) | 2026-12-23 |
| Omnara | 代理管理平台 | 平台不收費；自備模型金鑰與機器不收費，也可以自己架 | 用它代付的模型與機器時照用量，另加 5% 服務費；企業支援另計 | 用量 | 首頁沒有 | [官網](https://www.omnara.com/) | 2026-12-23 |
| Tailscale | 遠端連自己的設備 | 6 人、個人設備數不限 | Standard 8 美元；Premium 18 美元；Enterprise 洽業務 | 人數 | 價目頁只有美元 | [價目](https://tailscale.com/pricing) | 2026-12-23 |
| RustDesk | 遠端操作設備 | 開源版免費 | Individual 每月 11.88 美元（1 人、20 台設備）；Basic 23.88 美元（10 人、100 台）；Customized 23.88 美元起，加人每人 1.2 美元、加設備每台 0.12 美元，加購只列在這個方案。都是年繳 | 整組月費，內含人數與設備數 | 價目頁只有美元 | [價目](https://rustdesk.com/pricing) | 2026-12-23 |
| ASN 母單草案 | 團隊通訊加代理協作 | 自己的設備與夥伴、加好友聊天、小群組 | 專業版約 300 元；團隊版約 250 元（新台幣） | 專業版依帳號、團隊版依人數 | 草案已作廢，留著對照；定案是 ASN 全部免費，只有 LINE 加購每月 600、3,000、6,000 元（#6445，2026-12-30） | [#2995](https://github.com/Yooliang/asn/issues/2995) | 2027-01-01 |

### 跟「用上限分級」有關的寫法

定案前的方向是用可調的上限來分方案，這幾家的做法可以對照：

- 用訊息保留時間分：Slack 免費版 90 天、付費不限。ASN 現在也是 90 天。LINE WORKS 把長期保存做成另外加購。
- 用設備數分：RustDesk 直接把設備數寫進級距；要單獨加購設備，得選 Customized 方案。Tailscale 的免費版不限個人設備數，改用人數分。
- 用容量分：Notion 用單檔大小與總空間，Microsoft Teams 基本版每人 10 GB，LINE WORKS 免費版 5 GB。
- AI 費用：Warp 與 Omnara 都讓使用者用多少付多少；Omnara 在使用者自備金鑰時不收費，跟草案「不抽 AI 用量」相近。

ASN 草案的團隊版是「多位管理員、交辦與審核紀錄、統一管理設備」，草案整份已由 #6445 的定案取代，上表的 250 元只是照抄草案。

## 五、金流商（#6435）

只比較，不選、不申請。查的日期都是 2026-12-23。單上原本有第四類「不接金流、先人工收款」，擁有者同一天決定不做手動收款（#6454），所以不列。比較之後，擁有者 2026-12-30 選了綠界（#6454），送件是 #6461。

| 類別 | 金流商 | 台灣公司能不能申請 | 手續費 | 定期扣款與升降級 | 退款 | 電子發票 | 付款結果怎麼通知後台 | 卡號是否完全不經 ASN |
|---|---|---|---|---|---|---|---|---|
| 台灣本地 | 綠界 ECPay | 可以，公司行號、法人、團體都能申請。[服務說明](https://support.ecpay.com.tw/26291/) | 一般賣家：國內信用卡 2.75%、每筆最低 5 元，另加每筆 1 元訂單處理費。特約賣家：1.85%～2.75%，設定費 5,000 元、一年 13,000 元，國外卡才收得到（3.5%～3.8%）。未稅。[費率](https://www.ecpay.com.tw/Business/payment_fees) | 支援。每期金額固定，程式只能補授權或停用，停用後不能恢復；扣款失敗累計達六次就自動取消後續扣款，從第二次扣款起算（第一次不算），補授權失敗也算進去；官方沒有寫要「連續」。第一次授權就失敗的，那張訂單不會排程，要重新建立。改金額要在它的後台人工改，只開放特約賣家。所以用程式升降級等於停掉舊的、請使用者重新刷一次。一般賣家能不能用定期定額，未確認。[定期定額](https://developers.ecpay.com.tw/2868/)、[訂單作業](https://developers.ecpay.com.tw/12136/)、[管理說明](https://support.ecpay.com.tw/16214/) | 有程式介面，可部分退；綠界帳戶餘額不夠時退不了，要先留餘額。手續費退不退未確認。[請退款](https://developers.ecpay.com.tw/35642/)（副本 2026-10-21） | 自家有，可用程式開立、作廢、折讓。設定費 3,600 元，每年 2 萬張原價 6,000 元，2026-12-31 前新申請的第一期 0 元。未稅。[發票費用](https://www.ecpay.com.tw/Business/invoice_fee/)、[開立發票](https://developers.ecpay.com.tw/7896/) | 由它的主機呼叫後台網址，帶檢查碼；第一期與之後各期是兩個不同的網址。每期只通知一次，漏接要自己用查詢介面補。[結果通知](https://developers.ecpay.com.tw/5631/)（副本 2026-10-25） | 是，依文件是把使用者導到綠界的付款頁。這是從流程看出來的，沒有明文一句。[定期定額](https://developers.ecpay.com.tw/2868/) |
| 台灣本地 | 藍新 NewebPay | 可以，依台灣法律登記的公司、商號、法人。[企業申請](https://www.newebpay.com/company/company_procedures/add_company)（2026-12-26 重讀過） | 國內信用卡 2.8%、國外卡 3.5%，含稅；頁面沒列年費與設定費。[費率](https://www.newebpay.com/website/Page/content/service_fare) | 有「信用卡定期定額」，頁面寫適用每月固定金額。能不能改金額未確認。[信用卡服務](https://www.newebpay.com/website/Page/content/service_creditcard) | 先從藍新帳戶餘額退，不夠的部分不辦；交易手續費不退。部分退款未確認。[服務條款](https://www.newebpay.com/website/Page/content/new_service_policy)（2026-12-26 重讀過） | 另外申請 ezPay 電子發票，有程式介面，可開立、作廢、折讓。設定費 3,000 元，年費 6,000 元起，或 3,000 張 4,500 元，含稅。[ezPay](https://inv.ezpay.com.tw/) | 未確認，技術手冊的下載頁讀不到內容。[手冊下載頁](https://www.newebpay.com/website/Page/content/download_api) | 未確認，同左 |
| 台灣本地 | TapPay | 未確認，價目頁有台灣版，沒列申請條件。[價目](https://www.tappaysdk.com/taiwan-zhtw/help/pricing) | 國內卡 2.75%、國外卡 3.5%，另加每筆 0.3% 閘道費；開辦費 5,000 元、年費 11,000 元。未稅。[價目](https://www.tappaysdk.com/taiwan-zhtw/help/pricing) | 不代管。它給一組代替卡號的代碼，週期與金額由我們自己排程呼叫，所以升降級最自由，續扣、重試都要自己做。[進階功能](https://docs.tappaysdk.com/tutorial/zh/advanced.html) | 有程式介面，可部分退，分期除外。手續費退不退未確認。[後端文件](https://docs.tappaysdk.com/tutorial/zh/back.html) | 未確認 | 交易完成後呼叫我們給的網址。[進階功能](https://docs.tappaysdk.com/tutorial/zh/advanced.html) | 未確認。卡號在前端由它的程式換成一次性代碼，後台只拿到代碼；但輸入卡號的畫面在我們的頁面裡，那一格由誰提供沒查到明文。[後端文件](https://docs.tappaysdk.com/tutorial/zh/back.html) |
| 國際訂閱 | PayPal | 可以，有台灣的商家費率頁。[台灣商家費率](https://www.paypal.com/tw/business/paypal-business-fees?locale.x=en_TW)（2026-05-28 更新，副本 2026-10-06） | 收台灣以外的付款 4.4% 加固定費 10 元新台幣；換匯另計 3% 上下。同左連結 | 支援，可在同一產品的方案之間升降級，用 PayPal 帳號付的要使用者重新同意。台灣帳號能不能用訂閱功能未確認。[改方案](https://developer.paypal.com/docs/subscriptions/customize/revise-subscriptions/) | 可退，原本收的手續費不退。[台灣商家費率](https://www.paypal.com/tw/business/paypal-business-fees?locale.x=en_TW) | 未確認 | 有訂閱與退款的事件通知。[事件清單](https://developer.paypal.com/api/rest/webhooks/event-names)（副本 2026-10-26） | 用 PayPal 帳號付款時由使用者登入 PayPal 操作；直接刷卡的做法未確認 |
| 國際訂閱 | Stripe | 不能直接申請，支援國家清單沒有台灣。[支援地區](https://stripe.com/global) | 未確認，不能申請就沒有往下查 | 未確認，同左 | 未確認，同左 | 未確認，同左 | 未確認，同左 | 未確認，同左 |
| 代為銷售 | Paddle | 不支援的賣方國家清單沒有台灣，沒有明文寫台灣可以；撥款到台灣的方式未確認。[支援國家](https://www.paddle.com/help/start/intro-to-paddle/which-countries-are-supported-by-paddle) | 每筆 5% 加 0.5 美元，沒有月費；單價低於 10 美元的要另外談。[價目](https://www.paddle.com/pricing) | 支援，由它代管，升降級可按剩餘天數計算差額。[升降級](https://developer.paddle.com/build/subscriptions/replace-products-prices-upgrade-downgrade/) | 可全退或部分退，多數要 Paddle 核准。[退款](https://developer.paddle.com/build/transactions/create-transaction-adjustments/) | 賣方是 Paddle，各地銷售稅由它申報；會不會開台灣統一發票未確認。[價目](https://www.paddle.com/pricing) | 有事件通知，帶簽章可核對。[簽章核對](https://developer.paddle.com/webhooks/about/signature-verification/) | 付款在 Paddle 的結帳畫面；明文未確認 |
| 代為銷售 | Lemon Squeezy | 不能，已停收新申請，2027-03-31 前全部商店要搬走；它指定的接手服務 Stripe Managed Payments，支援的營業地點沒有台灣。[停止營運說明](https://docs.lemonsqueezy.com/migration/faq)、[接手服務的資格](https://docs.stripe.com/payments/managed-payments/eligibility) | 不適用，已停收 | 不適用，已停收 | 不適用，已停收 | 不適用，已停收 | 不適用，已停收 | 不適用，已停收 |

### 三檔月費大約各被收多少

三檔是 #6445 定的每月 600、3,000、6,000 元。用上表費率算的，只算國內信用卡，不含發票費用，單位是新台幣。

| 金流商 | 600 元 | 3,000 元 | 6,000 元 | 算法 | 每年固定費用 |
|---|---|---|---|---|---|
| 綠界一般賣家 | 約 18.3 元 | 約 87.6 元 | 約 174.3 元 | 金額 × 2.75% × 1.05 ＋ 1 | 0 元 |
| 藍新 | 16.8 元 | 84 元 | 168 元 | 金額 × 2.8% | 0 元 |
| TapPay | 約 19.2 元 | 約 96.1 元 | 約 192.2 元 | 金額 × 3.05% × 1.05 | 11,000 元，第一年另加 5,000 元，未稅 |
| Paddle | 30 元加 0.5 美元 | 150 元加 0.5 美元 | 300 元加 0.5 美元 | 金額 × 5% ＋ 0.5 美元（匯率沒查） | 0 元 |

### 整理

- 三類裡，台灣公司確定能申請、有定期扣款、也能開電子發票的是綠界與藍新。
- PayPal 的台灣說明頁寫，它目前只支援付款給「registered outside of Taiwan」的帳號。照這句，台灣的客戶付不了用台灣帳號收款的 ASN。[付款說明](https://www.paypal.com/tw/cshelp/article/how-do-i-send-payments-help293?locale.x=en_TW)
- 選綠界要先知道的限制，影響到已經開好的單：升降級不能只改金額（#6726）；扣款失敗累計六次就取消，補授權失敗也計次，重試不能無限做（#6726）；每期只通知一次，要有補查（#6725）；退款要留餘額（#6728）；發票另外申請（#6727）。
- 送件前要直接問金流商的三件事：一般賣家能不能用定期定額、退款時手續費退不退、升降級能不能用程式改金額。

## 六、方案功能對照（#6438）

對照的是母單原本的草案，草案已由 #6445 的定案取代（2026-12-30：ASN 全部免費，只有 LINE 加購要付費），所以「草案放在」和「要依方案開關時的判斷點」兩欄只留著對照，不再照著做；「現在主線有沒有」仍然有用。第二張表對照五項全站上限：現在是多少、定案要改成多少。以主線 `a36c433c3`（2027-01-01）的程式為準；「有」與「沒有」都是讀程式確認的，推測的另外標明。

### 草案功能

| 功能 | 草案放在 | 現在主線有沒有 | 對應開著的單 | 要依方案開關時的判斷點 |
|---|---|---|---|---|
| 自己的設備與夥伴 | 免費 | 有。建節點（`supabase/migrations/20261221400000_limit_tables.sql`）、夥伴名冊（`supabase/migrations/20261022000100_partner_id.sql`）、設備頁（`app/ui/lib/device/device-tree.mjs`） | 上限可調：#6721（夥伴） | 不用開關，只看上限；後台在建節點、開夥伴時擋 |
| 加好友聊天 | 免費 | 部分。可以用邀請連結把人加進對話或群組（`supabase/functions/_shared/groups.ts`），沒有好友名單，也沒有跨帳號的一對一 | #213、#6389 | 免費功能，不用開關 |
| 小群組 | 免費 | 有。每個群組預設最多 30 個成員、真人最多 10 位（`supabase/migrations/20261023170000_groups_p1a_schema.sql`、`supabase/migrations/20261227530000_left_confirm_closed_invite.sql`） | 沒有要改上限的單 | 免費功能，不用開關；多小算「小」就是現在這兩個數字 |
| 被邀請的客人 | 免費 | 有。用邀請連結加入（`supabase/functions/_shared/groups.ts`），不分級別，能請別人的 AI 做多少看詢問卡與執行卡的張數（`supabase/functions/_shared/card_quota.ts`）；從 LINE 進來的入口程式在，要設定網域才會打開（`supabase/functions/_shared/liff_login.ts`） | #4403、#4404、#4411 | 永遠免費，只要確定客人不會被算進付費人數 |
| 客戶入口 | 專業版 | 部分。LINE 裡的入口已有後台登入與網頁（`supabase/functions/_shared/liff_login.ts`、`site_liff/build.mjs`），預設關；沒有 LINE 的客戶用完整網頁版登入再貼邀請碼，不另做入口（擁有者 2026-12-24 定，#2993 已關） | #4373、#4411、#1751 | 後台動作：建立 LINE 邀請時看邀請人的方案；畫面：邀請選項變灰並說明 |
| 更多外部成員 | 專業版 | 沒有依帳號調整的做法。群組上限存在 `relay.rooms` 的 `member_cap`，真人 10 位寫死在建立與接受邀請的函式（`supabase/migrations/20261227530000_left_confirm_closed_invite.sql`） | 沒有 | 後台動作：接受邀請與加 AI 時看主持人的方案；畫面：滿了要說明 |
| 紀錄與檔案長期保存 | 專業版 | 沒有。訊息一律 90 天（`supabase/migrations/20261020000400_relay_purge_90d.sql`）、檔案一律 30 天（`supabase/migrations/20261020000500_attachments.sql`） | #6719、#6720 | 不是開關，是天數：上傳時算到期日，清理工作讀設定 |
| 每人用量上限與報表 | 專業版 | 上限部分有：外人對每位 AI 有詢問卡 10 張、執行卡 3 張的預設（`supabase/functions/_shared/card_quota.ts`），張數用完就叫不醒；不走卡片的叫醒每位 AI 每群每小時 10 次、跨群 30 次（`supabase/migrations/20261228682000_card_wake_hour.sql`）。報表沒有：現有用量只算自己的夥伴，不分是誰問的（`app/ui/lib/usage/usage-model.mjs`） | 沒有，等 #6448 | 上限不必看方案；報表是新畫面，看方案決定顯示或變灰 |
| 多位管理員 | 團隊版 | 沒有。群組成員的欄位允許管理員，但沒有指派的動作與畫面（`supabase/migrations/20261023170000_groups_p1a_schema.sql`）；帳號層只有一位擁有者 | #2992（只有群組，掛在「之後」） | 後台動作：指派管理員時看方案 |
| 交辦與審核紀錄 | 團隊版 | 部分。後台分別留有開夥伴（`supabase/functions/_shared/launch.ts`）、操作夥伴（`supabase/functions/_shared/partner_ops.ts`）、群組確認（`supabase/migrations/20261023170000_groups_p1a_schema.sql`）、帳號動作（`supabase/migrations/20261021030000_account_login.sql`）的紀錄；沒有可以查的整合頁面 | 沒有 | 畫面：紀錄頁看方案顯示或變灰；後台讀取動作也要擋 |
| 統一管理設備 | 團隊版 | 自己帳號底下的有：設備頁、遠端更新（`app/ui/lib/update/remote-update.mjs`）、遠端開夥伴。跨帳號、一個團隊一起管的沒有 | 沒有 | 要先有「團隊」這個資料，才有地方判斷；目前沒有 |

### 五項全站上限

定案是大家同一組，所以能不能對單一帳號調，已經不是收費要用的，只在要擋濫用時用得到。

| 上限 | 現在的值 | 定案的值（#6445） | 能不能對單一帳號調 | 開著的單 |
|---|---|---|---|---|
| 設備 | 40 台，其中雲端代理 30 | 40 台，不用改 | 可以，先看帳號的覆寫、再看全站預設（`supabase/migrations/20261221400000_limit_tables.sql`） | 沒有 |
| AI 夥伴 | 沒有上限 | 不限，不用改 | 不行，還沒有這一項；還沒合併的 PR #6765 會加上，預設不限 | #6721 |
| 上傳空間 | 每台設備 500 MB，其中 AI 300 MB | 整個帳號合計 2 GB | 不行，寫死在 `supabase/functions/_shared/attachments.ts`；還沒合併的 PR #6765 會改成可以，但還是每台設備各算 | #6718 |
| 檔案保存 | 30 天 | 30 天，不用改 | 不行，是欄位預設值（`supabase/migrations/20261020000500_attachments.sql`）；還沒合併的 PR #6765 會改成可以 | #6719 |
| 訊息保存 | 90 天 | 伺服器留兩年，畫面看得到最近一年 | 不行，寫在每日清理工作（`supabase/migrations/20261020000400_relay_purge_90d.sql`）與讀歷史的函式裡 | #9050、#9051、#6720 |

### 後台有沒有「這個帳號是什麼方案」

沒有。`supabase/migrations/` 沒有任何記錄 ASN 方案、訂閱或付款的資料表或欄位，`supabase/functions/relay/index.ts` 也沒有依方案的判斷。要新做的是 #6716，記的是 LINE 加購買了哪一檔。還沒合併的 PR #6765 加的是「上限」的設定，也不記帳號是什麼方案。

容易看錯的一處：`relay.asn_user_accounts` 有一欄 `plan`（`supabase/migrations/20261029100000_acct_roster.sql`），記的是使用者在 AI 廠商那邊的訂閱方案，不是 ASN 的方案，不能拿來用。

### 方案開關能不能沿用現有的能力表

不能。[唯一出口](../唯一出口.md)「判斷這個平台有沒有某項能力」那一列管的是電腦、手機、網頁各做得到什麼：三張固定的表，入口檔載入時就決定，同一個人在不同平台答案不同。方案是跟著帳號走的，付款或到期當下就會變，而且要由後台擋，只在畫面變灰擋不住。

- 上限不用新出口，全站的和 LINE 加購各檔的都是。同一份文件已登記「每個帳號能建幾個節點」那一列，也就是全站預設加帳號覆寫、只走 `asn_relay_limit_set` 改值；#6718 到 #6722 都寫明沿用它。
- 要是改回草案那種一項一項的功能開關，就要新登記一類出口（帳號的方案有沒有某項功能，由後台回答、三個平台共用同一份）。這是判斷，沒有新增；要做時先列給領隊。
