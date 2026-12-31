use std::path::Path;

#[cfg(target_os = "linux")]
fn lock_owner(table: &str, home: &Path, id: &str) -> Option<u32> {
    use std::os::linux::fs::MetadataExt;
    let meta = std::fs::metadata(home.join("thread-writer-locks").join(format!("{id}.lock"))).ok()?;
    let end = format!(":{}", meta.st_ino());
    let row = table.lines().find(|l| l.split_whitespace().nth(5).is_some_and(|at| at.ends_with(&end)))?;
    row.split_whitespace().nth(4)?.parse().ok()
}

#[cfg(target_os = "linux")]
fn serves_many(pid: u32) -> bool {
    std::fs::read(format!("/proc/{pid}/cmdline")).map_or(true, |c| c.split(|b| *b == 0).any(|a| a == b"app-server"))
}

#[cfg(target_os = "linux")]
pub(crate) fn window_holding(home: &Path, id: &str) -> Option<u32> {
    let table = std::fs::read_to_string("/proc/locks").ok()?;
    lock_owner(&table, home, id).filter(|pid| !serves_many(*pid))
}

#[cfg(target_os = "linux")]
pub(crate) fn runs_talk(home: &Path, id: &str, pid: u32) -> bool {
    std::fs::read_to_string("/proc/locks").is_ok_and(|table| lock_owner(&table, home, id) == Some(pid))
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
