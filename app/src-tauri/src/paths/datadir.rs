use crate::carry::{carry_dir, choose, copy_synced, Copier, Job, Outcome};
use crate::heartbeat::{self, Heartbeat};
use std::fs;
use std::path::{Path, PathBuf};

pub const OLD_ID: &str = "tw.irori.asn";
pub const NEW_ID: &str = "tw.yooliang.asn";
pub const MARKER: &str = ".migrated-from-tw-irori-asn.json";
pub const LOCAL_SKIP: &[&str] = &["EBWebView"];

pub const FALLBACK_NAME: &str = ".irori-asn";

pub fn migrate_dir(old: &Path, new: &Path, skip: &[&str], busy: &dyn Fn() -> Option<String>, copier: Copier, now_secs: u64) -> Outcome {
    let skip = |rel: &str| skip.iter().any(|s| s.eq_ignore_ascii_case(rel.split('/').next().unwrap_or(rel)));
    carry_dir(&Job { old, new, marker: MARKER, skip: &skip }, busy, copier, now_secs)
}

pub fn other_asn_alive(work_dir: &Path, my_pid: u32, now: u64, stale: u64, alive: impl Fn(u32) -> bool, is_asn: impl Fn(u32) -> Option<bool>) -> Option<Heartbeat> {
    for e in fs::read_dir(heartbeat::self_recv_dir(work_dir)).ok()?.flatten() {
        let p = e.path();
        if p.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        let Some(h) = fs::read_to_string(&p).ok().and_then(|t| serde_json::from_str::<Heartbeat>(&t).ok()) else { continue };
        if h.pid != my_pid && heartbeat::alive_fresh(&h, now, stale, &alive) && is_asn(h.pid) != Some(false) {
            return Some(h);
        }
    }
    None
}

fn log(label: &str, o: &Outcome) {
    match o {
        Outcome::Copied { files, bytes, links } => {
            elog!("[asn] {label}已複製到新識別資料夾（{files} 個檔、{bytes} 位元組）；舊資料夾保留");
            if !links.is_empty() {
                elog!("[asn] links in the old folder are not copied: {}", links.join(", "));
            }
        }
        Outcome::Blocked(w) => elog!("[asn] {label}遷移略過（{w}），這次沿用舊資料夾"),
        Outcome::Failed(w) => elog!("[asn] {label}遷移失敗，這次沿用舊資料夾：{w}"),
        _ => {}
    }
}

pub fn startup(work_dir: &Path, no_migrate: bool) -> PathBuf {
    let home = crate::identity::home_dir();
    let Some(appdata) = std::env::var_os("APPDATA").map(PathBuf::from) else {
        return home.join(FALLBACK_NAME);
    };
    let (old, new) = (appdata.join(OLD_ID), appdata.join(NEW_ID));
    #[cfg(test)]
    crate::test_guard::assert_not_real(&new, "datadir::startup");
    if no_migrate {
        return new;
    }
    let now = heartbeat::now_ms();
    let busy = || {
        other_asn_alive(work_dir, std::process::id(), now, heartbeat::stale_ms(), heartbeat::pid_alive, heartbeat::is_asn_process)
            .map(|h| format!("舊版 ASN（pid {}）還在跑", h.pid))
    };
    let secs = now / 1000;
    let o = migrate_dir(&old, &new, &[], &busy, &copy_synced, secs);
    log("資料夾", &o);
    if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        let lo = migrate_dir(&local.join(OLD_ID), &local.join(NEW_ID), LOCAL_SKIP, &busy, &copy_synced, secs);
        log("本機資料夾", &lo);
    }
    choose(&o, &old, &new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::carry::staging_of;
    use std::cell::Cell;
    use std::io;
    use tempfile::tempdir;

    fn write(root: &Path, rel: &str, body: &str) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, body).unwrap();
    }
    fn not_busy() -> Option<String> {
        None
    }
    fn setup(old: &Path) {
        write(old, "settings.json", "{\"a\":1}");
        write(old, "asn-me.json", "{\"b\":2}");
        write(old, "chats/asn-x.json", "[1,2,3]");
        write(old, "chats/deep/er/y.json", "yy");
    }

    #[test]
    fn 複製後新舊一樣且舊的原封不動() {
        let d = tempdir().unwrap();
        let (old, new) = (d.path().join(OLD_ID), d.path().join(NEW_ID));
        setup(&old);
        let o = migrate_dir(&old, &new, &[], &not_busy, &copy_synced, 1234);
        assert_eq!(o, Outcome::Copied { files: 4, bytes: 7 + 7 + 7 + 2, links: vec![] });
        for (rel, body) in [("settings.json", "{\"a\":1}"), ("asn-me.json", "{\"b\":2}"), ("chats/asn-x.json", "[1,2,3]"), ("chats/deep/er/y.json", "yy")] {
            assert_eq!(fs::read_to_string(new.join(rel)).unwrap(), body, "{rel}");
            assert_eq!(fs::read_to_string(old.join(rel)).unwrap(), body, "舊的 {rel} 不能被動到");
        }
        assert!(new.join(MARKER).is_file());
        assert!(!staging_of(&new).exists());
        assert_eq!(choose(&o, &old, &new), new);
        let m: serde_json::Value = serde_json::from_str(&fs::read_to_string(new.join(MARKER)).unwrap()).unwrap();
        assert_eq!((m["files"].as_u64(), m["at"].as_u64()), (Some(4), Some(1234)));
    }

    #[test]
    fn 新資料夾已存在就完全不碰() {
        let d = tempdir().unwrap();
        let (old, new) = (d.path().join(OLD_ID), d.path().join(NEW_ID));
        setup(&old);
        write(&new, "settings.json", "NEW");
        let o = migrate_dir(&old, &new, &[], &not_busy, &copy_synced, 1);
        assert_eq!(o, Outcome::AlreadyNew);
        assert_eq!(fs::read_to_string(new.join("settings.json")).unwrap(), "NEW", "不覆寫新資料夾");
        assert!(!new.join("asn-me.json").exists() && !new.join(MARKER).exists());
    }

    #[test]
    fn 都不存在是全新安裝且不建任何東西() {
        let d = tempdir().unwrap();
        let (old, new) = (d.path().join(OLD_ID), d.path().join(NEW_ID));
        let o = migrate_dir(&old, &new, &[], &not_busy, &copy_synced, 1);
        assert_eq!(o, Outcome::Fresh);
        assert_eq!(fs::read_dir(d.path()).unwrap().count(), 0);
        assert_eq!(choose(&o, &old, &new), new);
    }

    #[test]
    fn 複製中途失敗不留新資料夾也不留標記而且沿用舊的() {
        let d = tempdir().unwrap();
        let (old, new) = (d.path().join(OLD_ID), d.path().join(NEW_ID));
        setup(&old);
        let n = Cell::new(0);
        let flaky = |a: &Path, b: &Path| {
            n.set(n.get() + 1);
            if n.get() == 3 { Err(io::Error::new(io::ErrorKind::PermissionDenied, "被鎖住")) } else { fs::copy(a, b) }
        };
        let o = migrate_dir(&old, &new, &[], &not_busy, &flaky, 1);
        assert!(matches!(&o, Outcome::Failed(m) if m.contains("被鎖住")), "{o:?}");
        assert!(!new.exists(), "不能留下半套新資料夾");
        assert!(!staging_of(&new).exists(), "暫存要清掉");
        assert_eq!(choose(&o, &old, &new), old);
        assert_eq!(fs::read_to_string(old.join("chats/asn-x.json")).unwrap(), "[1,2,3]");
        let again = migrate_dir(&old, &new, &[], &not_busy, &copy_synced, 2);
        assert!(matches!(again, Outcome::Copied { files: 4, .. }));
    }

    #[test]
    fn 複製出來的檔案被截斷要判失敗() {
        let d = tempdir().unwrap();
        let (old, new) = (d.path().join(OLD_ID), d.path().join(NEW_ID));
        setup(&old);
        let truncating = |_: &Path, b: &Path| fs::write(b, "").map(|_| 0);
        let o = migrate_dir(&old, &new, &[], &not_busy, &truncating, 1);
        assert!(matches!(&o, Outcome::Failed(m) if m.contains("does not match")), "{o:?}");
        assert!(!new.exists() && !staging_of(&new).exists());
    }

    #[test]
    fn 上次留下的暫存資料夾會被清掉重來() {
        let d = tempdir().unwrap();
        let (old, new) = (d.path().join(OLD_ID), d.path().join(NEW_ID));
        setup(&old);
        write(&staging_of(&new), "stale.txt", "上次的殘渣");
        let o = migrate_dir(&old, &new, &[], &not_busy, &copy_synced, 1);
        assert!(matches!(o, Outcome::Copied { files: 4, .. }));
        assert!(!new.join("stale.txt").exists());
    }

    #[test]
    fn 舊版還在跑就不遷移而且沿用舊資料夾() {
        let d = tempdir().unwrap();
        let (old, new) = (d.path().join(OLD_ID), d.path().join(NEW_ID));
        setup(&old);
        let busy = || Some("舊版 ASN（pid 7）還在跑".to_string());
        let o = migrate_dir(&old, &new, &[], &busy, &copy_synced, 1);
        assert!(matches!(&o, Outcome::Blocked(_)));
        assert!(!new.exists() && !staging_of(&new).exists());
        assert_eq!(choose(&o, &old, &new), old);
    }

    #[test]
    fn local只有webview快取就什麼都不建() {
        let d = tempdir().unwrap();
        let (old, new) = (d.path().join(OLD_ID), d.path().join(NEW_ID));
        write(&old, "EBWebView/Default/Local Storage/x", "cache");
        let o = migrate_dir(&old, &new, LOCAL_SKIP, &not_busy, &copy_synced, 1);
        assert_eq!(o, Outcome::NothingToCopy);
        assert!(!new.exists() && !staging_of(&new).exists());
        write(&old, "other/a.txt", "a");
        let o = migrate_dir(&old, &new, LOCAL_SKIP, &not_busy, &copy_synced, 1);
        assert!(matches!(o, Outcome::Copied { files: 1, .. }), "{o:?}");
        assert!(new.join("other/a.txt").is_file() && !new.join("EBWebView").exists());
    }

    #[test]
    fn 暫存資料夾與新資料夾同層() {
        let n = Path::new("X").join("Roaming").join(NEW_ID);
        assert_eq!(staging_of(&n), Path::new("X").join("Roaming").join("tw.yooliang.asn.migrating"));
    }

    fn hb(dir: &Path, name: &str, pid: u32, t: u64) {
        fs::create_dir_all(heartbeat::self_recv_dir(dir)).unwrap();
        fs::write(heartbeat::self_recv_dir(dir).join(format!("{name}.json")), serde_json::to_string(&Heartbeat { pid, name: name.into(), t }).unwrap()).unwrap();
    }

    #[test]
    fn 找別的還活著的asn() {
        let d = tempdir().unwrap();
        hb(d.path(), "A", 100, 1_000_000);
        let alive = |p: u32| p == 100;
        // 新鮮、活著、是 asn → 找到
        assert_eq!(other_asn_alive(d.path(), 1, 1_010_000, 90_000, alive, |_| Some(true)).map(|h| h.pid), Some(100));
        // 查不到執行檔（None）也當作可能是
        assert!(other_asn_alive(d.path(), 1, 1_010_000, 90_000, alive, |_| None).is_some());
        // 自己的心跳不算
        assert!(other_asn_alive(d.path(), 100, 1_010_000, 90_000, alive, |_| Some(true)).is_none());
        // 心跳過期不算
        assert!(other_asn_alive(d.path(), 1, 2_000_000, 90_000, alive, |_| Some(true)).is_none());
        // pid 已死不算
        assert!(other_asn_alive(d.path(), 1, 1_010_000, 90_000, |_| false, |_| Some(true)).is_none());
        // pid 被別的程式重用不算
        assert!(other_asn_alive(d.path(), 1, 1_010_000, 90_000, alive, |_| Some(false)).is_none());
        // 沒有心跳資料夾
        assert!(other_asn_alive(&d.path().join("nope"), 1, 1_010_000, 90_000, alive, |_| Some(true)).is_none());
    }
}
