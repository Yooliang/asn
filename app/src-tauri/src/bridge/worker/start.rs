use std::sync::{Arc, Mutex};
use std::time::Duration;

const SKIP: &str = "--dangerously-skip-permissions";
const ROOT_REFUSED: &str = "cannot be used with root/sudo privileges";
const QUICK: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CannotStart {
    Root,
    Missing,
    Other,
}

impl CannotStart {
    pub fn why(self) -> &'static str {
        match self {
            CannotStart::Root => "那台的 ASN 是用 root 帳號跑的，Claude Code 不讓它啟動。請換成一般使用者跑 ASN",
            CannotStart::Missing => "那台找不到 claude 程式。請確認裝了 Claude Code，而且跑 ASN 的帳號找得到它",
            CannotStart::Other => "負責轉交的 Claude 一開就結束，詳細原因記在那台的 bridge.log",
        }
    }

    pub(super) fn of_spawn(e: &std::io::Error) -> CannotStart {
        if e.kind() == std::io::ErrorKind::NotFound { CannotStart::Missing } else { CannotStart::Other }
    }
}

#[derive(Clone, Default)]
pub(super) struct Refused(Arc<Mutex<bool>>);

impl Refused {
    pub(super) fn note(&self, stderr_line: &str) {
        if stderr_line.contains(ROOT_REFUSED) {
            *self.0.lock().unwrap() = true;
        }
    }

    pub(super) fn verdict(&self, alive: Duration, got_line: bool, asked: bool) -> Option<CannotStart> {
        if asked || got_line || alive >= QUICK {
            return None;
        }
        Some(if *self.0.lock().unwrap() { CannotStart::Root } else { CannotStart::Other })
    }
}

pub(super) fn refuses_skip(uid: u32, sandbox: Option<&str>) -> bool {
    uid == 0 && !sandbox.is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on"))
}

pub(super) fn here_refuses_skip() -> bool {
    #[cfg(all(unix, not(target_os = "android")))]
    let uid = unsafe { libc::geteuid() };
    #[cfg(not(all(unix, not(target_os = "android"))))]
    let uid = u32::MAX;
    refuses_skip(uid, std::env::var("IS_SANDBOX").ok().as_deref())
}

pub(super) fn only_listed_tools(args: Vec<String>) -> Vec<String> {
    let tools = args.iter().position(|a| a == "--tools").and_then(|i| args.get(i + 1)).cloned();
    let Some(tools) = tools else { return args };
    args.into_iter().flat_map(|a| if a == SKIP { vec!["--allowedTools".to_string(), tools.clone()] } else { vec![a] }).collect()
}

#[cfg(test)]
#[path = "start_tests.rs"]
mod tests;
