use super::*;
use crate::bridge::own_windows::set_for_test;

#[tokio::test]
async fn _9043_名單只有自己的視窗_別人的狀態檔不清() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    let status = h.work.path().join("mod-status");
    std::fs::create_dir_all(&status).unwrap();
    put_session_with_id(h.sessions.path(), 5001, "T-別人", "sid-5001");
    let theirs = status.join("sid-5001.json");
    std::fs::write(&theirs, json!({ "sessionId": "sid-5001", "state": "busy", "at": T0 - 31 * 60 * 1000 }).to_string()).unwrap();
    set_for_test(Some(Box::new(|pid, _| pid != 5001)));
    h.core.refresh_roster(T0 + 1).await;
    assert!(!h.core.roster.iter().any(|w| w.pid == 5001) && h.core.roster.iter().any(|w| w.name == "T-甲"));
    assert!(theirs.exists(), "視窗還開著，只是不歸現在登入的人");
    set_for_test(None);
    h.core.refresh_roster(T0 + 2).await;
    assert!(h.core.roster.iter().any(|w| w.pid == 5001), "本人登入就看得到");
}
