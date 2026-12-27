use super::*;

const ATTENTION: &str = "需要人工確認";

fn listed(claude: &str, by_mod: Value, screen: Option<&str>) -> (Option<String>, Option<String>) {
    let d = tempfile::tempdir().unwrap();
    let (sessions, status, screens) = (d.path().join("sessions"), d.path().join("status"), d.path().join(SCREEN_DIR));
    for dir in [&sessions, &status, &screens] {
        std::fs::create_dir_all(dir).unwrap();
    }
    let one = json!({ "pid": 4242, "sessionId": "abc-1", "cwd": "/w/p", "startedAt": 1, "version": "2.1.358", "kind": "interactive", "entrypoint": "cli", "name": "Nina", "status": claude, "waitingFor": "dialog open" });
    std::fs::write(sessions.join("4242.json"), one.to_string()).unwrap();
    let mut state = json!({ "sessionId": "abc-1", "at": 1_000 });
    state.as_object_mut().unwrap().extend(by_mod.as_object().unwrap().clone());
    std::fs::write(status.join("abc-1.json"), state.to_string()).unwrap();
    if let Some(code) = screen {
        std::fs::write(screens.join("abc-1.json"), json!({ "sessionId": "abc-1", "code": code, "at": 1_000 }).to_string()).unwrap();
    }
    let mut w = read_sessions(&sessions, |_| true, 0, "").unwrap();
    apply_mod_status(&mut w, &status, 1_000);
    (w[0].status.clone(), w[0].detail.clone())
}

#[test]
fn _7995_做到一半停在認不得的詢問畫面_名單說需要人工確認_狀態照舊() {
    let got = listed("waiting", json!({ "state": "busy", "detail": "" }), None);
    assert_eq!(got, (Some("busy".into()), Some(ATTENTION.into())));
}

#[test]
fn _7995_真的在忙或閒著的_不說需要人工確認() {
    for (claude, state, want) in [("busy", "busy", ("busy", None)), ("waiting", "idle", ("waiting", Some("開著一個畫面，關掉才會處理來信"))), ("waiting", "background", ("busy", Some("背景工作中"))), ("waiting", "waiting_user", ("waiting", Some("等你回答")))] {
        let got = listed(claude, json!({ "state": state }), None);
        assert_eq!(got, (Some(want.0.into()), want.1.map(String::from)), "{claude} {state}");
    }
}

#[test]
fn _7995_外掛有寫在做什麼_或畫面認得出是哪一種的_照原本的字() {
    assert_eq!(listed("waiting", json!({ "state": "busy", "detail": "整理交接" }), None).1.as_deref(), Some("整理交接"));
    let permission = listed("waiting", json!({ "state": "busy" }), Some("permission"));
    assert_eq!(permission.1.as_deref(), screen_label("permission"));
    assert_ne!(permission.1.as_deref(), Some(ATTENTION));
}
