use super::fail_notice::{program_name, requester_for};
use super::*;
use crate::clock_set_back_tests::{alone, set_back};

fn job(device: &str, seat: &str) -> Job {
    Job { id: "1".into(), text: String::new(), sender_node: device.into(), sender_agent: seat.into(), no_reply: false, room: false }
}

#[test]
fn _問要不要放行_問的就是寄信的人時寫你_問別人時寫是誰() {
    let me = Target { node: "u:abc".into(), agent: None };
    assert_eq!(requester_for(Some(&job("u:abc", "")), &me), "你");
    assert_eq!(requester_for(Some(&job("PC1", "甲")), &Target { node: "PC1".into(), agent: Some("甲".into()) }), "你");
    assert_eq!(requester_for(Some(&job("PC1", "甲")), &Target { node: "PC1".into(), agent: Some("乙".into()) }), "PC1/甲", "同一台的別位不算同一個人");
    assert_eq!(requester_for(Some(&job("u:abc", "")), &Target { node: "PC1".into(), agent: None }), "u:abc", "沒有視窗名就不留斜線");
    assert_eq!(requester_for(None, &me), "");
    for text in ["[群組 專案群] trust=member from=甲 #3\n內文".to_string(), crate::bridge::mail::frame::sample("群組來信")] {
        let room = Job { text, room: true, ..job("", "") };
        assert_eq!(requester_for(Some(&room), &me), format!("{}專案群」", crate::bridge::engines::acp_approvals::ROOM_FROM));
    }
    assert!(super::super::acp_approvals::ask_text("G", "AB12", "x", "你", 60_000).contains("起因：你的來信\n"));
}

#[test]
fn _沒做完的說明_只寫一次可能做了一半() {
    let a = half_done("Gem", "中途被停止。");
    assert_eq!(a, "Gem 收到了，但沒有做完：中途被停止。這一輪可能做了一半，再寄一次之前先看一下。");
    assert_eq!(half_done("Gem", "網路斷線，這一輪可能做了一半。").matches("可能做了一半").count(), 1);
}

#[test]
fn _登入說明只寫程式名_不帶路徑和副檔名() {
    for (command, want) in [(r"C:\Users\a\npm\gemini.cmd", "gemini"), ("/usr/bin/grok", "grok"), ("pi.exe", "pi"), ("gemini", "gemini")] {
        assert_eq!(program_name(command), want);
    }
}

fn worker(protocol: &str) -> (Arc<Worker>, tempfile::TempDir) {
    worker_with(protocol, "x")
}

fn worker_with(protocol: &str, command: &str) -> (Arc<Worker>, tempfile::TempDir) {
    worker_asking(protocol, command, serde_json::json!({}))
}

fn worker_asking(protocol: &str, command: &str, ask: serde_json::Value) -> (Arc<Worker>, tempfile::TempDir) {
    worker_of(serde_json::json!({"name": "Gem", "engine": "acp", "command": command, "protocol": protocol, "ask": ask}))
}

fn worker_of(cfg: serde_json::Value) -> (Arc<Worker>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let cfg = crate::bridge::engines::acp_config::normalize_worker(&cfg, dir.path(), 0).unwrap().0;
    let w = Worker::new(WorkerInit {
        cfg: Arc::new(cfg),
        env: Arc::new(crate::bridge::engines::acp_sensitive::env_without_homes()),
        log: Arc::new(|_| {}),
        approvals: Approvals::new(),
        notify: Arc::new(|_| {}),
        store: Store::open(dir.path().join(SESSIONS_FILE), Arc::new(|_| {})),
        make_driver: Arc::new(|_| unreachable!()),
        events: tokio::sync::mpsc::unbounded_channel().0,
        pids: PidBook::new(dir.path()),
        handoff_dir: None,
        work_dir: dir.path().to_path_buf(),
        real_home: dir.path().to_path_buf(),
        record_model_on_start: None,
    });
    (w, dir)
}

#[tokio::test]
async fn _8809_過了一小時_電腦時鐘往回撥也照樣再重開一次登入_再通知一次主人() {
    if !alone(module_path!(), "_8809_過了一小時_電腦時鐘往回撥也照樣再重開一次登入_再通知一次主人") {
        return;
    }
    let (w, _dir) = worker_asking("acp", "x", serde_json::json!({ "notify": [{ "node": "PC1", "agent": "甲" }] }));
    let noticed = || w.st.lock().unwrap().owner_notice_at.get("auth").copied().unwrap_or(0);
    assert!(w.take_auth_retry());
    assert!(!w.take_auth_retry(), "一小時內只試一次");
    w.notice_owners("auth", "要登入", None);
    let hour_ago = noticed() - OWNER_NOTICE_COOLDOWN_MS;
    {
        let mut s = w.st.lock().unwrap();
        s.auth_retry_at = hour_ago;
        s.owner_notice_at.insert("auth", hour_ago);
    }
    set_back();
    assert!(w.take_auth_retry());
    assert!(!w.take_auth_retry());
    w.notice_owners("auth", "要登入", None);
    assert!(noticed() > hour_ago);
}

#[tokio::test]
async fn _這一輪出錯_確定沒動手才寫沒有動手做() {
    for (protocol, had_steps, idle) in [("agy-stream", false, true), ("agy-stream", true, false), ("acp", false, false)] {
        let (w, _dir) = worker(protocol);
        let mut e = WorkerError::new("agent", "boom");
        e.had_steps = had_steps;
        let want = if idle { "Gem 收到了，但這一輪出錯，沒有動手做：boom".to_string() } else { half_done("Gem", "這一輪出錯：boom。") };
        assert_eq!(w.explain(&e), want, "{protocol} {had_steps}");
    }
}

#[tokio::test]
async fn _要登入的說明_真的只寫程式名_沒有路徑() {
    let (w, _dir) = worker_with("acp", r"C:\Users\a\npm\gemini.cmd");
    assert_eq!(w.explain(&WorkerError::new("auth", "401")), "Gem 需要登入：帳號登入失效或還沒登入。請在那台電腦登入 gemini，好了再寄一次。");
}

#[tokio::test]
async fn _1918_minimax_要登入_說得出要打哪個指令() {
    let (w, _dir) = worker_of(serde_json::json!({"name": "Gem", "engine": "acp", "command": "x", "protocol": "acp", "roster_engine": "minimax"}));
    let said = w.explain(&WorkerError::new("auth", "401"));
    assert!(said.starts_with("Gem 需要登入") && said.contains("執行 mcode login，") && said.ends_with("好了再寄一次。"), "{said}");
}

#[tokio::test]
async fn _9228_minimax_額度用完講得出是哪一種_送太快不標成額度用完() {
    let (w, _dir) = worker_of(serde_json::json!({"name": "Gem", "engine": "acp", "command": "C:\\npm\\mcode.cmd", "protocol": "acp", "roster_engine": "minimax"}));
    let fail = |why: &str| WorkerError::classify(why, "agent", why);
    let fast = w.apply_failure(fail("429 rate limit exceeded(TPM) (1039)"), None);
    assert!(w.explain(&fast).contains("不是額度用完"));
    assert_eq!(w.status(), "idle");
    let spent = w.apply_failure(fail("429 usage limit exceeded (2056)"), None);
    assert!(w.explain(&spent).starts_with("Gem 的 MiniMax 額度用完了"));
    assert_eq!(w.status(), "quota");
    assert!(w.explain(&fail("500 insufficient balance (1008)")).contains("加值"));
    assert!(w.explain(&WorkerError::new("auth", "sign in again (2056)")).contains("需要登入"));
    let (other, _dir) = worker_with("acp", "gemini");
    assert!(other.explain(&fail("429 usage limit exceeded (2056)")).contains("稍後再試"));
}

fn grok_login(home: &std::path::Path, text: &str) {
    std::fs::create_dir_all(home.join(".grok")).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(home.join(".grok/auth.json"), text).unwrap();
}

#[tokio::test]
async fn _9199_grok_重新登入以後_不用先寄信_名單自己恢復() {
    const IN: &str = r#"{"https://auth.x.ai::a":{"key":"FAKE","email":"a@x.test"}}"#;
    let of = |vendor: &str| worker_of(serde_json::json!({"name": "G", "engine": "acp", "command": "x", "protocol": "acp", "roster_engine": vendor}));
    let (w, home) = of("grok");
    grok_login(home.path(), IN);
    std::thread::sleep(std::time::Duration::from_millis(20));
    w.apply_failure(WorkerError::new("auth", "401"), None);
    w.maybe_revive();
    assert_eq!(w.status(), "login-required", "失敗之前就在的登入檔不算");
    grok_login(home.path(), "{}");
    w.maybe_revive();
    assert_eq!(w.status(), "login-required", "Grok 自己把登入清掉，不是登入好了");
    grok_login(home.path(), IN);
    w.maybe_revive();
    assert_eq!(w.status(), "idle");

    std::thread::sleep(std::time::Duration::from_millis(20));
    w.apply_failure(WorkerError::new("auth", "401"), None);
    w.maybe_revive();
    assert_eq!(w.status(), "login-required", "又失效一次，要等新的登入");

    w.apply_failure(WorkerError::new("quota", "429"), None);
    grok_login(home.path(), IN);
    w.maybe_revive();
    assert_eq!(w.status(), "quota", "額度用完跟登入檔無關");

    let (w, home) = of("gemini");
    w.apply_failure(WorkerError::new("auth", "401"), None);
    grok_login(home.path(), IN);
    w.maybe_revive();
    assert_eq!(w.status(), "login-required", "別家的登入檔不算");
}
