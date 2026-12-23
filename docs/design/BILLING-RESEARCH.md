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
