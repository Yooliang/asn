# 開發與發版交接（asn西川 → asn雯，2026-10-27）

給接手「開發、合併、發版」這個位置的人。沒有任何金鑰在這份文件裡。

## 一、位置與規矩

> 2026-11-27：下面的「誰做什麼」是 10-27 交接當時的狀態。現在的身分、審查次數與合併規則一律以 [開發紀律.md](開發紀律.md) 第六之二節為準；這份只留作交接紀錄。

- **誰做什麼**：asn真 領隊排優先序；開發（合併、發版）= 你；Gemini審查 = 外部唯讀審查員（審查副本 `<審查副本>`，家用機上，我把 diff 放它的 `_patches\`）；ASN-開發（Grok 雲端）= 會議召集人。
- **合併規則**（現在寫在 `docs/開發紀律.md` 第六節）：夥伴互審過就自己合併、發版，擁有者只定產品方向。**合併前一定核對 PR head 的完整 SHA 等於審查核可的 SHA**（我曾經沒核對就合，被糾正過）；別人在 PR 上留的意見要先處理完。疊在別的 PR 上的 PR，合併前先改目標分支成 main，不然內容不會進主線。
- 終端送字／代答這類 PR，審查要逐條走過「電腦確認、手機確認、手機拒絕、過期、取消、換分頁」六種結束方式。
- 對擁有者說話：中文、短、不要貼長串；結論與編號就好，細節寫 issue／PR。不確定的事就說不確定，**沒實測就講沒實測**。
- 不碰 `~/.asn` 底下內容（金鑰在那）。不用整批 taskkill，只關自己記下 PID 的程序。倉庫改成公開、刪資料這類不可回復的事，要擁有者明說才做。

## 二、發版流程（每一版都這樣）

> **已過期，以下一節「自動發版（0.2.37 起）」為準。**下面這份是舊流程，只留作歷史與備援對照。

在 `app` 底下：
1. 合併已核可的 PR（`git fetch origin pull/N/head:prN`，核對 SHA，`git merge --no-ff`），跑 `npm test`（前端）與 `cd src-tauri && cargo test --lib`（Rust）。前端有 2 項「缺口」測試（Codex／pi 能關閉）一直是紅的，是刻意標記的缺口，不是你弄壞的。
2. `npm run release -- --notes "<中文更新說明>"`（桌面版；會自動升版號、打包、簽章）。如果手機端有改，再跑 `npm run release:play -- --upload`（安卓需要環境變數：`JAVA_HOME`＝Android Studio 的 jbr、`ANDROID_HOME`＝Sdk、`NDK_HOME`＝Sdk\ndk\28.2.13676358）。
   - 版號改了以後、推任何東西之前，再跑一次 `npm test`。main 的 CI 測的是舊版號，看不到版號本身造成的紅（0.2.0 踩過：changelog 測試只認 0.1.x，安裝檔發了才發現合回 main 的 PR 紅了）。要換次版號（例如 0.2.x → 0.3.0）時，先用 `node ../release/bump.mjs minor` 改版號，再跑 `npm run release -- --no-bump --notes "…"`。
3. 官網內容：藍圖、待辦、支援總表、發版與會議記錄都在資料庫（`public.asn_site_*`，寫法見 `site_official/README.md`），**發版不用再改官網頁面**。發完用 `asn-cli site release --version <版本> --date <YYYY-MM-DD> --commit <短碼> --item "…" --platform 官網 --platform 家用機` 加這一版，再用 `asn-cli site item --key <項目代號> --status released --version <版本>` 把待辦的狀態更新（`npm run release` 結束時會印出這行指令；用法見 `site_official/README.md`）。只有在官網寫入名單（`relay.site_writers`，以帳號／租戶為單位）上的帳號能寫，名單要有專案負責人的租戶。支援總表這一期還沒有指令，仍由維護者下 SQL。只有改了選單或版面才需要 `node site_official/make-layout.mjs` 與 `node --test supabase/test/site_layout.test.mjs`。
4. 提交版本檔與 `site_official/public/update/*`，推上去。官網檔進 main 之後，`site-deploy` 流程（`.github/workflows/site-deploy.yml`）會自動部署並做線上核對，不用再手動 `firebase deploy`。跑完用 `curl https://myasn.app/update/latest.json` 確認版本（舊網域同路徑並存）；部署或核對失敗怎麼重跑看 [自動發佈運行手冊](release/自動發佈運行手冊.md) 第 10 節；緊急手動部署的前提看 `site_official/README.md` 的「部署」一節。
5. 在自己這台安裝：先**只關自己記下的 ASN 程序**，再 `MSYS_NO_PATHCONV=1 ./ASN_<版本>_x64-setup.exe /S`（Git Bash 會把 `/S` 當路徑，必須加那個環境變數），然後用 PowerShell `Start-Process "$env:LOCALAPPDATA\ASN\asn.exe"` 啟動。
6. 在群組貼：版本、主線 commit、合併了哪些 PR（含 SHA）、測試數、沒驗證的事。

踩過的坑：
- **版本號要跳號時（例如 0.2.3，手機測試版已用掉 0.2.2、main 還是 0.2.1）不能直接 `npm run release`**：它會再加一，帶 `--notes` 還會多寫一段 CHANGELOG。做法：手動改好 `app/package.json`、`app/src-tauri/tauri.conf.json`、`app/src-tauri/Cargo.toml`、`plugins/claude-mod/.claude-plugin/plugin.json` 四個版本檔和 `app/src-tauri/Cargo.lock`，CHANGELOG 把缺的版本和這版都寫進去（測試不准缺號，最新一段要等於 `package.json`），再跑 `npm run release -- --no-bump`，不帶 `--notes`。可以先用 `node ../release/release.mjs --print-notes --no-bump` 看說明。
- **`bump.mjs` 不改 `Cargo.lock`，CI 的 `bridge-check` 用 `cargo check --locked`**：先提交版本號再跑 CI 時，`Cargo.lock` 裡 `asn` 那段的版本要一起改。平常的發版流程是打包時順便更新 lock，再一起提交，所以不會碰到。
- Play 更新說明上限 500 字：`releaseNotes` 取 CHANGELOG 最新一段，超過就截在整條結尾，後面看不到，所以最重要的限制要放第一條。電腦版的更新說明不截斷。
- **Play 的 versionCode**（0.2.6 起）：`release:play` 自己算＝（主×1000000＋次×1000＋修訂）×10＋尾數，正式版尾數 1、`--test` 測試版 0、`--reissue=N` 重出同一版 2～9；用 `--config` 帶給 tauri，不改 tauri.conf.json。加 `--upload` 時建置前先查 Play 上最大的 versionCode，不比它大就停。舊規則最大用到 2006（0.2.6 測試版）。
- `release` 會依 `package.json` 升版；如果合併後又要補東西，先 `git checkout -- relay site_official/public` 還原版本檔再重跑，不然會跳版。
- **用 `cargo build` 編測試版（沒走 `npm run build`）要先在 `app` 跑 `npm install` 與 `node ../release/prep.mjs`**：`ui/vendor/`（Vue、DiceBear 的打包檔）在 `.gitignore`，新的 checkout／工作樹沒有它，只有 `tauri build` 的 `beforeBuildCommand` 會自動跑 prep。沒跑的話畫面沒有 Vue，整頁會是沒編譯的 `{{ … }}`（2026-11-05 在 30家用 踩到）。編完先看 `ui/vendor/vue.global.prod.js` 在不在；改了 `ui/` 之後 cargo 會不會重新打包畫面我沒驗證過；保險做法是先 `touch src-tauri/src/lib.rs` 再編（我每次都這樣做，沒有比較過不做的結果）。
- 測試用 `CARGO_TARGET_DIR=<共用的 target 資料夾>`（共用編譯快取，快很多）。
- 新增 `Command::new` 一定要 `.no_window()`（有守門測試），電腦版專用模組要掛 `#[cfg(desktop)]`（安卓建置會壞，我犯過）。
- 樣板用到的名字要從 `setup()` return（`test/ui/template-ctx.test.mjs` 會檢查）。
- Play（0.1.114 踩過，AAB 不是從發版提交建的）：
  - 跑 `release:play` 前先 `git rev-parse HEAD`，確認等於發版提交；不是就先切回去再建。
  - 發版分支合回 main 排在 Play 傳完之後，不要在同一個工作樹搶先切走。
  - Play 丟背景跑時把輸出寫進檔案（`> play.log 2>&1`）；外層被停掉時才查得到建到哪、有沒有產出 AAB。

## 自動發版（0.2.37 起）
規格在 #1892。一句話：**打標籤 → CI 建置 → 發版機器跑一支本機腳本。**發版只建一次：正式建置（含冒煙、npm test）在 CI 做完，之後只簽章、驗簽、發布，不再重建；本機腳本全部檢查都過之前，不推 main、不發 Release、不部署官網。

**順序**
1. 人先做完：開發紀律第八節（Android 實機；截圖情境那條 2026-12-04 已拿掉）、候選包與兩審、改好版本檔與 CHANGELOG、合進 main。
2. 打 `v<版本>` 標籤並推上去：打在 main，或同版號的發版線 `release/<版本>` 上都收；自動發版一律打在發版線（見 [自動發佈運行手冊](release/自動發佈運行手冊.md) 的發版線一節）。
3. CI（`asn-release.yml`）自動跑：標籤檢查 → 電腦版建置與測試（未簽章安裝檔，保留 14 天）→ 來源證明 → 安裝檢查與簽章 → 官網紀錄草稿。repo 變數 `ASN_CI_PUBLISH` 是 `true` 時，接著發 GitHub Release、觸發官網部署；不是的話到此為止，由下一步的本機腳本發。手機版是另一支流程（`asn-release-android.yml`，標籤 `android-v<版本>`）。結果由通知 job 在「發版紀錄」issue 留一行。
4. CI 全綠後（**14 天內**），在發版機器跑 `node release/local_sign_publish.mjs --tag v<版本> --room <群組代號> --with-play yes`（這一版沒有上 Play 就改 `--with-play no`；群組代號也可放環境變數 `ASN_RELEASE_ROOM`）。第一次先加 `--dry-run` 演練：只跑到「版本不退」，全部寫暫存資料夾，不發布、不貼群組。
5. 本機腳本依序做：起手檢查（非淺複製、工作樹只有兩個網站檔可以有改動、HEAD＝標籤）→ 來源綁定（標籤在 main 或同版號的發版線上、workflow 檔與 main 相同、run 與 artifact 核對）→ 下載到全新空資料夾並核對 sha256、驗來源證明 → 本機簽章（金鑰只在發版機器，腳本不讀不印）→ 驗簽＋反向驗證 → 產 latest.json 與 index.html → 版本不退 →（以上全過才）發 GitHub Release → 網站檔推主線 → firebase 部署（版本固定）→ 線上核對（重試 10 次、間隔 15 秒）→ 官網版本紀錄 → 貼群組。失敗就停並貼群組「卡在第 N 步、已完成：…」。
   - **官網部署的現況**：上面的「firebase 部署」與「線上核對」現在仍在發版機器上跑；「網站檔推主線」之後，`site-deploy` 流程也會部署、核對一次（內容相同，無害）。本機部署之後隨 #2022 的 2022-8 拆掉（#1947 的 ⑤ 併入那裡）。部署與核對失敗怎麼重跑看 [自動發佈運行手冊](release/自動發佈運行手冊.md) 第 10 節。
6. 同一標籤有多個成功的 run 時加 `--run-id`；Play 有沒有上要自己帶 `--with-play yes` 或 `--with-play no`：手機發版已拆成另一支流程，腳本在電腦版的 run 裡找不到 `android-upload`，不帶就會停；官網紀錄草稿沒產出、或要改字，用 `--items-file`（仍過同一組檢查）。

**Linux 版（電腦版發好之後）**
- 前提：同一版的電腦版已用 `v<版本>` 發好（Release 已公開、官網 latest.json 已是這一版）。在 main 上打 `linux-v<版本>` 標籤並推上去，CI（`asn-release-linux.yml`）建 .deb 與 .AppImage（`linux`）和兩個架構的無視窗橋 `asn-bridge`（`linux-bridge`），由 `attest-linux` 併成 artifact `asn-linux-unsigned`（保留 14 天）並做來源證明。
- CI 全綠後，在發版機器（標籤在同版號的發版線上時 HEAD 要在最新的 origin/release/<版本>，否則在最新的 origin/main；工作樹完全乾淨）跑 `node release/local_sign_publish.mjs --platform linux --tag linux-v<版本> --room <群組代號>`；先加 `--dry-run` 演練：只到簽章與驗簽，產物寫暫存資料夾，不發布。
- 腳本做的事：同電腦版的來源綁定與簽章前檢查 → 用同一把更新金鑰簽 AppImage 與兩個 asn-bridge → 驗簽＋反向驗證 → 把 deb、AppImage、兩個 asn-bridge 與各自的 .sig **附加**到既有的 `v<版本>` Release（Release 已公開是預期；同名檔內容一致就不重傳、不同就停，不覆蓋）→ latest.json 只新增 `linux-x86_64`（電腦版項不動）、首頁下載區加 Linux 連結 → 網站檔推主線 → firebase 部署 → 線上核對。不寫官網版本紀錄（電腦版已寫）。同電腦版：這裡的 firebase 部署與線上核對現況仍在本機跑，「網站檔推主線」之後 `site-deploy` 流程也部署核對一次，本機部署隨 #2022 的 2022-8 拆掉。
- 檔名固定 `ASN_<版本>_amd64.AppImage`／`.deb`；無視窗橋是 `asn-bridge_<版本>_linux_x86_64`／`_aarch64`（靜態執行檔，只掛在 Release 上，不進 latest.json 與首頁）；官網路徑 `/update/ASN_<版本>_amd64.*` 由 `site_official/firebase.json` 302 轉到 Release。附加之後才失敗直接重跑：已附加且內容一致的檔不再上傳；內容不同會停，先人工確認 Release 上的檔再決定。

**失敗處理（規格 2.6）**
- **標籤打了之後要改任何東西，就必須 bump 版本、重打新標籤**（失敗就丟掉版號提交重來）：versionCode 已存在時預檢必然失敗，同一版不能再來。
- **標籤要打在「第一個父提交的主線檢查全綠」的提交上**：CI 的 guard 看的是標籤提交的**第一個父提交**在 main 上的檢查，不是標籤提交本身。它只看四支檢查（名單在 `release/tag_check.mjs`）：「ASN Node 測試」「ASN 後端測試」**必須成功**；「ASN Linux 建置」（e2e 在這支裡）「site-deploy」**有跑才必須成功**（沒跑不擋）。標籤打在發版線上時不一樣：看的是發版線的起點和標籤提交本身兩處，而且「ASN Linux 建置」也必須成功。父提交上其他的檢查紅不會擋。版本提交併進 main 之後，如果主線上有紅的（例如 Linux 建置裡的 e2e 紅），要先併修正 PR；這時**不要把標籤打在修正 PR 併進去的那個提交上**（它的第一個父提交就是那個紅的），要打在修正之後的下一個提交（它的第一個父提交是已綠的修正提交）。打錯的樣子：三支發版 CI 在 guard 的「標籤與版本檔檢查」幾秒內全紅、沒有產物、沒有 Release，重跑也不會過。處理：刪遠端三個標籤——標籤保護規則 `asn-release-tags` 擋 `v*`、`android-v*`、`linux-v*` 的建立、更新、刪除，只有倉庫管理員角色可以繞過，所以要由有這個角色的人刪；重打在對的提交，**並立刻處理常駐程式記下的兩筆失敗紀錄**（見 [自動發佈運行手冊](release/自動發佈運行手冊.md)「打包偶發失敗、重跑變綠」那一節最後一段，不處理的話新 run 全綠也不會發）。實例：v0.3.13 標籤先打在 04b448cf3，它的第一個父提交 47f9c8df1 是 build 紅的主線，guard 8 秒就紅、整支 run 約 30 秒結束；改打在 04143b3ec（第一個父提交 04b448cf3 全綠）才過，兩次發版 CI 起跑相隔 3 分 23 秒。
- CI 的電腦版建置與官網紀錄草稿可以用 Re-run failed jobs 安全重跑；**Play 上傳不冪等**。Play 失敗後：(1) 到 Play Console 看這個 versionCode 在 internal 軌道是否已存在；(2) 沒有：Re-run failed jobs；(3) 已存在且正確：不重跑，本機用 `--with-play yes`；(4) 已存在但有問題：在發版機器手動 `npm run release:play -- --upload --reissue=N`（N＝2～9），再用 `--with-play yes`。
- 本機腳本每一步可重跑。Release 發了、網站檔還沒推主線就失敗：直接重跑（Release 上已有 `.sig` 就沿用、不重簽，內容一致的檔不重傳）。網站檔推主線以後才失敗：線上已是或即將是這一版，電腦版重跑要切回標籤並加 `--same-version`（見 [自動發佈運行手冊](release/自動發佈運行手冊.md) 第 10 節），Linux 版照原樣重跑。
- artifact 只留 14 天，過期就重跑 CI，或 bump 版本重打標籤。
- 「網站檔推主線」時 origin/main 已經有新提交：腳本套在最新主線上重做（最多 3 次），不 rebase、不強推；仍推不上，或主線官網版號比這次新，就停下由人處理。

**備援切換（`ASN_RELEASE_AUTO`）**
- repo variable `ASN_RELEASE_AUTO`：**只有值恰為 `true` 才是自動**；未設定、空字串、`false`、`TRUE` 都視為手動。
- 手動備援：把它設成 `false`，推標籤只會跑標籤檢查與通知，由人照上面「二、發版流程」的舊腳本（`npm run release` 等，仍保留）跑。**手動期間務必關開關**，否則 CI 也會上傳 Play。
- 簽章金鑰放在兩處：發版機器，和 GitHub 的 environment `release`（雲端簽章用）；換鑰時兩處都要換。firebase-tools 版本寫死在 `release/FIREBASE_TOOLS_VERSION`（只用發布超過 14 天的版本，換版時重查並更新檔內註明）；發版機器的本機部署與 `site-deploy` 流程都讀這一個檔。兩邊用的登入是分開的：本機部署用發版機器上自己的 firebase 登入；`site-deploy` 流程的部署工作掛在 GitHub 的 environment `site-deploy` 底下取用部署憑證，憑證不在 repo、不進任何單與留言。

## 發 relay 函式（跟用戶端發版分開）
發之前先在要部署的提交上跑 `node supabase/tools/schema-check.mjs`（唯讀），確認 migration 正式庫都套齊了；結束碼不是 0 就不發。指令、它看不到的部分、手動套完要留的紀錄見 [BACKEND.md](BACKEND.md) 的「部署與 migration」。

## 三、這一輪做完的（0.1.80～0.1.92）
手機遠端確認送字（#317/#318，含撤回、收確認列、防重送）、終端放進名單與對話分頁（#331）、開新夥伴兩頁流程與「運行」四選一（內建通道 ＞ 經 pi ＞ ASN 開的終端 ＞ 自己開的 CLI，自己開的永遠不能選）、經 pi 帶提供者與模型、pi 模型清單後端、額度一鍵接上 Claude 狀態列（#228）、活躍度分組（#347）、頭像並排廠商小圖第一期（#356）、納入管理進對話窗「管理」選單、ACP 權限 `write_dirs`、收信更耐壞（#375/#376）、README 支援表。

## 四、手上還沒收尾的
- **工作機連線中斷（#339）**：0.1.92 應該修好（asn真 的分析：工作機代收區 437 封＋後台 62 封，一次 ack 約 500 個編號超過 100 的上限）。請確認工作機裝上 0.1.92 後的狀況；asn真 提議 0.1.93 把主視窗記錄寫進檔案（`ui.log`），目前記錄只進 console，無法事後查。
- **ACP 切換模型（#235）與改名（#266）**：兩個都是後端、動到夥伴身分與持久化，**我還沒開始、設計也沒寫**。#266 的 session 回報（名單帶 session）其實已經有了（`bridge/engines/acp.rs` 的 `window_of`），缺的是 `AcpAdmin::rename`：驗新名字、搬 `Store` 的 key、改 `acp-workers.json`／接手名冊（`acp-adopted.json`）、換 `workers` 的 key 與 cfg、重啟工作者保留對話；先寫設計到 issue 給 asn真／Gemini 看再動手。
- **#343 引導頁**：額度、pi 登入、Claude 外掛放進引導，與「啟動設定」整合；入口卡片邏輯見 `pi-setup.mjs`（額度那一項已於 #1883 移除）。
- **真機驗證欠帳**：從 ASN 開新夥伴對話框選「經 pi」實開一次，看開出來的 pi 用的是不是選到的模型（我只用 `pi -p --provider deepseek --model deepseek-flash` 驗證了 pi 本身接受旗標，ASN 這條路沒點過）；額度接上後 Claude 狀態列有沒有照常顯示（Windows 用哪個 shell 跑狀態列我沒實測）；`~/.asn/agents.json` 的 Gemini審查 write_dirs 要擁有者改。
- **A9（忙碌時連送兩則的佇列行為）**：只實測了 Grok（自己會排隊）；Claude、agy 測試台打不開，沒結果，#319 維持暫停。
- **issue**：#374（電腦版設定頁顯示額度進度條）、#371／#372 等擁有者說要做才排、#373 工作機換手回 403。
- **公開前清單 #326**：授權用 MIT（已進主線；2026-12-08 已改為保留所有權利）；倉庫轉公開要擁有者明說；公開第一件事建分支保護（禁止強制推送與刪除）。

## 五、資料與位置速查
- Supabase 專案 ref `etccgmkrosbzpltudlgt`，唯讀查詢（先照 [BACKEND.md](BACKEND.md)「部署與 migration」link 好專案）：`npx supabase db query --linked "<SQL>"`（`db query` 不帶 `--project-ref`，現在的 CLI 不認得；只看時間與狀態，不要選金鑰欄位、不要看信件內文）。
- 官網 https://myasn.app（舊網址 https://asnmessenger.web.app 並存）；Firebase 專案 `asnmessenger`。
- 家用機 ASN 安裝在 `%LOCALAPPDATA%\ASN`（含 `asn-cli.exe`、`wezterm`）。
- pi 1.4.0：`pi --list-models` 只列已設憑證的提供者；`pi auth check --provider X --json --no-refresh` 不會印憑證；Qwen 這版沒有。
