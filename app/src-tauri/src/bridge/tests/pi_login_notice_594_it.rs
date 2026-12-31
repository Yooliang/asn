use super::*;
use crate::bridge::engines::{self, EngineCtx, EngineEvent, EngineSet, PidBook};
use crate::bridge::login_alert::LOGIN_GAP_MS;

struct Pi {
    fr: FakeRelay,
    core: Core,
    set: Arc<EngineSet>,
    home: tempfile::TempDir,
    _dirs: (tempfile::TempDir, tempfile::TempDir),
}

impl Pi {
    fn start() -> Pi {
        let fr = FakeRelay::start();
        let (work, home, sessions) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel::<EngineEvent>();
        let ctx = EngineCtx {
            log: Arc::new(|_| {}),
            work_dir: work.path().to_path_buf(),
            home: home.path().to_path_buf(),
            agents_file: work.path().join("agents.json"),
            env: Arc::new(vec![]),
            events: tx,
            notify: Arc::new(|_| {}),
            pids: PidBook::new(work.path()),
            data_dir: None,
            handoff_dir: None,
        };
        let set = engines::build(&ctx, Some("pi")).unwrap();
        let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), crate::heartbeat::now_ms());
        core.set_engines(set.clone());
        std::fs::create_dir_all(crate::bridge::engines::pi::windows_dir(home.path())).unwrap();
        Pi { fr, core, set, home, _dirs: (work, sessions) }
    }

    async fn window(&mut self, label: &str, state: &str, error: &str, provider: &str) {
        self.window_ran(label, state, error, provider, provider).await;
    }

    async fn window_ran(&mut self, label: &str, state: &str, error: &str, provider: &str, ran: &str) {
        let now = crate::heartbeat::now_ms();
        let sid = format!("019aaaaa-{}", if label == "小派" { "bbbb" } else { "cccc" });
        let row = json!({ "v": 1, "engine": "pi", "ext": 3, "sessionId": sid, "name": label, "pid": std::process::id(), "cwd": "/g", "state": state, "error": error, "errorProvider": ran, "provider": provider, "model": "m-1", "at": now });
        std::fs::write(crate::bridge::engines::pi::windows_dir(self.home.path()).join(format!("{sid}.json")), row.to_string()).unwrap();
        self.set.refresh_all().await;
        self.core.refresh_roster(now).await;
    }

    async fn gone(&mut self) {
        std::fs::remove_file(crate::bridge::engines::pi::windows_dir(self.home.path()).join("019aaaaa-bbbb.json")).unwrap();
        self.set.refresh_all().await;
        self.core.refresh_roster(crate::heartbeat::now_ms()).await;
    }

    async fn told(&mut self, at: u64) -> usize {
        self.core.login_notice_tick(at).await;
        self.fr.wait_notices().len()
    }
}

const EXPIRED: &str = "OAuth refresh failed for anthropic: Anthropic token refresh request failed. url=https://platform.claude.com/v1/oauth/token; details=Error: HTTP request failed. status=400; url=https://platform.claude.com/v1/oa";
const CUT_OFF: &str = "OAuth refresh failed for anthropic: Anthropic token refresh request failed. url=https://platform.claude.com/v1/oauth/token; details=TypeError: fetch failed; cause=Error: connect ECONNREFUSED 127.0.0.1:9";
const BAD_GOOGLE_KEY: &str = r#"{"error":{"message":"{\n  \"error\": {\n    \"code\": 400,\n    \"message\": \"API key not valid. Please pass a valid API key.\""#;

#[tokio::test]
async fn _594_pi_夥伴登入失效_通知本人是哪一家_同一次只說一次() {
    let t = crate::heartbeat::now_ms();
    let mut h = Pi::start();
    h.window("小派", "idle", "", "anthropic").await;
    assert_eq!(h.told(t).await, 0);
    h.window("小派", "idle", EXPIRED, "anthropic").await;
    assert_eq!(h.told(t).await, 1);
    let sent = h.fr.wait_notices().remove(0);
    assert_eq!((&sent["window"], &sent["kind"], &sent["tool"], &sent["detail"]), (&json!("小派"), &json!("login"), &json!("pi"), &json!("anthropic")));
    assert_eq!(sent["partner_id"], h.fr.rosters().last().unwrap()["agents"][0]["partner_id"], "帶的是名單上那一位的編號");
    assert!(sent["partner_id"].is_string(), "{sent}");
    assert!(!sent.to_string().contains("refresh failed"), "錯誤原文不往外送：{sent}");
    assert_eq!(h.told(t + 3 * LOGIN_GAP_MS).await, 1, "一直沒登入，不重複說");
    h.set.stop();
}

#[tokio::test]
async fn _594_收到信正在試不算好了_真的好了再失效才又通知() {
    let t = crate::heartbeat::now_ms();
    let mut h = Pi::start();
    h.window("小派", "idle", EXPIRED, "anthropic").await;
    assert_eq!(h.told(t).await, 1);
    h.window("小派", "busy", "", "anthropic").await;
    assert_eq!(h.told(t + 2 * LOGIN_GAP_MS).await, 1);
    h.window("小派", "idle", EXPIRED, "anthropic").await;
    assert_eq!(h.told(t + 2 * LOGIN_GAP_MS + 1).await, 1, "又試一次還是不行，是同一次");
    h.window("小派", "idle", "", "anthropic").await;
    assert_eq!(h.told(t + 3 * LOGIN_GAP_MS).await, 1);
    h.window("小派", "busy", "", "anthropic").await;
    assert_eq!(h.told(t + 3 * LOGIN_GAP_MS + 1).await, 1, "沒失效過的忙碌不通知");
    h.window("小派", "idle", EXPIRED, "deepseek").await;
    assert_eq!(h.told(t + 4 * LOGIN_GAP_MS).await, 2);
    assert_eq!(h.fr.wait_notices()[1]["detail"], json!("deepseek"));
    h.set.stop();
}

#[tokio::test]
async fn _594_額度用完和別的錯不算登入失效_兩位各說各的() {
    let t = crate::heartbeat::now_ms();
    let mut h = Pi::start();
    h.window("小派", "idle", "429: You have exceeded your current quota", "openai").await;
    h.window("小吉", "idle", "模型不認得這個參數", "openai").await;
    assert_eq!(h.told(t).await, 0);
    h.window("小派", "idle", EXPIRED, "anthropic").await;
    h.window("小吉", "idle", EXPIRED, "xai").await;
    assert_eq!(h.told(t).await, 2);
    let mut who: Vec<String> = h.fr.wait_notices().iter().map(|n| format!("{} {}", n["window"].as_str().unwrap(), n["detail"].as_str().unwrap())).collect();
    who.sort();
    assert_eq!(who, ["小吉 xai", "小派 anthropic"]);
    h.set.stop();
}

#[tokio::test]
async fn _594_換一家也失效_那一家也要說_只換模型還沒跑不算() {
    let t = crate::heartbeat::now_ms();
    let mut h = Pi::start();
    h.window("小派", "idle", EXPIRED, "anthropic").await;
    assert_eq!(h.told(t).await, 1);
    h.window_ran("小派", "idle", EXPIRED, "deepseek", "anthropic").await;
    assert_eq!(h.told(t + 1).await, 1, "選了 DeepSeek 還沒跑，壞的還是原本那家");
    h.window("小派", "busy", "", "deepseek").await;
    assert_eq!(h.told(t + 2).await, 1);
    h.window("小派", "idle", BAD_GOOGLE_KEY, "google").await;
    assert_eq!(h.told(t + 3).await, 2);
    assert_eq!(h.fr.wait_notices()[1]["detail"], json!("google"));
    h.set.stop();
}

#[tokio::test]
async fn _594_舊的_pi_擴充沒寫是哪一家_只換模型還是說原本那家() {
    let t = crate::heartbeat::now_ms();
    let mut h = Pi::start();
    h.window_ran("小派", "idle", EXPIRED, "anthropic", "").await;
    assert_eq!(h.told(t).await, 1);
    assert_eq!(h.fr.wait_notices()[0]["detail"], json!("anthropic"));
    h.window_ran("小派", "idle", EXPIRED, "deepseek", "").await;
    assert_eq!(h.told(t + LOGIN_GAP_MS).await, 1);
    h.set.stop();
}

#[tokio::test]
async fn _594_電腦睡醒_名單暫時少了他_不當成好了又說一次() {
    let t = crate::heartbeat::now_ms();
    let mut h = Pi::start();
    h.window("小派", "idle", EXPIRED, "anthropic").await;
    assert_eq!(h.told(t).await, 1);
    let woke = t + 8 * 3_600_000;
    h.gone().await;
    assert_eq!(h.told(woke).await, 1);
    assert_eq!(h.told(woke + 60_000).await, 1);
    h.window("小派", "idle", EXPIRED, "anthropic").await;
    assert_eq!(h.told(woke + 61_000).await, 1);
    h.gone().await;
    h.told(woke + 70_000).await;
    h.told(woke + 70_000 + LOGIN_GAP_MS).await;
    h.window("小派", "idle", EXPIRED, "anthropic").await;
    assert_eq!(h.told(woke + 80_000 + LOGIN_GAP_MS).await, 2, "真的關掉很久再開，還是失效就再說");
    h.set.stop();
}

#[tokio::test]
async fn _594_斷網時換不了登入_不是登入失效_不吵本人() {
    let t = crate::heartbeat::now_ms();
    let mut h = Pi::start();
    h.window("小派", "idle", CUT_OFF, "anthropic").await;
    assert_eq!(h.told(t).await, 0);
    assert_eq!(h.fr.rosters().last().unwrap()["agents"][0]["status"], "idle");
    h.set.stop();
}
