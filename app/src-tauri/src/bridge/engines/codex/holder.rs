use crate::key_tables::ThreadIdSet;
use std::path::Path;
#[cfg(target_os = "linux")]
use crate::bridge::engines::codex_lock::{holder_since, lock_table_for};

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Held {
    pub id: String,
    pub since: u64,
}

#[cfg(target_os = "linux")]
fn serves_many(pid: u32) -> bool {
    std::fs::read(format!("/proc/{pid}/cmdline")).map_or(true, |c| c.split(|b| *b == 0).any(|a| a == b"app-server"))
}

#[cfg(target_os = "linux")]
pub(crate) fn window_holding(home: &Path, id: &str) -> Option<u32> {
    let table = lock_table_for(home, [id]).ok()?;
    holder_since(&table, home, id).map(|(pid, _)| pid).filter(|pid| !serves_many(*pid))
}

#[cfg(target_os = "linux")]
pub(super) fn talks_per_window(home: &Path, held: &ThreadIdSet) -> Vec<(u32, Vec<Held>)> {
    let Ok(table) = lock_table_for(home, held.iter().map(String::as_str)) else { return vec![] };
    let mut windows: Vec<(u32, Vec<Held>)> = vec![];
    for id in held {
        let Some((pid, since)) = holder_since(&table, home, id) else { continue };
        let talk = Held { id: id.clone(), since };
        match windows.iter_mut().find(|(p, _)| *p == pid) {
            Some((_, talks)) => talks.push(talk),
            None => windows.push((pid, vec![talk])),
        }
    }
    windows.retain(|(pid, _)| !serves_many(*pid));
    windows
}
#[cfg(not(target_os = "linux"))]
pub(super) fn talks_per_window(_home: &Path, _held: &ThreadIdSet) -> Vec<(u32, Vec<Held>)> {
    vec![]
}

#[cfg(target_os = "linux")]
pub(crate) fn runs_talk(home: &Path, id: &str, pid: u32) -> bool {
    lock_table_for(home, [id]).is_ok_and(|table| holder_since(&table, home, id).is_some_and(|(owner, _)| owner == pid))
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn runs_talk(home: &Path, id: &str, pid: u32) -> bool {
    crate::bridge::engines::codex_state::held_since_ms(home, id, false).is_some() && opened_with(&crate::launch::switch::RealOs, id, pid)
}

#[cfg(any(not(target_os = "linux"), test))]
fn opened_with(os: &dyn crate::launch::switch::Os, id: &str, pid: u32) -> bool {
    let args = os.cmdline(pid).map(|line| crate::launch::switch::parse_cmdline(&line)).unwrap_or_default();
    crate::bridge::engines::codex_ops::resume_target(&args).as_deref() == Some(id)
}

#[cfg(test)]
#[path = "holder_tests.rs"]
mod tests;
