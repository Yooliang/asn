use crate::key_tables::ThreadIdSet;
use std::path::Path;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Held {
    pub id: String,
    pub since: u64,
}

#[cfg(target_os = "linux")]
fn lock_owner(table: &str, home: &Path, id: &str) -> Option<(u32, u64)> {
    use std::os::linux::fs::MetadataExt;
    let meta = std::fs::metadata(home.join("thread-writer-locks").join(format!("{id}.lock"))).ok()?;
    let end = format!(":{}", meta.st_ino());
    let row = table.lines().find(|l| l.split_whitespace().nth(5).is_some_and(|at| at.ends_with(&end)))?;
    let pid = row.split_whitespace().nth(4)?.parse().ok()?;
    let since = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
    Some((pid, since))
}

#[cfg(target_os = "linux")]
fn serves_many(pid: u32) -> bool {
    std::fs::read(format!("/proc/{pid}/cmdline")).map_or(true, |c| c.split(|b| *b == 0).any(|a| a == b"app-server"))
}

#[cfg(target_os = "linux")]
pub(crate) fn window_holding(home: &Path, id: &str) -> Option<u32> {
    let table = std::fs::read_to_string("/proc/locks").ok()?;
    lock_owner(&table, home, id).map(|(pid, _)| pid).filter(|pid| !serves_many(*pid))
}

#[cfg(target_os = "linux")]
pub(super) fn talks_per_window(home: &Path, held: &ThreadIdSet) -> Vec<Vec<Held>> {
    let Ok(table) = std::fs::read_to_string("/proc/locks") else { return vec![] };
    let mut windows: Vec<(u32, Vec<Held>)> = vec![];
    for id in held {
        let Some((pid, since)) = lock_owner(&table, home, id) else { continue };
        let talk = Held { id: id.clone(), since };
        match windows.iter_mut().find(|(p, _)| *p == pid) {
            Some((_, talks)) => talks.push(talk),
            None => windows.push((pid, vec![talk])),
        }
    }
    windows.retain(|(pid, talks)| talks.len() > 1 && !serves_many(*pid));
    windows.into_iter().map(|(_, mut talks)| { talks.sort_by_key(|t| t.since); talks }).collect()
}
#[cfg(not(target_os = "linux"))]
pub(super) fn talks_per_window(_home: &Path, _held: &ThreadIdSet) -> Vec<Vec<Held>> {
    vec![]
}

#[cfg(target_os = "linux")]
pub(crate) fn runs_talk(home: &Path, id: &str, pid: u32) -> bool {
    std::fs::read_to_string("/proc/locks").is_ok_and(|table| lock_owner(&table, home, id).is_some_and(|(owner, _)| owner == pid))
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
