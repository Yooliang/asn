# iPhone 版：盤點與調查（#2994）

擁有者 2026-12-23 在 #6390 決定：0.8 做 iPhone 原生 App，並公開上架 App Store。這份文件列出現在的程式有哪些要為 iPhone 重做，供拆實作單用；這裡不寫程式，也不替還沒決定的事做決定。

安卓外殼怎麼設計看 [ANDROID.md](ANDROID.md)，安卓推播怎麼設計看 [PUSH-FCM.md](PUSH-FCM.md)，這裡只引用、不重寫。

## 讀法

- 「安卓現在怎麼做」與程式的現況，都是 2026-12-23 在主線 `fe30d28` 讀程式確認的。
- iPhone 那一側的說法附官方文件連結，查詢日期都是 2026-12-23。沒有附連結、又沒有標「推測」的，不要當成事實。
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
| `callAvailable` | `CallVoice.kt` 的 `available`：這支手機有沒有語音辨識服務 | [SFSpeechRecognizer][speech] 的 `isAvailable`；中文（台灣）支不支援要查 `supportedLocales`，未確認 | 要新寫 | 不用 | 要 |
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
| `pushState` | `AsnPush.kt` 的 `state`：unavailable／granted／ask／denied | [通知權限][notif-perm]的授權狀態 | 要新寫 | 要 | 要 |
| `pushAskPermission` | `AsnPush.kt` 的 `askPermission`：自己記「問過」，只問一次 | [通知權限][notif-perm]：系統只會跳一次，之後不再跳，不用自己記 | 要新寫 | 要 | 要 |
| `pushRequestToken` | `AsnPush.kt` 的 `requestToken`：向 Firebase 取權杖 | 看用哪一條推播路線；都要先向 Apple 註冊（[註冊推播][apns-reg]） | 要新寫 | 要 | 要 |
| `pushDeleteToken` | `AsnPush.kt` 的 `deleteToken`：登出時刪掉 Firebase 的權杖 | 看用哪一條推播路線 | 要新寫 | 要 | 要 |
| `confirmViewer` | `ViewerConfirm.kt` 的 `ask`：指紋、臉或螢幕鎖，結果用 confirm 事件回 | [LAContext][local-auth] 的 `deviceOwnerAuthentication`（可退到手機密碼）；沒設密碼的錯誤是 [passcodeNotSet][no-passcode]，對應 no_lock。用臉要在 Info.plist 寫說明字 | 要新寫 | 不用 | 要 |
| `confirmWithToken` | `ViewerConfirm.kt`：同上，驗過才寫憑證檔到 `.irori-asn/consent`，框上的字讀 Rust 寫的說明檔 | 同上；憑證檔與說明檔的位置要和 Rust 端 `app/src-tauri/src/device/consent.rs` 算出同一個資料夾 | 要新寫 | 不用 | 要 |
| `keepAwake` | `AsnBridge.kt` 設視窗旗標，通話中螢幕不關 | [isIdleTimerDisabled][idle]，用完要設回去 | 要新寫 | 不用 | 要 |
| `relaunch` | `AsnBridge.kt` 先叫起新的 App 再結束自己；用在第一次登入建好節點之後 | App 自己重開的官方做法：未確認 | 未確認；沒有的話 Rust 端要改成不重開就換上新身分 | 不用 | 要 |
| `perfLog` | `AsnBridge.kt` 寫一行進系統記錄（`AsnPerf`） | 寫進系統記錄的對應做法：未確認 | 不影響使用；`androidBridge` 沒有這個方法時本來就不帶 | 不用 | 不用 |

### 1.2 外殼推給網頁的事件

事件名與內容形狀登記在 `app/ui/lib/core/rust-events.mjs` 的 `RUST_EVENTS`（來源是 shell 的那幾筆），五個都要由 iPhone 的原生程式照同樣的函式名與內容送出，網頁這邊的 `bindShellEvents`、`onShellEvent` 共用、不用動。

| 事件 | 網頁上的函式 | 安卓誰送 | iPhone 要送什麼 |
|---|---|---|---|
| `shell:push` | `__asnPushEvent` | `MainActivity.kt` 的 `pushEvent`（perm／token／token-error／refresh） | 同樣四種；權杖的字元與長度要符合前端 `isPushToken` 與後台的檢查，見「推播」一節 |
| `shell:call` | `__asnCallEvent` | `CallVoice.kt`（perm／level／partial／result／segment／session-end／error／tts-done／tts-error／background） | 同樣幾種；level 要自己從收到的聲音算（推測） |
| `shell:read` | `__asnReadEvent` | `ReadAloud.kt`（read-done／read-error／read-voices） | 同樣三種，由念出的委派回呼轉送（[AVSpeechSynthesizer][tts]） |
| `shell:fg` | `__asnFgEvent` | `MainActivity.kt` 的 `onStart`、`onStop` | 進前景送 true、進背景送 false（[App 生命週期][lifecycle]） |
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

### 1.4 不在三個出口上的原生部分

| 項目 | 安卓現在怎麼做 | iPhone 對應 | 重做 | 帳號 | 實機 |
|---|---|---|---|---|---|
| 權限 `INTERNET`、`VIBRATE` | `AndroidManifest.xml` | iPhone 要不要宣告：未確認（推測不用） | 沒有這項 | 不用 | 不用 |
| 權限 `POST_NOTIFICATIONS` | `AndroidManifest.xml`＋`AsnPush.kt` | [通知權限][notif-perm]，執行時問 | 要新寫 | 要 | 要 |
| 權限 `RECORD_AUDIO` | `AndroidManifest.xml`＋`CallVoice.kt` | Info.plist 兩段說明字：[麥克風][mic-key]、[語音辨識][speech-perm] | 要新寫 | 不用 | 要 |
| `/i/` 邀請連結 | `AndroidManifest.xml` 三個網域（`myasn.app`、`www.myasn.app`、`asnmessenger.web.app`）；官網放 `site_official/public/wk/assetlinks.json`，由 `site_official/firebase.json` 轉到指定位址。收到後走 `tauri_plugin_deep_link`，Rust 共用 | 通用連結：App 要加關聯網域，**每個網域各放一份** `apple-app-site-association`，不能有轉址（[關聯網域][assoc]）；內容要填開發者團隊代號，`tauri.conf.json` 的 deep-link 設定可沿用（[Tauri 深層連結][tauri-link]） | 設定與官網檔案要新做；Rust 與畫面共用 | 要（團隊代號） | 要 |
| `login-done` 登入回跳 | `AndroidManifest.xml` 的 `tw.yooliang.asn://login-done`，登入完成頁把人帶回 App | 見下一列；用 App 內的登入視窗就不需要回跳 | 沒有這項（改用下一列） | 不用 | 要 |
| 登入開瀏覽器 | `app/src-tauri/src/android/android.rs` 的 `open_url` 開系統瀏覽器，授權碼回到本機位址 `127.0.0.1`（`app/src-tauri/src/accounts/auth/pkce_loopback.rs`） | [ASWebAuthenticationSession][web-auth]：在 App 內開登入頁，用自訂網址把結果交回，不必離開 App。Apple 的說明寫跳到預設瀏覽器登入「不合適」（[帳號刪除說明的問答][acct-del]）。推測：離開 App 去瀏覽器時 App 會被暫停，本機位址收不到回呼 | 要新寫；後台的轉址白名單要多一個回跳網址 | 不用 | 要 |
| App 私有資料夾 | `android.rs` 的 `files_dir`、`app/src-tauri/src/paths/appdir.rs` 算出 `/data/user/…/files` | App 自己的資料要放在 `Library` 底下，使用者看不到（[檔案系統][ios-fs]） | 要新寫 | 不用 | 模擬器夠不夠未確認 |
| 不進系統備份 | `AndroidManifest.xml` 關掉備份，避免兩支手機共用同一把節點金鑰 | 金鑰用「只留在這支」的鑰匙圈等級，不會跟著備份到新手機（[鑰匙圈等級][keychain]）；檔案可標記不備份，但官方寫明只是建議、不保證（[備份][backup]） | 要新寫 | 不用 | 要（換機還原） |
| 用系統金鑰庫保護金鑰 | `app/src-tauri/src/android/android_keywrap.rs` 經 `jni` 呼叫系統金鑰庫，介面是 `Aead` | 鑰匙圈（[鑰匙圈等級][keychain]）；`Aead`、`KeyWrap` 與 `app/src-tauri/src/device/secret_file.rs` 可共用，只換最底下那一層 | 要新寫 | 不用 | 要 |
| 收到的檔案先存私有資料夾 | `android.rs` 的 `relay_attachment_save` 存進 `received` | 同一段 Rust 可用 | 畫面與 Rust 共用；匯出看 `exportFile` | 不用 | 不用 |
| 手機專用的後台指令 | `android.rs` 其餘的 `android_*` 與 `term_view_remote_*` 指令 | 內容與平台無關，只是名字帶 android | 共用；要讓 iPhone 也編進去，見「條件編譯」一節 | 不用 | 不用 |
| 推播接收與通知頻道 | `AsnMessagingService.kt`、`AsnPush.kt` 的 `ensureChannel` | 前景不顯示：由通知中心的委派決定（[接收訊息][fcm-recv]）。通知頻道：iPhone 有沒有對應未確認 | 要新寫 | 要 | 要 |
| 讓出狀態列與鍵盤 | `MainActivity.kt` 的 `onCreate` 把系統列與鍵盤高度變成內距 | 網頁的安全區與鍵盤行為：未確認，要在實機看輸入框會不會被鍵盤蓋住 | 未確認 | 不用 | 要 |
| 鎖住縮放 | `MainActivity.kt` 的 `onWebViewCreate` | `window-ports.mjs` 的 `PHONE_VIEWPORT` 有寫不准縮放，iPhone 照不照做未確認 | 未確認 | 不用 | 要 |
| 進背景就停通話與念出 | `MainActivity.kt` 的 `onStop` | 進背景的回呼（[App 生命週期][lifecycle]） | 要新寫 | 不用 | 要 |
| 查詢系統服務、非必要硬體宣告 | `AndroidManifest.xml` 的 `queries`、`uses-feature` | 安卓才有的宣告 | 沒有這項 | 不用 | 不用 |

### 1.5 畫面與後台裡寫死安卓的地方

原生程式之外，這些地方認得安卓、不認得 iPhone，不改的話 iPhone 會被當成電腦或顯示安卓的字：

- `app/ui/shells/current-shell.mjs` 的 `shellOf`：有 `window.AsnAndroid` 才算手機，沒有就當電腦。
- `app/ui/shells/android-bridge.mjs`、`app/ui/shells/android-confirm.mjs`：只找 `window.AsnAndroid`。
- `app/ui/lib/roster/narrow-settings.mjs`、`app/ui/lib/settings/settings-panel.mjs`、`app/ui/lib/mobile/mobile-settings.mjs`：手機一律拿 `capsAndroid`。
- `app/ui/lib/device/node-platform.mjs` 的 `platformOf`：本機是手機時，後台還沒回報前一律當 android。
- `app/ui/lib/update/play-update.mjs`：商店網址、按鈕文字與「Play 上最新版」的判斷。
- `app/ui/lib/mobile/mobile-push.mjs` 的 `PUSH_TEXT`、`app/ui/lib/mobile/mobile-saved.mjs` 的 `OPEN_FAIL_TEXT` 與匯出失敗文字：寫的是安卓設定的路徑與「下載」資料夾。
- `app/ui/lib/account/add-device.mjs` 的支援平台說明：只列 Windows、Linux、Android。
- 後台 `relay.nodes.platform` 已經收 `ios`（`supabase/migrations/20261102170000_node_platform_phone.sql`），但 `relay.device_keys.platform` 只收 desktop、android、web（`supabase/migrations/20261119200000_web_sessions.sql`），推播也只認 android，見「推播」一節。

[wk-reply]: https://developer.apple.com/documentation/webkit/wkscriptmessagehandlerwithreply
[tauri-mobile]: https://v2.tauri.app/develop/plugins/develop-mobile/
[tauri-link]: https://v2.tauri.app/plugin/deep-linking/
[haptic]: https://developer.apple.com/documentation/uikit/uiimpactfeedbackgenerator
[doc-picker]: https://developer.apple.com/documentation/uikit/uidocumentpickerviewcontroller
[share]: https://developer.apple.com/documentation/uikit/uiactivityviewcontroller
[speech]: https://developer.apple.com/documentation/speech/sfspeechrecognizer
[speech-perm]: https://developer.apple.com/documentation/speech/asking-permission-to-use-speech-recognition
[mic-key]: https://developer.apple.com/documentation/bundleresources/information-property-list/nsmicrophoneusagedescription
[open-settings]: https://developer.apple.com/documentation/uikit/uiapplication/opensettingsurlstring
[tts]: https://developer.apple.com/documentation/avfaudio/avspeechsynthesizer
[notif-perm]: https://developer.apple.com/documentation/usernotifications/asking-permission-to-use-notifications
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
[fcm-recv]: https://firebase.google.com/docs/cloud-messaging/ios/receive-messages

## 之後要拆成實作單的項目

來自安卓外殼盤點（第一節）：

1. iPhone 外殼與網頁的橋：決定回值的方法怎麼改成等結果，`androidBridge` 與呼叫端一起改；五個外殼事件照原名送。
2. iPhone 的能力表，以及 1.5 列的畫面判斷（誰算手機、拿哪張能力表、本機平台）。
3. 1.5 列的安卓專用文字：商店更新、推播權限說明、匯出與「下載」資料夾、支援平台。
4. 震動、螢幕恆亮、分享文字與檔案、打開 App 設定。
5. 匯出收到的檔案與「還在不在」（含 `saved_loc.rs` 的位址格式）；要先定使用者看到的流程。
6. 通話的聽與說、念出訊息；要先在實機確認中文（台灣）辨識與聲音。
7. 本人驗證（含憑證檔與說明檔的位置）。
8. 鑰匙圈保護金鑰與登入資料、私有資料夾位置、不進備份。
9. 登入改用 App 內的登入視窗，後台加回跳網址；第一次登入後不重開 App 就換上新身分。
10. 邀請連結：關聯網域與官網三個網域的檔案。
11. 實機看畫面：安全區、鍵盤、縮放、進背景時通話與念出要停。
