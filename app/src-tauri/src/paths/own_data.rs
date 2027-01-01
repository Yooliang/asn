use crate::carry::{copy_synced, Outcome};
use crate::datadir;
use crate::heartbeat;
use crate::people;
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
    crate::flags::on_default("ASN_OWN_WINDOWS")
}

const PHONE_SHELL: [&str; 2] = ["consent", "received"];

pub fn is_shared(file: &str) -> bool {
    shared_on(file, cfg!(target_os = "android"))
}

fn shared_on(file: &str, phone: bool) -> bool {
    SHARED.iter().any(|s| file.get(..s.len()).is_some_and(|head| head.eq_ignore_ascii_case(s))) || (phone && PHONE_SHELL.contains(&file))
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

pub fn active() -> bool {
    wanted() && crate::envc::get_os("ASN_DATA").is_none()
}

fn apart(work_dir: &Path) -> bool {
    !work_dir.as_os_str().is_empty() && work_dir.join(OWN_DIR).is_dir()
}

pub fn in_use(work_dir: &Path) -> bool {
    crate::envc::get_os("ASN_DATA").is_none() && (wanted() || apart(work_dir))
}

pub struct Start<'a> {
    pub at: &'a Path,
    pub work_dir: &'a Path,
    pub node: &'a str,
    pub before: &'a [String],
    pub alone: bool,
    pub busy: &'a dyn Fn() -> Option<String>,
    pub now_secs: u64,
}

#[derive(Deserialize)]
struct Owner {
    node: String,
}

#[derive(Deserialize)]
struct Switching {
    from: String,
    to: String,
}

fn note<T: serde::de::DeserializeOwned>(what: &str, read: std::io::Result<String>) -> Result<Option<T>, String> {
    match read {
        Ok(t) => serde_json::from_str(&t).map(Some).map_err(|e| format!("the {what} is not readable JSON: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("cannot read the {what}: {e}")),
    }
}

pub fn first_owner(at: &Path, node: &str) -> Result<String, String> {
    if let Some(o) = note::<Owner>("owner note", std::fs::read_to_string(at.join(OWNER)))? {
        return Ok(o.node);
    }
    let text = serde_json::json!({ "node": node }).to_string();
    atomic::write(&at.join(OWNER), text.as_bytes(), atomic::SETTINGS).map(|_| node.to_string()).map_err(|e| format!("cannot write the owner note: {e}"))
}

fn used_before(work_dir: &Path) -> bool {
    let own = |e: std::fs::DirEntry| e.file_name().to_string_lossy().starts_with("ui.log");
    std::fs::read_dir(work_dir).is_ok_and(|v| v.flatten().any(|e| !own(e)))
}

fn settle_old_switch(at: &Path, work_dir: &Path, node: &str) -> Result<(), String> {
    match note::<Switching>("old switch mark", std::fs::read_to_string(at.join(SWITCHING))) {
        Ok(None) => return Ok(()),
        Ok(Some(s)) if s.to == node && s.from != node && crate::identity::valid_id(&s.from) && !used_before(work_dir) => {
            first_owner(at, &s.from)?;
        }
        Ok(Some(_)) => {}
        Err(e) => elog!("own data: {e}"),
    }
    if let Err(e) = std::fs::remove_file(at.join(SWITCHING)) {
        elog!("own data: the old switch mark stays: {e}");
    }
    Ok(())
}

fn earlier(s: &Start, first: &str) -> Option<PathBuf> {
    if first == s.node {
        return Some(s.at.to_path_buf());
    }
    let home = s.work_dir.parent()?;
    s.before.iter().find_map(|old| {
        let own = crate::identity::work_dir(home, old).join(OWN_DIR);
        if own.is_dir() { Some(own) } else { (first == old).then(|| s.at.to_path_buf()) }
    })
}

pub fn enter(s: &Start) -> (PathBuf, Option<String>) {
    let stay = |from: &Path, why: String| {
        if from != s.at {
            pair(from, s.at);
        }
        (from.to_path_buf(), Some(format!("own data: using the old place this time: {why}")))
    };
    if s.work_dir.as_os_str().is_empty() {
        return (s.at.to_path_buf(), None);
    }
    let own = s.work_dir.join(OWN_DIR);
    let mut line = None;
    let first = match settle_old_switch(s.at, s.work_dir, s.node).and_then(|_| first_owner(s.at, s.node)) {
        Ok(first) => first,
        Err(e) if s.alone && !own.is_dir() => return stay(s.at, e),
        Err(e) => {
            line = Some(format!("own data: {e}"));
            String::new()
        }
    };
    let from = earlier(s, &first);
    if own.is_dir() {
        line = line.or_else(|| changed_since(s.at).filter(|_| first == s.node).map(|n| format!("own data: {n} items in the old place changed after the move, not merged")));
    } else if let Some(from) = &from {
        match bring(s, from, &own) {
            Outcome::Blocked(why) | Outcome::Failed(why) => return stay(from, why),
            Outcome::Copied { files, bytes, links } => {
                let left = if links.is_empty() { String::new() } else { format!("; links are not copied: {}", links.join(", ")) };
                line = Some(format!("own data: copied {files} files, {bytes} bytes; the old place is kept{left}"));
            }
            _ => {}
        }
    }
    if let Err(e) = crate::private_fs::create_dir_all(&own) {
        let why = format!("cannot create the folder: {e}");
        if let Some(from) = &from {
            return stay(from, why);
        }
        line = Some(format!("own data: {why}"));
    }
    crate::private_fs::restrict_dir(&own);
    pair(&own, s.at);
    (own, line)
}

pub fn at_startup(at: &Path, work_dir: &Path, node: &str) -> (PathBuf, Option<String>) {
    if work_dir.as_os_str().is_empty() {
        return (at.to_path_buf(), None);
    }
    let now = heartbeat::now_ms();
    let busy = || {
        datadir::other_asn_alive(work_dir, std::process::id(), now, heartbeat::stale_ms(), heartbeat::pid_alive, heartbeat::is_asn_process).map(|h| format!("another ASN is running, pid {}", h.pid))
    };
    let home = work_dir.parent().unwrap_or(work_dir);
    let mut before = people::same_person(home, node);
    before.retain(|n| n != node);
    enter(&Start { at, work_dir, node, before: &before, alone: people::alone(home), busy: &busy, now_secs: now / 1000 })
}

fn bring(s: &Start, from: &Path, own: &Path) -> Outcome {
    let mut skip = Vec::new();
    let entries = match std::fs::read_dir(from).and_then(Iterator::collect::<std::io::Result<Vec<_>>>) {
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
    datadir::migrate_dir(from, own, &skip, s.busy, &copy_synced, s.now_secs)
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
