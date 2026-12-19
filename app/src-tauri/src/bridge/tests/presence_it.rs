use super::*;
use crate::presence_pace::States;

#[tokio::test]
async fn 橋整理好名單就把夥伴編號對狀態碼交給忙閒模組() {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let mods = work.path().join("mod-status");
    std::fs::create_dir_all(&mods).unwrap();
    let rows = [("T-甲", "idle", "busy", "b"), ("T-乙", "busy", "waiting_user", "w"), ("T-丙", "idle", "background", "b"), ("T-丁", "idle", "scheduled", "b"), ("T-戊", "busy", "idle", "i")];
    for (i, (name, status, mod_state, _)) in rows.iter().enumerate() {
        let sid = format!("s-{i}");
        let session = json!({"pid": 5000 + i, "name": name, "cwd": "D:\\x", "status": status, "kind": "interactive", "entrypoint": "cli", "updatedAt": 100, "sessionId": sid});
        std::fs::write(sessions.path().join(format!("{}.json", 5000 + i)), session.to_string()).unwrap();
        let state = json!({"sessionId": sid, "state": mod_state, "detail": "", "at": T0 - 1_000});
        std::fs::write(mods.join(format!("{sid}.json")), state.to_string()).unwrap();
    }
    let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), T0);
    let rx = core.relay.presence_states_rx();
    assert!(rx.borrow().is_none(), "還沒整理過名單，沒有東西可送");
    core.refresh_roster(T0).await;
    assert_eq!(rx.borrow().clone(), Some(States::new()), "後台還沒認得的編號先不送");
    core.refresh_roster(T0 + 1_000).await;
    let want: States = rows.iter().map(|(name, _, _, code)| (core.test_member(name).id.to_string(), *code)).collect();
    assert_eq!(want.len(), 5);
    assert_eq!(rx.borrow().clone(), Some(want));
}
