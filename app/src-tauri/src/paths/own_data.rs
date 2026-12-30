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
    pub mine: &'a dyn Fn() -> bool,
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
        changed_since(s.at, &own).map(|n| format!("電腦版資料夾：原位有 {n} 個檔在搬家之後改過（裝回舊版時寫的），不會併進來，照用 {OWN_DIR} 那份"))
    } else {
        match if (s.mine)() { bring(s, &own) } else { Outcome::Fresh } {
            Outcome::Blocked(why) => return (stay(), Some(format!("電腦版資料夾：{why}，這次先不搬，照用原位"))),
            Outcome::Failed(why) => return (stay(), Some(format!("電腦版資料夾：搬不成，照用原位，下次開啟再試：{why}"))),
            Outcome::Copied { files, bytes } => Some(format!("電腦版資料夾：個人的檔搬進 {OWN_DIR} 了（{files} 個檔、{bytes} 位元組），原位那份留著")),
            _ => None,
        }
    };
    if let Err(e) = crate::private_fs::create_dir_all(&own) {
        return (stay(), Some(format!("電腦版資料夾：建不了 {OWN_DIR}，照用原位：{e}")));
    }
    crate::private_fs::restrict_dir(&own);
    pair(&own, s.at);
    (own, line)
}

pub fn at_startup(at: &Path, work_dir: &Path) -> (PathBuf, Option<String>) {
    let now = heartbeat::now_ms();
    let busy = || {
        datadir::other_asn_alive(work_dir, std::process::id(), now, heartbeat::stale_ms(), heartbeat::pid_alive, heartbeat::is_asn_process).map(|h| format!("另一個 ASN（程序 {}）還在跑", h.pid))
    };
    enter(&Start { at, work_dir, mine: &|| true, busy: &busy, now_secs: now / 1000 })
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
        Err(e) => return Outcome::Failed(format!("讀不了原位的資料夾：{e}")),
    };
    let skip: Vec<&str> = names.iter().map(String::as_str).filter(|n| is_shared(n)).collect();
    if let Err(e) = crate::private_fs::create_dir_all(s.work_dir) {
        return Outcome::Failed(format!("建不了個人資料夾：{e}"));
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
