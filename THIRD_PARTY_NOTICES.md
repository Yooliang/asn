# 第三方元件與授權

ASN 自己的程式碼**保留所有權利**（根目錄的 `LICENSE`，擁有者 2026-12-08 決定；先前以 MIT 授權發布的版本仍依 MIT）。下列元件來自第三方，各自沿用原本的授權。

| 元件 | 用在哪裡 | 授權 | 說明 |
|---|---|---|---|
| [edge-tts](https://github.com/rany2/edge-tts) 7.3.1 的 `drm.py` | `cloudflare/edge-tts/drm.js` | **LGPL-3.0** | 逐行移植成 JavaScript。這個檔案（以及由它衍生的修改）照 LGPL-3.0 授權，不受 ASN 主授權影響。edge-tts 除了 `srt_composer.py`（MIT）以外，其餘檔案都是 LGPLv3。 |
| [LobeHub Icons](https://github.com/lobehub/lobe-icons)（`@lobehub/icons-static-svg` 1.95.1） | `app/ui/lib/roster/vendor-icons.mjs` 裡的 claude、openai、gemini、grok、deepseek、minimax 圖示 | MIT | 詳見 `docs/ASN-VENDOR-ICONS.md`。pi、acp、aegis、other 的圖示是自己畫的。 |
| [DiceBear](https://www.dicebear.com/) `@dicebear/core` 與各風格套件 9.4.2 | 自動產生的大頭貼（建置時打包成 `ui/vendor/dicebear*.mjs`，不放進倉庫） | 程式碼 MIT；各風格的圖案授權見下面各列 | 依各列。 |
| 機器人臉、機器人（`@dicebear/bottts-neutral`、`@dicebear/bottts`） | 頭像圖案 | Free for personal and commercial use | 「Bottts by Pablo Stanley」（<https://bottts.com/>）。 |
| 幾何圖形、拇指小人、像素人物（`@dicebear/shapes`、`@dicebear/thumbs`、`@dicebear/pixel-art`） | 頭像圖案 | CC0 1.0 | 「by DiceBear, licensed under CC0 1.0」。 |
| 線條人像（`@dicebear/lorelei`） | 頭像圖案 | CC0 1.0 | 「Lorelei by Lisa Wischofsky」。 |
| 手繪人像（`@dicebear/notionists`） | 頭像圖案 | CC0 1.0 | 「Notionists by Zoish」。 |
| 手繪人物（`@dicebear/open-peeps`） | 頭像圖案 | CC0 1.0 | 「Open Peeps by Pablo Stanley」（<https://www.openpeeps.com/>）。 |
| 大耳卡通臉（`@dicebear/big-ears-neutral`） | 頭像圖案 | CC BY 4.0（需署名） | 改作自「Face Generator by The Visual Team, licensed under CC BY 4.0」。來源 <https://www.figma.com/community/file/986078800058673824>；授權 <https://creativecommons.org/licenses/by/4.0/>；App 內在頭像風格頁署名。 |
| [jSquash](https://github.com/jamsinclair/jSquash) `@jsquash/webp` 1.5.0（內含 [libwebp](https://chromium.googlesource.com/webm/libwebp) 編譯成的 WebAssembly） | 瀏覽器自己不會輸出 webp 時（Safari、iPhone），傳照片改用它轉檔（建置時打包成 `ui/vendor/webp-encoder.mjs`，不放進倉庫） | jSquash 為 Apache-2.0；libwebp 為 BSD-3-Clause | Copyright (c) 2010, Google Inc.（授權全文在套件的 `codec/LICENSE.codec.md`） |
| [LINE Front-end Framework（LIFF）SDK](https://developers.line.biz/en/docs/liff/) `@line/liff` 2.32.0（連同相依的 `@liff/*`） | LINE 裡的入口：初始化、登入、取 ID token（建置時只打包這幾個模組成 `ui/vendor/liff.mjs`，不放進倉庫） | 套件寫明「Using LIFF means you agree to the LINE Developers Agreement」 | 用 LIFF 就受 LINE Developers Agreement 約束（套件說明附的連結 <https://terms2.line.me/LINE_Developers_Agreement>）；不是開源授權。 |
| [WezTerm](https://github.com/wez/wezterm) 20240203 | 隨電腦版安裝檔附帶（建置時放進 `src-tauri/resources/wezterm/`，不放進倉庫） | MIT | 安裝檔裡附上原授權文字 `LICENSE.md` 和來源說明 `SOURCE.txt`。 |
| [xterm.js](https://xtermjs.org/) `@xterm/xterm` 5.5.0 | 在畫面裡看終端（建置時打包成 `ui/vendor/`） | MIT | |
| [Vue](https://vuejs.org/) `vue` | 介面框架（建置時打包成 `ui/vendor/`） | MIT | |

## Rust 套件

用 0.4.13 版的 `app/src-tauri/Cargo.lock` 掃出來的：第三方套件共 599 個，授權欄沒有空白或自訂的。其中真的編進安裝包的（建置工具、巨集和測試用的不算），各平台合計 373 個：

| 平台 | 編進去的套件 | 寬鬆授權 | 需要告知 |
|---|---|---|---|
| Windows 電腦版 | 245 | 244 | 1 |
| Linux 電腦版 | 314 | 311 | 3 |
| Linux 無視窗橋（x86_64、aarch64） | 200 | 198 | 2 |
| 安卓版 | 241 | 235 | 6 |
| 合計（去掉重複） | 373 | 367 | 6 |

寬鬆授權的 367 個不逐一列出，授權種類是 MIT、Apache-2.0（含 LLVM 例外條款）、BSD-2-Clause、BSD-3-Clause、ISC、Zlib、0BSD、BSL-1.0、CC0-1.0、MIT-0、Unlicense、Unicode-3.0；一個套件給多種授權可選的，選其中寬鬆的那一種。`secret-service` 也是寬鬆授權，另列一列說明用途。

需要告知的逐列如下。都沒有修改過，原始碼就是 crates.io 上同一個版本的套件。

| 元件 | 用在哪裡 | 授權 | 原始碼取得處 |
|---|---|---|---|
| [option-ext](https://crates.io/crates/option-ext) 0.2.0 | Windows 電腦版、Linux 電腦版、安卓版（找使用者資料夾位置的套件帶進來的） | MPL-2.0 | <https://github.com/soc/option-ext> |
| [cssparser](https://crates.io/crates/cssparser) 0.37.0 | 安卓版（Tauri 處理網頁內容的套件帶進來的） | MPL-2.0 | <https://github.com/servo/rust-cssparser> |
| [dtoa-short](https://crates.io/crates/dtoa-short) 0.3.5 | 安卓版（`cssparser` 帶進來的） | MPL-2.0 | <https://github.com/upsuper/dtoa-short> |
| [selectors](https://crates.io/crates/selectors) 0.38.0 | 安卓版（Tauri 處理網頁內容的套件帶進來的） | MPL-2.0 | <https://github.com/servo/stylo> |
| [webpki-roots](https://crates.io/crates/webpki-roots) 0.26.11、1.0.10 | Linux 電腦版、Linux 無視窗橋、安卓版（加密連線用的根憑證清單） | CDLA-Permissive-2.0 | <https://github.com/rustls/webpki-roots> |
| [cssparser-macros](https://crates.io/crates/cssparser-macros) 0.7.1 | 只在建置時用，不在安裝包裡 | MPL-2.0 | <https://github.com/servo/rust-cssparser> |
| [webpki-root-certs](https://crates.io/crates/webpki-root-certs) 1.0.10 | 只登記在 `Cargo.lock`，Windows、Linux、安卓版都沒有編進去 | CDLA-Permissive-2.0 | <https://github.com/rustls/webpki-roots> |

授權全文：MPL-2.0 <https://www.mozilla.org/MPL/2.0/>；CDLA-Permissive-2.0 <https://cdla.dev/permissive-2-0/>。

寬鬆授權裡另外說明用途的：

| 元件 | 用在哪裡 | 授權 | 說明 |
|---|---|---|---|
| [secret-service](https://github.com/hwchen/secret-service-rs) 5.2.0（Rust crate，連同相依的 aes、cbc、hkdf、hmac、sha2、num 等） | Linux 版用系統金鑰庫保護登入資料和設備金鑰（`src-tauri/src/device/keystore.rs`），只編進 Linux 版 | MIT OR Apache-2.0 | 編譯時連結，不放原始碼進倉庫。 |

## 安卓元件

安卓版除了上面的 Rust 套件，還打包了下列元件。這裡列的是 `app/src-tauri/gen/android/app/build.gradle.kts` 直接寫的，加上 Tauri 外殼與外掛自己的 gradle 檔直接寫的；版本以那些檔為準。表上的 androidx、Material、Firebase 元件自己再帶進來的其他元件（例如別的 androidx 套件、Google Play 服務的套件）沒有列在這裡。

| 元件 | 誰帶進來的 | 授權 | 說明 |
|---|---|---|---|
| `androidx.webkit:webkit` | `build.gradle.kts` | Apache-2.0 | 顯示介面的網頁元件 |
| `androidx.appcompat:appcompat` | `build.gradle.kts`、Tauri 外殼、對話框與深層連結外掛 | Apache-2.0 | 相容舊版安卓的介面元件 |
| `androidx.activity:activity-ktx` | `build.gradle.kts` | Apache-2.0 | 畫面的外框 |
| `com.google.android.material:material` | `build.gradle.kts`、Tauri 外殼、對話框與深層連結外掛 | Apache-2.0 | Material 介面元件 |
| `androidx.lifecycle:lifecycle-process` | `build.gradle.kts` | Apache-2.0 | 判斷 App 在前景還是背景 |
| `androidx.biometric:biometric` | `build.gradle.kts` | Apache-2.0 | 指紋、臉部或螢幕鎖確認 |
| `com.google.firebase:firebase-bom` | `build.gradle.kts` | Apache-2.0 | 只用來決定 Firebase 各元件的版本，本身沒有程式 |
| `com.google.firebase:firebase-messaging` | `build.gradle.kts` | Apache-2.0 | 推播。官方文件寫明一定要有 Google Play 服務才能運作；雲端服務本身另受 Google 的服務條款約束，見 <https://firebase.google.com/terms> |
| `androidx.core:core-ktx` | Tauri 外殼、對話框、深層連結與開啟網址外掛 | Apache-2.0 | 安卓系統功能的相容層 |
| `androidx.browser:browser` | 開啟網址外掛 | Apache-2.0 | 用瀏覽器分頁開網址 |
| `com.fasterxml.jackson.core:jackson-databind` | Tauri 外殼、開啟網址外掛 | Apache-2.0 | 讀寫 JSON；連同 `com.fasterxml.jackson.core:jackson-core` 與 `com.fasterxml.jackson.core:jackson-annotations`，兩個都是 Apache-2.0 |
| `com.fasterxml.jackson.datatype:jackson-datatype-json-org` | Tauri 外殼 | Apache-2.0 | 讀寫 JSON |
| `org.jetbrains.kotlin:kotlin-stdlib` | Kotlin 編譯外掛 | Apache-2.0 | Kotlin 標準函式庫；連同 `org.jetbrains:annotations`（Apache-2.0） |

## 其他說明

**從 Irori 移植的程式**（`app/ui/lib/voice/stt-text.mjs`、`voice-activity.mjs` 等）：Irori 是同一位作者的專案，隨 ASN 主授權，不另外列出。

**Edge TTS 代理**（`cloudflare/edge-tts/`）呼叫的是微軟 Edge「大聲朗讀」的非公開介面，見該資料夾的 README。公開版預設不啟用。
