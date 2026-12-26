# 雲端語音辨識要接在哪（#6397、#6400，母單 #4026）

這份盤點現有的語音輸入、寫出雲端辨識可以接的位置，並列出各家官方價目（第七節），不改程式、不選廠商。內容照 2026-12-26 的主線（`464218b3bb`，0.4.19）重新核對過。
句子後面標「推測」的，是還沒有在手機上試過的判斷；沒有標的都是讀程式確認過的。

## 〇、擁有者已經定的

| 單 | 定了什麼 | 對接法的影響 |
|---|---|---|
| #4026 | 手機內建辨識保留，沒網路或沒設定時退回它 | 要有一個判斷「這次用哪一種」的地方，見第四節 |
| #6408（2026-12-23） | 這一版只做手機；串接寫成之後電腦也能叫用的形狀 | 送雲端的那一段不能只寫在安卓外殼裡 |
| #6411（2026-12-23） | 使用者自己向廠商申請金鑰、填在設定裡，費用直接付給那一家 | 金鑰照設備機密的規矩存；聲音不需要經過 ASN 後台 |
| #6390（2026-12-23） | 0.8 做 iPhone 原生 App | 安卓外殼裡的程式 iPhone 用不到 |

接哪一家（#6405）還沒定。

## 一、現在的語音輸入怎麼走

手機和電腦是兩條不同的路，只有「整理文字」共用。

```
手機：說話 → 系統的語音辨識服務（聲音只在它手上）
        → CallVoice.kt 收到文字，推事件 __asnCallEvent
        → shell-events.mjs 解開成 shell:call → android-bridge.mjs 的 callBridge
        → 語音輸入：mobile-dictation.mjs ／ 通話：mobile-call.mjs
        → stt-text.mjs 的 normalize 整理文字 → 輸入框 ／ 寄出

電腦：說話 → mic.mjs 錄音（ASN 自己拿得到聲音）
        → 語音輸入：voice-input.mjs ／ 通話：call-session.mjs（切句、人聲偵測、封成 WAV）
        → voice-ui.mjs → tauri.mjs 的 sttTranscribe → stt.rs 的 stt_transcribe（本機的 whisper 程式）
        → stt-text.mjs 的 normalize 整理文字 → 輸入框 ／ 寄出
```

有兩點跟 #6397 單上寫的不一樣，以程式為準：

- **手機不走 `voice-input.mjs`。** 那是電腦版錄音的流程。手機的語音輸入是 `mobile-dictation.mjs`，通話是 `mobile-call.mjs`。
- **`speech-split.mjs` 不管辨識。** 它把「要念出來的字」切成幾段，只有念出功能在用。辨識結果的斷句在 `mobile-dictation.mjs` 的 `joinSegments`、`closeSentence`。

### 接點清單

這張表由 `app/test/logic/cloud-stt-doc-6397.test.mjs` 對照程式：檔案或名字不見了、多了一個會開始聽或送辨識的檔沒列進來，測試都會紅。

| 哪一邊 | 檔 | 名字 | 做什麼 |
|---|---|---|---|
| 手機 | `app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/CallVoice.kt` | `listenWith`、`parseNames`、`onBackground`、`micState` | 叫系統辨識開始聽；所有「開始聽」都匯到 `listenWith` 這一個函式 |
| 手機 | `app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/AsnBridge.kt` | `callListenLang`、`callListenSegmentedLang`、`callListen`、`callListenSegmented` | 網頁叫得到的外殼方法；後兩個是沒有語言參數的舊方法 |
| 手機 | `app/ui/shells/android-bridge.mjs` | `callBridge`、`listen`、`stopListen` | 前端唯一叫外殼聽寫的地方；語音輸入與通話都經過它的 `listen` |
| 手機 | `app/ui/lib/mobile/shell-events.mjs` | `bindShellEvents`、`onShellEvent` | 收外殼事件、解開成物件 |
| 手機 | `app/ui/lib/mobile/phone-dictation.mjs` | `createPhoneDictApi` | 把外殼交給語音輸入 |
| 手機 | `app/ui/lib/mobile/mobile-dictation.mjs` | `createMobileDictation`、`hear`、`onError`、`joinSegments`、`closeSentence` | 語音輸入的流程：分段聽、接字、補標點、出錯收尾 |
| 手機 | `app/ui/lib/mobile/phone-call.mjs` | `createPhoneCallApi` | 把外殼交給通話 |
| 手機 | `app/ui/lib/mobile/mobile-call.mjs` | `createMobileCall`、`listenIfDue`、`onError` | 通話的流程：一次聽一句、聽完寄出 |
| 手機 | `app/ui/pages/list/phone-voice.mjs` | `createPhoneVoice` | 手機的語音設定（讀、存、給設定頁看） |
| 手機 | `app/ui/pages/list/chat-open.mjs` | `phoneVoice`、`phoneDict`、`phoneCall` | 把設定、外殼、語音輸入、通話接在一起 |
| 電腦 | `app/ui/lib/voice/mic.mjs` | `createMic`、`micErrorText` | 開麥克風、交回聲音 |
| 電腦 | `app/ui/lib/voice/voice-input.mjs` | `VoiceInput` | 語音輸入的流程：切句、排隊送辨識、逾時、取消 |
| 電腦 | `app/ui/lib/call/call-session.mjs` | `createCallSession` | 通話的流程 |
| 電腦 | `app/ui/lib/voice/voice-ui.mjs` | `createVoiceUi`、`sttTranscribe` | 兩個流程送辨識都在這裡叫後端 |
| 電腦 | `app/ui/lib/core/tauri.mjs` | `makeVoiceApi`、`sttTranscribe` | 前端叫 Rust 語音指令的出口 |
| 電腦 | `app/ui/pages/chat/chat.js` | `createMic`、`createVoiceUi` | 分開的對話視窗建一份 |
| 電腦 | `app/src-tauri/src/media/stt.rs` | `stt_transcribe`、`stt_cancel`、`check_wav`、`too_short_or_quiet`、`run_engine` | 檢查錄音、跑本機的 whisper 程式 |
| 兩邊 | `app/ui/lib/voice/stt-text.mjs` | `normalize`、`buildNameHints`、`namesJsonOf`、`ENGLISH_BIAS_WORDS` | 整理文字、準備要偏向的詞 |
| 兩邊 | `app/ui/lib/voice/voice-prefs.mjs` | `STT_LANGS`、`PHONE_STT_LANGS`、`STT_MODELS`、`phoneSttLangTag`、`normalizeCfg` | 選項與標籤 |

### 會影響接法的現況

| 檔 | 有或沒有 | 字串 | 意思 |
|---|---|---|---|
| `app/src-tauri/gen/android/app/src/main/AndroidManifest.xml` | 有 | `android.permission.RECORD_AUDIO` | 錄音權限已經有宣告 |
| `app/src-tauri/gen/android/app/src/main/AndroidManifest.xml` | 沒有 | `MODIFY_AUDIO_SETTINGS` | 網頁自己開麥克風時要的另一個權限沒有宣告，見第二節 |
| `app/src-tauri/tauri.conf.json` | 有 | `connect-src ipc: http://ipc.localhost` | 網頁只能連 Rust，連不到任何廠商的網址 |
| `app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/CallVoice.kt` | 有 | `override fun onBufferReceived(buffer: ByteArray?) {}` | 系統辨識沒有把聲音交給我們 |
| `app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/CallVoice.kt` | 沒有 | `EXTRA_AUDIO_SOURCE` | 現在沒有把自己錄的聲音餵給系統辨識 |
| `app/ui/lib/mobile/mobile.mjs` | 有 | `return { tts_voice, tts_auto, stt_lang: PHONE_STT_LANGS.includes(stt_lang) ? stt_lang : 'zh' }` | 手機的語音設定只留三個欄位，新欄位不加進來就會被丟掉 |

另外：`app/src-tauri/src/lib.rs` 有兩份指令名單，`stt_status`、`stt_install`、`stt_transcribe`、`stt_cancel` 只在電腦那一份，手機叫不到。

## 二、手機的聲音從哪裡拿

現在聲音在系統的辨識服務裡，ASN 只收到音量、字和錯誤。要送雲端，**一定要改成 ASN 自己錄**。有兩個錄法：

| 錄法 | 怎麼做 | 好處 | 要處理的事 |
|---|---|---|---|
| 外殼錄 | 在 `CallVoice.kt` 用安卓的錄音功能，錄好交給 Rust 或網頁 | 權限、進背景就停、掛斷就放掉麥克風都已經在這個檔 | 切句與人聲偵測現在只有網頁那份（`app/ui/lib/call/call-vad.mjs`、`app/ui/lib/voice/voice-activity.mjs`），要嘛把聲音交給網頁切，要嘛在外殼另寫一份；iPhone 要重寫 |
| 網頁錄 | 手機也用 `mic.mjs` | 切句、人聲偵測、封成 WAV、排隊、逾時（`voice-input.mjs`）全部沿用；電腦與 iPhone 是同一份 | 見下面三點 |

網頁錄要處理的三件事：

1. 安卓外殼用的網頁元件（`wry` 0.57.0 的 `RustWebChromeClient.kt`）收到網頁要麥克風時，會同時要 `MODIFY_AUDIO_SETTINGS` 和 `RECORD_AUDIO`（讀 `wry` 0.57.0 原始碼 `src/android/kotlin/RustWebChromeClient.kt` 第 110～113 行確認的）。前一個沒有宣告，現在直接用很可能被拒絕（推測），要先在 `AndroidManifest.xml` 補宣告。
2. 切到其他程式時要停止錄音。`CallVoice.kt` 的 `onBackground` 只在它自己正在聽（`inCall`）時才推 `background` 事件，網頁錄音時不會推；要改聽 `shell:fg` 事件或讓外殼知道正在錄。
3. `micErrorText` 的說明只分 Windows 和「這台電腦」，手機要換成手機的說法（`mobile-dictation.mjs` 的 `DICT_DENIED` 已經有一句）。

系統辨識和自己錄音能不能同時開沒有試過；接法不要依賴兩個同時開。安卓 13 起可以把自己錄的聲音交給系統辨識（官方新增了 `EXTRA_AUDIO_SOURCE`，見 [安卓 13 的介面變更](https://developer.android.com/sdk/api_diff/33/changes/android.speech.RecognizerIntent)，2026-12-23 查），各家手機支不支援沒有試過；專案最低支援安卓 8（`minSdk = 26`），不能只靠這個。

## 三、三種放法

三種放法都要改的設定與說明：

- 選項與存檔：`app/ui/lib/voice/voice-prefs.mjs`、`app/ui/lib/mobile/mobile.mjs`（`normalizeVoicePrefs`）、`app/ui/pages/list/phone-voice.mjs`
- 設定頁：`app/ui/parts/voice-panel.mjs`（`voiceItems` 與「用手機內建的語音辨識」那句說明）、`app/ui/lib/settings/setting-needs.mjs`、`docs/設定值清單.md`
- 金鑰：`app/src-tauri/src/device/secret_file.rs`（見第六節）
- 對外說明：`site_official/public/privacy.html`、`docs/VOICE.md`、`docs/design/ANDROID.md` 的商店資料申報那段

### 放在原生（安卓外殼直接送廠商）

- **聲音經過哪裡：** 麥克風 → 安卓外殼 → 廠商。不進網頁、不進 Rust、不經過 ASN 後台。
- **要動的檔：**
  - `app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/CallVoice.kt`：自己錄音、切句、送廠商，再用現有的 `partial`、`segment`、`result`、`error` 事件推回去
  - `app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/AsnBridge.kt`、`app/ui/shells/android-bridge.mjs`：多傳「用哪一種」
  - `app/src-tauri/src/android/android_keywrap.rs`：金鑰現在由 Rust 加解密，外殼要用得另開一條把金鑰交過去的路
- **好處：** 事件照舊，語音輸入與通話的流程幾乎不用動。
- **代價：** 電腦叫不到、iPhone 也用不到，跟 #6408 定的「電腦也能叫用的形狀」不合。

### 放在畫面（網頁或外殼錄音，Rust 送廠商）

- **聲音經過哪裡：** 麥克風 → 這支手機的 ASN（網頁，再到 Rust）→ 廠商。不經過 ASN 後台。
- **要動的檔：**
  - `app/src-tauri/src/media/stt.rs`：`stt_transcribe` 檢查完錄音之後分兩邊，本機的走 `run_engine`，雲端的走新的送出函式；`check_wav`、`too_short_or_quiet` 兩邊共用
  - `app/src-tauri/src/lib.rs`：手機那一份指令名單要加上送辨識與取消
  - `app/src-tauri/src/media/voicecfg.rs`、`app/src-tauri/src/settings/docs.rs`：Rust 端要知道用哪一種；手機的語音設定現在存在前端的 `mobilePrefs`，Rust 讀不到，要由呼叫帶進來或改存 `voice.json`
  - `app/ui/lib/core/tauri.mjs`（`makeVoiceApi`）、`app/ui/lib/web/web-commands.mjs`（有新指令才要）
  - `app/ui/shells/android-bridge.mjs`：`callBridge` 的 `listen` 決定這次用哪一種
  - `app/ui/lib/mobile/phone-dictation.mjs`、`app/ui/lib/mobile/phone-call.mjs`、`app/ui/pages/list/chat-open.mjs`：把錄音與送辨識交給語音輸入與通話
  - 網頁錄的話再加 `app/src-tauri/gen/android/app/src/main/AndroidManifest.xml`、`app/ui/lib/voice/mic.mjs`；外殼錄的話再加 `CallVoice.kt`、`AsnBridge.kt`
- **好處：** 電腦的 `sttTranscribe` 本來就走這條路，之後要開雲端只差設定；金鑰留在 Rust。
- **代價：** 手機的流程從「系統給字」變成「自己切句再送」，改動比放在原生多。
- **為什麼不讓網頁直接連廠商：** 要放寬 `app/src-tauri/tauri.conf.json` 的 `connect-src`，金鑰也得進網頁。這跟 `docs/VOICE.md` 寫的「前端拿不到金鑰、不直接連任何網址」相反，`app/test/ui/voice-ui.test.mjs` 也會擋。

### 放在後台轉送（ASN 後台送廠商）

- **聲音經過哪裡：** 麥克風 → 這支手機的 ASN → ASN 後台 → 廠商。
- **要動的檔：**
  - `supabase/functions/relay/index.ts`：多一個動作；另開一個跟 `supabase/functions/_shared/tts.ts` 同樣做法的檔（檢查、限次數、轉送、錯誤代碼）
  - `app/src-tauri/src/relay/client.rs`：現成的 `api_bytes` 是送文字、收聲音，方向相反，要另外處理送聲音
  - 手機錄音與「用哪一種」的部分，要動的檔跟「放在畫面」一樣
- **好處：** 使用者不用自己申請金鑰。
- **代價：** 聲音會經過 ASN 後台，ASN 要墊錢、要算用量與上限。#6411 已經選自帶金鑰，這個放法現在用不到，列在這裡只供比較。

### 比較

| 放法 | 電腦也能叫用（#6408） | 自帶金鑰、不經過 ASN（#6411） | iPhone 能沿用（#6390） |
|---|---|---|---|
| 原生 | 不行 | 可以 | 不行 |
| 畫面 | 可以 | 可以 | Rust 與網頁的部分可以；外殼錄音的部分不行 |
| 後台轉送 | 可以 | 不行 | 可以 |

**建議（Claude 整理，不是擁有者的決定）：** 放在畫面，也就是手機錄音、Rust 送廠商。表上三個條件，另外兩種放法都有一項不行；這個放法只有「外殼錄音」那一段 iPhone 要另做。錄音先試網頁錄，權限那一關在真機上過不了再改外殼錄。

## 四、退回內建辨識的判斷放哪裡

**判斷點只放一處：`app/ui/shells/android-bridge.mjs` 裡 `callBridge` 的 `listen`。** 語音輸入（`mobile-dictation.mjs` 的 `hear`）和通話（`mobile-call.mjs` 的 `listenIfDue`）每次開始聽都會呼叫它，所以每一輪都會重新判斷，兩個流程不用各寫一次。若選放在原生，對應的位置是 `CallVoice.kt` 的 `listenWith`。

| 情況 | 什麼時候知道 | 怎麼判斷 | 這一次怎麼做 |
|---|---|---|---|
| 沒選雲端 | 開始聽之前 | `phone-voice.mjs` 的 `cfg`（跟現在的語言設定同一個來源） | 用內建辨識 |
| 選了雲端、還沒填金鑰 | 開始聽之前 | 問 Rust 有沒有存金鑰，只回有或沒有 | 用內建辨識，並說明還沒填金鑰 |
| 手機沒網路 | 開始聽之前 | `app/ui/shells/page-screen.mjs` 的 `pageNetwork`（`online`） | 用內建辨識 |
| 有網路但連不到廠商、逾時 | 送出之後 | `app/ui/lib/notice/plain-errors.mjs` 的 `isOffline`（認 `err_code.rs` 的「連線失敗」「逾時」） | 這一句用現有的 `MISSED_NOTE` 請使用者再說一次；下一輪 `listen` 改用內建辨識 |
| 金鑰不對、額度用完 | 送出之後 | 廠商回的狀態，在 Rust 轉成錯誤代號 | 不要默默退回：說明原因；下一輪改用內建辨識 |

三件要注意的事：

- 送出之後才失敗的那一句，聲音已經錄完，內建辨識聽不到，只能請使用者重說。
- 現在兩個流程的 `onError` 收到 `network` 的處理不同：語音輸入直接結束，通話連續 3 次才結束。退路要在 `onError` 之前接住，不然語音輸入一斷網就停。
- 手機完全沒有內建辨識時（`available` 是否），語音輸入和通話的按鈕現在不會出現。雲端能用時，這個條件要一起改。

## 五、回來的文字怎麼接上標點與斷句

把雲端結果整理成現有的事件形狀就接得上，不用另寫一套：

1. 一句的結果當成 `segment`（連續聽）或 `result`（聽一句），交給 `mobile-dictation.mjs` 的 `onSegment`、`onResult`；邊講邊出字的家，過程中的字當成 `partial`。
2. `normalize`（`stt-text.mjs`）去雜訊、把中文後面的半形標點換成全形。**不轉簡繁**：擁有者 2026-12-26 決定辨識出什麼就顯示、送出什麼（#7596）。
3. `joinSegments` 接句子：前一句已經有標點就直接接，沒有就補「，」，前一句像在問就補「？」；英文接英文補空格。
4. `closeSentence` 在結束時補「。」，像在問就補「？」（6 個字以上、含中文、結尾沒有標點才補）。

所以廠商自己有標點時不會重複。下表用現在的程式跑出來，測試會重跑：

| 雲端回來的字 | `normalize` 之後 | 說明 |
|---|---|---|
| `请帮我看一下这个 PR, 然后 merge.` | `请帮我看一下这个 PR, 然后 merge.` | 廠商回簡體就照簡體放；標點前面是英文時維持半形 |
| `裡面的软件` | `裡面的软件` | 簡繁混著也照樣放，不換成台灣的說法 |
| `幫我開一張 issue（急件）` | `幫我開一張 issue` | 括號連同裡面的字會被拿掉，這是為了本機辨識的雜訊寫的 |
| `謝謝大家觀看` | （空的） | 整句像影片片尾會被丟掉，也是為本機辨識寫的 |

後兩條規則是針對本機的 whisper 程式。雲端的結果要不要也套用，等 #6402 實測看過再定，不要先改 `normalize`。

要偏向的詞也有現成的：`buildNameHints` 整理夥伴名字，`namesJsonOf` 再接上 `ENGLISH_BIAS_WORDS`（issue、PR、commit、merge、Claude、ASN）。**注意總數上限是 20 個、名字排在前面**，名字滿 20 個時英文詞一個都帶不到。這個上限是為內建辨識定的，接雲端時要照選定那一家的上限另外定。

回來的順序：邊講邊送多句時，後送的可能先回來。`VoiceInput` 用 `queue` 一句接一句送，順序不會亂；不走它的話要自己排。

## 六、沿用哪些現成的

| 現成的 | 在哪裡 | 怎麼沿用 |
|---|---|---|
| 叫安卓外殼的方法（唯一出口） | `app/ui/shells/android-bridge.mjs` 的 `androidBridge` | 新的外殼方法只加在這裡，外殼太舊沒有那個方法就用內建辨識 |
| 收手機外殼推給網頁的事件（唯一出口） | `app/ui/lib/mobile/shell-events.mjs` 的 `bindShellEvents`、`onShellEvent` | 事件名單在 `app/ui/lib/core/rust-events.mjs`；沿用 `shell:call`，不另開一個 |
| 錯誤代號 | `app/src-tauri/src/util/err_code.rs` 的 `stt_missing`、`app/ui/lib/notice/plain-errors.mjs` 的 `isSttMissing` | 沿用「代號寫在 Rust、前端只認代號」的做法。**不能直接拿 `stt_missing` 表示沒填金鑰**：它的意思是還沒下載，前端收到會跳出下載提示 |
| 連不上與逾時 | `app/src-tauri/src/util/err_code.rs` 的 `CONNECT_FAILED`、`TIMED_OUT` | 送廠商失敗時用同樣的字，前端才認得 |
| 錄音格式 | `app/ui/lib/voice/wav.mjs` 的 `takeToWavBase64` | 16 kHz、單聲道、16 位元的 WAV |
| 設備機密的存法 | `app/src-tauri/src/device/secret_file.rs` 的 `write_sealed`、`read_secret`、`platform_aead` | 安卓用系統金鑰庫加密，Windows 用系統的使用者加密；`platform_aead` 在其他電腦系統回「沒有」，電腦版要做時得另外處理。不放進 `mobilePrefs`、`voice.json`，也不寫進記錄 |
| 只存不給看的金鑰欄位 | `app/src-tauri/src/quota/quota_readers/settings.rs` 的 `add_minimax`、`remove_minimax` | 電腦版已有的做法（存在 Windows 認證管理員，其他系統不支援）：可以加、可以刪，畫面只看得到「有沒有」 |

## 七、價格

**查的日期：2026-12-23。** 只看官方的價目頁、說明頁與停用公告，金額都是美元。官方頁沒有的寫「官方沒寫」，不拿第三方的數字補。母單 #4026 在 12-14 的留言列了五項，這裡照那五項各一列。

### 五項對照

| 項目 | 每分鐘 | 關鍵詞提示另計嗎 | 免費額度 | 停用日與接替 | 邊講邊出字 | 中英夾雜 |
|---|---|---|---|---|---|---|
| OpenAI gpt-4o-mini-transcribe | 每分鐘價官方沒寫；[型號頁](https://developers.openai.com/api/docs/models/gpt-4o-mini-transcribe)只寫每百萬個詞元：聲音輸入 3、文字輸入 1.25、文字輸出 5 | [可以帶提示詞](https://developers.openai.com/api/docs/guides/speech-to-text)；有沒有另外加價官方沒寫 | 官方沒寫 | [2027-02-26 停用](https://developers.openai.com/api/docs/deprecations.md)（2026-08-26 公告），接替是 gpt-live-transcribe 或 gpt-transcribe | [錄完的檔可以邊轉邊出字](https://developers.openai.com/api/docs/guides/speech-to-text)；邊講邊送，官方指到 gpt-live-transcribe | 官方沒寫 |
| OpenAI gpt-4o-transcribe | 每分鐘價官方沒寫；[型號頁](https://developers.openai.com/api/docs/models/gpt-4o-transcribe)只寫每百萬個詞元：聲音輸入 6、文字輸入 2.5、文字輸出 10 | [可以帶提示詞](https://developers.openai.com/api/docs/guides/speech-to-text)；有沒有另外加價官方沒寫 | 官方沒寫 | [2027-02-26 停用](https://developers.openai.com/api/docs/deprecations.md)（2026-08-26 公告），接替同上 | [同上](https://developers.openai.com/api/docs/guides/speech-to-text) | 官方沒寫 |
| ElevenLabs Scribe（即時） | [每小時 0.22](https://elevenlabs.io/pricing/api)，約每分鐘 0.0037；Scribe v3 Live 與 v2 Realtime 同價 | 要，[每小時 0.05](https://elevenlabs.io/pricing/api)；另一頁寫[加 20%](https://elevenlabs.io/docs/help-center/product/core-capabilities/speech-to-text/what-is-speech-to-text)，兩頁對不起來 | [每月 4.5 小時即時](https://elevenlabs.io/pricing/api)（表格第一列，頁面沒有直接標明是免費方案） | v3 Live 與 v2 Realtime 的停用日官方沒寫；官方建議[從 v2 Realtime 換到 v3 Live](https://elevenlabs.io/docs/overview/models) | [可以](https://elevenlabs.io/docs/overview/capabilities/speech-to-text) | v3 Live 可以：[打開多語模式後，句子中間換語言也跟得上](https://elevenlabs.io/docs/overview/models)；同一頁寫官方的 SDK 還不支援多語模式與關鍵詞庫，要自己接 WebSocket；[語言清單](https://elevenlabs.io/docs/overview/capabilities/speech-to-text)有中文（普通話）；中英這一組的效果官方沒寫 |
| Deepgram Nova-3 串流（多語） | [0.0058](https://deepgram.com/pricing)，標明是促銷價，原價 0.0092，促銷到什麼時候官方沒寫 | 要，[每分鐘 0.0013](https://deepgram.com/pricing) | [一次送 200 元額度](https://deepgram.com/pricing)，不會過期 | 停用日官方沒寫（[更新紀錄](https://developers.deepgram.com/changelog)沒有 Nova-3 的停用公告） | [可以](https://developers.deepgram.com/docs/nova-3-language-prompting) | [句子中間換語言可以](https://developers.deepgram.com/docs/nova-3-language-prompting)，清單有英文與中文（普通話簡體、粵語繁體），**沒有台灣繁體**；[台灣繁體只在單一語言那一組](https://developers.deepgram.com/docs/models-languages-overview) |
| Google Speech-to-Text V2（Chirp） | [0.016](https://cloud.google.com/speech-to-text/pricing)（每月 50 萬分鐘以內） | [可以帶提示詞句](https://docs.cloud.google.com/speech-to-text/docs/models/chirp-3)；有沒有另外加價官方沒寫 | V2 沒有；[每月 60 分鐘免費只給 V1](https://docs.cloud.google.com/free/docs/free-cloud-features) | 停用日官方沒寫（[版本紀錄](https://docs.cloud.google.com/speech-to-text/docs/release-notes)沒有 Chirp 的停用公告） | [可以](https://docs.cloud.google.com/speech-to-text/docs/models/chirp-3) | 官方只寫[自動辨認並轉寫聲音裡最主要的那個語言](https://docs.cloud.google.com/speech-to-text/docs/models/chirp-3)，夾雜的情況官方沒寫；[語言清單有台灣繁體](https://docs.cloud.google.com/speech-to-text/docs/speech-to-text-supported-languages) |

### OpenAI 的兩個接替型號

前兩項都會在 2027-02-26 停用，要選 OpenAI 的話看這兩個：

| 項目 | 每分鐘 | 關鍵詞提示另計嗎 | 免費額度 | 停用日與接替 | 邊講邊出字 | 中英夾雜 |
|---|---|---|---|---|---|---|
| OpenAI gpt-transcribe | [0.0045](https://developers.openai.com/api/docs/models/gpt-transcribe) | [可以帶關鍵詞](https://developers.openai.com/api/docs/models/gpt-transcribe)；有沒有另外加價官方沒寫 | 官方沒寫 | 停用日官方沒寫 | [一句錄完送出後才開始出字](https://developers.openai.com/api/docs/guides/realtime-transcription) | [型號頁寫可以給多個語言提示，改善多語與夾雜的聲音](https://developers.openai.com/api/docs/models/gpt-transcribe) |
| OpenAI gpt-live-transcribe | [0.017](https://developers.openai.com/api/docs/models/gpt-live-transcribe) | [可以帶關鍵詞](https://developers.openai.com/api/docs/models/gpt-live-transcribe)；有沒有另外加價官方沒寫 | 官方沒寫 | 停用日官方沒寫 | [可以](https://developers.openai.com/api/docs/guides/realtime-transcription) | 可以給多個語言提示；夾雜的情況官方沒寫 |

### 每月 15 小時要多少

照母單的估法，一天講 30 分鐘，一個月 900 分鐘。沒算免費額度與稅。

| 項目 | 每分鐘 | 每月 | 加上關鍵詞提示 |
|---|---|---|---|
| OpenAI gpt-transcribe | 0.0045 | 4.05 | 官方沒寫另計 |
| OpenAI gpt-live-transcribe | 0.017 | 15.30 | 官方沒寫另計 |
| ElevenLabs Scribe v3 Live | 0.0037 | 3.30 | 4.05 |
| Deepgram Nova-3 多語（促銷價） | 0.0058 | 5.22 | 6.39 |
| Deepgram Nova-3 多語（原價） | 0.0092 | 8.28 | 9.45 |
| Google Speech-to-Text V2 | 0.016 | 14.40 | 官方沒寫另計 |

### 跟母單留言不一樣的地方

| 項目 | 留言寫的 | 官方寫的 |
|---|---|---|
| OpenAI 兩個 gpt-4o 型號的每分鐘價 | 0.003、0.006 | 現在的型號頁只有每百萬個詞元的價格，沒有每分鐘價，這兩個數字對不到 |
| OpenAI 停用 | 第三方說 2027-02 | 確認，日期是 2027-02-26；接替有兩個，留言只寫到 gpt-transcribe |
| ElevenLabs 關鍵詞提示 | 每小時約 0.05～0.08 | 每小時 0.05 |
| ElevenLabs 型號 | 只寫 Scribe | 現在的即時型號是 Scribe v3 Live，跟 v2 Realtime 同價 |
| Deepgram 原價 | 約 0.0077 | 0.0077 是單一語言的原價；多語的原價是 0.0092 |
| Deepgram 關鍵詞提示 | 沒寫 | 要另計，每分鐘 0.0013 |
| Deepgram 中英切換 | 未確認 | 官方寫句子中間換語言可以，但多語那一組的普通話只有簡體，另有粵語繁體，沒有台灣繁體 |
| Google 免費額度 | 每月前 60 分鐘免費 | 只給 V1，V2 沒有 |

### 對接法的影響

- **選 Deepgram 多語的話，中文很可能出簡體**（推測，官方的普通話只列簡體，沒寫輸出哪一種字）。ASN 現在不轉簡繁（第五節），所以畫面上看到的、送給夥伴的也會是簡體。
- **關鍵詞的上限各家不同。** ElevenLabs 即時最多 [100 個、合計 1000 個字元](https://elevenlabs.io/docs/overview/capabilities/speech-to-text)；Deepgram [合計 500 個詞元](https://developers.deepgram.com/docs/keyterm)；Google [1000 個詞句](https://docs.cloud.google.com/speech-to-text/docs/models/chirp-3)；OpenAI 的上限官方沒寫。都放得下現在的 20 個。
- **#6402 實測的對象**，OpenAI 建議直接測 gpt-transcribe 與 gpt-live-transcribe，兩個 gpt-4o 型號兩個月後就停了。

### 這些頁是什麼時候的內容

Google 價目頁是 2026-12-23 直接讀到的。其他頁是經查詢工具讀的存檔，存檔日期：OpenAI 停用公告 12-23、gpt-transcribe 12-22、gpt-live-transcribe 12-17、gpt-4o-mini-transcribe 12-20、gpt-4o-transcribe 12-17、轉寫說明 12-21、即時轉寫說明 12-19；ElevenLabs 價目 12-22、型號 12-26 重讀過、語音轉文字說明 12-22；Deepgram 價目 12-22、多語說明 12-22、語言清單 12-26 重讀過、關鍵詞 12-22、更新紀錄 12-23；Google 免費額度 12-23、Chirp 3 12-21、語言清單 12-23、版本紀錄 12-23。ElevenLabs「加 20%」那一頁沒有標存檔日期。

## 八、還沒驗證的

- 手機的網頁能不能開麥克風（第二節第 1 點）、錄到的聲音夠不夠清楚，要真機試。
- 自己錄音時藍牙耳機、來電、切到其他程式的表現，要真機試。
- 各家對中英夾雜的實際效果，是 #6402 的範圍。
