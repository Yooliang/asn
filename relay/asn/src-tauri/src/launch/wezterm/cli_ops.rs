//! WezTerm：包 wezterm cli 的各個操作（列出、開窗格、讀畫面、送字、關閉）。
use super::*;

impl<'a> WezTerm<'a> {
    /// `wezterm cli set-tab-title --pane-id <id> <標題>`。
    /// 20240203-110809-5046fc22 有這個子命令（20230408-112425-69ae8472 起）。標題是一個參數，不經 shell。
    /// 空字串與控制字元在這裡就拒絕，不會執行 cli。長度由命令層再限制。
    pub fn set_tab_title(&self, sock: &Path, pane_id: u64, title: &str) -> Result<(), String> {
        if title.is_empty() || title.chars().any(|c| c.is_control()) {
            return Err("分頁標題是空的或含有控制字元，已拒絕".to_string());
        }
        let args = vec!["set-tab-title".to_string(), "--pane-id".into(), pane_id.to_string(), title.to_string()];
        self.cli(sock, &args).map(|_| ())
    }

    /// 執行 `wezterm.exe cli ...`。socket 不存在時絕不執行（否則 cli 會卡住並悄悄啟動 mux-server）。
    /// 這裡（list、get-text、send-text、set-tab-title、kill-pane…）用一般的 run、不清空環境：這些指令不開窗格，
    /// 下指令的程序的環境不會進到任何夥伴那邊。只有開窗格的 spawn 才走 run_clean（見 term.rs::open_mux）
    pub(super) fn cli(&self, sock: &Path, args: &[String]) -> Result<String, String> {
        if !self.fs.exists(sock) {
            return Err(format!("WezTerm 通訊檔不存在（視窗可能已關閉）：{}", sock.display()));
        }
        let mut env = self.config_env();
        env.insert("WEZTERM_UNIX_SOCKET".to_string(), sock.to_string_lossy().into_owned());
        // 一律帶 --no-auto-start：cli 連不上時預設會自己拉起一個 mux-server（開在預設 sock，cli 照樣連不上就退出，mux 留著沒人管，
        // 每輪畫面輪詢就多一個）。通訊檔留著但視窗已經死掉就是這種情況。不依賴自動啟動：需要 mux 時由 mux::ensure 明確起
        let mut full: Vec<String> = vec!["cli".into(), "--no-auto-start".into()];
        full.extend(args.iter().cloned());
        let out = self.runner.run(&self.dir.cli, &full, &env, self.cli_timeout)?;
        if !out.success {
            return Err(format!("WezTerm cli 失敗：{}", out.stderr.trim()));
        }
        Ok(out.stdout)
    }

    pub fn list(&self, sock: &Path) -> Result<Vec<PaneInfo>, String> {
        let s = self.cli(sock, &["list".into(), "--format".into(), "json".into()])?;
        serde_json::from_str(&s).map_err(|e| format!("無法解析 WezTerm 清單：{e}"))
    }

    pub fn list_clients_text(&self, sock: &Path) -> Result<String, String> {
        self.cli(sock, &["list-clients".into(), "--format".into(), "json".into()])
    }

    /// 執行 `wezterm.exe --version`（不走 socket）。
    pub fn version_string(&self) -> Result<String, String> {
        let out = self.runner.run(&self.dir.cli, &["--version".to_string()], &self.config_env(), self.cli_timeout)?;
        if !out.success {
            return Err(format!("WezTerm 版本查詢失敗：{}", out.stderr.trim()));
        }
        Ok(out.stdout)
    }

    /// 在視窗內開新分頁，回傳新 pane 編號
    pub fn spawn(&self, sock: &Path, cwd: &Path, command: &[String]) -> Result<u64, String> {
        let mut args: Vec<String> = vec!["spawn".into(), "--cwd".into(), cwd.to_string_lossy().into_owned()];
        if !command.is_empty() {
            args.push("--".into());
            args.extend(command.iter().cloned());
        }
        let s = self.cli(sock, &args)?;
        s.trim().parse::<u64>().map_err(|_| format!("無法解析新 pane 編號：{}", s.trim()))
    }

    /// 關掉共用 mux 裡的一個窗格（只結束那個窗格，不動 mux 與其他夥伴）
    pub fn kill_pane(&self, sock: &Path, pane_id: u64) -> Result<(), String> {
        let r = self.cli(sock, &["kill-pane".to_string(), "--pane-id".into(), pane_id.to_string()]).map(|_| ());
        if let Err(e) = &r {
            // 失敗不能靜默：窗格可能還留著（呼叫端多半忽略這個結果）
            super::term::view_log(&format!("終端服務：關閉窗格 {pane_id} 失敗：{e}"));
        }
        r
    }

    /// 整幅畫面，帶顏色。這是 WezTerm 重新產生的，不是程式的原始輸出；內容還是外部資料，用之前要過濾（`term_view::filter_frame`）
    pub fn get_text_escapes(&self, sock: &Path, pane_id: u64) -> Result<String, String> {
        self.cli(sock, &["get-text".to_string(), "--escapes".into(), "--pane-id".into(), pane_id.to_string()])
    }

    /// 帶顏色、連同往上 `lines` 行的捲動紀錄（`--start-line=-lines`）。只給「讀歷史」一次性用，每幅輪詢不走這支。
    /// 回的文字最後 rows 行是目前畫面，之前是歷史；內容同樣是外部資料，用之前要過濾
    pub fn get_text_escapes_history(&self, sock: &Path, pane_id: u64, lines: i32) -> Result<String, String> {
        self.cli(sock, &["get-text".to_string(), "--escapes".into(), "--pane-id".into(), pane_id.to_string(), format!("--start-line=-{lines}")])
    }

    pub fn get_text(&self, sock: &Path, pane_id: u64, start_line: Option<i32>) -> Result<String, String> {
        let mut args: Vec<String> = vec!["get-text".into(), "--pane-id".into(), pane_id.to_string()];
        if let Some(n) = start_line {
            args.push(format!("--start-line={n}"));
        }
        self.cli(sock, &args)
    }

    /// 這個窗格的程式是不是已經結束（窗格因 Hold 還留著）。回結束碼（見 [`pane_exit_from_screen`]）；
    /// 還在跑、讀不到畫面、或沒有 nonce（0.2.0 先前開的窗格，判斷不出來）＝None（當作還活著；沒有 nonce 就不讀畫面）
    pub fn pane_exit(&self, sock: &Path, pane_id: u64, nonce: Option<&str>) -> Option<i32> {
        match self.pane_probe(sock, pane_id, nonce) {
            PaneProbe::Exited(code) => Some(code),
            PaneProbe::Alive | PaneProbe::Unknown => None,
        }
    }

    /// 同 [`Self::pane_exit`]，另外把讀到的整段畫面一起回（一開就結束要把畫面最後幾行寫進 log）。
    /// 還在跑、讀不到、沒有 nonce＝None
    pub fn pane_exit_screen(&self, sock: &Path, pane_id: u64, nonce: Option<&str>) -> Option<(i32, String)> {
        let nonce = nonce?;
        let text = self.get_text(sock, pane_id, Some(-PANE_PROBE_LINES)).ok()?;
        pane_exit_from_screen(&text, nonce).map(|code| (code, text))
    }

    /// 同 [`Self::pane_exit`]，但分得出「確認還活著」與「沒讀到畫面（失敗、被暫停略過、沒有暗號）」：
    /// 後者不能當成「剛確認過還活著」（重開認領用它決定監看第一輪要不要重讀）。
    /// 是不是「例行」由呼叫端決定（背景掃描用 `cli_gate::routine` 包起來；開窗後的早退偵測是使用者動作，不能包）
    pub fn pane_probe(&self, sock: &Path, pane_id: u64, nonce: Option<&str>) -> PaneProbe {
        let Some(nonce) = nonce else { return PaneProbe::Unknown };
        match self.get_text(sock, pane_id, Some(-PANE_PROBE_LINES)) {
            Ok(text) => pane_exit_from_screen(&text, nonce).map_or(PaneProbe::Alive, PaneProbe::Exited),
            Err(_) => PaneProbe::Unknown,
        }
    }

    /// 送一行文字（不含 Enter）：先壓成單行，用 --no-paste
    pub fn send_line(&self, sock: &Path, pane_id: u64, text: &str) -> Result<(), String> {
        let line = flatten_line(text);
        self.send_raw(sock, pane_id, &line)
    }

    /// Enter 另外單獨送（--no-paste 送 "\r"）
    pub fn send_enter(&self, sock: &Path, pane_id: u64) -> Result<(), String> {
        self.send_raw(sock, pane_id, "\r")
    }

    /// 方向鍵專用送出。只接受固定對照表組好的位元組（ESC [ A、ESC [ B、\r、ESC、單一英數字元），不壓行。
    /// 一般送字會把 ESC 當控制字元丟掉，那個保護留在那裡，這裡不放寬。
    /// 20240203-110809-5046fc22 的 `send-text --no-paste` 把參數位元組原樣寫進窗格，自己不解釋跳脫字元。
    pub fn send_bytes(&self, sock: &Path, pane_id: u64, text: &str) -> Result<(), String> {
        if text.is_empty() {
            return Err("沒有要送的按鍵".to_string());
        }
        self.send_raw(sock, pane_id, text)
    }

    /// 畫面裡打字（#597 D）：打字原樣送（`--no-paste`）；貼上不帶 `--no-paste`，讓 WezTerm 依窗格程式的模式決定要不要包 bracketed paste。
    /// 一次的字數由呼叫的人先切段（命令列有長度上限）；字的內容檢查在 `term_view::check_input`
    pub fn send_input(&self, sock: &Path, pane_id: u64, text: &str, paste: bool) -> Result<(), String> {
        if text.is_empty() {
            return Err("沒有要送的字".to_string());
        }
        let mut args = vec!["send-text".to_string(), "--pane-id".into(), pane_id.to_string()];
        if !paste {
            args.push("--no-paste".into());
        }
        // 字開頭是 - 時 `wezterm cli send-text` 會當成參數（-h／--help 印說明、-x 報錯，字沒送進去）：前面一律加 --
        args.push("--".into());
        args.push(text.to_string());
        self.cli(sock, &args).map(|_| ())
    }

    pub(super) fn send_raw(&self, sock: &Path, pane_id: u64, text: &str) -> Result<(), String> {
        let args = vec!["send-text".to_string(), "--pane-id".into(), pane_id.to_string(), "--no-paste".into(), text.to_string()];
        self.cli(sock, &args).map(|_| ())
    }

    /// 送一行文字，等一下再單獨送 Enter
    pub fn send_line_and_enter(&self, sock: &Path, pane_id: u64, text: &str) -> Result<(), String> {
        self.send_line(sock, pane_id, text)?;
        self.runner.sleep(self.enter_delay);
        self.send_enter(sock, pane_id)
    }

    /// 結束自己啟動的視窗（含子行程樹）。程式編號可能在視窗自己關掉後被系統回收給別的程式，所以：
    /// - 啟動當下沒量到建立時間 → 拒絕（不能確認是同一個）；
    /// - 現在查不到這個編號 → 視窗早就沒了，視為完成；
    /// - 現在的建立時間和當初不同 → 編號已被別的程式用了，拒絕且不動它；
    /// - 相同才結束。
    /// 窗格在共用 mux 裡的（`win.mux`）一律拒絕：gui_pid 是 mux 的編號，kill_tree 會把所有夥伴一起結束。
    pub fn stop(&self, win: &Window) -> Result<(), String> {
        if win.mux {
            return Err("這個窗格在共用的終端服務裡，不能用結束程序的方式關（會連其他夥伴一起結束）".to_string());
        }
        let Some(was) = win.started_ms else {
            return Err("沒有記下視窗程序的建立時間，無法確認是同一個程序，不結束它".to_string());
        };
        match self.runner.started_ms(win.gui_pid) {
            None => Ok(()),
            Some(now) if now == was => {
                self.runner.kill_tree(win.gui_pid);
                Ok(())
            }
            Some(_) => Err("這個程式編號現在是別的程序（建立時間不同），不結束它".to_string()),
        }
    }

    /// 送「請讀 <路徑> 的內容並照辦」一行提示；路徑不得有換行與控制字元。**不帶 Enter**（Enter 要另外送，見 send_file_pointer_and_enter）
    pub fn send_file_pointer(&self, sock: &Path, pane_id: u64, file: &Path) -> Result<(), String> {
        let p = file.to_string_lossy();
        if p.is_empty() || p.chars().any(|c| c.is_control()) {
            return Err("檔案路徑含有換行或控制字元，已拒絕".to_string());
        }
        self.send_line(sock, pane_id, &format!("請讀 {p} 的內容並照辦"))
    }

    /// 同 send_file_pointer，之後等一小段再另外送 Enter（送出整個提示）
    pub fn send_file_pointer_and_enter(&self, sock: &Path, pane_id: u64, file: &Path) -> Result<(), String> {
        self.send_file_pointer(sock, pane_id, file)?;
        self.runner.sleep(self.enter_delay);
        self.send_enter(sock, pane_id)
    }
}
