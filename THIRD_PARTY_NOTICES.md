# 第三方元件與授權

ASN 自己的程式碼**保留所有權利**（根目錄的 `LICENSE`，擁有者 2026-12-08 決定；先前以 MIT 授權發布的版本仍依 MIT）。下列元件來自第三方，各自沿用原本的授權。

| 元件 | 用在哪裡 | 授權 | 說明 |
|---|---|---|---|
| [edge-tts](https://github.com/rany2/edge-tts) 7.3.1 的 `drm.py` | `cloudflare/edge-tts/drm.js` | **LGPL-3.0** | 逐行移植成 JavaScript。這個檔案（以及由它衍生的修改）照 LGPL-3.0 授權，不受 ASN 主授權影響。edge-tts 除了 `srt_composer.py`（MIT）以外，其餘檔案都是 LGPLv3。 |
| [LobeHub Icons](https://github.com/lobehub/lobe-icons)（`@lobehub/icons-static-svg` 1.95.1） | `app/ui/lib/roster/vendor-icons.mjs` 裡的 claude、openai、gemini、grok、deepseek、minimax 圖示 | MIT | 詳見 `docs/ASN-VENDOR-ICONS.md`。pi、acp、aegis、other 的圖示是自己畫的。 |
| [DiceBear](https://www.dicebear.com/) `@dicebear/core` 與各風格套件 9.4.2 | 自動產生的大頭貼（建置時打包成 `ui/vendor/dicebear*.mjs`，不放進倉庫） | 程式碼 MIT；各風格的圖案授權見下面各列 | 依各列。 |
| 機器人臉、機器人（`@dicebear/bottts-neutral`、`@dicebear/bottts`） | 頭像圖案 | Free for personal and commercial use | 「Bottts by Pablo Stanley」（<https://bottts.com/>）。 |
| 幾何圖形、拇指小人、像素人物（`@dicebear/shapes`、`thumbs`、`pixel-art`） | 頭像圖案 | CC0 1.0 | 「by DiceBear, licensed under CC0 1.0」。 |
| 線條人像（`@dicebear/lorelei`） | 頭像圖案 | CC0 1.0 | 「Lorelei by Lisa Wischofsky」。 |
| 手繪人像（`@dicebear/notionists`） | 頭像圖案 | CC0 1.0 | 「Notionists by Zoish」。 |
| 手繪人物（`@dicebear/open-peeps`） | 頭像圖案 | CC0 1.0 | 「Open Peeps by Pablo Stanley」（<https://www.openpeeps.com/>）。 |
| 大耳卡通臉（`@dicebear/big-ears-neutral`） | 頭像圖案 | CC BY 4.0（需署名） | 改作自「Face Generator by The Visual Team, licensed under CC BY 4.0」。來源 <https://www.figma.com/community/file/986078800058673824>；授權 <https://creativecommons.org/licenses/by/4.0/>；App 內在頭像風格頁署名。 |
| [jSquash](https://github.com/jamsinclair/jSquash) `@jsquash/webp` 1.5.0（內含 [libwebp](https://chromium.googlesource.com/webm/libwebp) 編譯成的 WebAssembly） | 瀏覽器自己不會輸出 webp 時（Safari、iPhone），傳照片改用它轉檔（建置時打包成 `ui/vendor/webp-encoder.mjs`，不放進倉庫） | jSquash 為 Apache-2.0；libwebp 為 BSD-3-Clause | Copyright (c) 2010, Google Inc.（授權全文在套件的 `codec/LICENSE.codec.md`） |
| [LINE Front-end Framework（LIFF）SDK](https://developers.line.biz/en/docs/liff/) `@line/liff` 2.32.0（連同相依的 `@liff/*`） | LINE 裡的入口：初始化、登入、取 ID token（建置時只打包這幾個模組成 `ui/vendor/liff.mjs`，不放進倉庫） | 套件寫明「Using LIFF means you agree to the LINE Developers Agreement」 | 用 LIFF 就受 LINE Developers Agreement 約束（套件說明附的連結 <https://terms2.line.me/LINE_Developers_Agreement>）；不是開源授權。 |
| [WezTerm](https://github.com/wez/wezterm) 20240203 | 隨電腦版安裝檔附帶（建置時放進 `src-tauri/resources/wezterm/`，不放進倉庫） | MIT | 安裝檔裡附上原授權文字 `LICENSE.md` 和來源說明 `SOURCE.txt`。 |
| [xterm.js](https://xtermjs.org/) `@xterm/xterm` 5.5.0 | 在畫面裡看終端（建置時打包成 `ui/vendor/`） | MIT | |
| [Vue](https://vuejs.org/) | 介面框架（建置時打包成 `ui/vendor/`） | MIT | |
| [secret-service](https://github.com/hwchen/secret-service-rs) 5.2.0（Rust crate，連同相依的 aes、cbc、hkdf、hmac、sha2、num 等） | Linux 版用系統金鑰庫保護登入資料和設備金鑰（`src-tauri/src/device/keystore.rs`），只編進 Linux 版 | MIT OR Apache-2.0 | 編譯時連結，不放原始碼進倉庫。 |

**從 Irori 移植的程式**（`app/ui/lib/voice/stt-text.mjs`、`voice-activity.mjs` 等）：Irori 是同一位作者的專案，隨 ASN 主授權，不另外列出。

**Edge TTS 代理**（`cloudflare/edge-tts/`）呼叫的是微軟 Edge「大聲朗讀」的非公開介面，見該資料夾的 README。公開版預設不啟用。
