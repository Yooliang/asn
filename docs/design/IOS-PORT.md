# iPhone 版：盤點與調查（#2994）

擁有者 2026-12-23 在 #6390 決定：0.8 做 iPhone 原生 App，並公開上架 App Store。這份文件列出現在的程式有哪些要為 iPhone 重做，供拆實作單用；這裡不寫程式，也不替還沒決定的事做決定。

安卓外殼怎麼設計看 [ANDROID.md](ANDROID.md)，安卓推播怎麼設計看 [PUSH-FCM.md](PUSH-FCM.md)，這裡只引用、不重寫。

## 讀法

- 「安卓現在怎麼做」與程式的現況，都是 2026-12-23 在主線 `fe30d28` 讀程式確認的；2026-12-30 用主線 `17aa398`（0.4.27）重新對過，會動到這份的改動已經改進來。
- iPhone 那一側的說法附官方文件連結，查詢日期都是 2026-12-23；推播金鑰、裝置上辨識、收掉通知、隱私標示的「使用資料」四項是 2026-12-26 再查的，選照片是 2026-12-30 查的。沒有附連結、又沒有標「推測」的，不要當成事實。
- 「推測」：從程式或官方文件推出來，沒有實際跑過。「未確認」：沒有找到官方依據，或要在實機上才知道。
- 帳號欄寫「要」是指這項功能本身離不開 Apple 開發者帳號。App 裝到實機另外需要簽章，每一項都一樣，不逐列重寫。
- 安卓外殼的程式都在 `app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/`，下面只寫檔名。

## 一、安卓外殼的原生功能（#6381）

照[唯一出口](../唯一出口.md)的三列分段：叫安卓外殼的方法（`app/ui/shells/android-bridge.mjs` 的 `androidBridge`）、收手機外殼推給網頁的事件（`app/ui/lib/mobile/shell-events.mjs` 的 `bindShellEvents`）、判斷這個平台有沒有某項能力（`app/ui/shells/caps-android.mjs`）。不在這三個出口上的另列一段。

### 1.1 叫外殼的方法

先看一件影響整張表的事：安卓的 `AsnBridge` 用 `addJavascriptInterface` 掛成 `window.AsnAndroid`，方法**當場回值**，`androidBridge` 的 `exportFile`、`push.state`、`call.available`、`read.available` 等都直接用回傳值。iPhone 的 WebKit 是網頁送訊息、原生端用 `replyHandler` 交回結果（[WKScriptMessageHandlerWithReply][wk-reply]），Tauri 的 iPhone 外掛也是用 `invoke.resolve` 交回（[Tauri 手機外掛][tauri-mobile]）。推測：回值的方法在 iPhone 要改成等結果，或在開頁時先把狀態交給網頁。`androidBridge` 的呼叫端因此也要跟著改，不是只補原生程式就好。

「重做」欄的寫法：**要新寫**＝要寫 iPhone 的原生程式；**沒有這項**＝iPhone 沒有對應功能或用不到。

| 方法 | 安卓現在怎麼做 | iPhone 對應的系統功能 | 重做 | 帳號 | 實機 |
|---|---|---|---|---|---|
| `vibrate` | `AsnBridge.kt` 用系統震動器震兩下，每下 20～1000 毫秒 | [UIImpactFeedbackGenerator][haptic]：給樣式與強度，沒有給毫秒的參數，`vibratePhone` 傳的長度對不上，要定怎麼換算 | 要新寫 | 不用 | 要（震動要拿在手上才判斷得出來） |
| `exportFile` | `AsnBridge.kt` 把 `received` 裡的檔複製進系統「下載/ASN」，路徑由 `ExportPath.kt` 檢查，回 `{label, uri}` | 沒有共用的「下載/ASN」；[UIDocumentPickerViewController][doc-picker] 的匯出由使用者自己選位置，或用分享面板 | 要新寫，畫面流程也會變（多一步選位置） | 不用 | 模擬器夠不夠未確認 |
| `openDownloads` | `AsnBridge.kt` 打開系統的下載清單 | 從 App 直接打開「檔案」並跳到某個資料夾的官方做法：未確認 | 未確認；做不到就照能力收掉「開啟資料夾」 | 不用 | 未確認 |
| `exportedStillThere` | `AsnBridge.kt` 拿 `content://` 位址逐個問系統，回 here／gone／unknown（`ExportedItem.kt`） | 匯出後的位址官方要求不要直接存，要存成書籤再解回來（[UIDocumentPickerViewController][doc-picker]） | 要新寫；`app/src-tauri/src/media/saved_loc.rs` 只收 `content://media/external/downloads/` 開頭的位址，要跟著改 | 不用 | 要（檔案被搬走、刪掉的情況） |
| `shareText` | `AsnBridge.kt` 叫出系統分享面板 | [UIActivityViewController][share] | 要新寫 | 不用 | 模擬器夠不夠未確認 |
| `shareFile` | `AsnBridge.kt` 先由 `ShareName.kt` 寫進快取資料夾，再經 `FileProvider` 給分享面板 | [UIActivityViewController][share]，把檔案直接當分享項目；不需要 `FileProvider` 這一層（推測） | 要新寫；暫存檔清理的規則要一起搬 | 不用 | 模擬器夠不夠未確認 |
| `callAvailable` | `CallVoice.kt` 的 `available`：這支手機有沒有語音辨識服務 | [SFSpeechRecognizer][speech] 的 `isAvailable`；中文（台灣）支不支援要查 `supportedLocales`，未確認。iOS 26 起另有一套 `SpeechAnalyzer`，見表下的說明 | 要新寫 | 不用 | 要 |
| `callMicState` | `CallVoice.kt` 的 `micState`：只回 granted／ask | 麥克風與語音辨識是兩個權限，要兩個都給才算 granted（[語音辨識權限][speech-perm]、[麥克風說明字][mic-key]） | 要新寫 | 不用 | 要 |
| `callRequestMic` | `CallVoice.kt` 的 `requestMic`，結果用 perm 事件回 | 同上兩個權限；兩段說明字沒寫進 Info.plist 不能用（[語音辨識權限][speech-perm]、[麥克風說明字][mic-key]） | 要新寫 | 不用 | 要 |
| `callListen` | `CallVoice.kt` 的 `listen`：中文，一次聽一句，靜下來由系統收尾 | [SFSpeechRecognizer][speech]；靜下來自動收尾要自己判斷（推測） | 要新寫 | 不用 | 要 |
| `callListenSegmented` | `CallVoice.kt` 的 `listenSegmented`：連續聽、分段給字，靜 15 秒才停 | [SFSpeechRecognizer][speech] 一次辨識最長約一分鐘，連續聽要自己接下一段 | 要新寫 | 不用 | 要 |
| `callListenLang` | 同 `callListen`，多一個語言（`zh-TW`／`en-US`） | 一個辨識器只認一種語言（[SFSpeechRecognizer][speech]），換語言要換一個 | 要新寫 | 不用 | 要 |
| `callListenSegmentedLang` | 同 `callListenSegmented`，多一個語言 | 同上兩列合起來 | 要新寫 | 不用 | 要 |
| `callOpenMicSettings` | `AsnBridge.kt` 打開 ASN 的應用程式資訊頁 | [openSettingsURLString][open-settings] 打開 ASN 在「設定」裡的那一頁 | 要新寫 | 不用 | 模擬器夠不夠未確認 |
| `callStopListen` | `CallVoice.kt` 的 `stopListen` | 結束目前的辨識（[SFSpeechRecognizer][speech]） | 要新寫 | 不用 | 要 |
| `callSpeak` | `CallVoice.kt` 的 `speak`：中文（台灣），沒有就退中文 | [AVSpeechSynthesizer][tts]，本身有排隊；中文（台灣）聲音每支手機有沒有：未確認 | 要新寫 | 不用 | 要 |
| `callStopSpeak` | `CallVoice.kt` 的 `stopSpeak`，連排隊的一起清 | [AVSpeechSynthesizer][tts] 的 `stopSpeaking` | 要新寫 | 不用 | 要 |
| `callEnd` | `CallVoice.kt` 的 `end`：放掉辨識與念出 | 停止辨識與念出，並放掉收音 | 要新寫 | 不用 | 要 |
| `readAvailable` | `ReadAloud.kt` 的 `available`：有沒有語音合成服務 | [AVSpeechSynthesizer][tts] 是系統內建，不用先找服務（推測，固定回有） | 要新寫 | 不用 | 要 |
| `readSpeak` | `ReadAloud.kt` 的 `speak`：可指定聲音，與通話分開兩個引擎 | [AVSpeechSynthesizer][tts]，一個物件管一條佇列，一樣要和通話分開 | 要新寫 | 不用 | 要 |
| `readStop` | `ReadAloud.kt` 的 `stop` | [AVSpeechSynthesizer][tts] 的 `stopSpeaking` | 要新寫 | 不用 | 要 |
| `readVoices` | `ReadAloud.kt` 的 `voices`：清單或 "pending"，晚到的用 read-voices 事件送 | `AVSpeechSynthesisVoice` 的清單（[AVSpeechSynthesizer][tts]）；欄位要湊成同一個 JSON 形狀，`needsNet` 有沒有對應：未確認 | 要新寫 | 不用 | 要 |
| `pushState` | `AsnPush.kt` 的 `state`：unavailable／granted／ask／denied；權限給過、但在系統設定裡把通知關掉的也回 denied | [通知權限][notif-perm]的授權狀態 | 要新寫 | 要 | 要 |
| `pushAskPermission` | `AsnPush.kt` 的 `askPermission`：自己記「問過」，只問一次 | [通知權限][notif-perm]：系統只會跳一次，之後不再跳，不用自己記 | 要新寫 | 要 | 要 |
| `pushRequestToken` | `AsnPush.kt` 的 `requestToken`：向 Firebase 取權杖 | 看用哪一條推播路線；都要先向 Apple 註冊（[註冊推播][apns-reg]） | 要新寫 | 要 | 要 |
| `pushDeleteToken` | `AsnPush.kt` 的 `deleteToken`：登出時刪掉 Firebase 的權杖 | 看用哪一條推播路線 | 要新寫 | 要 | 要 |
| `confirmViewer` | `ViewerConfirm.kt` 的 `ask`：指紋、臉或螢幕鎖，結果用 confirm 事件回 | [LAContext][local-auth] 的 `deviceOwnerAuthentication`（可退到手機密碼）；沒設密碼的錯誤是 [passcodeNotSet][no-passcode]，對應 no_lock。用臉要在 Info.plist 寫說明字 | 要新寫 | 不用 | 要 |
| `confirmWithToken` | `ViewerConfirm.kt`：同上，驗過才寫憑證檔到 `.irori-asn/consent`，框上的字讀 Rust 寫的說明檔 | 同上；憑證檔與說明檔的位置要和 Rust 端 `app/src-tauri/src/device/consent.rs` 算出同一個資料夾 | 要新寫 | 不用 | 要 |
| `keepAwake` | `AsnBridge.kt` 設視窗旗標，通話中螢幕不關 | [isIdleTimerDisabled][idle]，用完要設回去 | 要新寫 | 不用 | 要 |
| `relaunch` | `AsnBridge.kt` 先叫起新的 App 再結束自己；用在第一次登入建好節點之後 | App 自己重開的官方做法：未確認 | 未確認；沒有的話 Rust 端要改成不重開就換上新身分 | 不用 | 要 |
| `photoLocationState` | `PhotoPick.kt` 的 `state`：讀照片拍攝地點的權限，回 none／granted／ask／denied；開了「傳圖時保留位置」才用得到（#7020） | 系統的選照片畫面不用要照片權限（[照片隱私][photo-privacy]），預設連拍攝地點一起給，使用者可以在「選項」裡拿掉（[選照片介紹][photo-picker]）。網頁的檔案欄位叫出來的是不是同一套、地點帶不帶得進來：未確認 | 沒有這項（推測固定回 none）；確認前不要顯示「允許讀拍攝地點」 | 不用 | 要（選一張有地點的照片看） |
| `photoKeepLocation` | `PhotoPick.kt` 的 `keep`：記下開關，需要時跳權限框，結果用 `shell:photo` 事件回；開著時 `PhotoChromeClient.kt` 改用能給原圖的選檔畫面 | 同上，沒有權限要問；開關仍由畫面決定要不要把地點放回重畫的圖 | 沒有這項（推測）；網頁的檔案欄位若拿不到地點，才要自己開 [PHPickerViewController][photo-privacy] | 不用 | 要 |
| `photoLocationSettings` | `PhotoPick.kt` 的 `openSettings` 打開 ASN 的應用程式資訊頁 | 沒有這個權限就用不到；真的需要時同 `callOpenMicSettings` | 沒有這項（推測） | 不用 | 不用 |
| `perfLog` | `AsnBridge.kt` 寫一行進系統記錄（`AsnPerf`） | 寫進系統記錄的對應做法：未確認 | 不影響使用；`androidBridge` 沒有這個方法時本來就不帶 | 不用 | 不用 |

**語音辨識有兩套可以選。** 上表寫的 `SFSpeechRecognizer` 可能把聲音送到 Apple（[語音辨識權限][speech-perm]）。iOS 26 起的 `SpeechAnalyzer` 搭配 [SpeechTranscriber][speech-transcriber]，Apple 說明整個在手機上轉成文字，只需要先下載語言模型（[SpeechAnalyzer 介紹][speech-analyzer]）；這樣 4.6 的 Audio Data 那一列就可能不同。代價是只有 iOS 26 以上、而且硬體符合的手機能用。支不支援中文（台灣）官方頁沒有列，要在實機問 `supportedLocales`，未確認。用哪一套拆單時定。

### 1.2 外殼推給網頁的事件

事件名與內容形狀登記在 `app/ui/lib/core/rust-events.mjs` 的 `RUST_EVENTS`（來源是 shell 的那幾筆），五個都要由 iPhone 的原生程式照同樣的函式名與內容送出，網頁這邊的 `bindShellEvents`、`onShellEvent` 共用、不用動。

| 事件 | 網頁上的函式 | 安卓誰送 | iPhone 要送什麼 |
|---|---|---|---|
| `shell:push` | `__asnPushEvent` | `MainActivity.kt` 的 `pushEvent`（perm／token／token-error／refresh） | 同樣四種；權杖的字元與長度要符合前端 `isPushToken` 與後台的檢查，見「推播」一節 |
| `shell:call` | `__asnCallEvent` | `CallVoice.kt`（perm／level／partial／result／segment／session-end／error／tts-done／tts-error／background） | 同樣幾種；level 要自己從收到的聲音算（推測） |
| `shell:read` | `__asnReadEvent` | `ReadAloud.kt`（read-done／read-error／read-voices） | 同樣三種，由念出的委派回呼轉送（[AVSpeechSynthesizer][tts]） |
| `shell:fg` | `__asnFgEvent` | `MainActivity.kt` 的 `onStart`、`onStop` | 進前景送 true、進背景送 false（[App 生命週期][lifecycle]） |
| `shell:photo` | `__asnPhotoEvent` | `MainActivity.kt` 的 `photoEvent`（只有 perm，帶 granted／ask／denied／none），由 `PhotoPick.kt` 在回答權限後送 | 沒有這個權限就不用送（推測，見 1.1） |
| `shell:confirm` | `__asnConfirmViewer` | `ViewerConfirm.kt` 的 `reply`（ok／cancel／no_lock） | 同樣三種 |

### 1.3 平台能力表

三張能力表的鍵要一模一樣（下表的鍵與安卓欄由 `app/test/ui/ios-port-doc.test.mjs` 對照 `caps-android.mjs`）。iPhone 要多一張自己的能力表；「建議值」是照上面盤點推的，拆單時再定。

| 能力 | 安卓 | iPhone 建議值 | 為什麼 |
|---|---|---|---|
| `tray` | false | false | 電腦才有 |
| `desktopWindow` | false | false | 電腦才有 |
| `autostart` | false | false | 電腦才有 |
| `guard` | false | false | 電腦才有 |
| `bridge` | false | false | 手機不跑內建收發室橋 |
| `localSpeech` | false | false | 電腦的本機辨識 |
| `readAloud` | true | true | 系統有念出 |
| `hostAgents` | false | false | 手機不開本機夥伴 |
| `claudeLocalLogs` | false | false | 手機沒有本機的 Claude |
| `push` | true | true | 推播做好才打開 |
| `shellSelfUpdate` | false | false | 由商店更新 |
| `vibrate` | true | true | 有觸覺回饋 |
| `desktopToast` | false | false | 電腦才有 |
| `quotaReader` | false | false | 電腦才有 |
| `taskManager` | false | false | 電腦才有 |
| `biometric` | true | true | 有本人驗證；`app/ui/shells/window-ports.mjs` 另外拿它決定要不要套手機的視窗縮放設定 |
| `qrShow` | false | false | 電腦顯示、手機不顯示 |
| `shellVoice` | true | true | 有系統辨識與念出 |
| `storeUpdate` | true | true | 有商店更新，但文字與網址現在寫死 Play，見 1.5 |
| `touchKeyboard` | true | true | 觸控鍵盤 |
| `perfTrace` | true | false | 安卓靠系統記錄拿出來；iPhone 的對應做法未確認 |
| `notifySound` | false | false | 同安卓，由系統通知決定 |
| `browserNotify` | false | false | 瀏覽器才有 |
| `knownPeers` | true | true | 與平台無關 |
| `accountRoster` | true | true | 與平台無關 |
| `cloudAdd` | true | true | 能不能在這裡加雲端代理與雲端設備；與平台無關，只有網頁版不行 |

### 1.4 不在三個出口上的原生部分

| 項目 | 安卓現在怎麼做 | iPhone 對應 | 重做 | 帳號 | 實機 |
|---|---|---|---|---|---|
| 權限 `INTERNET`、`VIBRATE` | `AndroidManifest.xml` | iPhone 要不要宣告：未確認（推測不用） | 沒有這項 | 不用 | 不用 |
| 權限 `POST_NOTIFICATIONS` | `AndroidManifest.xml`＋`AsnPush.kt` | [通知權限][notif-perm]，執行時問 | 要新寫 | 要 | 要 |
| 權限 `RECORD_AUDIO` | `AndroidManifest.xml`＋`CallVoice.kt` | Info.plist 兩段說明字：[麥克風][mic-key]、[語音辨識][speech-perm] | 要新寫 | 不用 | 要 |
| 權限 `ACCESS_MEDIA_LOCATION` | `AndroidManifest.xml`＋`PhotoPick.kt`：讀照片的拍攝地點 | 用系統的選照片畫面不用要權限（[照片隱私][photo-privacy]） | 沒有這項（推測，見 1.1） | 不用 | 要 |
| `/i/` 邀請連結 | `AndroidManifest.xml` 三個網域（`myasn.app`、`www.myasn.app`、`asnmessenger.web.app`）；官網放 `site_official/public/wk/assetlinks.json`，由 `site_official/firebase.json` 轉到指定位址。收到後走 `tauri_plugin_deep_link`，Rust 共用。`MainActivity.kt` 的 `onCreate` 另外擋掉「從最近使用的清單重開時又跳一次當初的連結」 | 通用連結：App 要加關聯網域，**每個網域各放一份** `apple-app-site-association`，不能有轉址（[關聯網域][assoc]）；重開 App 會不會重送當初的連結：未確認；內容要填開發者團隊代號，`tauri.conf.json` 的 deep-link 設定可沿用（[Tauri 深層連結][tauri-link]） | 設定與官網檔案要新做；Rust 與畫面共用 | 要（團隊代號） | 要 |
| `login-done` 登入回跳 | `AndroidManifest.xml` 的 `tw.yooliang.asn://login-done`，登入完成頁把人帶回 App | 見下一列；用 App 內的登入視窗就不需要回跳 | 沒有這項（改用下一列） | 不用 | 要 |
| 登入開瀏覽器 | `app/src-tauri/src/android/android.rs` 的 `open_url` 開系統瀏覽器，授權碼回到本機位址 `127.0.0.1`（`app/src-tauri/src/accounts/auth/pkce_loopback.rs`） | [ASWebAuthenticationSession][web-auth]：在 App 內開登入頁，用自訂網址把結果交回，不必離開 App。Apple 的說明寫跳到預設瀏覽器登入「不合適」（[帳號刪除說明的問答][acct-del]）。推測：離開 App 去瀏覽器時 App 會被暫停，本機位址收不到回呼 | 要新寫；後台的轉址白名單要多一個回跳網址 | 不用 | 要 |
| App 私有資料夾 | `android.rs` 的 `files_dir`、`app/src-tauri/src/paths/appdir.rs` 算出 `/data/user/…/files` | App 自己的資料要放在 `Library` 底下，使用者看不到（[檔案系統][ios-fs]） | 要新寫 | 不用 | 模擬器夠不夠未確認 |
| 不進系統備份 | `AndroidManifest.xml` 關掉備份，避免兩支手機共用同一把節點金鑰 | 金鑰用「只留在這支」的鑰匙圈等級，不會跟著備份到新手機（[鑰匙圈等級][keychain]）；檔案可標記不備份，但官方寫明只是建議、不保證（[備份][backup]） | 要新寫 | 不用 | 要（換機還原） |
| 用系統金鑰庫保護金鑰 | `app/src-tauri/src/android/android_keywrap.rs` 經 `jni` 呼叫系統金鑰庫，介面是 `Aead` | 鑰匙圈（[鑰匙圈等級][keychain]）；`Aead`、`KeyWrap` 與 `app/src-tauri/src/device/secret_file.rs` 可共用，只換最底下那一層 | 要新寫 | 不用 | 要 |
| 收到的檔案先存私有資料夾 | `android.rs` 的 `relay_attachment_save` 存進 `received` | 同一段 Rust 可用 | 畫面與 Rust 共用；匯出看 `exportFile` | 不用 | 不用 |
| 手機專用的後台指令 | `android.rs` 其餘的 `android_*` 與 `term_view_remote_*` 指令 | 內容與平台無關，只是名字帶 android | 共用；要讓 iPhone 也編進去，見「條件編譯」一節 | 不用 | 不用 |
| 推播接收與通知頻道 | `AsnMessagingService.kt`、`AsnPush.kt` 的 `ensureChannel` | 前景不顯示：由通知中心的委派決定（[接收訊息][fcm-recv]）。通知頻道：iPhone 有沒有對應未確認 | 要新寫 | 要 | 要 |
| 打開或切回 App 就收掉自己的系統通知 | `MainActivity.kt` 的 `onStart` 叫 `AsnPush.kt` 的 `clearShown`，新訊息與「需要你確認」兩種都收 | [removeDeliveredNotifications][notif-clear]：照識別碼收掉通知中心裡自己的通知 | 要新寫 | 要 | 要 |
| 讓出狀態列與鍵盤 | `MainActivity.kt` 的 `onCreate` 把系統列與鍵盤高度變成內距 | 網頁的安全區與鍵盤行為：未確認，要在實機看輸入框會不會被鍵盤蓋住 | 未確認 | 不用 | 要 |
| 鎖住縮放 | `MainActivity.kt` 的 `onWebViewCreate` | `window-ports.mjs` 的 `PHONE_VIEWPORT` 有寫不准縮放，iPhone 照不照做未確認。網頁版在 iPhone 瀏覽器另有 `app/ui/shells/ios-viewport.mjs` 的 `stopIosFocusZoom`，擋點輸入框時自動放大，App 裡要不要一樣做也要在實機看 | 未確認 | 不用 | 要 |
| 進背景就停通話與念出 | `MainActivity.kt` 的 `onStop` | 進背景的回呼（[App 生命週期][lifecycle]） | 要新寫 | 不用 | 要 |
| 查詢系統服務、非必要硬體宣告 | `AndroidManifest.xml` 的 `queries`、`uses-feature` | 安卓才有的宣告 | 沒有這項 | 不用 | 不用 |

### 1.5 畫面與後台裡寫死安卓的地方

原生程式之外，這些地方認得安卓、不認得 iPhone，不改的話 iPhone 會被當成電腦或顯示安卓的字：

- `app/ui/shells/current-shell.mjs` 的 `shellOf`：有 `window.AsnAndroid` 才算手機，沒有就當電腦。
- `app/ui/shells/android-bridge.mjs`、`app/ui/shells/android-confirm.mjs`：只找 `window.AsnAndroid`。
- `app/ui/lib/roster/narrow-settings.mjs`、`app/ui/lib/settings/settings-panel.mjs`、`app/ui/lib/mobile/mobile-settings.mjs`：手機一律拿 `capsAndroid`。
- `app/ui/lib/device/node-platform.mjs` 的 `setNodePlatforms`：本機是手機時，後台還沒回報前一律當 android。
- `app/ui/lib/update/play-update.mjs`：商店網址、按鈕文字與「Play 上最新版」的判斷。
- `app/ui/lib/mobile/mobile-push.mjs` 的 `PUSH_TEXT`、`app/ui/lib/mobile/mobile-saved.mjs` 的 `OPEN_FAIL_TEXT` 與匯出失敗文字：寫的是安卓設定的路徑與「下載」資料夾。
- 麥克風與相機的權限說明，寫的都是安卓的「設定→應用程式→ASN→權限」：`app/ui/lib/mobile/mobile-call.mjs` 的 `MIC_DENIED_TEXT`、`app/ui/lib/mobile/mobile-dictation.mjs` 的 `DICT_DENIED`、`app/ui/pages/list/phone-voice.mjs` 的 `MIC_SETTINGS_FAIL_TEXT`、`app/ui/lib/notice/message-table.mjs` 的 `CAMERA_MISS`。
- `app/ui/lib/account/add-device.mjs` 的支援平台說明：只列 Windows、Linux、Android。
- 後台 `relay.nodes.platform` 已經收 `ios`（`supabase/migrations/20261102170000_node_platform_phone.sql`），但 `relay.device_keys.platform` 只收 desktop、android、web（`supabase/migrations/20261119200000_web_sessions.sql`），推播也只認 android，見「推播」一節。

## 二、Rust 條件編譯（#6383）

Tauri 建置會依目標給 `desktop` 或 `mobile`；iPhone 與安卓都是 `mobile`，也就是 `not(desktop)`。無視窗版由 `app/src-tauri/build.rs` 補上 `desktop`。所以寫 `desktop`／`not(desktop)` 的地方，iPhone 會自動走手機那一邊；寫 `target_os = "android"` 的地方，iPhone 會被當成「不是安卓」，多半掉進電腦那一支。

處數（2026-12-30，主線 `17aa398`，在 `app/src-tauri` 底下數）：

| 查什麼 | 指令 | 數字 |
|---|---|---|
| 寫到安卓的處數 | `grep -rno 'target_os = "android"' src` | 77 |
| 寫到安卓的檔數 | `grep -rl 'target_os = "android"' src` | 26 |
| 寫到 iPhone 的處數 | `grep -rno 'target_os = "ios"' src` | 7 |
| 寫 `not(desktop)` 的行數 | `grep -rn 'not(desktop)' src` | 37 |
| 寫 `mobile` 條件的行數 | `grep -rnE 'cfg(_attr)?!?\((mobile)' src` | 1 |

以下都是讀程式看出來的，還沒有真的編過 iPhone 版；實際卡在哪由 #6388 試建確認。

### 2.1 寫到安卓的 77 處，逐檔分類

- **安卓才有**：做法綁在安卓上，iPhone 要另寫對應。
- **手機都要**：iPhone 也該走這一支，應該改成手機通用的判斷。
- **已排除 iPhone**：同一行已經連 iPhone 一起排除，不用動。
- **只關警告**：`cfg_attr` 加 `allow(dead_code)`，不影響編進去什麼。
- **手機不編**：所在的模組整個只有電腦才編，手機都碰不到，不用動。
- **測試、註釋**：不進 App。

| 檔案 | 處數 | 安卓才有 | 手機都要 | 已排除 iPhone | 只關警告 | 手機不編 | 測試 | 註釋 | 是什麼 |
|---|---|---|---|---|---|---|---|---|---|
| `src/accounts/account.rs` | 3 | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 設備預設名、`stop_soon`、`restart_now` |
| `src/accounts/account/account_switch.rs` | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | `reopen_at_login` 重開不了時重新載入畫面 |
| `src/accounts/auth.rs` | 2 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | `PlainFile`、`FileStore` 的轉出 |
| `src/accounts/auth/pkce_loopback.rs` | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | `page_ok` 的登入完成頁 |
| `src/accounts/auth/token_store.rs` | 4 | 2 | 0 | 0 | 2 | 0 | 0 | 0 | `default_store` 登入資料怎麼保護 |
| `src/android/android_keywrap.rs` | 4 | 3 | 0 | 0 | 1 | 0 | 0 | 0 | 系統金鑰庫那一層 |
| `src/bridge/worker/start.rs` | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | `here_refuses_skip` 看是不是用 root 跑；`bridge` 整個模組只有電腦才編 |
| `src/device/device_id.rs` | 6 | 2 | 4 | 0 | 0 | 0 | 0 | 0 | 設備金鑰怎麼保護；`platform`、`can_be_viewed_here`、忘掉舊確認 |
| `src/device/device_id/tests.rs` | 2 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 測試 |
| `src/device/fp_scan.rs` | 2 | 0 | 0 | 2 | 0 | 0 | 0 | 0 | 電腦畫 QR code |
| `src/device/identity.rs` | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 | `home_dir` |
| `src/device/node_rotate.rs` | 2 | 0 | 1 | 0 | 1 | 0 | 0 | 0 | 手機換節點金鑰 |
| `src/device/node_rotate/tests.rs` | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 測試 |
| `src/device/secret_file.rs` | 8 | 3 | 4 | 0 | 1 | 0 | 0 | 0 | `platform_aead`；四處是「這支手機／這台電腦」的文字 |
| `src/device/secret_file/tests.rs` | 6 | 0 | 0 | 0 | 0 | 0 | 6 | 0 | 測試 |
| `src/lib.rs` | 14 | 0 | 9 | 0 | 5 | 0 | 0 | 0 | `android`、`boottime`、`known_pick`、`known_ask`、`node_rotate`、`consent`、`ledger_screen` 模組；清暫存檔；開網址外掛 |
| `src/lib/relay_ui_cmds.rs` | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | `relay_chat_history` 的回應補上是誰在讀 |
| `src/lib/setup.rs` | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 啟動後換節點金鑰 |
| `src/lib/system_cmds.rs` | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 | `open_in_browser` |
| `src/lib/view_backend.rs` | 2 | 0 | 2 | 0 | 0 | 0 | 0 | 0 | `LiveBackend::new`、`LiveSink::new` |
| `src/main.rs` | 2 | 0 | 0 | 2 | 0 | 0 | 0 | 0 | 電腦的自動重開 |
| `src/paths/appdir.rs` | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 安卓資料夾的算法 |
| `src/relay/client.rs` | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 要不要回報前景 |
| `src/relay/tests.rs` | 2 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 測試 |
| `src/shell/boottime.rs` | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 開機後時間（安卓與 Linux 一組） |
| `src/vendors/claude/claude_login.rs` | 3 | 0 | 0 | 2 | 0 | 0 | 1 | 0 | 盯本機的 Claude 登入檔；一處是測試模組 |
| 合計 | 77 | 17 | 27 | 6 | 13 | 2 | 12 | 0 | 26 個檔 |

### 2.2 iPhone 會編不過的地方（推測，未試建）

1. `src/lib.rs` 的手機指令清單掛的是 `not(desktop)`，iPhone 會編到，但裡面叫的 `android::…` 指令所在的模組只在安卓編進去。
2. `src/lib/system_cmds.rs` 的 `open_in_browser`：不是安卓就叫 `spawn_browser`，那個函式只有 Windows 與電腦有。
3. 把 `android` 模組放給 iPhone 編之後，還會用到 `consent` 模組、`LiveBackend::new`、`LiveSink::new` 與開網址外掛，這四個現在也只給安卓。

### 2.3 編得過但會走錯邊的地方

| 位置 | iPhone 現在會怎樣 | 應該怎樣 |
|---|---|---|
| `src/device/identity.rs` 的 `home_dir` | 讀環境變數當使用者資料夾 | 放進 App 自己的資料夾（1.4） |
| `src/device/device_id.rs` 的 `platform` | 回報成 desktop | 後台要能分辨是手機；現在的後台只收 desktop、android、web |
| `src/device/device_id.rs`、`src/accounts/auth/token_store.rs`、`src/device/secret_file.rs` 的保護方式 | 走「沒有系統金鑰庫」那一支 | 用鑰匙圈（1.4） |
| `src/device/secret_file.rs` 的四處文字 | 對手機使用者說「這台電腦」 | 說「這支手機」 |
| `src/accounts/account.rs` 的 `DEVICE_FALLBACK` | 預設名是「我的電腦」 | 「我的手機」 |
| `src/accounts/account.rs` 的 `stop_soon` | 登出選一併停止時會自己結束 App | 同安卓，不動 |
| `src/accounts/account/account_switch.rs` 的 `reopen_at_login` | 只在重開失敗時才重新載入，畫面可能停在原地 | 同安卓，重開後也重新載入 |
| `src/lib/relay_ui_cmds.rs` 的 `relay_chat_history` | 回應少了「是誰在讀」那一欄 | 同安卓，要補；`ledger_screen` 模組也要編進去 |
| `src/relay/client.rs` 的 `reports_foreground` | 不回報前景，推播分不出 App 開著沒有 | 同安卓，要回報 |
| `src/lib.rs` 清暫存檔、`src/lib/setup.rs` 換節點金鑰 | 不做 | 同安卓，要做 |
| `src/accounts/auth/pkce_loopback.rs` 的 `page_ok` | 出現電腦版的完成頁，沒有回 App 的按鈕 | 改用 App 內登入視窗後不經過這頁（1.4） |
| `src/shell/boottime.rs` 的 `now_boot` | 用 Rust 的 `Instant`；[官方文件][rust-instant]寫睡眠時走不走不保證 | 要換成睡眠時也會走的時鐘；iPhone 用哪一個未確認 |

### 2.4 寫 `not(desktop)` 的 37 行

iPhone 會自動走這一邊，不用改；唯一要處理的是 2.2 第 1 項（指令清單）。

| 檔案 | 行數 | 是什麼 |
|---|---|---|
| `src/accounts/account.rs` | 1 | 手機不自己重開 |
| `src/bridge/partner_ops.rs` | 4 | 沒有本機終端，回空 |
| `src/bridge/partner_ops/basic_ops.rs` | 3 | 同上 |
| `src/cell_macros.rs` | 1 | 電腦執行檔在手機是空的 |
| `src/device/device_id/tests.rs` | 1 | 測試比對的字 |
| `src/launch/console.rs` | 1 | 沒有自帶終端，回空 |
| `src/launch/mod.rs` | 1 | 只關警告 |
| `src/launch/resume_name.rs` | 1 | 沒有本機視窗，回空 |
| `src/launch/term/remote_guard_tests.rs` | 1 | 測試比對的字 |
| `src/lib.rs` | 9 | 手機的狀態與指令清單、登出記錄、只關警告 |
| `src/lib/app_exit.rs` | 1 | 沒有守護，不記結束原因 |
| `src/lib/setup.rs` | 3 | 上報設備公鑰、能力、啟動後的工作 |
| `src/lib/view_backend.rs` | 3 | 看終端的記錄與事件出口 |
| `src/mailroom/bell.rs` | 1 | 沒有本機要叫醒的 |
| `src/main.rs` | 1 | 只關警告 |
| `src/relay/client.rs` | 1 | 收到更新請求只記下來，電腦版改叫 `note_update` |
| `src/secret_remote/wire.rs` | 3 | 共用電腦那邊的清理函式 |
| `src/view/ask_show_cap.rs` | 1 | 手機登入後才有的能力 |

另外 `src/lib.rs` 的 `mobile_entry_point` 是唯一一行寫 `mobile` 的，iPhone 需要，不用動。

### 2.5 `Cargo.toml` 依平台分的段落

| 段落 | iPhone 會不會吃到 | 要做什麼 |
|---|---|---|
| `[target.'cfg(not(any(target_os = "android", target_os = "linux")))'.dependencies]` | 會：系統匣、更新器、`native-tls` | 註明是「電腦版（Windows／macOS）專屬」，條件要多排除 iPhone。鎖定的 `tauri` 2.12.4 在 iPhone 不會帶進系統匣的套件，`tauri-plugin-updater` 2.14.0 自己標示不支援 iPhone（讀套件的 `Cargo.toml` 確認），編不編得過未確認 |
| `[target.'cfg(target_os = "linux")'.dependencies]` | 不會 | 不用動 |
| `[target.'cfg(target_os = "macos")'.dependencies]` | 不會 | 不用動 |
| `[target.'cfg(target_os = "android")'.dependencies]` | 不會：`rustls`、開網址外掛、`libc`、`jni`、`ndk-context` | 開網址外掛與加密連線要給 iPhone 一份；`jni`、`ndk-context` 留給安卓。`tauri-plugin-opener` 2.7.2 有 iPhone 的實作（讀套件確認） |
| `[target.'cfg(not(any(target_os = "android", target_os = "ios")))'.dependencies]` | 不會 | 不用動 |
| `[target.'cfg(windows)'.dependencies]` | 不會 | 不用動 |
| `[target.'cfg(windows)'.dependencies.windows]` | 不會 | 不用動 |

### 2.6 電腦才有的（`desktop`）

iPhone 自動不編，不用動。逐檔行數是 2026-12-30 在 `17aa398` 用 `grep -rnE 'cfg(_attr)?!?\(.*\bdesktop\b' src | grep -v 'not(desktop)'` 數的，共 502 行、80 個檔。這張表的守門只看「哪些檔有」，不看行數，免得每加一個電腦指令都要改這裡。

| 資料夾 | 檔案與行數 |
|---|---|
| `src` | `src/cell_macros.rs` 1、`src/elog.rs` 2、`src/lib.rs` 122、`src/main.rs` 1、`src/relay.rs` 6 |
| `src/accounts` | `src/accounts/account.rs` 6、`src/accounts/account_security.rs` 1、`src/accounts/auth_notice.rs` 1、`src/accounts/auth/tests.rs` 1 |
| `src/agent_setup` | `src/agent_setup/remote.rs` 1 |
| `src/bin` | `src/bin/asn-askpass.rs` 1、`src/bin/asn-cli.rs` 1、`src/bin/asn_bridge.rs` 1 |
| `src/bridge` | `src/bridge/partner_ops.rs` 4、`src/bridge/partner_ops/basic_ops.rs` 3、`src/bridge/partner_ops/tests.rs` 5、`src/bridge/partner_ops/tests/names.rs` 2 |
| `src/device` | `src/device/key_bind.rs` 1、`src/device/known_ask.rs` 1、`src/device/device_id/tests.rs` 2 |
| `src/launch` | `src/launch/awaiting.rs` 4、`src/launch/cli_gate.rs` 1、`src/launch/console.rs` 1、`src/launch/mod.rs` 17、`src/launch/mux.rs` 1、`src/launch/mux_heartbeat.rs` 1、`src/launch/mux_restart.rs` 1、`src/launch/mux_round.rs` 1、`src/launch/mux_watch.rs` 1、`src/launch/resume_name.rs` 1、`src/launch/stuck_resume.rs` 4、`src/launch/taskmgr.rs` 4、`src/launch/term.rs` 1、`src/launch/term_adopt.rs` 1、`src/launch/term_pi_window_tests.rs` 1、`src/launch/wezterm.rs` 1、`src/launch/wezterm_fetch.rs` 1、`src/launch/taskmgr/tests.rs` 8、`src/launch/term/remote_guard_tests.rs` 1 |
| `src/lib` | `src/lib/app_exit.rs` 2、`src/lib/partner_cmds.rs` 23、`src/lib/quota_cmds.rs` 24、`src/lib/relay_cmds.rs` 9、`src/lib/relay_ui_cmds.rs` 11、`src/lib/remote_setup.rs` 8、`src/lib/settings_cmds.rs` 22、`src/lib/setup.rs` 35、`src/lib/system_cmds.rs` 13、`src/lib/term_cmds.rs` 20、`src/lib/term_view_cmds.rs` 12、`src/lib/tests.rs` 1、`src/lib/usage_cmds.rs` 2、`src/lib/view_backend.rs` 14、`src/lib/view_poller.rs` 14、`src/lib/window_front.rs` 1 |
| `src/mailroom` | `src/mailroom/bell.rs` 2、`src/mailroom/heartbeat.rs` 1、`src/mailroom/poll_pace_tests.rs` 1、`src/mailroom/self_windows.rs` 4 |
| `src/partner` | `src/partner/directory.rs` 17、`src/partner/mod.rs` 5、`src/partner/tests.rs` 1 |
| `src/paths` | `src/paths/home.rs` 1 |
| `src/relay` | `src/relay/client.rs` 11、`src/relay/presence_loop.rs` 1、`src/relay/tests.rs` 3 |
| `src/secret_remote` | `src/secret_remote/confirm.rs` 4、`src/secret_remote/mod.rs` 1、`src/secret_remote/requester.rs` 1、`src/secret_remote/wire.rs` 2 |
| `src/settings` | `src/settings/docs.rs` 6、`src/settings/mod.rs` 6、`src/settings/moved_tests.rs` 1、`src/settings/raw.rs` 2、`src/settings/raw_tests.rs` 1 |
| `src/shell` | `src/shell/updater.rs` 1 |
| `src/site_releases` | `src/site_releases/update_feed.rs` 1 |
| `src/view` | `src/view/view_d.rs` 1、`src/view/view_input.rs` 2、`src/view/view_remote.rs` 1 |

### 2.7 兩種收法各要動幾處

要動的都是 2.1 的「安卓才有」17 處加「手機都要」27 處，另外 `Cargo.toml` 兩段。

| 項目 | 做法一：逐處補 iPhone | 做法二：手機通用的收成一個判斷 |
|---|---|---|
| 「手機都要」27 處 | 每一處加上 iPhone | 改用現成的 `not(desktop)`，不用再新增判斷 |
| 「安卓才有」17 處 | 每一處補一支 iPhone 的做法 | 一樣要補，但集中成五件事：私有資料夾 2 處、金鑰保護 10 處、開瀏覽器 2 處、登入完成頁 1 處、開機後時間 2 處 |
| 合計 | 44 處 | 44 處 |
| 之後新增手機功能 | 每次都要記得寫兩個平台，漏寫就掉進電腦那一支 | 寫 `not(desktop)` 就兩個平台都有 |

處數一樣，差別在會不會再漏。用哪一種由領隊拆單時定。

## 三、推播接 Apple 通道（#6385）

官方文件查詢日期：2026-12-23（APNs 金鑰 2026-12-26 再查）。安卓現況的設計看 [PUSH-FCM.md](PUSH-FCM.md)。

### 3.1 兩條路

- **路線一：繼續用 Firebase。** 手機裝 Firebase 的 iPhone 套件，後台照舊呼叫 Firebase，由 Firebase 轉給 Apple 的通道（APNs）。
- **路線二：後台直接接 APNs。** 手機向 Apple 拿設備權杖，後台自己簽憑證、自己送給 APNs，安卓那一條照舊走 Firebase。

| 路線 | 要改的檔：後台 | 要改的檔：原生與畫面 | 需要擁有者提供的東西 |
|---|---|---|---|
| 路線一：Firebase 轉送 | `supabase/functions/_shared/push_fcm.ts` 的 `pushMessage` 加 iPhone 那一段（合併標記、提示音；[跨平台訊息][fcm-cross]）；新增一支 migration 改 `asn_relay_push_register` 與 `asn_relay_push_targets` 的平台條件，附還原檔；測試 `supabase/functions/_shared/push_fcm_test.ts`、`supabase/test/push_tokens_sql.test.mjs`、`supabase/test/push_confirm_sql.test.mjs`；拿到的若是新式識別碼，另改 `supabase/functions/_shared/push_ctl.ts` 的 `TOKEN_RE`（見 3.3） | iPhone 外殼新寫：初始化 Firebase、向 Apple 註冊、把權杖用 `shell:push` 送給網頁、前景不顯示；`app/ui/lib/mobile/mobile-push.mjs` 的 `PUSH_TEXT` 改成 iPhone 的說法；`site_official/public/privacy.html` 補一句經過 Apple | 在 Apple 開發者後台：App ID 打開推播能力（[註冊推播][apns-reg]）、產生 APNs 金鑰（`.p8`）並記下金鑰代號（[APNs 金鑰][apns-key]），測試與正式可能要各一把（見 3.3）。在 Firebase 專案 `asnmessenger`：註冊 iPhone App（[加入 Firebase][fb-ios]）、上傳金鑰（[iPhone 開始使用][fcm-ios]）、下載 `GoogleService-Info.plist` 放建置機，不進 repo |
| 路線二：直接接 APNs | 新增一個 APNs 用戶端檔（簽 ES256、送 HTTP/2）；`supabase/functions/_shared/signal.ts` 現在只有 RS256 的簽法；`supabase/functions/relay/index.ts` 建立用戶端；`supabase/functions/_shared/push_ctl.ts` 的 `PushDeps`、`notifyPush` 依平台挑通道、看懂 APNs 的失效回應；`supabase/functions/_shared/notice_push.ts` 現在沒有 Firebase 就整個不推，要改；新增一支 migration：平台條件、回傳平台、多一欄記測試或正式環境，附還原檔；上面三支測試再加新用戶端的測試 | iPhone 外殼新寫：向 Apple 註冊、把設備權杖用 `shell:push` 送給網頁、前景不顯示，不裝 Firebase；`mobile-push.mjs` 的 `PUSH_TEXT`；`site_official/public/privacy.html` 補一句 iPhone 由 Apple 傳送 | 在 Apple 開發者後台：App ID 打開推播能力（[註冊推播][apns-reg]）、產生 APNs 金鑰（`.p8`）、記下金鑰代號與團隊代號（[APNs 金鑰][apns-key]），測試與正式可能要各一把（見 3.3）；都由擁有者本人設進後台秘密，不進 repo |

### 3.2 權杖表要不要多欄位

現在的 `relay.push_tokens` 是一台一列（節點、權杖、更新時間、上次送出時間；`supabase/migrations/20261109100000_push_tokens.sql`），沒有平台欄。平台記在 `relay.nodes.platform`，而且已經收 `ios`，用節點就查得到，所以**兩條路都不必為了分平台加欄位**。要改的是函式：

- `asn_relay_push_register` 只准 `platform = 'android'` 的節點註冊，要加上 `ios`。
- `asn_relay_push_targets`（最新一版在 `supabase/migrations/20261113200000_push_confirm.sql`）兩段查詢都只挑 `platform = 'android'`，要加上 `ios`；走路線二還要把平台一起回傳，後台才知道該走哪一條。
- 路線二要多一欄記測試或正式環境：APNs 的測試與正式是兩個不同的主機（[送出推播][apns-send]），權杖和環境對不上會回 `BadDeviceToken`（[APNs 回應][apns-resp]）。路線一上傳金鑰時分開發與正式（[iPhone 開始使用][fcm-ios]），後台不用自己記。

### 3.3 查文件時看到、會影響做法的事

- **Firebase 的權杖正在換成新的識別碼。** 官方把權杖相關的呼叫標成淘汰，改用安裝識別碼（FID）；iPhone 套件 12.16.0 起支援。轉換期間後台的 `token` 欄位兩種都收；App 一登記新識別碼，舊權杖就會回 `UNREGISTERED`。官方要求不要檢查識別碼的長度或格式（[改用 FID][fcm-fid]）。ASN 有五處檢查「32～1024 字、固定字元」：`AsnPush.kt`、`mobile-push.mjs` 的 `isPushToken`、Rust 的 `push_token_ok`（`app/src-tauri/src/relay/bodies.rs`）、`push_ctl.ts`、權杖表與註冊函式的條件。FID 有幾個字，官方沒寫（未確認），走路線一要先在實機看拿到什麼。這件事安卓升級套件時也會遇到。
- **APNs 的設備權杖是十六進位字串**，現在的字元檢查收得下；官方要求不要假設長度（[送出推播][apns-send]）。每次開 App 都要重拿，不要存在手機（[註冊推播][apns-reg]），和現在「每次啟動重報」一致。
- **APNs 金鑰現在分測試與正式。** 官方寫整個團隊共用的金鑰只能用在其中一個環境，每個環境最多兩把；以前產生的、兩邊都能用的舊金鑰照樣有效。指定 App 的金鑰也只能用在一個環境（[APNs 金鑰][apns-key]）。只上架、不測試的話一把就夠；要在開發版上試推播，就要兩把。
- **路線二的憑證有更新頻率限制**：20 分鐘內最多換一次、最久 60 分鐘要換（[APNs 金鑰][apns-key]），換太勤會回 `TooManyProviderTokenUpdates`（[APNs 回應][apns-resp]）。後台函式會同時開好幾份，現在的存取權杖只放各自的記憶體；推測路線二要共用一份簽好的憑證。
- **APNs 一定要 HTTP/2**（[送出推播][apns-send]）。Deno 的 `fetch` 預設允許 HTTP/2（[Deno 文件][deno-fetch]），但 Supabase 的執行環境連 APNs 通不通：未確認，要先試一次。
- **失效的判斷不同**：Firebase 看 `UNREGISTERED`；APNs 是 410 的 `Unregistered`、`ExpiredToken` 才刪權杖，400 的 `BadDeviceToken` 可能只是環境設錯（[APNs 回應][apns-resp]），要沿用 `notifyPush` 現有的「整輪都失敗就一個都不刪」。

### 3.4 通知文字能不能照用

可以。「ASN 有新訊息」與「ASN 需要你確認」都是一個標題加一段內文，Firebase 的標題與內文各平台通用（[跨平台訊息][fcm-cross]），APNs 也有對應的 `title`、`body`（[推播內容][apns-payload]）。要注意的差別：

- **App 關著或在背景時**，iPhone 顯示的是後台送的字，不像安卓在背景時由 `AsnMessagingService.kt` 用 App 內的常數再畫一次。後台現在送的本來就是固定文字，所以結果一樣。
- **同一種通知只留最新一則**：安卓用 `tag`，iPhone 用 `apns-collapse-id`，上限 64 位元組（[送出推播][apns-send]）；`asn-new-message`、`asn-confirm` 可以直接拿來用。
- **「ASN 需要你確認」的內文帶電腦名稱**（使用者自己取的設備名）。Apple 要求通知不放客戶資料或敏感資料（[推播內容][apns-payload]）；照現況只帶設備名、不帶要確認的內容。算不算敏感，官方沒有逐項列，未確認。
- **推播不能是使用 App 的前提**（審查規定 4.5.4，見「上架審查」一節）；現在關掉推播一樣能用，符合。

### 3.5 現有出口：沿用與要補的

| 出口 | iPhone |
|---|---|
| 手機告訴後台 App 在不在前景：`app/ui/lib/mobile/foreground-report.mjs` 的 `startForegroundReport` | 沿用。要補：外殼送 `shell:fg`；Rust 的 `reports_foreground` 現在只有安卓是真（2.3） |
| 收手機外殼推給網頁的事件：`bindShellEvents` 的 `shell:push` | 沿用。要補：iPhone 外殼送同樣四種事件 |
| 叫外殼的方法：`androidBridge` 的 `push` | 流程沿用（`createPushSync`）。要補：狀態不能當場回值時的做法（1.1） |
| 系統通知寄出後要不要推鎖屏：`supabase/functions/_shared/notice_push.ts` 的 `pushNoticeIfDue` | 路線一沿用不動；路線二要改「沒有 Firebase 就不推」那一句 |
| 註冊與取消：`android_push_register`、`android_push_unregister` | Rust 內容沿用，要讓 iPhone 也編進去（2.2） |
| 設定頁「App 關著時也通知我」：`pushSettingView` | 沿用；只換被拒絕時的說明文字 |

### 3.6 整理的人建議（還沒決定）

先走路線一：後台只多一段設定、不用自己顧憑證更新，安卓與 iPhone 同一條通道，擁有者要提供的 Apple 金鑰兩條路都一樣要。代價是 App 要多裝 Firebase 的 iPhone 套件，而且要跟著它換到新識別碼。路線二的好處是不經過 Google，代價是後台多一條自己維護的通道。要不要照這個建議由領隊拆單時定。

## 四、上架審查（#6392）

依據是 Apple 的[審查規定][review]，頁面標示最後更新 2026-10-16。以下每段都附條文編號與查詢日期；規定會改，送審前要再對一次。「符不符合」是照條文字面對現在的安卓版與後台做的判斷，不是 Apple 的答覆；標「推測」的要問過才算數。

| 題目 | 條文 | 現況 |
|---|---|---|
| 遠端控制電腦 | 4.2.7 | 有風險，要先問 Apple |
| 帳號刪除 | 5.1.1(v) | 不符合 |
| 第三方登入與 Apple 登入 | 4.8 | 不符合 |
| App 內賣數位訂閱 | 3.1.1、3.1.3 | 現在沒有收費，不適用；收費前要處理 |
| 主要內容是網頁畫面 | 4.2 | 推測符合 |
| App 隱私標示 | 5.1.1(i) 與 App 隱私說明 | 還沒填；下面有草稿 |
| 使用者之間的內容 | 1.2 | 不符合 |

### 4.1 遠端控制電腦

- **官方條文：** [審查規定][review] 4.2.7。遠端桌面類的 App，如果顯示的是「特定軟體或服務」而不是整台電腦的畫面，要做到五件事，跟 ASN 有關的是：只能連使用者自己的電腦，而且兩端都要在同一個區域網路（a）；軟體完全在電腦上執行（b）；帳號的建立與管理要從電腦那端開始（c）；不能是雲端程式的精簡用戶端（e）。
- **查詢日期：** 2026-12-23
- **ASN 現況：** 手機能看電腦上夥伴的終端並在上面打字（`app/src-tauri/src/android/android.rs` 的 `term_view_remote_start`、`term_view_remote_input`），也能請電腦開新夥伴、切換帳號。連線經過後台與即時頻道，不限區域網路；帳號可以直接在手機上建立。
- **符不符合：** 如果 Apple 把看終端這一塊當成 4.2.7 說的遠端桌面，（a）與（c）就不符合。ASN 主要是傳訊息，算不算「遠端桌面類」條文沒有寫，未確認。
- **要補什麼：** 送審前預約 [App 審查諮詢][review-meet]，問看終端與打字算不算 4.2.7（官方寫明諮詢不等於核准）；審查備註寫清楚這個功能只連本人自己的電腦、要先在電腦上允許；準備一個退路：iPhone 版先不開看終端與打字，用能力表關掉。退路要不要用，由擁有者決定。

### 4.2 帳號刪除

- **官方條文：** [審查規定][review] 5.1.1(v)：能建立帳號的 App，要能在 App 內刪除帳號。細節看[帳號刪除說明][acct-del]：入口要好找；只停用不算；不能要求寫信、打電話才能刪（高度管制的行業例外）；需要時間處理可以，但要告訴使用者多久、做完要通知；和別人分享的內容也要一起刪，法律要求保留的要說明。
- **查詢日期：** 2026-12-23
- **ASN 現況：** App 裡沒有刪除帳號的入口；[隱私權政策](../../site_official/public/privacy.html)第七節寫的是請使用者來信。
- **符不符合：** 不符合。
- **要補什麼：** App 內的刪除入口與流程（#2996 已拆：後台要清什麼 #6468、多久生效 #6471、網頁入口 #6481）；刪除完成的通知；加了 Apple 登入之後，刪帳號時要一併撤銷 Apple 那邊的授權（[TN3194][siwa-revoke]）；隱私權政策跟著改。

### 4.3 第三方登入與 Apple 登入

- **官方條文：** [審查規定][review] 4.8：用 Google、Facebook 這類第三方或社群登入來建立主要帳號的，要另外提供一種同等的登入方式，而且那一種要：只收姓名與電子郵件、讓使用者可以不公開自己的電子郵件、沒有同意就不拿使用紀錄做廣告。只用自家帳號、企業或學校帳號、政府身分、或專門某一家服務的用戶端可以不用。
- **查詢日期：** 2026-12-23
- **ASN 現況：** 登入只有 Google 與 GitHub（`app/ui/lib/account/login.mjs` 的 `PROVIDERS`），另有「用 LINE 登入」的設計稿在 #6371。主線已經有的 LINE 登入（`app/ui/lib/liff/liff-login.mjs`）只給從 LINE 打開的網頁用，App 裡沒有。
- **符不符合：** 不符合。條文沒有指定一定要 Apple 登入，只要滿足三個條件；Google、GitHub、LINE 有沒有滿足，官方沒有列（未確認）。Apple 登入可以隱藏電子郵件，Apple 也寫明不拿它來分析使用者（[Apple 登入設計規範][siwa-hig]），推測最不會有爭議。
- **要補什麼：** 登入畫面加 Apple 登入，按鈕不能比別的登入按鈕小，也不能要捲動才看得到（[Apple 登入設計規範][siwa-hig]）；#6371 的設計稿一起畫；開發者後台打開 Apple 登入能力。兩件會連帶影響的事：使用者可以給一個轉寄用的隨機電子郵件，所以同電子郵件自動連結（#6370）對這種人不會生效；登入流程要在 App 內完成，Apple 寫明跳到預設瀏覽器登入不合適（[帳號刪除說明][acct-del]的問答，做法見 1.4）。

### 4.4 App 內賣數位訂閱

- **官方條文：** [審查規定][review] 3.1.1：要在 App 裡解鎖功能或訂閱，必須用 App 內購買。3.1.3(b)：在別的平台或網站買的功能可以在 App 裡用，前提是 App 內購買也買得到同樣的東西。3.1.1(a)、3.1.3：除了美國商店，App 裡不能有按鈕、連結或文字叫人去別的地方付款；部分地區可以另外申請許可。3.1.3(c)：只直接賣給公司行號、給員工用的，可以在外面買；賣給個人、單一使用者或家庭的必須用 App 內購買。
- **查詢日期：** 2026-12-23
- **ASN 現況：** 沒有收費功能（#2995 排在 0.9）。
- **符不符合：** 現在不適用。
- **要補什麼：** 開始收費前，照 #6457 的三個方案各自對一次：方案一（App 內購買）符合。方案二（只在網頁付款、App 顯示目前方案）：付費功能只要在 App 裡能用，照 3.1.3(b) 就要同時有 App 內購買；有沒有符合哪一條例外要另外確認。方案三（手機不出現購買內容）：只是不顯示還不夠，付費功能在 App 裡能不能用才是重點。台灣能不能申請外部付款的許可：未確認。抽成由 #6423 查，這裡不寫。

### 4.5 主要內容是網頁畫面

- **官方條文：** [審查規定][review] 4.2：App 要比「重新包裝的網站」多出東西，要像一個 App。2.5.2：App 要自成一包，不能下載會改變功能的程式。2.5.6：瀏覽網頁的 App 要用系統的 WebKit。
- **查詢日期：** 2026-12-23
- **ASN 現況：** 畫面是網頁技術寫的，但檔案包在 App 裡（`app/src-tauri/tauri.conf.json` 的 `frontendDist`），不是打開網站；另有推播、通話、念出、本人驗證、匯出檔案等原生功能。
- **符不符合：** 推測符合。沒有找到條文禁止用網頁技術做畫面；審查的人怎麼看，未確認。
- **要補什麼：** 第一次送審就要有推播、分享、本人驗證這些原生功能，不要只送一個殼；審查備註寫出網頁版做不到、App 才有的功能；維持畫面檔包在 App 裡，不改成從網站載入。

### 4.6 App 隱私標示

- **官方條文：** [審查規定][review] 5.1.1(i)：商店頁與 App 內都要連得到隱私權政策。[App 隱私說明][privacy-label]：只要資料離開手機、而且留存超過處理那一次請求所需的時間，就算「蒐集」，自己與第三方元件的都要申報，並說明是不是連到使用者身分、有沒有拿去追蹤。
- **查詢日期：** 2026-12-26
- **ASN 現況：** App 的「關於」有隱私權政策連結（`app/ui/lib/update/about-info.mjs`）。標示還沒填。
- **符不符合：** 連結符合；標示是上架時才填。
- **要補什麼：** 照下表填。填之前先對隱私權政策，有兩件事：
  - 手機的語音辨識（聲音交給手機系統處理）與本人驗證這兩段，由 #6465 補寫。填表時看官網上的政策有沒有「手機版的語音輸入與通話」與「手機的本人驗證」這兩段，沒有就先等 #6465。那兩段是照安卓寫的，iPhone 做好之後要再對一次。
  - 政策還寫手機會用相機掃 QR code，現在的 `AndroidManifest.xml` 沒有相機權限；要不要改由擁有者定（#6465）。

草稿（依據是[隱私權政策](../../site_official/public/privacy.html)與程式；分類名稱照 Apple 的英文，方便對表單）：

| Apple 的分類 | 蒐集 | 連到身分 | 用來追蹤 | ASN 的什麼資料 |
|---|---|---|---|---|
| Name | 是 | 是 | 否 | 登入服務給的顯示名稱、暱稱 |
| Email Address | 是 | 是 | 否 | 登入服務給的電子郵件 |
| User ID | 是 | 是 | 否 | 帳號代號 |
| Device ID | 是 | 是 | 否 | 設備代號、推播權杖 |
| Emails or Text Messages | 是 | 是 | 否 | 訊息內容、寄件與收件的人、時間 |
| Photos or Videos | 是 | 是 | 否 | 傳送的照片、設備大頭貼 |
| Precise Location | 未確認 | 未確認 | 否 | 沒有位置權限；但開了「傳圖時保留位置」的人，傳出的照片會帶拍攝地點。要不要另外算一類，和 Google 那份的「精確位置」一起定 |
| Other User Content | 是 | 是 | 否 | 傳送的檔案、個人訊息、群組與設備名稱、受邀者的身分備註；替電腦開新夥伴時填的名稱、選的資料夾與第一句話 |
| Usage Data（Product Interaction 或 Other Usage Data，填哪一類由填表的人定） | 是 | 是 | 否 | 已讀位置、線上狀態、App 是不是開在前面、對權限框選了哪一項、釘選的對話（`supabase/functions/_shared/read_sync.ts`、`supabase/functions/_shared/asn_presence.ts`、`supabase/functions/_shared/perm_request.ts`） |
| Audio Data | 未確認 | 未確認 | 否 | 通話的聲音不經過 ASN 後台，但系統辨識可能送到 Apple（[語音辨識權限][speech-perm]）；要不要算自己蒐集，官方沒寫 |
| Other Diagnostic Data | 是 | 未確認 | 否 | 伺服器紀錄：呼叫時間、IP 位址、錯誤訊息；算哪一類由填表的人再對一次 |

跟 Google Play 那份草稿（#6484）對過，蒐集的東西一致，填法有兩處不同（Precise Location 是之後才加的，還沒對）：

- **聲音：** Google 那份先填「否」，列為要人點頭的判斷；這裡寫未確認。兩邊問的是同一件事，要一起定，而且 iPhone 還要看用哪一套辨識（1.1）。
- **伺服器紀錄：** Apple 只要留存超過處理請求的時間就算蒐集，所以這裡列出來；Google 的診斷類問的是 App 的效能與錯誤資料，那份填「否」。這是照兩邊的定義判斷的，不是官方的答覆。

用途都是 App Functionality。ASN 不放廣告、不用分析或追蹤的第三方程式（隱私權政策第五節）。

### 4.7 使用者之間的內容

單上沒有點名，查規定時看到的，因為會擋上架所以寫進來。

- **官方條文：** [審查規定][review] 1.2：能讓使用者張貼或傳送內容的 App，要有過濾不當內容的方法、檢舉的方法並及時處理、封鎖使用者的功能，以及公開的聯絡方式。
- **查詢日期：** 2026-12-23
- **ASN 現況：** 能和別人的帳號傳訊息、進群組；畫面與後台搜尋「檢舉」「封鎖」都沒有找到。官網與隱私權政策有聯絡方式。
- **符不符合：** 不符合（聯絡方式除外）。
- **要補什麼：** 檢舉、封鎖、過濾三項，以及誰來處理檢舉。

### 4.8 送審時還會用到的規定

| 條文 | 規定什麼 | ASN 要準備什麼 |
|---|---|---|
| [審查規定][review] 2.1(a) 與送審前須知 | 要給審查的人能用的示範帳號，需要的硬體或說明也要給；不明顯的功能寫在備註 | 示範帳號，以及一台一直開著、有夥伴在線的電腦，不然 App 裡看不到東西 |
| [審查規定][review] 4.5.4 | 推播不能是使用 App 的前提，也不該送敏感或機密資料 | 現況符合：可以關掉，內容是固定文字 |
| [審查規定][review] 5.1.2(i) | 個人資料交給第三方（條文點名第三方 AI）要講清楚交給誰，並先取得同意 | 訊息會送到使用者自己的 AI 夥伴；現在只寫在隱私權政策，App 內有沒有先取得同意要另外確認 |
| [審查規定][review] 2.5.14 | 錄音要使用者同意，而且要看得出正在錄 | 通話畫面本來就顯示「聽你說」；兩個權限說明字要寫清楚用途 |
| [第三方套件要求][sdk-list] | 名單上的套件要附隱私清單 | 推播走 Firebase 的話，`FirebaseMessaging`、`FirebaseCore`、`FirebaseInstallations` 都在名單上 |

[wk-reply]: https://developer.apple.com/documentation/webkit/wkscriptmessagehandlerwithreply
[tauri-mobile]: https://v2.tauri.app/develop/plugins/develop-mobile/
[tauri-link]: https://v2.tauri.app/plugin/deep-linking/
[haptic]: https://developer.apple.com/documentation/uikit/uiimpactfeedbackgenerator
[doc-picker]: https://developer.apple.com/documentation/uikit/uidocumentpickerviewcontroller
[share]: https://developer.apple.com/documentation/uikit/uiactivityviewcontroller
[speech]: https://developer.apple.com/documentation/speech/sfspeechrecognizer
[speech-transcriber]: https://developer.apple.com/documentation/speech/speechtranscriber
[speech-analyzer]: https://developer.apple.com/videos/play/wwdc2025/277/
[speech-perm]: https://developer.apple.com/documentation/speech/asking-permission-to-use-speech-recognition
[mic-key]: https://developer.apple.com/documentation/bundleresources/information-property-list/nsmicrophoneusagedescription
[open-settings]: https://developer.apple.com/documentation/uikit/uiapplication/opensettingsurlstring
[photo-privacy]: https://developer.apple.com/documentation/photokit/delivering-an-enhanced-privacy-experience-in-your-photos-app
[photo-picker]: https://developer.apple.com/videos/play/wwdc2023/10107/
[tts]: https://developer.apple.com/documentation/avfaudio/avspeechsynthesizer
[notif-perm]: https://developer.apple.com/documentation/usernotifications/asking-permission-to-use-notifications
[notif-clear]: https://developer.apple.com/documentation/usernotifications/unusernotificationcenter/1649500-removedeliverednotifications
[apns-reg]: https://developer.apple.com/documentation/usernotifications/registering-your-app-with-apns
[local-auth]: https://developer.apple.com/documentation/localauthentication/logging-a-user-into-your-app-with-face-id-or-touch-id
[no-passcode]: https://developer.apple.com/documentation/localauthentication/laerror-swift.struct/code/passcodenotset
[idle]: https://developer.apple.com/documentation/uikit/uiapplication/isidletimerdisabled
[lifecycle]: https://developer.apple.com/documentation/uikit/managing-your-app-s-life-cycle
[assoc]: https://developer.apple.com/documentation/xcode/supporting-associated-domains
[web-auth]: https://developer.apple.com/documentation/authenticationservices/authenticating-a-user-through-a-web-service
[acct-del]: https://developer.apple.com/support/offering-account-deletion-in-your-app/
[ios-fs]: https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/FileSystemProgrammingGuide/FileSystemOverview/FileSystemOverview.html
[keychain]: https://developer.apple.com/documentation/security/ksecattraccessibleafterfirstunlockthisdeviceonly
[backup]: https://developer.apple.com/documentation/foundation/optimizing-your-app-s-data-for-icloud-backup
[rust-instant]: https://doc.rust-lang.org/std/time/struct.Instant.html
[fcm-cross]: https://firebase.google.com/docs/cloud-messaging/customize-messages/cross-platform
[fcm-ios]: https://firebase.google.com/docs/cloud-messaging/ios/get-started
[fcm-fid]: https://firebase.google.com/docs/cloud-messaging/migrate/tokens-to-fids
[fb-ios]: https://firebase.google.com/docs/ios/setup
[apns-key]: https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns
[apns-send]: https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns
[apns-resp]: https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns
[apns-payload]: https://developer.apple.com/documentation/usernotifications/generating-a-remote-notification
[deno-fetch]: https://docs.deno.com/api/deno/fetch/
[review]: https://developer.apple.com/app-store/review/guidelines/
[review-meet]: https://developer.apple.com/help/app-review/before-submitting-for-review/app-review-appointment/
[siwa-revoke]: https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple
[siwa-hig]: https://developer.apple.com/design/human-interface-guidelines/sign-in-with-apple
[privacy-label]: https://developer.apple.com/app-store/app-privacy-details/
[sdk-list]: https://developer.apple.com/support/third-party-SDK-requirements/
[fcm-recv]: https://firebase.google.com/docs/cloud-messaging/ios/receive-messages

## 之後要拆成實作單的項目

來自安卓外殼盤點（第一節）：

1. iPhone 外殼與網頁的橋：決定回值的方法怎麼改成等結果，`androidBridge` 與呼叫端一起改；外殼事件照原名送（`shell:photo` 看 1.1 的結果，可能不用）。
2. iPhone 的能力表，以及 1.5 列的畫面判斷（誰算手機、拿哪張能力表、本機平台）。
3. 1.5 列的安卓專用文字：商店更新、推播權限說明、麥克風與相機的權限說明、匯出與「下載」資料夾、支援平台。
4. 震動、螢幕恆亮、分享文字與檔案、打開 App 設定。
5. 選照片：先在實機確認網頁的檔案欄位帶不帶拍攝地點，再定要不要自己開選照片畫面（1.1）。
6. 匯出收到的檔案與「還在不在」（含 `saved_loc.rs` 的位址格式）；要先定使用者看到的流程。
7. 通話的聽與說、念出訊息；先定用哪一套語音辨識（1.1），並在實機確認中文（台灣）辨識與聲音。
8. 本人驗證（含憑證檔與說明檔的位置）。
9. 鑰匙圈保護金鑰與登入資料、私有資料夾位置、不進備份。
10. 登入改用 App 內的登入視窗，後台加回跳網址；第一次登入後不重開 App 就換上新身分。
11. 邀請連結：關聯網域與官網三個網域的檔案。
12. 實機看畫面：安全區、鍵盤、縮放、進背景時通話與念出要停。

來自條件編譯盤點（第二節）：

13. 讓 iPhone 編得過：手機指令清單、`android` 模組拆成手機共用與安卓專用、開瀏覽器、`Cargo.toml` 兩段。
14. 「手機都要」的 27 處照 2.7 選定的做法改；做完用 2.1 的指令再數一次。
15. 開機後時間換成睡眠時也會走的時鐘。

來自推播調查（第三節）：

16. 定推播走哪一條路，照 3.1 那一列拆後台、原生、官網隱私頁三張。
17. 權杖檢查放寬到收得下新的識別碼（安卓與 iPhone 一起）；先在實機確認拿到的是什麼。
18. 後台的註冊與挑選函式加上 `ios`，`relay.device_keys` 的平台也一起。

來自上架審查調查（第四節）：

19. 遠端看終端與打字：先向 Apple 諮詢，再由擁有者決定第一版開不開。
20. App 內刪除帳號（接 #2996 已拆的單），加 Apple 登入後一併撤銷授權。
21. Apple 登入：登入畫面、後台登入設定、和現有帳號怎麼對上（接 #6371、#6370）。
22. 檢舉、封鎖、過濾不當內容。
23. App 隱私標示定稿、隱私權政策補齊（接 #6465）。
24. 審查用的示範帳號與示範電腦、審查備註。
25. 開始收費前照 4.4 對 #6457 選定的方案。
