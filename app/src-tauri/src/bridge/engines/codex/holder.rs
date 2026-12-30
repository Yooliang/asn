use std::path::Path;

fn lock_owner(table: &str, home: &Path, id: &str) -> Option<u32> {
    use std::os::linux::fs::MetadataExt;
    let meta = std::fs::metadata(home.join("thread-writer-locks").join(format!("{id}.lock"))).ok()?;
    let end = format!(":{}", meta.st_ino());
    let row = table.lines().find(|l| l.split_whitespace().nth(5).is_some_and(|at| at.ends_with(&end)))?;
    row.split_whitespace().nth(4)?.parse().ok()
}

fn serves_many(pid: u32) -> bool {
    std::fs::read(format!("/proc/{pid}/cmdline")).map_or(true, |c| c.split(|b| *b == 0).any(|a| a == b"app-server"))
}

pub(crate) fn window_holding(home: &Path, id: &str) -> Option<u32> {
    let table = std::fs::read_to_string("/proc/locks").ok()?;
    lock_owner(&table, home, id).filter(|pid| !serves_many(*pid))
}
