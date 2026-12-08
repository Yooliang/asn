# 第三方元件與授權

ASN 自己的程式碼採用 **MIT** 授權（根目錄的 `LICENSE`，擁有者 2026-10-27 決定，見 #326）。下列元件來自第三方，各自沿用原本的授權。

| 元件 | 用在哪裡 | 授權 | 說明 |
|---|---|---|---|
| [edge-tts](https://github.com/rany2/edge-tts) 7.3.1 的 `drm.py` | `cloudflare/edge-tts/drm.js` | **LGPL-3.0** | 逐行移植成 JavaScript。這個檔案（以及由它衍生的修改）照 LGPL-3.0 授權，不受 ASN 主授權影響。edge-tts 除了 `srt_composer.py`（MIT）以外，其餘檔案都是 LGPLv3。 |
| [LobeHub Icons](https://github.com/lobehub/lobe-icons)（`@lobehub/icons-static-svg` 1.95.1） | `app/ui/lib/roster/vendor-icons.mjs` 裡的 claude、openai、gemini、grok、deepseek、minimax 圖示 | MIT | 詳見 `docs/ASN-VENDOR-ICONS.md`。pi、acp、aegis、other 的圖示是自己畫的。 |
| [DiceBear](https://www.dicebear.com/) `@dicebear/core`、`@dicebear/shapes` 9.4.2 | 自動產生的大頭貼（建置時打包成 `ui/vendor/dicebear.mjs`，不放進倉庫） | 程式碼 MIT；Shapes 風格 CC0 1.0 | 「Shapes by DiceBear, licensed under CC0 1.0」。 |
| [WezTerm](https://github.com/wez/wezterm) 20240203 | 隨電腦版安裝檔附帶（建置時放進 `src-tauri/resources/wezterm/`，不放進倉庫） | MIT | 安裝檔裡附上原授權文字 `LICENSE.md` 和來源說明 `SOURCE.txt`。 |
| [xterm.js](https://xtermjs.org/) `@xterm/xterm` 5.5.0 | 在畫面裡看終端（建置時打包成 `ui/vendor/`） | MIT | |
| [Vue](https://vuejs.org/) | 介面框架（建置時打包成 `ui/vendor/`） | MIT | |
| [PDF.js](https://mozilla.github.io/pdf.js/) `pdfjs-dist` 6.5.438 | 在 ASN 裡預覽 pdf（建置時放進 `ui/vendor/pdfjs/`，帶哪些檔見 `build/lib/pdfjs-vendor.mjs`） | Apache-2.0 | 一起帶的字對照表、字型（Foxit、Liberation）、影像解碼與色彩元件（OpenJPEG、JBIG2、qcms 等）各有授權檔，跟檔案放在同一個資料夾。 |
| [secret-service](https://github.com/hwchen/secret-service-rs) 5.2.0（Rust crate，連同相依的 aes、cbc、hkdf、hmac、sha2、num 等） | Linux 版用系統金鑰庫保護登入資料和設備金鑰（`src-tauri/src/device/keystore.rs`），只編進 Linux 版 | MIT OR Apache-2.0 | 編譯時連結，不放原始碼進倉庫。 |

**從 Irori 移植的程式**（`app/ui/lib/voice/stt-text.mjs`、`voice-activity.mjs` 等）：Irori 是同一位作者的專案，跟 ASN 用同一個授權，不另外列出。

**Edge TTS 代理**（`cloudflare/edge-tts/`）呼叫的是微軟 Edge「大聲朗讀」的非公開介面，見該資料夾的 README。開源版預設不啟用。
