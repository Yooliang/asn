use crate::carry::{copy_synced, Outcome};
use crate::datadir;
use crate::heartbeat;
use crate::settings::atomic;
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::Duration;

pub const OWN_DIR: &str = "desktop";
const OWNER: &str = "desktop-owner.json";
const SWITCHING: &str = "account_switch.json";
const SETTLE: Duration = Duration::from_secs(30);
pub const SHARED: [&str; 13] = [
    crate::secret_file::LOGIN_FILE, "last-login.json", "login_owner.json", SWITCHING, "device_id", "invite-pending.txt",
    "first-run-defaults.json", datadir::MARKER, "wezterm-term", "wezterm-owners.json", "claude-mod.json", "stt", OWNER,
];

static PAIRS: RwLock<Vec<(PathBuf, PathBuf)>> = RwLock::new(Vec::new());

pub fn wanted() -> bool {
    crate::flags::on_exact_1("ASN_OWN_WINDOWS")
}

pub fn is_shared(file: &str) -> bool {
    SHARED.iter().any(|s| file.get(..s.len()).is_some_and(|head| head.eq_ignore_ascii_case(s)))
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
    pub node: &'a str,
    pub busy: &'a dyn Fn() -> Option<String>,
    pub now_secs: u64,
}

#[derive(Deserialize)]
struct Owner {
    node: String,
}

fn mine(at: &Path, node: &str) -> Result<bool, String> {
    let file = at.join(OWNER);
    match std::fs::read_to_string(&file) {
        Ok(t) => return serde_json::from_str::<Owner>(&t).map(|o| o.node == node).map_err(|e| format!("the owner note is not readable JSON: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("cannot read the owner note: {e}")),
    }
    let text = serde_json::json!({ "node": node }).to_string();
    atomic::write(&file, text.as_bytes(), atomic::SETTINGS).map(|_| true).map_err(|e| format!("cannot write the owner note: {e}"))
}

pub fn enter(s: &Start) -> (PathBuf, Option<String>) {
    let stay = |why: String| (s.at.to_path_buf(), Some(format!("own data: using the old place this time: {why}")));
    if s.work_dir.as_os_str().is_empty() {
        return (s.at.to_path_buf(), None);
    }
    if s.at.join(SWITCHING).exists() {
        return stay("the last person's files are not cleared yet".into());
    }
    let own = s.work_dir.join(OWN_DIR);
    let mine = match mine(s.at, s.node) {
        Ok(m) => m,
        Err(e) => return stay(e),
    };
    let mut line = None;
    if own.is_dir() {
        line = changed_since(s.at).filter(|_| mine).map(|n| format!("own data: {n} items in the old place changed after the move, not merged"));
    } else if mine {
        match bring(s, &own) {
            Outcome::Blocked(why) | Outcome::Failed(why) => return stay(why),
            Outcome::Copied { files, bytes, links } => {
                let left = if links.is_empty() { String::new() } else { format!("; links are not copied: {}", links.join(", ")) };
                line = Some(format!("own data: copied {files} files, {bytes} bytes; the old place is kept{left}"));
            }
            _ => {}
        }
    }
    if let Err(e) = crate::private_fs::create_dir_all(&own) {
        let why = format!("cannot create the folder: {e}");
        if mine {
            return stay(why);
        }
        line = Some(format!("own data: {why}"));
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
    enter(&Start { at, work_dir, node, busy: &busy, now_secs: now / 1000 })
}

fn bring(s: &Start, own: &Path) -> Outcome {
    let mut skip = Vec::new();
    let entries = match std::fs::read_dir(s.at).and_then(Iterator::collect::<std::io::Result<Vec<_>>>) {
        Ok(v) => v,
        Err(e) => return Outcome::Failed(format!("cannot read the old place: {e}")),
    };
    for e in entries {
        let name = e.file_name().to_string_lossy().into_owned();
        if is_shared(&name) {
            skip.push(name);
        } else if e.file_type().map_or(true, |t| t.is_symlink()) {
            return Outcome::Failed(format!("{name} is a link, it would be left behind"));
        }
    }
    if let Err(e) = crate::private_fs::create_dir_all(s.work_dir) {
        return Outcome::Failed(format!("cannot create the machine folder: {e}"));
    }
    let skip: Vec<&str> = skip.iter().map(String::as_str).collect();
    datadir::migrate_dir(s.at, own, &skip, s.busy, &copy_synced, s.now_secs)
}

fn changed_since(at: &Path) -> Option<usize> {
    let moved = std::fs::metadata(at.join(OWNER)).and_then(|m| m.modified()).ok()? + SETTLE;
    let n = std::fs::read_dir(at).ok()?.flatten().filter(|e| {
        !is_shared(&e.file_name().to_string_lossy()) && e.metadata().is_ok_and(|m| m.modified().is_ok_and(|t| t > moved))
    }).count();
    (n > 0).then_some(n)
}

#[cfg(test)]
#[path = "own_data_tests.rs"]
mod tests;
