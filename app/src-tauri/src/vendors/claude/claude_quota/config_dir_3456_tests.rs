use super::tests::{cred_json, home, idle, lines, login, profile_ok, serve, usage_ok, GUARD, NOW};
use super::*;

#[test]
fn 設了_claude_config_dir_額度讀該資料夾的帳號與憑證() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let h = home("a@x.test", NOW + 86_400_000);
    let cfg = tempfile::tempdir().unwrap();
    login(cfg.path(), "b@x.test");
    std::fs::write(cfg.path().join(".credentials.json"), cred_json(NOW + 86_400_000)).unwrap();
    let f = serve(profile_ok("b@x.test"), usage_ok());
    let (_, log) = lines();
    let mut lp = Loop::default();
    assert!(lp.tick_at(0, h.path(), Some(cfg.path().into()), NOW, &f.net, &idle, &log));
    assert_eq!(state_view(h.path(), Some(cfg.path().into()))["email"], "b@x.test");
    assert_eq!(state_view(h.path(), Some(cfg.path().into()))["status"], "ok");
    assert_eq!(report_windows(h.path(), Some(cfg.path().into()), NOW).keys().collect::<Vec<_>>(), vec!["b@x.test"]);
    assert!(report_windows(h.path(), None, NOW).is_empty(), "沒看設定資料夾時讀的是家目錄的 a，對不上 b 的讀數");
    assert_eq!(report_fail(h.path(), Some(cfg.path().into()), NOW), None);
}
