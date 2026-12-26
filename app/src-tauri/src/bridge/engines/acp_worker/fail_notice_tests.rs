use super::fail_notice::{program_name, requester_for};
use super::*;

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
    let dir = tempfile::tempdir().unwrap();
    let cfg = crate::bridge::engines::acp_config::normalize_worker(&serde_json::json!({"name": "Gem", "engine": "acp", "command": command, "protocol": protocol}), dir.path(), 0).unwrap().0;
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
    assert_eq!(w.explain(&WorkerError::new("auth", "401")), "Gem 需要登入：帳號登入失效或還沒登入。請登入 gemini，好了再寄一次。（錯誤：401）");
}

#[tokio::test]
async fn _8277_額度用完_動過手寫沒有做完_還沒動手照舊() {
    for (code, message, half, idle) in [
        ("quota", "429 quota", "額度用完了（或被限流）。", "Gem 的額度用完了（或被限流），請稍後再試。"),
        ("agent", "API Error: 402 {}", "額度用完了（API 402）。", "Gem 的額度用完了（API 402）"),
        ("crash", "HTTP 402", "額度用完了（API 402）。", "Gem 的額度用完了（API 402）"),
    ] {
        for protocol in ["agy-stream", "acp"] {
            let (w, _dir) = worker(protocol);
            let e = WorkerError::new(code, message);
            assert!(w.explain(&e).starts_with(idle), "{protocol} {}", w.explain(&e));
            assert_eq!(w.explain(&e.after_handover()), half_done("Gem", half), "{protocol} {code}");
        }
    }
    let (w, _dir) = worker("agy-stream");
    assert_eq!(w.explain(&WorkerError::new("agent", "boom").after_handover()), "Gem 收到了，但這一輪出錯，沒有動手做：boom", "別的錯不受影響");
}
