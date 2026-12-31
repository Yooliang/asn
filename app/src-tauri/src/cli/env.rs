//! 命令列的執行環境：把「讀環境變數、行程表、程序是否活著」集中成一個結構，測試時整個換成假的。
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

/// pid → (父 pid, 程式名)
pub type ProcTable = HashMap<u32, (u32, String)>;

#[derive(Clone)]
pub struct Env {
    pub relay_home: PathBuf,
    pub relay_home_fallback: Option<PathBuf>,
    pub pi_windows: PathBuf,
    pub sessions_dir: crate::claude_dirs::Dirs,
    pub self_pid: u32,
    pub relay_id: Option<String>,
    pub relay_key: Option<String>,
    pub relay_url: Option<String>,
    pub anon_key: Option<String>,
    pub socket: Option<String>,
    pub procs: Arc<dyn Fn() -> Result<ProcTable, String> + Send + Sync>,
    pub alive: Arc<dyn Fn(u32) -> bool + Send + Sync>,
    pub is_claude: Arc<dyn Fn(u32) -> bool + Send + Sync>,
    pub started: Arc<dyn Fn(u32) -> Option<u64> + Send + Sync>,
    pub started_confirm: bool,
    pub is_asn: Arc<dyn Fn(u32) -> Option<bool> + Send + Sync>,
    pub poll_ms: u64,
    pub secret_poll_ms: u64,
    pub heartbeat_ms: u64,
    pub stale_ms: u64,
    pub window_check_ms: u64,
    pub backoff_ms: Vec<u64>,
    pub unattended: bool,
    pub inbox_name: Option<String>,
    pub cmd_prefix: Option<String>,
    pub owner: super::owner::Owner,
}

fn var(k: &str) -> Option<String> {
    crate::envc::get(k)
}
fn num(k: &str, d: u64) -> u64 {
    var(k).and_then(|v| v.trim().parse::<u64>().ok()).unwrap_or(d)
}

pub const DEFAULT_BACKOFF_MS: [u64; 5] = [5_000, 10_000, 20_000, 40_000, 60_000];

pub fn unattended_enabled(raw: Option<&str>, inbox_dir_exists: bool, is_windows: bool) -> bool {
    let on = raw.map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on")).unwrap_or(false);
    on && inbox_dir_exists && !is_windows
}

pub const fn started_confirm_supported() -> bool {
    cfg!(any(windows, target_os = "linux"))
}

pub(crate) fn real_started() -> Arc<dyn Fn(u32) -> Option<u64> + Send + Sync> {
    Arc::new(crate::heartbeat::process_started_ms)
}

impl Env {
    pub fn from_process() -> Env {
        let home = crate::identity::home_dir();
        let home_info = crate::home::resolve();
        let backoff: Vec<u64> = var("ASN_PULL_BACKOFF_MS")
            .map(|raw| raw.split(',').filter_map(|s| s.trim().parse::<u64>().ok()).filter(|n| *n > 0).collect())
            .unwrap_or_default();
        let mut env = Env {
            relay_home: home_info.primary,
            relay_home_fallback: home_info.fallback,
            pi_windows: crate::bridge::engines::pi::windows_dir(&home),
            sessions_dir: crate::claude_dirs::session_dirs(),
            self_pid: std::process::id(),
            relay_id: var("ASN_RELAY_ID"),
            relay_key: var("ASN_RELAY_KEY"),
            relay_url: var("ASN_RELAY_URL"),
            anon_key: var("ASN_RELAY_ANON_KEY"),
            socket: std::env::var("CLAUDE_CODE_MESSAGING_SOCKET").ok(),
            procs: Arc::new(super::caller::process_table),
            alive: Arc::new(crate::heartbeat::pid_alive),
            is_claude: Arc::new(crate::launch::live_process::real_is_claude),
            started: real_started(),
            started_confirm: started_confirm_supported(),
            is_asn: Arc::new(crate::heartbeat::is_bridge_process),
            poll_ms: num("ASN_RECV_POLL_MS", 120_000),
            secret_poll_ms: 2_000,
            heartbeat_ms: crate::heartbeat::heartbeat_ms(),
            stale_ms: crate::heartbeat::stale_ms(),
            window_check_ms: 10_000,
            backoff_ms: if backoff.is_empty() { DEFAULT_BACKOFF_MS.to_vec() } else { backoff },
            unattended: false,
            inbox_name: var("ASN_INBOX_NAME").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
            cmd_prefix: None,
            owner: super::owner::Owner::from_process(),
        };
        env.unattended = env.unattended_by(var("ASN_CLI_UNATTENDED").as_deref(), cfg!(windows));
        env
    }

    pub fn unattended_by(&self, raw: Option<&str>, is_windows: bool) -> bool {
        raw.is_some() && unattended_enabled(raw, crate::inbox_mode::inbox_dir(&self.person_home("inbox")).is_dir(), is_windows)
    }

    pub fn person_home(&self, item: &str) -> PathBuf {
        let node = super::caller::identity(self, false).map(|i| i.node).unwrap_or_default();
        crate::person::Person::of(&self.relay_home, &node).home_of(item)
    }

    pub fn prefix(&self, sub: &str) -> Option<String> {
        match &self.cmd_prefix {
            Some(p) => Some(format!("{p} {sub}")),
            None => super::cmd_prefix(sub),
        }
    }
}
