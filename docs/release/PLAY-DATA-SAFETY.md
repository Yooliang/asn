# Google Play 資料安全表單：答案草稿（#6484）

- **狀態**：草稿。還沒登入商店後台，也沒有提交。送審由擁有者在 #6490 做，送出前要擁有者確認。
- **範圍**：只寫安卓版 ASN（`tw.yooliang.asn`）會從手機送出去的資料。電腦版、網頁版自己送的資料不算在這份表單裡。
- **程式版本**：對照主線 `464218b3bb486d8cf3c040f44f9172e772c9776e`（0.4.19）。
- **政策版本**：對照 `site_official/public/privacy.html` 生效日期 2026 年 12 月 26 日那一版，加上 #6465 新增的兩段（手機版的語音輸入與通話、手機的本人驗證；擁有者 2026-12-27 聽過重點後同意）。用 LINE 登入那一段是 #7149 寫的，手機版沒有 LINE 登入，不影響這份表單。下面寫「政策第幾節」都指這一頁。
- **標記**：「程式」是讀過程式確認的；「判斷」是照官方定義推論、需要人點頭的，集中列在第六節。

## 一、官方來源（2026-12-23 查）

| 來源 | 用來查什麼 |
|---|---|
| [Play 管理中心說明：資料安全專區](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en) | 填寫步驟、資料類型、用途、「收集」與「分享」的定義和例外 |
| [同一頁提供的官方範例檔](https://storage.googleapis.com/support-kms-prod/b5v9It2EgwrgyY1gPFVB3jPUypc5lL3oNg2G) | 每一題的英文原文與選項（CSV，2,207 行） |
| [Play 管理中心說明：帳號刪除規定](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en) | 帳號刪除的入口與連結要求 |
| [Firebase：Play 資料揭露](https://firebase.google.com/docs/android/play-data-disclosure)（頁面標示 2026-12-18 更新） | 推播元件自動收集什麼 |

**題目原文有兩處要在後台核對**：
1. 官方範例檔比說明頁舊，沒有「建立帳號的方式」和「刪除帳號連結」這幾題。說明頁只說有這些題、沒有列出原文，所以第二節第 4 到 6 題的題目是照意思寫的。
2. 範例檔的幾個類型名稱和說明頁不同（例如範例檔的 Page views and taps in app，說明頁叫 App interactions）。下面用說明頁的名稱。

官方定義摘要（填答時用這幾條判斷）：
- **收集**：資料從 App 傳出手機，包含 App 內的元件傳的。只在手機上處理、不傳出去的不算；端對端加密、連開發者都讀不到的也不算。
- **分享**：把收集的資料交給第三方，**包含在同一支手機上交給另一個 App**。不算分享的例外：替開發者處理資料的服務供應商、法律要求、使用者自己主動做而且合理預期會交出去的動作、已經完全匿名的資料。
- **必要或選用**：所有使用者都能選擇不提供，才能填選用。

## 二、資料收集與安全性

| 題 | 題目 | 草稿答案 | 依據 |
|---|---|---|---|
| 1 | App 是否收集或分享規定類型的使用者資料（Does your app collect or share any of the required user data types?） | 是 | 政策第一節；第三節的表 |
| 2 | 收集的資料傳輸時是否全部加密（Is all of the user data collected by your app encrypted in transit?） | 是 | 程式：預設後台與備援都是 HTTPS（`app/src-tauri/src/device/identity.rs` 的 `DEFAULT_URL`、`LEGACY_URL`），即時頻道是 WSS；正式版關掉明文連線（`app/src-tauri/gen/android/app/build.gradle.kts` 的 `usesCleartextTraffic` 是 `false`）。Firebase 說明頁寫明傳輸用 HTTPS。政策第六節 |
| 3 | 是否提供使用者要求刪除資料的方式（Do you provide a way for users to request that their data is deleted?） | 是 | 政策第七節：來信要求查詢、更正、刪除資料或刪除帳號 |
| 4 | App 支援哪些建立帳號的方式 | OAuth（用 Google 或 GitHub 登入，第一次登入就會建立帳號） | 程式：`app/src-tauri/src/accounts/auth/pkce_loopback.rs` 的 `PROVIDERS` 只有 google 與 github。手機版沒有 LINE 登入，也沒有自設密碼 |
| 5 | 刪除帳號的連結 | **還不能定案**。暫填 `https://myasn.app/privacy`（第七節寫了來信刪除帳號） | 官方規定能在 App 裡建立帳號，就要在 App 裡也能刪除帳號，另外要有網頁入口；若用隱私權政策當入口，刪除那一段要能直接跳到。主線查不到 App 內刪除帳號的功能，所以**現況還不符合規定**。入口與刪除方式等 #6471、#6474、#6478、#6481 |
| 6 | 是否能只要求刪除部分資料、不刪帳號 | 是，連結同第 5 題 | 政策第七節寫明可以要求刪除「與你有關的資料」，不限刪除帳號 |
| 7 | 獨立安全審查（選填標章） | 不填 | 查不到 ASN 做過官方認可的行動 App 安全審查 |
| 8 | 家庭政策承諾（選填標章） | 不填 | 只給以兒童為對象的 App。政策第八節寫明並非針對兒童設計 |
| 9 | 印度統一支付介面標章（選填） | 不填 | App 裡沒有付款功能 |

## 三、資料類型：38 項逐一作答

「分享」全部填否的理由寫在第五節。

| # | 類別 | 資料類型 | 收集 | 依據 |
|---|---|---|---|---|
| 1 | 個人資訊 | 姓名（Name） | 是 | 登入服務給的顯示名稱、自己改的名字。政策第一節；`supabase/functions/_shared/account.ts` 的 `account_name` |
| 2 | 個人資訊 | 電子郵件地址（Email address） | 是 | 登入服務給的電子郵件。政策第一節；`docs/AUTH.md` |
| 3 | 個人資訊 | 使用者編號（User IDs） | 是 | 登入後的帳號代號。`docs/AUTH.md` |
| 4 | 個人資訊 | 地址（Address） | 否 | 沒有這種欄位 |
| 5 | 個人資訊 | 電話號碼（Phone number） | 否 | 沒有這種欄位，也沒有電話權限 |
| 6 | 個人資訊 | 種族與族裔（Race and ethnicity） | 否 | 沒有這種欄位 |
| 7 | 個人資訊 | 政治或宗教信仰（Political or religious beliefs） | 否 | 沒有這種欄位 |
| 8 | 個人資訊 | 性傾向（Sexual orientation） | 否 | 沒有這種欄位 |
| 9 | 個人資訊 | 其他個人資訊（Other info） | 否 | 沒有生日、性別這類欄位 |
| 10 | 財務資訊 | 付款資訊（User payment info） | 否 | 沒有付款功能 |
| 11 | 財務資訊 | 購買記錄（Purchase history） | 否 | 沒有付款功能 |
| 12 | 財務資訊 | 信用評分（Credit score） | 否 | 沒有這種欄位 |
| 13 | 財務資訊 | 其他財務資訊（Other financial info） | 否 | 沒有這種欄位 |
| 14 | 位置 | 大概位置（Approximate location） | 否 | 沒有位置權限；連線位址只用來限流，不推算位置（`supabase/functions/_shared/client_ip.ts`） |
| 15 | 位置 | 精確位置（Precise location） | 否 | 沒有位置權限 |
| 16 | 網頁瀏覽 | 瀏覽記錄（Web browsing history） | 否 | 連結交給手機的瀏覽器開，App 不記錄瀏覽了哪些網頁 |
| 17 | 訊息 | 電子郵件內容（Emails） | 否 | 不讀手機的信箱 |
| 18 | 訊息 | 簡訊（SMS or MMS） | 否 | 沒有簡訊權限 |
| 19 | 訊息 | 其他 App 內訊息（Other in-app messages） | 是 | 對話與群組訊息，後台存 90 天。政策第一節、第四節；`supabase/migrations/20261020000400_relay_purge_90d.sql` |
| 20 | 相片與影片 | 相片（Photos） | 是 | 傳出的照片與縮圖、設備大頭貼。政策第一節；`app/ui/lib/chat/chatpane/pane-photo.mjs` |
| 21 | 相片與影片 | 影片（Videos） | 否 | 能傳的檔案類型沒有影片（`app/ui/lib/photo/photo.mjs` 的 `FILE_TYPES`） |
| 22 | 音訊檔案 | 語音或錄音（Voice or sound recordings） | 否（判斷甲） | App 只把麥克風交給手機系統的辨識服務，不拿錄音也不上傳（`app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/CallVoice.kt`）。政策第二節「手機版的語音輸入與通話」 |
| 23 | 音訊檔案 | 音樂檔案（Music files） | 否 | 能傳的檔案類型沒有音樂 |
| 24 | 音訊檔案 | 其他音訊檔案（Other audio files） | 否 | 能傳的檔案類型沒有音訊 |
| 25 | 健康與健身 | 健康資訊（Health info） | 否 | 沒有這種功能 |
| 26 | 健康與健身 | 健身資訊（Fitness info） | 否 | 沒有這種功能 |
| 27 | 聯絡人 | 聯絡人（Contacts） | 否（判斷乙） | 沒有聯絡人權限，不讀手機通訊錄 |
| 28 | 日曆 | 日曆活動（Calendar events） | 否 | 沒有日曆權限 |
| 29 | App 資訊與效能 | 當機記錄（Crash logs） | 否 | 沒有當機回報元件（第四節的元件表：`build.gradle.kts` 直接寫的，加上 Tauri 建置時帶進來的，都沒有這一類） |
| 30 | App 資訊與效能 | 診斷（Diagnostics） | 否（判斷丙） | 「送記錄給開發者」的收件處是空的，一律不寄（`app/src-tauri/src/logging/log_report.rs` 的 `RECIPIENT_ROOM`） |
| 31 | App 資訊與效能 | 其他效能資料（Other app performance data） | 否 | 沒有效能回報元件 |
| 32 | 檔案與文件 | 檔案與文件（Files and docs） | 是 | 使用者自己選來傳的檔案與檔名，存 30 天。政策第一節、第四節；`supabase/migrations/20261020000500_attachments.sql` |
| 33 | App 活動 | App 互動（App interactions） | 否（判斷丁） | 沒有記錄看了哪一頁、點了什麼的元件 |
| 34 | App 活動 | App 內搜尋記錄（In-app search history） | 否 | 搜尋在手機上比對，不送後台 |
| 35 | App 活動 | 已安裝的 App（Installed apps） | 否 | 清單的 `queries` 只查手機有沒有語音辨識與語音合成服務，結果不送出 |
| 36 | App 活動 | 其他使用者產生的內容（Other user-generated content） | 是 | 個人訊息、設備名稱、群組名稱、受邀者的身分備註；替電腦開新夥伴時填的名稱、選的資料夾與第一句話。`supabase/functions/_shared/asn_presence.ts`、`supabase/functions/_shared/groups.ts`、`supabase/functions/_shared/launch.ts` |
| 37 | App 活動 | 其他動作（Other actions） | 是（判斷丁） | 已讀位置、線上狀態、App 是否開在前面、對權限框選了哪一項、釘選的對話。`supabase/functions/_shared/read_sync.ts`、`supabase/functions/_shared/asn_presence.ts`、`supabase/functions/_shared/perm_request.ts` |
| 38 | 裝置或其他編號 | 裝置或其他編號（Device or other IDs） | 是 | 設備代號、設備公鑰、推播權杖與 Firebase 安裝編號。政策第一節、第三節；`supabase/functions/_shared/push_ctl.ts`、`supabase/functions/_shared/device_pair.ts` |

## 四、資料使用與處理：填「收集」的 9 項

每一項官方都問四題：收集或分享（Is this data collected, shared, or both?）、是否短暫處理（Is this data processed ephemerally?）、必要或選用（Is this data required for your app, or can users choose whether it's collected?）、用途（Why is this user data collected?）。9 項都只勾「收集」，所以「分享用途」那一題不會出現。用途一律不勾分析、開發人員通訊、廣告或行銷、個人化：App 沒有這幾種用法（政策第五節）。

| 資料類型 | 收集或分享 | 短暫處理 | 必要或選用 | 用途 | 依據 |
|---|---|---|---|---|---|
| 姓名 | 只收集 | 否，存在後台 | 必要 | App 功能、帳號管理 | 登入時由登入服務提供；別人看得到你的名字才知道是誰寄的 |
| 電子郵件地址 | 只收集 | 否，存在後台 | 必要 | App 功能、帳號管理 | 登入與辨識帳號 |
| 使用者編號 | 只收集 | 否，存在後台 | 必要 | App 功能、帳號管理 | 決定能看哪些設備、名單與群組 |
| 其他 App 內訊息 | 只收集 | 否，存 90 天 | 必要 | App 功能 | 傳訊息是主要功能 |
| 相片 | 只收集 | 否，照片存 30 天，大頭貼存到移除 | 選用 | App 功能 | 自己選照片或拍照才會傳；大頭貼可以不設 |
| 檔案與文件 | 只收集 | 否，存 30 天 | 選用 | App 功能 | 自己選檔案才會傳 |
| 其他使用者產生的內容 | 只收集 | 否，存在後台 | 必要 | App 功能 | 個人訊息可以不填，但設備名稱一定會送，照官方規則整項填必要 |
| 其他動作 | 只收集 | 否，存在後台 | 必要 | App 功能 | 多台設備同步已讀、顯示誰在線、決定要不要推播 |
| 裝置或其他編號 | 只收集 | 否，存在後台 | 必要 | App 功能；防範詐欺、安全性與法規遵循 | 推播可以關，但設備代號與公鑰一定會有，照官方規則整項填必要。公鑰用來確認是不是同一台設備 |

### 權限

我們自己宣告的權限（`app/src-tauri/gen/android/app/src/main/AndroidManifest.xml`）：

| 權限 | 用途 | 對應的資料類型 |
|---|---|---|
| `INTERNET` | 連後台 | 第四節全部 |
| `VIBRATE` | 收到震動時震手機 | 無 |
| `POST_NOTIFICATIONS` | 顯示新訊息通知 | 裝置或其他編號（推播權杖） |
| `RECORD_AUDIO` | 語音輸入與通話時，交給手機系統的辨識服務 | 語音或錄音（判斷甲） |

沒有宣告相機權限：拍照是叫手機的相機 App 拍好再交回。Firebase 會再合併進幾個一般權限（見 `docs/design/PUSH-FCM.md`），正式版合併後的清單**還沒核對**，因為推播設定檔只放在建置機。

### 元件

帶進正式版的元件有兩個來源：`app/src-tauri/gen/android/app/build.gradle.kts` 直接寫的，和同一個檔最後套用的 `tauri.build.gradle.kts`。後者是建置時產生的，不在倉庫裡；它照 `app/src-tauri/Cargo.toml` 編進安卓版的 Tauri 與外掛，一個一行加進來。

| 元件 | 會不會自己送資料出去 |
|---|---|
| `androidx.webkit:webkit` | 不會，顯示畫面用 |
| `androidx.appcompat:appcompat` | 不會，顯示畫面用 |
| `androidx.activity:activity-ktx` | 不會，顯示畫面用 |
| `com.google.android.material:material` | 不會，顯示畫面用 |
| `androidx.lifecycle:lifecycle-process` | 不會，看 App 是不是開在前面 |
| `androidx.biometric:biometric` | 不會，本人驗證由手機系統做，只回結果。政策第一節「手機的本人驗證」 |
| `com.google.firebase:firebase-bom` | 只管版本，不是元件本身 |
| `com.google.firebase:firebase-messaging` | 會。Firebase 說明頁列出：安裝編號、App 版本、Firebase 用戶端資訊。沒有啟用送達統計匯出 |
| `tauri-android` | 不會，Tauri 的外殼，把畫面和程式接起來 |
| `tauri-plugin-dialog` | 不會，叫出系統的提示框與選檔畫面 |
| `tauri-plugin-deep-link` | 不會，收下點開的邀請連結交給 App |
| `tauri-plugin-opener` | 不會，把網址交給手機的瀏覽器開 |

上面最後四個是 Tauri 帶進來的。它們自己的 gradle 檔再帶進 `androidx.core:core-ktx`、`androidx.appcompat:appcompat`、`com.google.android.material:material`、`androidx.browser:browser` 與讀寫 JSON 的 `com.fasterxml.jackson.core:jackson-databind`、`com.fasterxml.jackson.datatype:jackson-datatype-json-org`，都不是回報或統計用的元件。這四個照鎖定的版本（`tauri` 2.12.4、`tauri-plugin-dialog` 2.8.3、`tauri-plugin-deep-link` 2.6.2、`tauri-plugin-opener` 2.7.2）看過安卓那一份原始碼：沒有宣告權限，也沒有自己連網的程式。

其他幾個的「不會」是依元件用途判斷，沒有逐一查原始碼。androidx、Material、Firebase 自己再帶進來的元件**還沒核對**，要在有 gradle 的建置機列出完整清單才知道（#6750）。

## 五、為什麼「分享」都填否

| 資料交給誰 | 為什麼不算分享 |
|---|---|
| Supabase（資料庫與後端） | 替 ASN 處理資料的服務供應商。政策第二節 |
| Firebase 推播（Google） | 同上；推播只有固定文字，「需要你確認」那一則多了電腦名稱（`supabase/functions/_shared/push_fcm.ts`）。政策第三節 |
| Cloudflare（轉發 App 與後台之間的連線） | 同上。`cloudflare/relay-proxy/README.md`。**政策沒寫**，見第七節 |
| 收信的人、群組成員、使用者自己的 AI 夥伴 | 使用者自己指定對象、按下傳送，合理預期對方會收到。政策第二節、第五節 |
| 手機的語音辨識與語音合成服務 | 按下語音輸入、通話、念出才會用到（判斷戊） |

另外兩種內容依官方定義**不算收集**，因為是端對端加密，後台讀不到：
- 從手機看電腦的終端畫面、在那裡打的字（`app/src-tauri/src/view/view_frame.rs`）。
- 從手機回覆的密碼與登入授權碼（`app/src-tauri/src/secret_remote/crypto.rs`、`app/src-tauri/src/view/perm_login_reply.rs`）。

## 六、需要擁有者或領隊點頭的判斷

| 代號 | 題目 | 草稿 | 另一種填法 |
|---|---|---|---|
| 甲 | 語音或錄音算不算收集 | 否。ASN 沒有拿到錄音，是手機系統的辨識服務自己收音 | 官方說明沒有談到系統辨識服務。辨識服務可能把聲音送上雲端，保守一點可以填「收集、選用、App 功能」 |
| 乙 | ASN 裡的夥伴與群組名單算不算聯絡人 | 否。那是 ASN 自己的名單，不是手機通訊錄 | 官方的聯絡人定義含社交關係資訊，保守一點可以填收集 |
| 丙 | App 版本與手機平台算不算診斷 | 否。ASN 與 Firebase 送的是版本，不是效能或錯誤資料 | 保守一點可以填「診斷：收集、App 功能」 |
| 丁 | 已讀位置與在線狀態填哪一項 | 填「其他動作」 | 也可以改填「App 互動」，或兩項都填 |
| 戊 | 夥伴名稱交給手機的語音辨識服務、訊息文字交給語音合成服務，算不算分享 | 否，屬於使用者主動的動作 | 官方定義的分享包含交給同一支手機上的另一個 App。使用者按語音輸入時未必想得到夥伴名稱也會交出去，「收到新訊息自動念」也不是每次都按；保守一點，姓名、其他 App 內訊息、其他使用者產生的內容要填「收集與分享」 |

`docs/design/PUSH-FCM.md` 的舊草稿把「裝置或其他編號」填成選用，只考慮了推播權杖。這份改填必要，因為設備代號與公鑰關不掉。

## 七、隱私權政策沒寫、程式有的（交給 #6465）

#6465 這次只補手機語音、本人驗證兩段（LINE 登入由 #7149 補好了），下面幾項不在那張的範圍，這裡列出來，要不要補由擁有者決定：

1. **Cloudflare 轉發**：App 與後台之間的連線預設經過 Cloudflare（`docs/BACKEND.md`、`cloudflare/relay-proxy/README.md`）。政策第二節只在「念出訊息」提到 Cloudflare。
2. **手機的念出訊息**：手機版用手機系統的語音合成（`app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/ReadAloud.kt`）。政策第二節只寫了經 Cloudflare 與微軟的那一種，和通話時念出對方的回覆；按「念出」或自動念訊息走手機系統這件事沒寫。
3. **第一節的表沒列的項目**：個人訊息、App 版本與手機平台、設備公鑰、釘選的對話與通知偏好、受邀者的身分備註，以及從手機替電腦開新夥伴時選的資料夾完整路徑與第一句話（存在 `relay.launches`；第一句話 90 天後清掉，`supabase/migrations/20261224486700_purge_text_90d.sql`，資料夾沒有找到定期清除）。第一節的名單資料那一列寫「不含完整路徑」，只說名單。
4. **相機那一段已經和程式不同**：政策第一節寫手機版用相機掃電腦的 QR code 核對指紋，但這個功能已經從手機版拿掉（`app/CHANGELOG.md` 寫「手機認指紋只留四選一，拿掉掃 QR Code」）。現在手機版只在拍照傳出時叫出手機的相機 App。
