# 自建 WezTerm 修改清單

> ASN 附的 WezTerm 是本 repo 的 `.github/workflows/wezterm-build.yml` 自己建的，**不是上游原樣**。這份列出跟上游 tag 不一樣的每一處：改了什麼、為什麼改、對應單號、上游有沒有對應的修正。
> 原則（領隊 11-20）：只維護少量、確實需要的修改。新增或拿掉修改時，同一張 PR 要一起改這份。
> 合上游（換新的上游 tag）時，照最後一節逐項判斷「還要不要帶」。

## 基準

| 項目 | 值 | 位置 |
|---|---|---|
| 上游 tag | `20240203-110809-5046fc22`（commit `5046fc225992db6ba2ef8812743fadfdfe4b184a`） | `wezterm-build.yml` 的 `UPSTREAM_TAG`／`UPSTREAM_SHA` |
| Rust | 1.76.0 | `RUST_VERSION` |
| 發佈後綴 | `asn.N`（release tag `wezterm-<上游 tag>-asn.N`） | `ASN_SUFFIX`／`RELEASE_TAG` |
| ASN 用哪一版 | `build/wezterm-pins.json` | Windows 安裝檔附的、Linux 按需下載的都看這份；Linux 的 ARM 版另有 `linux_aarch64` 表（與 `linux` 同形，#2863；目前有 ubuntu-22.04 與 debian-12 兩包） |

## 原始碼修改

修改依下表順序套用，全部由 `build/wezterm/wezterm-src-prepare.sh` 處理：先 cherry-pick 上游的修正，再套 `patches/wezterm/` 的 ASN 補丁（依檔名排序）。每一步都會核對動到哪些檔，對不上就讓建置失敗。

| # | 修改 | 動到的檔 | 為什麼 | 單號 | 上游有沒有對應修正 |
|---|---|---|---|---|---|
| 1 | cherry-pick 上游 #7706（`29d01fc8e53f4d0fe0c1cf4f31b64b49358a2ff8`）：`build_proc` 加 visited，防父子 PID 成環時無限遞迴 | `procinfo/src/{linux,macos,windows}.rs` | mux-server 堆疊溢位（0xc00000fd）；上游 20240203 沒有這個修正 | #1318 | **有**：上游 main 2026-06-07 合入。換到含這個 commit 的上游 tag 時就不用再 cherry-pick。 |
| 2 | ASN 補丁 `0001-procinfo-build-proc-iterative.patch`：Windows 的 `build_proc` 改成迭代（廣度優先找樹、再由後往前組裝），深度上限 64，超過不再展開並記 `log::warn!` | `procinfo/src/windows.rs` | #7706 只防成環。一條很長、不成環的鏈照樣一路遞迴，工作機崩潰時約 857 層就溢位（dmp 結論見 #1318 issuecomment-7029219309） | #1896（PR #1971） | **沒有**：2026-11-21 查上游 main（最新動到這個檔的 commit 是 `d2f3f05b38`，2026-09-06），`build_proc` 仍然是遞迴。合上游時要確認補丁還套得上，並重跑紅燈測試。 |
| 3 | ASN 補丁 `0002-procinfo-parent-start-time.patch`：Windows 的 `build_proc` 收集子行程時，父的啟動時間（GetProcessTimes）晚於子就不接上去並記 `log::debug!`；任何一邊拿不到時間照舊接上；每個 pid 的啟動時間在一次 `build_proc` 內只查一次（HashMap 快取） | `procinfo/src/windows.rs` | Windows 會重用 PID：子行程的原父行程結束後 PID 被較晚啟動的新行程拿走，子行程就被錯接到它底下（家用機、工作機各實測 2 條，沒有造成長鏈）。讓行程樹內容正確；當機已由第 2 項（0001）解決 | #1914 | **沒有**：2026-11-21 查上游 main 沒有對應修正。合上游時要確認補丁還套得上，並重跑「PID 重用」紅燈測試。 |
| 4 | ASN 補丁 `0003-mux-server-heartbeat.patch`：mux-server 在環境變數 `ASN_MUX_HEARTBEAT`（完整檔案路徑）有設時，每 5 秒把一個「計數加一」的小任務丟進主執行緒（`spawn_into_main_thread(...).detach()`），另一條執行緒看到計數前進才寫 `{"v":1,"pid":…,"started_ms":…,"seq":…,"at_ms":…}`（先寫 .tmp 再改名）。讀完立刻 `remove_var`（窗格不會繼承）；沒設就完全不動作；在 `SimpleExecutor::new()` 之後才啟動；只用 std 與既有相依，不動 Cargo.toml／Cargo.lock | `wezterm-mux-server/src/main.rs`（只加幾行）、新增 `wezterm-mux-server/src/asn_heartbeat.rs` | ASN 判斷終端服務死活只能靠程序建立時間，服務「卡住但程序還在」時判不出來；心跳只用來把「活著」降級成「卡死」，內容不含使用者資料 | #1897 | **沒有**：上游沒有這類存活訊號。合上游時確認 `main.rs` 的 `remove_var` 段與 `SimpleExecutor::new()` 附近還套得上，並重跑心跳實測。 |
| 5 | ASN 補丁 `0004-mux-server-drop-subscription.patch`：每條 client 連線在 `process_async` 開頭向 mux 登記一個通知訂閱，訂閱只在「下一則通知到、寄送失敗」時才會被清掉；窗格不出聲時，連線結束後訂閱連同它握著的傳訊通道（約 130 KB）一直留著。補丁讓訂閱只握一個「可清空的格子」，連線結束（`Drop`）就把格子清空，通道隨之釋放，訂閱本身下一則通知到時照舊被清掉 | `wezterm-mux-server-impl/src/dispatch.rs` | 每次 cli 連線留下約 130 KB 不回落（Linux 實測 300 次增加約 39 MB；修好後 1200 次增加 0 KB）；正式機是 Windows、窗格有輸出所以較小，但同一段程式 | #2460 | **沒有**：上游沒有這個修正。合上游時整理成「連線結束要取消訂閱」，並確認 `Mux::subscribe` 沒有取消介面這點仍然成立。 |

- linux.rs、macos.rs 沒有加補丁 2：Linux 主執行緒的堆疊有 8MB，2000 層也不會溢位，做不出紅燈對照，目前也沒有崩潰實例。要改請另開單、先拿到證據。
- 每份 ASN 補丁會動到哪些檔，宣告在 `patches/wezterm/manifest.txt`；`wezterm-apply-patches.sh` 會逐份核對：套用前比對 `git apply --numstat`，commit 之後比對 diff。
- 「父行程啟動時間要早於子行程」（擋 PID 被重用接錯父行程）已做成補丁 3（上表第 3 項，單號 #1914）。守門測試的 PID 重用情境在 `wezterm-procinfo-cycle-test.sh`：假清單搭配 cfg(test) 才有的假啟動時間（`PROCINFO_FAKE=reuse`），紅燈對照用「0001 那個 asn patch 的 commit」。

## 建置設定（不改原始碼）

| 設定 | 為什麼 | 單號 |
|---|---|---|
| `cargo build --locked --release -p wezterm -p wezterm-mux-server`，用 tag 自帶的 Cargo.lock | 跟上游鎖定的依賴一致 | — |
| Windows 不建也不附 `wezterm-gui` 與它的繪圖庫 `libEGL.dll`、`libGLESv2.dll` | 夥伴只開在終端服務；`wezterm.exe` 與 `wezterm-mux-server.exe` 的匯入表沒有這兩個繪圖庫 | #4087 |
| Windows 建置設 `CARGO_PROFILE_RELEASE_DEBUG=line-tables-only`，同一次建置產生帶行號的 PDB，存成 artifact `pdb-windows-…`（保留 90 天，不進 release） | 之前發佈版沒附 PDB，只能另外重建再比對位元組，也拿不到行號 | #1896（PR #1985） |

## 不是我們建的檔

`conpty.dll`、`OpenConsole.exe` 直接取自上游 repo 的 `assets/windows`，沒有重建。建置時會跟官方壓縮檔裡的同名檔逐一比對 SHA-256。

## 驗證（守門）

| 守什麼 | 在哪 |
|---|---|
| 成環不會無限遞迴（綠燈）；只有上游 tag 原版會溢位（紅燈對照） | `build/wezterm/wezterm-procinfo-cycle-test.sh`（Linux、Windows） |
| 2000 層長鏈：套了補丁 2 會停在 64 層（綠燈）；只套 #7706 會溢位（紅燈對照） | 同上，只有 Windows（`PROCINFO_FAKE=chain`） |
| 補丁和 manifest 一一對應，動到的檔等於宣告 | `app/test/tools/wezterm-apply-patches.test.mjs` |
| 心跳（補丁 0003）：單元測試（格式、seq 遞增、原子寫入、沒設變數不寫、旗標在任務取消／panic 時復位、寫檔只能經注入的主執行緒排程器觸發）；實測（起建好的 mux-server：檔案出現、格式與 pid 正確、seq 增加、窗格環境沒有 `ASN_MUX_HEARTBEAT`、沒設變數不產生檔案） | `wezterm-mux-server/src/asn_heartbeat.rs` 的 `#[cfg(test)]`、`build/wezterm/wezterm-heartbeat-test.sh`（接在 `wezterm-build.yml` 的 build-windows 與 `wezterm-build-linux.sh`；Linux 五個發行版、Windows 都跑）；守門的宣告檢查在 `wezterm-apply-patches.test.mjs` |
| 連線結束後訂閱放掉（補丁 0004）：實測（起建好的 mux-server、窗格不出聲，連續 300 次 cli 連線，量服務的私有記憶體增加量，門檻 8 MB；沒修約 39 MB、修好 0） | `build/wezterm/wezterm-subscription-test.sh`（接在 `wezterm-build-linux.sh`；只在 Linux 跑，Windows 沒有這項實測）；守門的宣告檢查在 `wezterm-apply-patches.test.mjs` |
| PDB 有產生、對得上 exe、不會被撿進 release | `app/test/logic/wezterm-pdb-artifact.test.mjs` |

## 合上游時的步驟

1. 換 `UPSTREAM_TAG`／`UPSTREAM_SHA`，同步更新 `wezterm-pins.json`，並換新的 `ASN_SUFFIX`。
2. 逐項看上面的「原始碼修改」：
   - 上游已經有對應修正的（例如新 tag 含 #7706），就拿掉那一項，並更新 `wezterm-src-prepare.sh` 的 `PATCH_SHA` 與 `EXPECT_FILES`。
   - 上游沒有的，確認 `git apply --check` 還過得去；過不去就依新原始碼重做補丁，manifest 一起改。
3. 重跑 `wezterm-build.yml`。cycle-test 的紅燈對照必須仍然會紅：如果新的上游本身就不會溢位，代表那個補丁可以拿掉了。
4. 這份清單、`SOURCE.txt` 與 release 說明（在 workflow 裡），以及 `fetch-wezterm.mjs` 的說明文字，要在同一張 PR 一起更新。

## ARM（aarch64）包與追加流程（#2863）

- `wezterm-build.yml` 另在 ARM runner 建 Ubuntu22.04、Debian12 兩包（容器、腳本、實測與 x64 相同）。雜湊與來源另放 `SHA256SUMS.aarch64`、`SOURCE.aarch64.txt`，原本的 `SHA256SUMS`、`SOURCE.txt` 不動。之後發新版會一起帶上。
- 補到既有 release：由雯在 main 手動觸發 `wezterm-build.yml`，`mode` 選 `append-aarch64`。腳本 `build/wezterm/wezterm-aarch64-release.mjs` 先核對修補、建置腳本內容與 workflow 的建置步驟和該版當時相同、沒有同名資產，通過才上傳；只加不換。asn.4 及更早的 release 因腳本路徑不同，步驟比對不會通過，不能再追加。
- 中途失敗：停下來回報領隊（紀錄與執行摘要會列出已上傳哪些）。不自動刪除任何資產，也不直接重跑覆蓋。
