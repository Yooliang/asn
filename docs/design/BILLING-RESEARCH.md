# 收費模式調查（#2995）

狀態：只是調查，不選方案、不下「該訂多少」的結論。決定在各張待擁有者決定的單。各節分別由 #6419、#6423、#6427、#6431、#6435、#6438 寫入。

讀這份之前先知道三件事：

- **查的日期都是 2026-12-23**，只用官方來源。查的工具有時拿到保存的副本，副本比查的日期舊超過一週的，在那一格寫明副本日期。查不到的寫「未確認」。
- **條款只做摘要、引用很短的一句，不是法律意見。** 條款與價格會改，定案前要再打開連結看一次。
- **方向照擁有者 2026-12-23 的決定**：不做手動收款，金流進 0.9（#6454）；方案用可調的上限分級，不為收費另做一批新功能（#6445）；第一版只在電腦與網頁收款（#6457）。母單草案的級距與價格仍未核可。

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
| MiniMax | 未確認 | 條文沒寫清楚 | 總條款只要求保管好登入資料，沒有共用或轉賣的句子；開放平台自己的條款與付費協議讀不到內文，未確認。M Plan 問答寫「M Plan is designed for individual, interactive developer use」，看不出來的是「individual」指一個人付費，還是只准回答一個人的問題。同公司另一項產品 MiniMax Code 的訂閱條款明文不准把帳號借給或分享給別人，適不適用 M Plan 沒寫 | 依用量盤點，ASN 對這一家只讀帳號額度，沒有它自己的視窗；要用它回答別人之前先把讀不到的那兩份看完 | [總條款](https://www.minimax.io/terms-of-service-v2.html)（2026-04-15 更新，副本 2026-10-26）、[M Plan 問答](https://platform.minimax.io/docs/m-plan/faq)（副本 2026-10-27）、[MiniMax Code 訂閱條款](https://code.minimax.io/doc/en/payment-policy.html)、[讀不到內文的開放平台條款](https://platform.minimax.io/protocol/terms-of-service) | 2026-12-23 |

### 整理

- 把帳號交給別人、或把個人訂閱拿去轉賣：Claude、Codex、Gemini、Grok 四家的條文都寫了不行。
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
- 在 App Store 這邊，如果 iPhone App 裡看得到、用得到在網頁買的付費方案，3.1.3(b) 會要求 App 內也能買。方案改用上限分級（設備數、容量、保存天數）之後，付費帳號在 iPhone 上登入就會用到較高的上限，算不算「在別處買的功能」，條文沒有針對這種情況的說明。0.8 還沒有付費方案，碰不到；0.9 開始收費前要在 #6457 再看一次。
- 3.1.3(c) 對只直接賣給公司行號的 App 另有放寬，但同一條寫明個人、單人使用要走內購，個人付費方案不適用。
- 遠端操作電腦的審查條件在 4.2.7，由 #6392 調查，這裡不寫。
