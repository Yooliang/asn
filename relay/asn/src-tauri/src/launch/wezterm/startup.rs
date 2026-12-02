//! WezTerm：建構、啟動 GUI、等通訊檔出現、判斷開不出視窗。
use super::*;

impl<'a> WezTerm<'a> {
    pub fn new(dir: WezTermDir, config_file: PathBuf, home: PathBuf, runner: &'a dyn Runner, fs: &'a dyn Fs) -> Self {
        Self {
            dir,
            config_file,
            home,
            runner,
            fs,
            cli_timeout: CLI_TIMEOUT,
            sock_wait: SOCK_WAIT,
            enter_delay: ENTER_DELAY,
        }
    }

    /// 家目錄用 identity::home_dir
    pub fn with_default_home(dir: WezTermDir, config_file: PathBuf, runner: &'a dyn Runner, fs: &'a dyn Fs) -> Self {
        Self::new(dir, config_file, crate::identity::home_dir(), runner, fs)
    }

    pub(super) fn config_env(&self) -> BTreeMap<String, String> {
        let mut m = BTreeMap::new();
        m.insert("WEZTERM_CONFIG_FILE".to_string(), self.config_file.to_string_lossy().into_owned());
        m
    }

    /// 啟動新視窗並等 socket 檔出現。不帶 workspace；命令層要做認領標記時用 start_in_workspace。
    pub fn start(&self, cwd: &Path, command: &[String]) -> Result<Window, String> {
        if command.is_empty() {
            return Err("沒有指定要執行的指令".to_string());
        }
        let mut args: Vec<String> = vec!["start".into(), "--always-new-process".into(), "--cwd".into(), cwd.to_string_lossy().into_owned(), "--".into()];
        args.extend(command.iter().cloned());
        self.spawn_gui(args)
    }

    /// 啟動並指定 workspace（`wezterm start --workspace`，20240203 的 gui 就有）。
    /// 名稱在視窗出現前就設好，重啟後認領不必先靠 cli。名稱不得為空、不得含空白或控制字元。
    pub fn start_in_workspace(&self, cwd: &Path, workspace: &str, command: &[String]) -> Result<Window, String> {
        if command.is_empty() {
            return Err("沒有指定要執行的指令".to_string());
        }
        if !workspace_name_ok(workspace) {
            return Err("workspace 名稱不合法".to_string());
        }
        let mut args: Vec<String> = vec![
            "start".into(),
            "--always-new-process".into(),
            "--cwd".into(),
            cwd.to_string_lossy().into_owned(),
            "--workspace".into(),
            workspace.to_string(),
            "--".into(),
        ];
        args.extend(command.iter().cloned());
        self.spawn_gui(args)
    }

    /// 同 start_in_workspace，但 GUI（與裡面的程式）只拿到 env 加上隔離設定檔的路徑，不繼承 ASN 自己的環境（#475 經 pi）。
    /// env 由呼叫端先照 child_env 濾掉金鑰類變數
    pub fn start_in_workspace_clean(&self, cwd: &Path, workspace: &str, command: &[String], env: &BTreeMap<String, String>) -> Result<Window, String> {
        let gui_pid = self.spawn_in_workspace_clean(cwd, workspace, command, env)?;
        self.wait_sock(gui_pid)
    }

    /// start_in_workspace_clean 的前半：只啟動 GUI、回程序編號，不等通訊檔。
    /// 回 Err＝GUI 根本沒啟動（參數不合法、執行檔起不來），呼叫端可以放心改走別的路；回 Ok 之後的失敗就不能再另外開一份
    pub fn spawn_in_workspace_clean(&self, cwd: &Path, workspace: &str, command: &[String], env: &BTreeMap<String, String>) -> Result<u32, String> {
        if command.is_empty() {
            return Err("沒有指定要執行的指令".to_string());
        }
        if !workspace_name_ok(workspace) {
            return Err("workspace 名稱不合法".to_string());
        }
        let mut args: Vec<String> = vec![
            "start".into(),
            "--always-new-process".into(),
            "--cwd".into(),
            cwd.to_string_lossy().into_owned(),
            "--workspace".into(),
            workspace.to_string(),
            "--".into(),
        ];
        args.extend(command.iter().cloned());
        let mut merged = env.clone();
        merged.extend(self.config_env());
        self.runner.spawn_clean(self.dir.gui_path()?, &args, &merged)
    }

    pub(super) fn spawn_gui(&self, args: Vec<String>) -> Result<Window, String> {
        let gui_pid = self.runner.spawn(self.dir.gui_path()?, &args, &self.config_env())?;
        self.wait_sock(gui_pid)
    }

    /// 等新開的 GUI 的通訊檔出現；逾時就結束剛開的視窗（只在建立時間跟剛開時量到的相同才結束，量不到或不同就不動、照實說）
    pub fn wait_sock(&self, gui_pid: u32) -> Result<Window, String> {
        self.wait_sock_classified(gui_pid).map_err(SockFail::into_message)
    }

    /// 同 wait_sock，但把「GUI 已經退出、log 寫建不起視窗」獨立出來（#595）：這時沒有視窗，呼叫端可以換方式再試。
    /// 判斷要三件都成立才算：GUI 的 log 有那句、通訊檔從沒出現、GUI 程序已經不在（建立時間量得到才比；量不到就不下結論，照舊等到逾時）
    pub fn wait_sock_classified(&self, gui_pid: u32) -> Result<Window, SockFail> {
        let started_ms = self.runner.started_ms(gui_pid);
        let sock = sock_path(&self.home, gui_pid);
        let start = Instant::now();
        let step = Duration::from_millis(100);
        let mut log_checked: Option<Instant> = None;
        loop {
            if self.fs.exists(&sock) {
                return self.observe_after_sock(gui_pid, started_ms, sock);
            }
            if let Some(gui_started) = started_ms {
                if log_checked.map_or(true, |t| t.elapsed() >= LOG_POLL) {
                    log_checked = Some(Instant::now());
                    if self.gui_log_says_no_window(gui_pid, gui_started) && self.runner.started_ms(gui_pid) != started_ms {
                        return self.no_window(gui_pid, gui_started, &sock);
                    }
                }
            }
            if start.elapsed() >= self.sock_wait {
                // 剛開的視窗連同子行程一起清掉，不留桌面孤兒視窗；但只動建立時間相符的那個（編號可能已被回收）
                let waited = self.sock_wait.as_secs();
                return match (started_ms, self.runner.started_ms(gui_pid)) {
                    (Some(was), Some(now)) if was == now => {
                        self.runner.kill_tree(gui_pid);
                        Err(SockFail::Other(format!("等了 {waited} 秒，WezTerm 的通訊檔仍未出現：{}（已結束剛啟動的視窗）", sock.display())))
                    }
                    (_, None) => Err(SockFail::Other(format!("等了 {waited} 秒，WezTerm 的通訊檔仍未出現：{}（剛啟動的視窗已經不在）", sock.display()))),
                    _ => Err(SockFail::Other(format!("等了 {waited} 秒，WezTerm 的通訊檔仍未出現：{}（確認不了是同一個程序，沒有結束它）", sock.display()))),
                };
            }
            self.runner.sleep(step);
        }
    }

    /// 通訊檔出現不等於視窗開成功：GUI 會先建好通訊檔，之後才報建不起視窗而退出（B4 工作機實測，#595）。
    /// 所以再觀察 SOCK_OBSERVE（每 SOCK_OBSERVE_STEP 一次核對建立時間）：
    /// 期間 GUI 退出且 log 有那句 → 照 NoWindow 路走（清子孫、刪通訊檔）；退出但 log 沒那句 → Other（當作已啟動，不重開）；活過 → 成功。
    /// 量不到 GUI 的建立時間就沒辦法觀察，照舊看到通訊檔即成功
    pub(super) fn observe_after_sock(&self, gui_pid: u32, started_ms: Option<u64>, sock: PathBuf) -> Result<Window, SockFail> {
        let ok = Window { gui_pid, sock: sock.clone(), started_ms, mux: false };
        let Some(gui_started) = started_ms else {
            return Ok(ok);
        };
        let ticks = observe_ticks();
        for _ in 0..ticks {
            self.runner.sleep(SOCK_OBSERVE_STEP);
            if self.runner.started_ms(gui_pid) != started_ms {
                if self.gui_log_says_no_window(gui_pid, gui_started) {
                    return self.no_window(gui_pid, gui_started, &sock);
                }
                return Err(SockFail::Other("WezTerm 視窗開起來後又退出了，原因不明，為免同一段對話重複開，沒有重開".to_string()));
            }
        }
        Ok(ok)
    }

    /// GUI 的 log 檔路徑：WezTerm 把 log 寫在通訊檔旁邊，檔名是 `wezterm-gui.exe-log-<程序編號>.txt`
    pub(super) fn gui_log_path(&self, gui_pid: u32) -> PathBuf {
        self.home.join(".local").join("share").join("wezterm").join(format!("wezterm-gui.exe-log-{gui_pid}.txt"))
    }

    /// log 有那句，而且是這個 GUI 寫的：log 檔不會自己清，程序編號可能被重用，所以修改時間不能早於 GUI 的建立時間（量不到修改時間就不擋）
    pub(super) fn gui_log_says_no_window(&self, gui_pid: u32, gui_started_ms: u64) -> bool {
        let path = self.gui_log_path(gui_pid);
        if self.fs.modified_ms(&path).is_some_and(|m| m < gui_started_ms) {
            return false;
        }
        self.fs.read_text(&path).is_some_and(|t| t.contains(NO_WINDOW_MARK))
    }

    /// 判為建不起視窗之前，先確認 GUI 底下沒有留下還在跑的程式（GUI 自己退出時，它開的主控台與裡面的 claude 不一定跟著結束；
    /// 留著再重開，同一段對話會有兩個 claude 在接）。只動「建立時間不早於 GUI」的子孫（編號被重用的不是它的）。
    /// 結束不了、或量不到它的建立時間而確認不了：回 Other，當作已啟動，呼叫端不重開
    pub(super) fn no_window(&self, gui_pid: u32, gui_started_ms: u64, sock: &Path) -> Result<Window, SockFail> {
        let mut stuck: Vec<u32> = vec![];
        for pid in self.runner.descendants_of(gui_pid) {
            match self.runner.started_ms(pid) {
                Some(c) if c >= gui_started_ms => {
                    self.runner.kill_tree(pid);
                    if self.runner.started_ms(pid) == Some(c) {
                        stuck.push(pid);
                    } else {
                        elog!("WezTerm 建不起視窗：結束了留下的子程序 {pid}");
                    }
                }
                Some(_) => {}
                None => stuck.push(pid),
            }
        }
        if !stuck.is_empty() {
            elog!("WezTerm 建不起視窗，但底下還有程序沒能確認結束：{stuck:?}，不重開");
            return Err(SockFail::Other(format!("視窗沒開起來，但底下還有 {} 個程式沒能確認結束，為免同一段對話重複開，沒有重開", stuck.len())));
        }
        elog!("WezTerm 建不起視窗（GUI 已退出，log 寫 {NO_WINDOW_MARK}）");
        self.fs.remove_file(sock);
        Err(SockFail::NoWindow(NO_WINDOW_MSG.to_string()))
    }
}
