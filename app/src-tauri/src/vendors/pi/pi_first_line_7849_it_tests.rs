use super::*;
use crate::bridge::launcher::LaunchEnv;
use crate::launch::config::{canonical_launch_cwd, LaunchConfig};
use crate::launch::profiles::{LaunchMode, Profile};

const SID: &str = "22222222-2222-4222-8222-222222222222";

struct FakePi {
    home: std::path::PathBuf,
    allow: std::path::PathBuf,
}

impl LaunchEnv for FakePi {
    fn config(&self, _fresh: bool) -> Result<LaunchConfig, String> {
        let mut profiles = std::collections::HashMap::new();
        profiles.insert("pi".to_string(), Profile { label: "pi（互動視窗）".into(), command: "/fake/pi".into(), args: vec![], engine: "pi".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
        Ok(LaunchConfig { profiles, cwd_allow: vec![canonical_launch_cwd(&self.allow.to_string_lossy()).unwrap()], max_per_hour: 6 })
    }
    fn start(&self, _c: &LaunchConfig, _p: &str, title: &str, _cwd: &str, _a: &[String], _m: Option<&str>) -> Result<u32, String> {
        let (home, title) = (self.home.clone(), title.to_string());
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1500));
            let dir = crate::bridge::engines::pi::windows_dir(&home);
            std::fs::create_dir_all(&dir).unwrap();
            let row = json!({ "v": 1, "engine": "pi", "sessionId": SID, "name": title, "pid": std::process::id(), "cwd": "/x", "state": "idle", "at": crate::heartbeat::now_ms() });
            std::fs::write(dir.join(format!("{SID}.json")), row.to_string()).unwrap();
        });
        Ok(std::process::id())
    }
}

fn wait<T>(secs: u64, mut f: impl FnMut() -> Option<T>) -> Option<T> {
    let t = std::time::Instant::now();
    loop {
        if let Some(v) = f() {
            return Some(v);
        }
        if t.elapsed().as_secs() >= secs {
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

#[test]
fn _7849_從手機開_pi_填第一句話_說已開啟後第一句話進得了_pi_收件匣() {
    let fr = FakeRelay::start();
    let (work, sessions, home, proj) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut c = cfg(work.path(), sessions.path());
    c.home = home.path().to_path_buf();
    c.engines = Some("pi".into());
    c.engine_only = true;
    c.data_dir = None;
    (c.poll_ms, c.roster_ms, c.tick_ms) = (200, 200, 200);
    c.engine_refresh_ms = 60_000;
    let env = Arc::new(FakePi { home: home.path().to_path_buf(), allow: proj.path().to_path_buf() });
    fr.st.lock().unwrap().launches.push(json!({"id": uid(1), "requested_by": "PC1", "profile": "pi", "name": "小派", "cwd": proj.path().display().to_string(), "first_message": "你好，先自我介紹"}));
    let relay = Arc::new(Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let running = crate::rt::block_on(async { super::super::start_with(c, relay, None, Some(env as Arc<dyn LaunchEnv>)) }).map_err(|_| "start").unwrap();
    let opened = wait(20, || fr.st.lock().unwrap().launch_results.iter().find(|x| x["status"] != "spawned").cloned());
    let inbox = crate::bridge::engines::pi::inbox_dir(home.path()).join(SID).join(format!("{}.json", uid(1)));
    let body = wait(10, || std::fs::read_to_string(&inbox).ok()).unwrap_or_default();
    let sent = fr.sent();
    running.stop();
    let opened = opened.expect("20 秒內沒回開窗結果");
    assert_eq!((opened["status"].as_str(), opened["detail"].as_str()), (Some("ok"), Some("小派 已開啟")), "{opened}");
    assert!(body.contains("你好，先自我介紹"), "第一句話沒進 pi 收件匣；手機收到：{sent:?}");
    assert!(!sent.iter().any(|m| m["body"].as_str().unwrap_or("").contains("找不到名叫")), "{sent:?}");
}
