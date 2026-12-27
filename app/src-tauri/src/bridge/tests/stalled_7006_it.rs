use super::*;
use crate::key_tables::SessionIdTable;

const STUCK_SINCE: u64 = T0 - 11 * 60_000;

fn claude_in(body: &Value, status: &str) -> Value {
    body["agents"].as_array().unwrap().iter().find(|a| a["engine"] == json!("claude") && a["status"] == json!(status)).cloned().unwrap_or(Value::Null)
}

fn put_running(dir: &std::path::Path, pid: u32, session: &str, status: &str) {
    std::fs::write(dir.join(format!("{pid}.json")), json!({"pid": pid, "sessionId": session, "name": format!("T-{pid}"), "cwd": "D:\\x", "status": status, "kind": "interactive", "entrypoint": "cli", "updatedAt": 1}).to_string()).unwrap();
}

#[tokio::test]
async fn _7006_停滯的忙碌視窗名單帶進度時間_過線與恢復各多報一次_沒停滯時逐字相同() {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    put_running(sessions.path(), 5001, "sid-a", "idle");
    put_running(sessions.path(), 5002, "sid-b", "busy");
    let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), T0);
    let stalled: Arc<Mutex<SessionIdTable<u64>>> = Arc::default();
    let seen = stalled.clone();
    core.set_stalled_source(Arc::new(move || seen.lock().unwrap().clone()));

    core.refresh_roster(T0).await;
    assert_eq!(claude_in(&fr.rosters()[0], "busy"), json!({"name":"T-5002","status":"busy","cwd_label":"x","engine":"claude","state_source":"claude-session","active_at":T0}));
    let gap = core.cfg.watch_gap_ms;
    assert!(!core.watch_local(T0 + gap).await, "沒有停滯就不多報");

    *stalled.lock().unwrap() = [("sid-a".to_string(), STUCK_SINCE), ("sid-b".to_string(), STUCK_SINCE)].into();
    assert!(core.watch_local(T0 + 2 * gap).await, "過線那一次馬上報");
    let crossed = fr.rosters().last().unwrap().clone();
    assert_eq!(claude_in(&crossed, "busy")["progress_at"], json!(STUCK_SINCE), "{crossed}");
    assert!(claude_in(&crossed, "idle").get("progress_at").is_none(), "閒置的不帶：{crossed}");
    assert!(!core.watch_local(T0 + 3 * gap).await, "過線之後時間不變，不再多報");

    stalled.lock().unwrap().clear();
    assert!(core.watch_local(T0 + 4 * gap).await, "恢復那一次馬上報");
    assert!(claude_in(fr.rosters().last().unwrap(), "busy").get("progress_at").is_none());
}
