#![cfg(target_os = "linux")]
use super::*;
use crate::nowin::NoWindow;
use std::os::unix::fs::PermissionsExt;
use std::time::Duration;

#[tokio::test]
async fn _7822_對話是背景服務鎖著的_從開著的視窗裡找出那一個() {
    let d = tempfile::tempdir().unwrap();
    let cwd = std::fs::canonicalize(d.path()).unwrap();
    let bin = d.path().join("codex");
    std::fs::write(&bin, "#!/bin/sh\nread x\n").unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    let open = |args: &[&str], dir: &Path| crate::agent_setup::proc::spawn_retrying_busy(|| std::process::Command::new(&bin).no_window().args(args).current_dir(dir).stdin(std::process::Stdio::piped()).spawn()).unwrap();
    let own = "00000000-0000-7000-8000-0000000078aa";
    let id_now = || {
        let hex = format!("{:012x}", now());
        format!("{}-{}-79c1-8635-5be116b6162a", &hex[..8], &hex[8..])
    };
    let unnamed_window = open(&[], &cwd);
    let unnamed = id_now();
    tokio::time::sleep(Duration::from_millis(2_100)).await;
    let mut windows = [open(&[], &cwd), open(&["resume", own], &cwd), open(&[], Path::new("/")), unnamed_window];
    let fresh = id_now();
    let talk = |id: &str, title: &str| json!({ "id": id, "name": title, "cwd": cwd.to_str().unwrap() });
    let cx = codex_fx(d.path(), vec![talk(&fresh, "小新"), talk(own, "小舊")], &[&fresh, own, &unnamed], true, false, &[]);
    let home = d.path().join("codex-home");
    let ticks = crate::heartbeat::start_ticks(&std::fs::read_to_string("/proc/self/stat").unwrap()).unwrap();
    std::fs::create_dir(home.join("app-server-daemon")).unwrap();
    std::fs::write(home.join("app-server-daemon/daemon.pid"), json!({ "pid": std::process::id(), "processIdentity": { "startTicks": ticks } }).to_string()).unwrap();
    let h = codex_eh(&cx, &[]).await;
    let seen = || {
        let mut pids = h.set.window_pids();
        pids.sort_unstable();
        pids.dedup();
        pids
    };
    let before = seen();
    let held: Vec<std::fs::File> = [fresh.as_str(), own, &unnamed].iter().map(|t| std::fs::File::options().write(true).open(home.join("thread-writer-locks").join(format!("{t}.lock"))).unwrap()).inspect(|f| f.try_lock().unwrap()).collect();
    let mut want = vec![windows[0].id(), windows[1].id()];
    want.sort_unstable();
    let until = std::time::Instant::now() + Duration::from_secs(10);
    while seen() != want && std::time::Instant::now() < until {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let got = seen();
    let mut named: Vec<(String, u32)> = h.set.open_windows().into_iter().filter(|w| Path::new(&w.cwd) == cwd).map(|w| (w.name, w.pid)).collect();
    named.sort();
    drop(held);
    for w in &mut windows {
        drop(w.stdin.take());
        w.wait().unwrap();
    }
    assert_eq!(h.set.service_pids(), [std::process::id()]);
    assert_eq!(before, [0u32; 0], "對話不是背景服務鎖著的，就不去對視窗");
    assert_eq!(named, [("小新".to_string(), windows[0].id()), ("小舊".to_string(), windows[1].id())]);
    assert_eq!(got, want, "另一個資料夾的、還沒取名的視窗不算");
}
