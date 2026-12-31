#[cfg(target_os = "linux")]
use std::path::Path;

#[cfg(any(target_os = "linux", test))]
fn holders_in(locks: &str, files: &[String]) -> Vec<u32> {
    let mut out: Vec<u32> = locks
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split_whitespace().skip(1).filter(|w| *w != "->").collect();
            let (kind, how, pid, file) = (f.first()?, f.get(2)?, f.get(3)?.parse::<u32>().ok()?, f.get(4)?);
            (*kind == "FLOCK" && *how == "WRITE" && pid != 0 && files.iter().any(|x| x == file)).then_some(pid)
        })
        .collect();
    out.sort_unstable();
    out.dedup();
    out
}

#[cfg(target_os = "linux")]
fn shown_in_locks(m: &std::fs::Metadata) -> String {
    use std::os::linux::fs::MetadataExt;
    let dev = m.st_dev();
    let (major, minor) = (((dev >> 8) & 0xfff) | ((dev >> 32) & !0xfff), (dev & 0xff) | ((dev >> 12) & !0xff));
    format!("{major:02x}:{minor:02x}:{}", m.st_ino())
}

#[cfg(target_os = "linux")]
fn lock_file(home: &Path, thread: &str) -> Option<std::fs::Metadata> {
    std::fs::metadata(home.join("thread-writer-locks").join(format!("{thread}.lock"))).ok()
}

#[cfg(target_os = "linux")]
pub(crate) fn holder_since(locks: &str, home: &Path, thread: &str) -> Option<(u32, u64)> {
    let m = lock_file(home, thread)?;
    let pid = *holders_in(locks, &[shown_in_locks(&m)]).first()?;
    let since = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
    Some((pid, since))
}

#[cfg(target_os = "linux")]
pub fn holders(home: &Path, threads: &[String]) -> Vec<u32> {
    let files: Vec<String> = threads.iter().filter_map(|t| lock_file(home, t)).map(|m| shown_in_locks(&m)).collect();
    if files.is_empty() {
        return vec![];
    }
    std::fs::read_to_string("/proc/locks").map(|l| holders_in(&l, &files)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOCKS: &str = "1: POSIX  ADVISORY  READ 28416 fe:00:2244665 128 128\n4: FLOCK  ADVISORY  WRITE 28416 fe:00:2244800 0 EOF\n5: FLOCK  ADVISORY  WRITE 9354 fe:00:77 0 EOF\n5: -> FLOCK  ADVISORY  WRITE 31 fe:00:77 0 EOF\n6: FLOCK  ADVISORY  WRITE 0 fe:00:2244800 0 EOF\n7: FLOCK  ADVISORY  WRITE 40 fd:00:2244800 0 EOF\n";

    #[test]
    fn _7822_只認鎖著這段對話的程序_別的檔_別顆磁碟_看不到編號的都不算() {
        let of = |f: &str| holders_in(LOCKS, &[f.to_string()]);
        assert_eq!(of("fe:00:2244800"), [28416]);
        assert_eq!(of("fe:00:2244665"), [0u32; 0], "資料庫的鎖不是對話的鎖");
        assert_eq!(of("fe:00:1"), [0u32; 0]);
        assert_eq!(holders_in("", &["fe:00:1".to_string()]), [0u32; 0]);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn _7822_真的鎖住一個檔_查得到是自己_放開就查不到() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir(d.path().join("thread-writer-locks")).unwrap();
        let f = std::fs::File::create(d.path().join("thread-writer-locks").join("t1.lock")).unwrap();
        let ask = || holders(d.path(), &["t1".to_string(), "沒有這個檔".to_string()]);
        assert_eq!(ask(), [0u32; 0], "還沒鎖");
        f.try_lock_shared().unwrap();
        assert_eq!(ask(), [0u32; 0], "只是在查的共用鎖，不是開著這段對話的程式");
        f.unlock().unwrap();
        f.try_lock().unwrap();
        assert_eq!(ask(), [std::process::id()]);
        drop(f);
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !ask().is_empty() && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(ask(), [0u32; 0], "放開了");
    }
}
