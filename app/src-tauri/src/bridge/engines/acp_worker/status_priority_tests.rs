use super::context_tests::worker;
use super::{roster_status, Health};

#[test]
fn 登入失效與額度用完優先於忙碌_停止仍最優先() {
    assert_eq!(roster_status(false, Health::LoginRequired, false, true), "login-required");
    assert_eq!(roster_status(false, Health::Quota, false, true), "quota");
    assert_eq!(roster_status(false, Health::LoginRequired, false, false), "login-required");
    assert_eq!(roster_status(true, Health::LoginRequired, false, true), "stopped");
    assert_eq!(roster_status(true, Health::Ok, false, true), "stopped");
    assert_eq!(roster_status(false, Health::Ok, false, true), "busy");
    assert_eq!(roster_status(false, Health::Ok, false, false), "idle");
    assert_eq!(roster_status(false, Health::Unavailable, false, true), "busy");
}

#[test]
fn 有待答的核准送_waiting_不被忙碌蓋掉_停止與登入額度仍優先_6545() {
    assert_eq!(roster_status(false, Health::Ok, true, true), "waiting");
    assert_eq!(roster_status(false, Health::LoginRequired, true, true), "login-required");
    assert_eq!(roster_status(false, Health::Quota, true, true), "quota");
    assert_eq!(roster_status(true, Health::Ok, true, true), "stopped");
}

#[tokio::test]
async fn 名單與詳情照核准簿報_waiting_答完回忙碌_別位的詢問與已結束那一輪留下的詢問不算_6545() {
    let d = tempfile::tempdir().unwrap();
    let w = worker(d.path());
    let key = w.cfg().key().unwrap();
    let other = crate::bridge::engines::acp_config::WorkerKey::new("k2").unwrap();
    let both = |w: &super::Worker| (w.status(), w.snapshot().status);
    w.st.lock().unwrap().running = true;
    let (_other_id, _other_rx) = w.i.approvals.ask(&other, "指令：ls", vec![], 60_000);
    assert_eq!(both(&w), ("busy", "busy"));
    let (id, _rx) = w.i.approvals.ask(&key, "指令：ls", vec![], 60_000);
    assert_eq!(both(&w), ("waiting", "waiting"));
    w.st.lock().unwrap().running = false;
    assert_eq!(both(&w), ("idle", "ok"));
    w.st.lock().unwrap().running = true;
    assert!(w.i.approvals.finish(&id, super::Answer::Deny));
    assert_eq!(both(&w), ("busy", "busy"));
}
