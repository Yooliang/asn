use super::*;

#[cfg(target_os = "linux")]
#[tokio::test]
async fn _7822_夥伴的視窗查得到程序_沒列進名單的對話不算() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[]);
    let dir = d.path().join("codex-home").join("thread-writer-locks");
    let hold = |f: &str| {
        let f = std::fs::File::options().write(true).create(true).truncate(false).open(dir.join(format!("{f}.lock"))).unwrap();
        f.try_lock().unwrap();
        f
    };
    let h = codex_eh(&cx, &[]).await;
    assert!(h.set.window_pids().is_empty(), "沒有程序鎖著");
    let other = hold("00000000-0000-4000-8000-00000000ffff");
    assert!(h.set.window_pids().is_empty(), "不在名單上的對話");
    let own = hold(CA);
    assert_eq!(h.set.window_pids(), [std::process::id()]);
    let found = h.set.open_windows();
    assert_eq!((found[0].name.as_str(), found[0].session_id.as_str()), ("視窗甲", CA));
    drop((other, own));
}

#[test]
fn _7822_名單掃程序時_排除夥伴自己的視窗_背景服務另外拿掉() {
    let src = include_str!("../../core/roster_upload.rs").replace("\r\n", "\n");
    let scan = src.split("super::procscan::registered_pids(&self.roster)").nth(1).unwrap();
    assert!(scan.contains("[registered, engines.as_ref().map(|e| e.window_pids()).unwrap_or_default()].concat()") && scan.contains("engines.map(|e| e.service_pids())"));
}

#[test]
fn _7822_背景服務不列_開它的那個視窗不是夥伴就照舊列() {
    use crate::bridge::procscan::{scan_roster, ProcInfo};
    let codex = |pid: u32, ppid: u32| ProcInfo { pid, ppid, exe: "codex".into(), cmdline: vec![], start_secs: None, light: true };
    let (window, service, updater) = (codex(10, 1), codex(11, 10), codex(12, 10));
    let pids = |table: &[ProcInfo], windows: &[u32]| scan_roster(table, 1_000, windows, &[11, 12]).iter().map(|p| p.pid).collect::<Vec<_>>();
    let open = [window, service, updater];
    assert_eq!(pids(&open, &[]), [10], "還沒取名的視窗");
    assert_eq!(pids(&open, &[10]), [0u32; 0], "夥伴的視窗");
    assert_eq!(pids(&[codex(11, 1), codex(12, 1), codex(20, 1)], &[]), [20], "開它的視窗關了，背景服務還在");
}
