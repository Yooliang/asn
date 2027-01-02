use super::pi::{inbox_dir, plain, read_windows, spool, windows_dir};
use crate::bridge::roster::valid_sid;
use std::path::{Path, PathBuf};

static HELD: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());
pub(super) const HELD_DIR: &str = "held";
const NEXT_FILE: &str = "next";
const MOVED_FILE: &str = "moved";
const MOVES_MAX: usize = 8;
const NEXT_WAIT: std::time::Duration = std::time::Duration::from_secs(600);

pub(super) fn held_now() -> std::sync::MutexGuard<'static, Vec<PathBuf>> {
    HELD.lock().unwrap_or_else(|e| e.into_inner())
}

pub(super) fn waiting_mail(dir: &Path) -> std::io::Result<Vec<PathBuf>> {
    match std::fs::read_dir(dir) {
        Ok(rd) => Ok(rd.flatten().map(|e| e.path()).filter(|p| p.is_file() && p.extension().is_some_and(|x| x == "json")).collect()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e),
    }
}

fn move_mail(from: &Path, to: &Path) -> std::io::Result<usize> {
    let mail = waiting_mail(from)?;
    if !mail.is_empty() {
        std::fs::create_dir_all(to)?;
    }
    for m in &mail {
        std::fs::rename(m, to.join(m.file_name().unwrap_or_default()))?;
    }
    Ok(mail.len())
}

pub fn hold_inbox(home: &Path, sid: &str) -> std::io::Result<usize> {
    let dir = inbox_dir(home).join(sid);
    let mut held = held_now();
    if !held.contains(&dir) {
        held.push(dir.clone());
    }
    move_mail(&dir, &dir.join(HELD_DIR))
}

pub fn release_inbox(home: &Path, sid: &str) {
    let dir = inbox_dir(home).join(sid);
    held_now().retain(|h| *h != dir);
}

fn remove(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

pub fn mail_goes_to(home: &Path, sid: &str, next: Option<&str>) -> std::io::Result<()> {
    let file = inbox_dir(home).join(sid).join(NEXT_FILE);
    match next {
        Some(next) => crate::settings::atomic::write(&file, next.as_bytes(), crate::settings::atomic::STATE).map_err(|e| std::io::Error::other(e.to_string())),
        None => remove(&file),
    }
}

pub fn drop_mail(home: &Path, sid: &str, id: &str) -> std::io::Result<()> {
    remove(&inbox_dir(home).join(sid).join(format!("{id}.json")))
}

pub fn settle_held(home: &Path, online: impl Fn(&str) -> bool) -> std::io::Result<usize> {
    let Ok(rd) = std::fs::read_dir(inbox_dir(home)) else { return Ok(0) };
    let held = held_now();
    let mut moved = 0;
    for dir in rd.flatten().map(|e| e.path()).filter(|d| d.join(HELD_DIR).is_dir() && !held.contains(d)) {
        let own = dir.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string();
        let next = std::fs::read_to_string(dir.join(NEXT_FILE)).ok().filter(|n| valid_sid(n));
        let Some(to) = next.into_iter().chain([own.clone()]).find(|s| online(s)) else { continue };
        if to != own {
            crate::settings::atomic::write(&dir.join(MOVED_FILE), to.as_bytes(), crate::settings::atomic::STATE).map_err(|e| std::io::Error::other(e.to_string()))?;
        }
        moved += move_mail(&dir.join(HELD_DIR), &inbox_dir(home).join(to))?;
        std::fs::remove_dir_all(dir.join(HELD_DIR))?;
        remove(&dir.join(NEXT_FILE))?;
    }
    Ok(moved)
}

fn next_is_coming(dir: &Path) -> bool {
    let noted = std::fs::metadata(dir.join(NEXT_FILE)).and_then(|m| m.modified());
    noted.is_ok_and(|at| at.elapsed().is_ok_and(|waited| waited < NEXT_WAIT))
}

pub(super) fn where_letter<T>(home: &Path, sid: &str, id: &str, look: impl FnOnce(&str, PathBuf, bool) -> T) -> T {
    let held = held_now();
    let name = format!("{id}.json");
    let mut at = sid.to_string();
    for _ in 0..MOVES_MAX {
        let dir = inbox_dir(home).join(&at);
        let aside = dir.join(HELD_DIR).join(&name);
        if aside.exists() {
            return look(&at, aside, held.contains(&dir) || next_is_coming(&dir));
        }
        let next = std::fs::read_to_string(dir.join(MOVED_FILE)).ok().filter(|n| valid_sid(n));
        match next.filter(|_| !dir.join(&name).exists() && !dir.join("done").join(&name).exists()) {
            Some(next) => at = next,
            None => break,
        }
    }
    let spool = inbox_dir(home).join(&at).join(&name);
    look(&at, spool, false)
}

pub fn write_past_hold(home: &Path, sid: &str, id: &str, to: &str, text: &str, now_ms: u64) -> Result<(), String> {
    spool(&inbox_dir(home).join(sid), id, &plain(id, to, text, now_ms))
}

pub(super) fn settle_online(home: &Path, now_ms: u64) {
    static FAILED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let online = |sid: &str| read_windows(&windows_dir(home), now_ms, crate::heartbeat::pid_alive).iter().any(|w| w.session_id.as_deref() == Some(sid));
    let moved = settle_held(home, online);
    let before = FAILED.swap(moved.is_err(), std::sync::atomic::Ordering::SeqCst);
    match moved {
        Ok(0) => {}
        Ok(n) => elog!("[pi] 換班時先留著的 {n} 封信放回收件匣了"),
        Err(e) if !before => elog!("[pi] 換班時先留著的信還搬不回收件匣，會一直再試：{e}"),
        Err(_) => {}
    }
}

pub fn holding(home: &Path, id: &str) -> bool {
    let name = format!("{id}.json");
    held_now().iter().any(|dir| dir.starts_with(inbox_dir(home)) && dir.join(HELD_DIR).join(&name).exists())
}

#[cfg(test)]
#[path = "pi_hold/tests.rs"]
mod tests;
