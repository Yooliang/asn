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
    drop((other, own));
}

#[test]
fn _7822_名單掃程序時_排除夥伴自己的視窗() {
    let src = include_str!("../../core/roster_upload.rs").replace("\r\n", "\n");
    let skip = src.lines().find(|l| l.contains("let registered = ")).unwrap();
    assert!(skip.contains("registered_pids(&self.roster)") && skip.contains("e.window_pids()"));
}
