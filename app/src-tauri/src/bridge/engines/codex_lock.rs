#[cfg(target_os = "linux")]
use std::path::Path;

#[cfg(target_os = "linux")]
const WHOLE: usize = 64 * 1024;
#[cfg(target_os = "linux")]
const LOOKS: usize = 8;

#[cfg(any(target_os = "linux", test))]
fn held_in(locks: &str) -> impl Iterator<Item = (u32, &str)> {
    locks.lines().filter_map(|l| {
        let f: Vec<&str> = l.split_whitespace().skip(1).filter(|w| *w != "->").collect();
        let (kind, how, pid, file) = (f.first()?, f.get(2)?, f.get(3)?.parse::<u32>().ok()?, f.get(4)?);
        (*kind == "FLOCK" && *how == "WRITE" && pid != 0).then_some((pid, *file))
    })
}

#[cfg(any(target_os = "linux", test))]
fn holders_in(locks: &str, files: &[String]) -> Vec<u32> {
    let mut out: Vec<u32> = held_in(locks).filter(|(_, file)| files.iter().any(|x| x == file)).map(|(pid, _)| pid).collect();
    out.sort_unstable();
    out.dedup();
    out
}

#[cfg(target_os = "linux")]
fn lock_table(files: &[String]) -> std::io::Result<String> {
    use std::io::Read;
    let mut all = String::new();
    for _ in 0..LOOKS {
        let mut file = std::fs::File::open("/proc/locks")?;
        let mut piece = vec![0; WHOLE];
        let mut pieces = 0;
        loop {
            match file.read(&mut piece)? {
                0 => break,
                n => all += &String::from_utf8_lossy(&piece[..n]),
            }
            pieces += 1;
        }
        let shown: std::collections::HashSet<&str> = held_in(&all).map(|(_, file)| file).collect();
        if pieces <= 1 || files.iter().all(|f| shown.contains(f.as_str())) {
            break;
        }
    }
    Ok(all)
}

#[cfg(target_os = "linux")]
fn shown_in_locks(m: &std::fs::Metadata) -> String {
    use std::os::linux::fs::MetadataExt;
    let dev = m.st_dev();
    let (major, minor) = (((dev >> 8) & 0xfff) | ((dev >> 32) & !0xfff), (dev & 0xff) | ((dev >> 12) & !0xff));
    format!("{major:02x}:{minor:02x}:{}", m.st_ino())
}

#[cfg(target_os = "linux")]
pub(crate) fn lock_table_for<'a>(home: &Path, threads: impl IntoIterator<Item = &'a str>) -> std::io::Result<String> {
    let files: Vec<String> = threads.into_iter().filter_map(|t| lock_file(home, t)).map(|m| shown_in_locks(&m)).collect();
    lock_table(&files)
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
    lock_table(&files).map(|l| holders_in(&l, &files)).unwrap_or_default()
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
    #[cfg(target_os = "linux")]
    #[test]
    fn _9478_別的程式一直在上鎖放鎖_開著的對話也不會漏看() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir(d.path().join("thread-writer-locks")).unwrap();
        let held = std::fs::File::create(d.path().join("thread-writer-locks").join("t1.lock")).unwrap();
        held.try_lock().unwrap();
        let stop = AtomicBool::new(false);
        let missed = std::thread::scope(|s| {
            for n in 0..3 {
                let (stop, dir) = (&stop, d.path());
                s.spawn(move || {
                    while !stop.load(Ordering::Relaxed) {
                        let others: Vec<std::fs::File> = (0..6).map(|i| std::fs::File::create(dir.join(format!("other-{n}-{i}"))).unwrap()).collect();
                        others.iter().for_each(|f| f.lock().unwrap());
                    }
                });
            }
            let few = (0..1_500).filter(|_| holders(d.path(), &["t1".to_string()]) != [std::process::id()]).count();
            let many: Vec<String> = (0..160).map(|i| format!("m{i}")).collect();
            let crowd: Vec<std::fs::File> = many.iter().map(|t| std::fs::File::create(d.path().join("thread-writer-locks").join(format!("{t}.lock"))).unwrap()).collect();
            crowd.iter().for_each(|f| f.lock().unwrap());
            let marks: Vec<String> = many.iter().map(|t| format!("{} ", shown_in_locks(&lock_file(d.path(), t).unwrap()))).collect();
            let seen = |table: &str| marks.iter().all(|m| table.contains(m));
            let missed = (few, (0..150).filter(|_| !seen(&lock_table_for(d.path(), many.iter().map(String::as_str)).unwrap())).count());
            stop.store(true, Ordering::Relaxed);
            missed
        });
        assert_eq!(missed, (0, 0), "清單短的時候、長到一次讀不完的時候");
    }
}
