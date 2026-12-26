//! 這台電腦「實際登入的 Claude 帳號」（#1880）：只讀 `.claude.json` 的 `oauthAccount.emailAddress`，不碰任何權杖檔。
//!
//! 三件事：
//! 1. **讀**：[`read_login`] 把檔案讀成三種結果（有帳號／沒登入／讀不到），讀不到不會被當成沒登入，也不會沿用舊值。
//! 2. **監看**：[`start`] 用檔案變化通知（不輪詢）盯著那份檔，一變就重讀；帳號跟上次不同、變成沒登入、或變成讀不到，
//!    立刻叫醒帳號回報（[`WAKE`]）並通知額度重查，不等 5 分鐘一輪。
//! 3. **切換驗證**：切換帳號寫完檔之後，用同一個讀法讀回來比對（[`verify_switched`]），對不上就是切換失敗。
//!
//! 讀哪一份：有設 `CLAUDE_CONFIG_DIR` 就是那個資料夾裡的 `.claude.json`（資料夾裡沒有才看家目錄）；沒設就是 `~/.claude.json`。
//! 紅線：函式一律吃路徑參數；只有 [`spawn_watch`] 會決定真實家目錄，測試不得呼叫它。
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// 畫面上「讀不到目前登入的帳號」的固定文字（電腦與手機同一份，由 Rust 回給畫面）
pub const UNREADABLE_TEXT: &str = "讀不到目前登入的帳號";
/// 切換後讀回來帳號沒換：畫面上的固定文字
pub const SWITCH_FAILED_TEXT: &str = "切換沒有成功：這台電腦登入的帳號沒有換過去。請再切換一次；還是不行，就到 Claude 視窗用那個帳號重新登入。";

/// 切換沒成功、而且還原檔案也失敗：畫面上的固定文字
pub const SWITCH_ROLLBACK_FAILED_TEXT: &str = "切換沒有成功，而且登入檔沒能還原回切換前。請到 Claude 視窗確認目前登入的帳號，必要時用原本的帳號重新登入。";
pub fn live_config_dir(cfg_env: Option<OsString>) -> Option<PathBuf> {
    match cfg_env {
        Some(v) if !v.is_empty() => {
            let dir = PathBuf::from(v);
            dir.join(".claude.json").exists().then_some(dir)
        }
        _ => None,
    }
}

/// 家目錄之外，有設定資料夾環境變數時以那邊為準；沒有 `.claude.json` 才看家目錄
pub fn live_json_path(home: &Path, cfg_env: Option<OsString>) -> PathBuf {
    match live_config_dir(cfg_env) {
        Some(dir) => dir.join(".claude.json"),
        None => home.join(".claude.json"),
    }
}

/// 讀一次的結果
#[derive(Debug, Clone, PartialEq)]
pub enum Login {
    /// 目前登入的帳號（正規化的 email）
    In(String),
    /// 檔案不存在，或沒有 `oauthAccount`：沒登入
    NotLoggedIn,
    /// 檔案在、但讀不出帳號（打不開、壞掉、沒有 email）。內容是給 log 用的固定原因，不含檔案內容
    Unreadable(String),
}

/// 讀 `.claude.json`，只取 `oauthAccount.emailAddress`
pub fn read_login(path: &Path) -> Login {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Login::NotLoggedIn,
        Err(e) => return Login::Unreadable(format!("打不開（{}）", e.kind())),
    };
    let frag = match crate::claude_accounts::extract_fragment(&text) {
        Ok(Some(f)) => f,
        Ok(None) => return Login::NotLoggedIn,
        Err(_) => return Login::Unreadable("檔案格式不對".into()),
    };
    let email = serde_json::from_str::<serde_json::Value>(&frag).ok().and_then(|v| v.get("emailAddress").and_then(|x| x.as_str()).and_then(crate::claude_accounts::normalize_email));
    match email {
        Some(e) => Login::In(e),
        None => Login::Unreadable("帳號資訊裡沒有 email".into()),
    }
}

pub fn read_login_retry(path: &Path, wait: std::time::Duration) -> Login {
    read_twice(&|| read_login(path), wait)
}

fn read_twice(read: &dyn Fn() -> Login, wait: std::time::Duration) -> Login {
    match read() {
        Login::Unreadable(_) => {
            std::thread::sleep(wait);
            read()
        }
        other => other,
    }
}

/// 兩次讀取之間發生的變化
#[derive(Debug, Clone, PartialEq)]
pub enum Change {
    /// 登入的帳號換了（含從讀不到、沒登入恢復成有帳號）
    Email(String),
    /// 本來有帳號、現在沒登入了
    LoggedOut,
    /// 現在讀不到（同一個原因連續發生只回報第一次）
    Unreadable(String),
}

/// 記著上一次讀到什麼，判斷這一次要不要回報
#[derive(Default)]
pub struct Tracker {
    last: Option<Login>,
}

impl Tracker {
    /// 看這一次的讀取結果。第一次只記下來（有帳號、沒登入不回報；讀不到要回報，免得一開始就讀不到卻沒人知道）
    pub fn observe(&mut self, now: Login) -> Option<Change> {
        let prev = self.last.replace(now.clone());
        match (prev, now) {
            (None, Login::Unreadable(r)) => Some(Change::Unreadable(r)),
            (None, _) => None,
            (Some(a), b) if a == b => None,
            (_, Login::In(e)) => Some(Change::Email(e)),
            (_, Login::NotLoggedIn) => Some(Change::LoggedOut),
            (Some(Login::Unreadable(_)), Login::Unreadable(_)) => None,
            (_, Login::Unreadable(r)) => Some(Change::Unreadable(r)),
        }
    }
}

// ---------- 叫醒帳號回報 ----------
/// 帳號回報迴圈（acct_remote::report_loop）等這個：叫一聲就立刻回報一次，不等下一個 5 分鐘
pub static WAKE: tokio::sync::Notify = tokio::sync::Notify::const_new();

pub fn wake_report() {
    WAKE.notify_one();
}

// ---------- log ----------
// 不是視窗版（gui＋電腦）時沒人讀也沒人設，由 lib.rs 開頭的 allow(dead_code) 涵蓋
log_dir_cell!();

/// 寫一行到 ui.log（還沒設資料夾就只寫 stderr）。只放固定句型與 email，不放檔案內容、不放權杖
pub fn log(line: &str) {
    elog!("[claude-login] {line}");
    #[cfg(all(feature = "gui", desktop))]
    if let Some(dir) = LOG_DIR.get() {
        let _ = crate::ui_log::append(dir, &[format!("{} info [ASN] {line}", crate::quota_core::iso_secs(crate::heartbeat::now_ms() as i64))]);
    }
}

// ---------- 切換驗證 ----------
/// 切換之後讀回來對不上的原因
#[derive(Debug, PartialEq)]
pub enum NotSwitched {
    /// 讀回來是另一個帳號（或沒登入）
    Other(Option<String>),
    Unreadable(String),
}

/// 切換寫完後讀回實際登入的帳號，要是 `expected`（已正規化）才算切成功
pub fn verify_switched(path: &Path, expected: &str, wait: std::time::Duration) -> Result<(), NotSwitched> {
    match read_login_retry(path, wait) {
        Login::In(e) if e == expected => Ok(()),
        Login::In(e) => Err(NotSwitched::Other(Some(e))),
        Login::NotLoggedIn => Err(NotSwitched::Other(None)),
        Login::Unreadable(r) => Err(NotSwitched::Unreadable(r)),
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod watch {
    use super::*;
    use notify::{RecursiveMode, Watcher};
    use std::sync::mpsc;
    use std::time::Duration;

    const SETTLE: Duration = Duration::from_millis(400);
    const REOPEN: Duration = Duration::from_secs(60);

    type Events = mpsc::Receiver<Result<notify::Event, notify::Error>>;

    pub struct Target {
        pub who: &'static str,
        pub file: &'static str,
        pub dirs: Vec<PathBuf>,
        pub read: Box<dyn Fn() -> Login + Send>,
    }

    #[cfg(test)]
    pub struct Handle {
        _w: notify::RecommendedWatcher,
    }

    pub(super) fn hits_login_file(e: &notify::Event, name: &std::ffi::OsStr) -> bool {
        use notify::event::{AccessKind, AccessMode, EventKind};
        let only_read = matches!(e.kind, EventKind::Access(k) if k != AccessKind::Close(AccessMode::Write));
        !only_read && e.paths.iter().any(|p| p.file_name() == Some(name))
    }

    fn folder_replaced(e: &notify::Event, dirs: &[PathBuf]) -> bool {
        use notify::event::{EventKind, ModifyKind};
        matches!(e.kind, EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))) && e.paths.iter().any(|p| dirs.contains(p))
    }

    impl Target {
        pub fn claude(home: PathBuf, cfg: Option<OsString>) -> Target {
            let dirs = std::iter::once(home.clone()).chain(cfg.iter().map(PathBuf::from)).collect();
            Target { who: "Claude", file: ".claude.json", dirs, read: Box::new(move || read_login(&live_json_path(&home, cfg.clone()))) }
        }

        pub fn codex(dir: PathBuf) -> Target {
            Target { who: "Codex", file: "auth.json", dirs: vec![dir.clone()], read: Box::new(move || crate::codex_accounts::login_state(&dir)) }
        }

        pub fn grok(home: PathBuf) -> Target {
            Target { who: "Grok", file: "auth.json", dirs: vec![crate::grok_accounts::login_dir(&home)], read: Box::new(move || crate::grok_accounts::login_state(&home)) }
        }

        fn open(&self) -> Result<(notify::RecommendedWatcher, Events), String> {
            let (tx, rx) = mpsc::channel();
            let mut w = notify::recommended_watcher(move |ev| {
                let _ = tx.send(ev);
            })
            .map_err(|e| format!("建立監看失敗：{e}"))?;
            let results: Vec<_> = self.dirs.iter().map(|d| w.watch(d, RecursiveMode::NonRecursive)).collect();
            if results.iter().any(|r| r.is_ok()) {
                return Ok((w, rx));
            }
            Err(results.into_iter().find_map(|r| r.err()).map_or("沒有所在的資料夾".into(), |e| format!("監看資料夾失敗：{e}")))
        }

        fn check(&self, tracker: &mut Tracker, settle: Duration, on_change: &dyn Fn(Change)) {
            if let Some(c) = tracker.observe(read_twice(&self.read, settle)) {
                on_change(c);
            }
        }

        fn follow(&self, events: &Events, tracker: &mut Tracker, settle: Duration, on_change: &dyn Fn(Change)) {
            let name = std::ffi::OsString::from(self.file);
            while let Ok(first) = events.recv() {
                let deadline = std::time::Instant::now() + settle * 8;
                let (mut dirty, mut replaced, mut next) = (false, false, Some(first));
                while let Some(ev) = next.take() {
                    match &ev {
                        Ok(e) => {
                            dirty |= hits_login_file(e, &name);
                            replaced |= folder_replaced(e, &self.dirs);
                        }
                        Err(e) => {
                            log(&format!("監看 {} 登入檔時出錯，重讀一次：{e}", self.who));
                            dirty = true;
                        }
                    }
                    if std::time::Instant::now() < deadline {
                        next = events.recv_timeout(settle).ok();
                    }
                }
                replaced |= !self.dirs.iter().any(|d| d.is_dir());
                if dirty || replaced {
                    self.check(tracker, settle, on_change);
                }
                if replaced {
                    return;
                }
            }
        }

        pub fn follow_forever(&self, settle: Duration, reopen: Duration, on_change: &dyn Fn(Change)) {
            let mut tracker = Tracker::default();
            let mut logged: Option<String> = None;
            loop {
                match self.open() {
                    Ok((_w, events)) => {
                        if logged.take().is_some() {
                            log(&format!("已重新開始監看 {} 目前登入的帳號", self.who));
                        }
                        self.check(&mut tracker, settle, on_change);
                        self.follow(&events, &mut tracker, settle, on_change);
                    }
                    Err(why) => {
                        self.check(&mut tracker, settle, on_change);
                        if self.dirs.iter().any(|d| d.is_dir()) && logged.as_deref() != Some(why.as_str()) {
                            log(&format!("沒辦法監看 {} 登入檔的變化，改成每分鐘看一次（{why}）", self.who));
                            logged = Some(why);
                        }
                        std::thread::sleep(reopen);
                    }
                }
            }
        }
    }

    #[cfg(test)]
    pub fn start(path: PathBuf, debounce: Duration, on_change: impl Fn(Change) + Send + 'static) -> Result<Handle, String> {
        let dir = path.parent().ok_or("沒有所在的資料夾")?.to_path_buf();
        start_dirs(vec![dir], move || path.clone(), debounce, on_change)
    }

    #[cfg(test)]
    pub fn start_dirs(dirs: Vec<PathBuf>, resolve: impl Fn() -> PathBuf + Send + 'static, debounce: Duration, on_change: impl Fn(Change) + Send + 'static) -> Result<Handle, String> {
        start_target(Target { who: "Claude", file: ".claude.json", dirs, read: Box::new(move || read_login(&resolve())) }, debounce, on_change)
    }

    #[cfg(test)]
    pub fn start_target(target: Target, settle: Duration, on_change: impl Fn(Change) + Send + 'static) -> Result<Handle, String> {
        let (w, events) = target.open()?;
        let mut tracker = Tracker::default();
        target.check(&mut tracker, settle, &on_change);
        std::thread::spawn(move || target.follow(&events, &mut tracker, settle, &on_change));
        Ok(Handle { _w: w })
    }

    pub fn change_line(who: &str, c: &Change) -> String {
        match c {
            Change::Email(e) if who == "Claude" => format!("Claude 目前登入的帳號換成 {e}，立刻回報"),
            Change::Email(_) => format!("{who} 目前登入的帳號變了，立刻回報"),
            Change::LoggedOut => format!("{who} 目前沒有登入的帳號，立刻回報"),
            Change::Unreadable(r) => format!("{who}：{UNREADABLE_TEXT}：{r}"),
        }
    }

    pub fn on_login_change(who: &str, c: &Change, wake: &dyn Fn()) {
        log(&change_line(who, c));
        if who == "Claude" {
            crate::claude_quota::kick();
        }
        wake();
    }

    pub fn spawn_watch(home: PathBuf) {
        let cfg = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty());
        for target in [Target::claude(home, cfg), Target::codex(crate::codex_accounts::codex_home()), Target::grok(crate::grok_accounts::grok_home())] {
            std::thread::spawn(move || target.follow_forever(SETTLE, REOPEN, &|c| on_login_change(target.who, &c, &wake_report)));
        }
    }
}
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use watch::spawn_watch;
#[cfg(all(test, not(any(target_os = "android", target_os = "ios"))))]
pub use watch::{change_line, on_login_change, start, start_dirs, start_target, Target};

#[path = "claude_login/tests.rs"]
#[cfg(test)]
mod tests;
#[path = "claude_login/watch_tests.rs"]
#[cfg(test)]
mod watch_tests;
