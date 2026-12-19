use super::tests::{cred_json, home, idle, lines, login, profile_ok, serve, usage_ok, GUARD, NOW};
use super::*;
use crate::claude_accounts::Sub;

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

fn http_reply(status: &str, body: Value) -> String {
    let body = body.to_string();
    format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
}

#[test]
fn 家目錄憑證過期_設定資料夾憑證有效_訂閱也認設定資料夾帳號() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let h = home("a@x.test", NOW - 1);
    let cfg = tempfile::tempdir().unwrap();
    login(cfg.path(), "b@x.test");
    std::fs::write(cfg.path().join(".credentials.json"), cred_json(NOW + 86_400_000)).unwrap();
    let profile = http_reply("200 OK", json!({ "account": { "uuid": "u-1", "email": "b@x.test" }, "organization": { "organization_type": "claude_free", "subscription_status": "canceled" } }));
    let f = serve(profile, usage_ok());
    let (_, log) = lines();
    let mut lp = Loop::default();
    assert!(lp.tick_at(0, h.path(), Some(cfg.path().into()), NOW, &f.net, &idle, &log));
    assert_eq!(state_view(h.path(), Some(cfg.path().into()))["email"], "b@x.test");
    assert_eq!(state_view(h.path(), Some(cfg.path().into()))["status"], "ok", "家目錄憑證已過期，讀到 ok 表示用的是設定資料夾那份");
    assert_eq!(claude_subscription(h.path(), Some(cfg.path().into())), (Sub::Lapsed, Some("claude_free".into()), Some("canceled".into())));
    assert_eq!(claude_subscription(h.path(), None), (Sub::Unknown, None, None), "不看設定資料夾時是家目錄的 a，不拿 b 的訂閱狀態");
    assert_eq!(report_fail(h.path(), Some(cfg.path().into()), NOW), None);
}

#[test]
fn 回報讀不到原因_認設定資料夾帳號_不認家目錄帳號() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let h = home("a@x.test", NOW + 86_400_000);
    let cfg = tempfile::tempdir().unwrap();
    login(cfg.path(), "b@x.test");
    std::fs::write(cfg.path().join(".credentials.json"), cred_json(NOW + 86_400_000)).unwrap();
    let f = serve(http_reply("500 Internal Server Error", json!({})), usage_ok());
    let (_, log) = lines();
    let mut lp = Loop::default();
    assert!(lp.tick_at(0, h.path(), Some(cfg.path().into()), NOW, &f.net, &idle, &log));
    assert_eq!(report_fail(h.path(), Some(cfg.path().into()), NOW).map(|r| r.email), Some("b@x.test".to_string()));
    assert_eq!(report_fail(h.path(), None, NOW), None, "家目錄是 a，b 的失敗原因不能掛到 a 身上");
}

struct CfgNet;
impl Net for CfgNet {
    fn profile(&self, _: &[u8]) -> Result<Value, HttpFail> {
        Ok(json!({ "account": { "uuid": "u-1", "email": "b@x.test" }, "organization": { "uuid": "o" } }))
    }
    fn usage(&self, _: &[u8]) -> Result<Value, HttpFail> {
        Ok(json!({ "five_hour": { "utilization": 38.0, "resets_at": "2099-01-01T00:00:00Z" }, "seven_day": { "utilization": 20, "resets_at": "2099-01-02T00:00:00Z" } }))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn 正式迴圈帶設定資料夾跑一輪_讀設定資料夾帳號() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let h = home("a@x.test", 1);
    let cfg = tempfile::tempdir().unwrap();
    login(cfg.path(), "b@x.test");
    std::fs::write(cfg.path().join(".credentials.json"), cred_json(4_000_000_000_000)).unwrap();
    let t = super::stall::Timing { tick_limit: std::time::Duration::from_secs(5), pause: std::time::Duration::from_millis(1), watch_after: std::time::Duration::from_secs(3600), watch_poll: std::time::Duration::from_secs(3600), note_every: std::time::Duration::from_secs(3600) };
    let make: std::sync::Arc<dyn Fn() -> Box<dyn Net + Send> + Send + Sync> = std::sync::Arc::new(|| Box::new(CfgNet) as Box<dyn Net + Send>);
    let log = std::sync::Arc::new(|_: String| {});
    super::stall::run_rounds(h.path().to_path_buf(), Some(cfg.path().into()), log, t, make, idle, || 0, Some(1)).await;
    assert_eq!(state_view(h.path(), Some(cfg.path().into()))["email"], "b@x.test", "迴圈沒把設定資料夾傳下去就會讀家目錄的 a");
    assert_eq!(state_view(h.path(), Some(cfg.path().into()))["status"], "ok");
}

#[test]
fn 登入過期記號_看設定資料夾憑證檔_家目錄沒變不算() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let h = home("a@x.test", NOW + 86_400_000);
    let cfg = tempfile::tempdir().unwrap();
    login(cfg.path(), "b@x.test");
    std::fs::write(cfg.path().join(".credentials.json"), cred_json(NOW - 1)).unwrap();
    let f = serve(profile_ok("b@x.test"), usage_ok());
    let (_, log) = lines();
    let mut lp = Loop::default();
    assert!(lp.tick_at(0, h.path(), Some(cfg.path().into()), NOW, &f.net, &idle, &log));
    assert_eq!(state_view(h.path(), Some(cfg.path().into()))["status"], "login_expired");
    assert!(!lp.tick_at(0, h.path(), Some(cfg.path().into()), NOW + 3_600_000, &f.net, &idle, &log), "設定資料夾憑證檔沒變，不重打");
    std::fs::remove_file(cfg.path().join(".credentials.json")).unwrap();
    assert!(lp.tick_at(0, h.path(), Some(cfg.path().into()), NOW + 3_600_001, &f.net, &idle, &log), "設定資料夾憑證檔變了就要再查，記號若看家目錄會一直擋著");
}

#[test]
fn 設定資料夾沒登入後登入_下一輪立刻查_不等排程() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let h = home("a@x.test", NOW + 86_400_000);
    std::fs::write(h.path().join(".claude.json"), "{}").unwrap();
    let cfg = tempfile::tempdir().unwrap();
    std::fs::write(cfg.path().join(".claude.json"), "{}").unwrap();
    std::fs::write(cfg.path().join(".credentials.json"), cred_json(NOW + 86_400_000)).unwrap();
    let f = serve(profile_ok("b@x.test"), usage_ok());
    let (_, log) = lines();
    let mut lp = Loop::default();
    assert!(lp.tick_at(0, h.path(), Some(cfg.path().into()), NOW, &f.net, &idle, &log));
    assert_eq!(state_view(h.path(), Some(cfg.path().into()))["status"], "none");
    login(cfg.path(), "b@x.test");
    assert!(lp.tick_at(0, h.path(), Some(cfg.path().into()), NOW + 60_000, &f.net, &idle, &log), "設定資料夾登入了就立刻查，重置若看家目錄（仍沒登入）會等滿排程");
    assert_eq!(state_view(h.path(), Some(cfg.path().into()))["email"], "b@x.test");
    assert_eq!(state_view(h.path(), Some(cfg.path().into()))["status"], "ok");
}

#[test]
fn shape_除錯指令_設了設定資料夾_讀那邊的憑證_不讀家目錄() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let h = home("a@x.test", NOW - 1);
    let cfg = tempfile::tempdir().unwrap();
    login(cfg.path(), "b@x.test");
    std::fs::write(cfg.path().join(".credentials.json"), cred_json(NOW + 86_400_000)).unwrap();
    let f = serve(profile_ok("b@x.test"), usage_ok());
    let usage = shape_report(h.path(), Some(cfg.path().into()), NOW, &f.net);
    assert!(usage.contains("five_hour") && !usage.contains("過期"), "家目錄憑證已過期，查得到表示用的是設定資料夾那份：{usage}");
    let f = serve(profile_ok("b@x.test"), usage_ok());
    let profile = profile_shape_report(h.path(), Some(cfg.path().into()), NOW, &f.net);
    assert!(profile.contains("organization") && !profile.contains("過期"), "{profile}");
    assert!(shape_report(h.path(), None, NOW, &f.net).contains("過期"), "沒設設定資料夾時照舊讀家目錄");
}

#[test]
fn shape_除錯指令_設定資料夾沒有登入檔_退回家目錄() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let h = home("a@x.test", NOW + 86_400_000);
    let cfg = tempfile::tempdir().unwrap();
    std::fs::write(cfg.path().join(".credentials.json"), cred_json(NOW - 1)).unwrap();
    let f = serve(profile_ok("a@x.test"), usage_ok());
    let usage = shape_report(h.path(), Some(cfg.path().into()), NOW, &f.net);
    assert!(usage.contains("five_hour") && !usage.contains("過期"), "設定資料夾沒有 .claude.json 就跟帳號回報一樣看家目錄：{usage}");
}

#[test]
fn shape_除錯指令_命令列把設定資料夾傳下去() {
    let cmd = include_str!("../../../cli/claude_usage_cmd.rs");
    assert!(cmd.contains("let cfg_env = crate::claude_dirs::env_value();"), "設定資料夾要從唯一出口取");
    assert!(cmd.contains("shape_report(&home, cfg_env, now, &net)"));
    assert!(cmd.contains("profile_shape_report(&home, cfg_env, now, &net)"));
}
