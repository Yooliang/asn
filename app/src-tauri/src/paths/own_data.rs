use crate::datadir::{self, Outcome};
use crate::heartbeat;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

pub const OWN_DIR: &str = "desktop";
pub const SHARED: [&str; 12] = [
    "login.bin", "last-login.json", "login_owner.json", "account_switch.json", "device_id", "invite-pending.txt",
    "first-run-defaults.json", datadir::MARKER, "wezterm-term", "wezterm-owners.json", "claude-mod.json", "stt",
];

static PAIRS: RwLock<Vec<(PathBuf, PathBuf)>> = RwLock::new(Vec::new());

pub fn is_shared(name: &str) -> bool {
    SHARED.iter().any(|s| name.get(..s.len()).is_some_and(|head| head.eq_ignore_ascii_case(s)))
}

pub fn shared(data_dir: &Path) -> PathBuf {
    let pairs = PAIRS.read().unwrap_or_else(|e| e.into_inner());
    pairs.iter().find(|(own, _)| own == data_dir).map_or_else(|| data_dir.to_path_buf(), |(_, at)| at.clone())
}

pub fn pair(own: &Path, at: &Path) {
    let mut pairs = PAIRS.write().unwrap_or_else(|e| e.into_inner());
    pairs.retain(|(o, _)| o != own);
    pairs.push((own.to_path_buf(), at.to_path_buf()));
}

pub struct Start<'a> {
    pub at: &'a Path,
    pub work_dir: &'a Path,
    pub mine: &'a dyn Fn() -> Result<bool, String>,
    pub busy: &'a dyn Fn() -> Option<String>,
    pub now_secs: u64,
}

pub fn enter(s: &Start) -> (PathBuf, Option<String>) {
    let stay = || s.at.to_path_buf();
    if s.work_dir.as_os_str().is_empty() {
        return (stay(), None);
    }
    let own = s.work_dir.join(OWN_DIR);
    let line = if own.is_dir() {
        changed_since(s.at, &own).map(|n| format!("own data: {n} files in the old place changed after the move (older version was running?), not merged"))
    } else {
        let outcome = match (s.mine)() {
            Ok(true) => bring(s, &own),
            Ok(false) => Outcome::Fresh,
            Err(e) => Outcome::Failed(e),
        };
        match outcome {
            Outcome::Blocked(why) => return (stay(), Some(format!("own data: not moved this time, using the old place: {why}"))),
            Outcome::Failed(why) => return (stay(), Some(format!("own data: move failed, using the old place, retry at next start: {why}"))),
            Outcome::Copied { files, bytes } => Some(format!("own data: copied {files} files, {bytes} bytes; the old place is kept")),
            _ => None,
        }
    };
    if let Err(e) = crate::private_fs::create_dir_all(&own) {
        return (stay(), Some(format!("own data: cannot create the folder, using the old place: {e}")));
    }
    crate::private_fs::restrict_dir(&own);
    pair(&own, s.at);
    (own, line)
}

pub fn at_startup(at: &Path, work_dir: &Path, node: &str) -> (PathBuf, Option<String>) {
    let now = heartbeat::now_ms();
    let busy = || {
        datadir::other_asn_alive(work_dir, std::process::id(), now, heartbeat::stale_ms(), heartbeat::pid_alive, heartbeat::is_asn_process).map(|h| format!("another ASN is running, pid {}", h.pid))
    };
    enter(&Start { at, work_dir, mine: &|| crate::old_files::mine(&crate::identity::relay_home(), node), busy: &busy, now_secs: now / 1000 })
}

fn top_names(dir: &Path) -> std::io::Result<Vec<String>> {
    std::fs::read_dir(dir)?.map(|e| e.map(|e| e.file_name().to_string_lossy().into_owned())).collect()
}

fn bring(s: &Start, own: &Path) -> Outcome {
    if !s.at.is_dir() {
        return Outcome::Fresh;
    }
    let names = match top_names(s.at) {
        Ok(n) => n,
        Err(e) => return Outcome::Failed(format!("cannot read the old place: {e}")),
    };
    let skip: Vec<&str> = names.iter().map(String::as_str).filter(|n| is_shared(n)).collect();
    if let Err(e) = crate::private_fs::create_dir_all(s.work_dir) {
        return Outcome::Failed(format!("cannot create the machine folder: {e}"));
    }
    datadir::migrate_dir(s.at, own, &skip, s.busy, &|a, b| std::fs::copy(a, b), s.now_secs)
}

fn changed_since(at: &Path, own: &Path) -> Option<usize> {
    let moved = std::fs::metadata(own.join(datadir::MARKER)).and_then(|m| m.modified()).ok()?;
    let n = std::fs::read_dir(at).ok()?.flatten().filter(|e| {
        !is_shared(&e.file_name().to_string_lossy()) && e.metadata().is_ok_and(|m| m.is_file() && m.modified().is_ok_and(|t| t > moved))
    }).count();
    (n > 0).then_some(n)
}

#[cfg(test)]
#[path = "own_data_tests.rs"]
mod tests;
