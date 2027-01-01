#[cfg(any(target_os = "linux", test))]
use std::collections::{HashMap, HashSet};
#[cfg(target_os = "linux")]
use std::path::Path;

#[cfg(target_os = "linux")]
const PIECE: usize = 64 * 1024;
#[cfg(target_os = "linux")]
const SURELY_WHOLE: usize = 2 * 1024;
#[cfg(target_os = "linux")]
const LOOKS: usize = 12;

#[cfg(any(target_os = "linux", test))]
fn held_in(locks: &str) -> impl Iterator<Item = (u32, &str)> {
    locks.lines().filter_map(|l| {
        let f: Vec<&str> = l.split_whitespace().skip(1).filter(|w| *w != "->").collect();
        let (kind, how, pid, file) = (f.first()?, f.get(2)?, f.get(3)?.parse::<u32>().ok()?, f.get(4)?);
        (*kind == "FLOCK" && *how == "WRITE" && pid != 0).then_some((pid, *file))
    })
}

#[cfg(any(target_os = "linux", test))]
#[derive(Clone, PartialEq, Eq, Hash)]
struct LockedFile(String);

#[cfg(any(target_os = "linux", test))]
#[derive(Default)]
pub(crate) struct Owners(HashMap<LockedFile, Vec<u32>>);

#[cfg(any(target_os = "linux", test))]
fn owners_in(locks: &str, files: &HashSet<LockedFile>) -> Owners {
    let mut out = Owners::default();
    for (pid, file) in held_in(locks).map(|(pid, file)| (pid, LockedFile(file.to_string()))).filter(|(_, file)| files.contains(file)) {
        out.0.entry(file).or_default().push(pid);
    }
    out.0.values_mut().for_each(|pids| pids.sort_unstable());
    out
}

#[cfg(target_os = "linux")]
fn whole_list(text: &str, pieces: usize) -> bool {
    pieces <= 1 && text.len() < SURELY_WHOLE
}

#[cfg(target_os = "linux")]
fn owners(files: &HashSet<LockedFile>) -> std::io::Result<Owners> {
    use std::io::Read;
    let mut found = Owners::default();
    for _ in 0..LOOKS {
        let mut file = std::fs::File::open("/proc/locks")?;
        let (mut piece, mut text, mut pieces) = (vec![0; PIECE], String::new(), 0);
        loop {
            match file.read(&mut piece)? {
                0 => break,
                n => text += &String::from_utf8_lossy(&piece[..n]),
            }
            pieces += 1;
        }
        let now = owners_in(&text, files);
        if whole_list(&text, pieces) {
            return Ok(now);
        }
        found.0.extend(now.0);
        if files.iter().all(|f| found.0.contains_key(f)) {
            break;
        }
    }
    Ok(found)
}

#[cfg(target_os = "linux")]
fn shown_in_locks(m: &std::fs::Metadata) -> LockedFile {
    use std::os::linux::fs::MetadataExt;
    let dev = m.st_dev();
    let (major, minor) = (((dev >> 8) & 0xfff) | ((dev >> 32) & !0xfff), (dev & 0xff) | ((dev >> 12) & !0xff));
    LockedFile(format!("{major:02x}:{minor:02x}:{}", m.st_ino()))
}

#[cfg(target_os = "linux")]
pub(crate) fn owners_of<'a>(home: &Path, threads: impl IntoIterator<Item = &'a str>) -> std::io::Result<Owners> {
    let files: HashSet<LockedFile> = threads.into_iter().filter_map(|t| lock_file(home, t)).map(|m| shown_in_locks(&m)).collect();
    owners(&files)
}

#[cfg(target_os = "linux")]
fn lock_file(home: &Path, thread: &str) -> Option<std::fs::Metadata> {
    std::fs::metadata(home.join("thread-writer-locks").join(format!("{thread}.lock"))).ok()
}

#[cfg(target_os = "linux")]
pub(crate) fn holder_since(owners: &Owners, home: &Path, thread: &str) -> Option<(u32, u64)> {
    let m = lock_file(home, thread)?;
    let pid = *owners.0.get(&shown_in_locks(&m))?.first()?;
    let since = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
    Some((pid, since))
}

#[cfg(target_os = "linux")]
pub fn holders(home: &Path, threads: &[String]) -> Vec<u32> {
    let files: HashSet<LockedFile> = threads.iter().filter_map(|t| lock_file(home, t)).map(|m| shown_in_locks(&m)).collect();
    if files.is_empty() {
        return vec![];
    }
    let mut out: Vec<u32> = owners(&files).unwrap_or_default().0.into_values().flatten().collect();
    out.sort_unstable();
    out.dedup();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOCKS: &str = "1: POSIX  ADVISORY  READ 28416 fe:00:2244665 128 128\n4: FLOCK  ADVISORY  WRITE 28416 fe:00:2244800 0 EOF\n5: FLOCK  ADVISORY  WRITE 9354 fe:00:77 0 EOF\n5: -> FLOCK  ADVISORY  WRITE 31 fe:00:77 0 EOF\n6: FLOCK  ADVISORY  WRITE 0 fe:00:2244800 0 EOF\n7: FLOCK  ADVISORY  WRITE 40 fd:00:2244800 0 EOF\n";

    #[test]
    fn _7822_只認鎖著這段對話的程序_別的檔_別顆磁碟_看不到編號的都不算() {
        let of = |f: &str| owners_in(LOCKS, &[LockedFile(f.to_string())].into()).0.into_values().flatten().collect::<Vec<_>>();
        assert_eq!(of("fe:00:2244800"), [28416]);
        assert_eq!(of("fe:00:2244665"), [0u32; 0], "資料庫的鎖不是對話的鎖");
        assert_eq!(of("fe:00:1"), [0u32; 0]);
        assert!(owners_in("", &[LockedFile("fe:00:1".to_string())].into()).0.is_empty());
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
    fn _9478_一次讀到剛好一頁的_可能後面還有_不能當成讀完了() {
        assert!(whole_list("", 0) && whole_list("1: FLOCK  ADVISORY  WRITE 1 fe:00:1 0 EOF\n", 1));
        assert!(!whole_list(&"x".repeat(4_064), 1) && !whole_list("短", 2));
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
            let ask = |times: usize, names: &[String]| (0..times).filter(|_| names.iter().any(|t| holder_since(&owners_of(d.path(), names.iter().map(String::as_str)).unwrap(), d.path(), t).is_none())).count();
            let folder = d.path().join("thread-writer-locks");
            let (mut crowd, mut names, mut missed) = (Vec::new(), vec!["t1".to_string()], Vec::new());
            missed.push(ask(600, &names));
            while names.len() < 160 {
                names.push(format!("m{}", names.len()));
                let more = std::fs::File::create(folder.join(format!("{}.lock", names[names.len() - 1]))).unwrap();
                more.lock().unwrap();
                crowd.push(more);
            }
            missed.push(ask(12, &names));
            drop(crowd);
            stop.store(true, Ordering::Relaxed);
            missed
        });
        assert_eq!(missed, [0, 0], "清單短的時候、長到要分幾次讀的時候");
    }
}
