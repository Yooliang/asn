use super::*;

fn listed(status: &str, mod_state: Option<&str>) -> (Option<String>, Option<String>, bool) {
    let d = tempfile::tempdir().unwrap();
    let (sessions, status_dir) = (d.path().join("sessions"), d.path().join("status"));
    std::fs::create_dir_all(&sessions).unwrap();
    std::fs::create_dir_all(&status_dir).unwrap();
    let one = json!({ "pid": 4242, "sessionId": "abc-1", "cwd": "/w/p", "startedAt": 1, "version": "2.1.358", "kind": "interactive", "entrypoint": "cli", "name": "Nina", "status": status, "updatedAt": 5 });
    std::fs::write(sessions.join("4242.json"), one.to_string()).unwrap();
    if let Some(state) = mod_state {
        std::fs::write(status_dir.join("abc-1.json"), json!({ "sessionId": "abc-1", "state": state, "at": 1_000 }).to_string()).unwrap();
    }
    let mut w = read_sessions(&sessions, |_| true, 0, "").unwrap();
    apply_mod_status(&mut w, &status_dir, 1_000);
    (w[0].status.clone(), w[0].detail.clone(), w[0].is_busy())
}

#[test]
fn _7854_留著背景指令的視窗寫忙碌與背景工作中_跟外掛回報時一樣() {
    let by_mod = listed("idle", Some("background"));
    assert_eq!(by_mod, (Some("busy".into()), Some("背景工作中".into()), true));
    assert_eq!(listed("shell", None), by_mod);
}

#[test]
fn _7854_其他狀態照舊_外掛說閒置就聽外掛的() {
    for s in ["idle", "busy", "waiting", "something-new"] {
        let (status, detail, _) = listed(s, None);
        assert_eq!((status.as_deref(), detail), (Some(s), None));
    }
    assert_eq!(listed("shell", Some("idle")), (Some("idle".into()), None, false));
}
