use super::*;
use crate::env_table::EnvVars;
use std::time::{Duration, Instant};

#[cfg(target_os = "linux")]
#[test]
#[ignore]
fn 真機_終端服務被殺_監看判出事故並走接回_紀錄寫進注入的函式() {
    use crate::bridge::core::BridgeLog;
    let dir = wezterm::locate(&wezterm::RealFs).expect("請設定 ASN_WEZTERM_DIR");
    let tmp = tempfile::Builder::new().prefix("l").tempdir_in("/tmp").unwrap();
    let t = tmp.path();
    let bin = t.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let fake = bin.join("claude");
    std::fs::write(&fake, "#!/bin/sh\nexec sleep 4711\n").unwrap();
    std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let mut s = TermService::fixed(dir, t.join("wezterm-term.lua"), t.join("wezterm-terms.json"), t.to_path_buf(), wezterm::RealRunner, wezterm::RealFs);
    s.set_hold_config(true);
    s.set_use_mux(true);
    s.set_mux_base(t.join("local"));
    s.ensure_config().expect("隔離設定");
    let env: EnvVars = crate::launch::win_term::term_env(crate::launch::config::child_env(), &[]);
    let spec = crate::launch::win_term::spec_for("測試乙", &fake.to_string_lossy(), &[], false, env);
    let (_, mux_pid) = s.start_window(t, &spec).unwrap_or_else(|e| panic!("開夥伴失敗：{e:?}"));
    s.test_tag_rows();
    elog!("RESULT 起的終端服務程序編號 {mux_pid}");
    let terms = std::sync::Arc::new(s);
    let work = t.join("work");
    std::fs::create_dir_all(&work).unwrap();
    let log = std::sync::Arc::new(BridgeLog::new(Some(work.join("bridge.log"))));
    let sink_log = log.clone();
    crate::launch::mux_watch::start(terms.clone(), &work, &work, std::sync::Arc::new(move |l| sink_log.line(l)));
    std::thread::sleep(Duration::from_secs(5));
    let before = std::fs::read_to_string(work.join("bridge.log")).unwrap_or_default();
    elog!("RESULT 殺之前 bridge.log：{before}");
    let killed = Instant::now();
    assert_eq!(unsafe { libc::kill(mux_pid as libc::pid_t, libc::SIGKILL) }, 0);
    let mut text = String::new();
    while killed.elapsed() < Duration::from_secs(150) {
        text = std::fs::read_to_string(work.join("bridge.log")).unwrap_or_default();
        if text.contains("mux-resume") {
            break;
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    elog!("RESULT 殺掉到接回紀錄 {:?}；bridge.log：\n{text}", killed.elapsed());
    elog!("RESULT 通知檔：{:?}", crate::launch::mux_watch::read_notice(&work));
    assert!(text.contains("終端服務中斷：1 位夥伴（測試乙）"), "{text}");
    assert!(text.contains("mux-resume"), "{text}");
}
