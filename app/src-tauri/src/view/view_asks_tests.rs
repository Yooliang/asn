use super::tests::{until, FakeBackend, FakeHost};
use super::*;
use serde_json::json;
use std::time::Duration;

#[tokio::test]
async fn _8860_看畫面請求_連線會通知就一小時問一次_少一個條件照原節奏_問到過東西先照原節奏() {
    use crate::link_asks_tests::{none_waiting, settle};
    use crate::poll_pace::Health;
    for (why, known, down, rows, few) in [
        ("都成立", true, false, 0, true),
        ("補漏沒回答", false, false, 0, false),
        ("問後台失敗", true, true, 0, false),
        ("一直有請求還沒收尾", true, false, 500, false),
    ] {
        let dir = tempfile::tempdir().unwrap();
        bridge::update_settings(dir.path(), |s| s.allow_remote_launch = true).unwrap();
        let backend = FakeBackend::start(vec![vec![json!({ "from_node": "d" })]; rows]);
        if down {
            backend.break_down("term_view_pending");
        }
        let relay = Arc::new(Relay::new(backend.url.clone(), "k".into(), "t".into(), "w".into()));
        let (_ear, wake) = (relay.link.subscribe(), Arc::new(tokio::sync::Notify::new()));
        relay.link.polls.hasten(1000);
        settle(&relay.link);
        let task = tokio::spawn(run_view_poller(Arc::new(FakeHost::default()), relay.clone(), dir.path().to_path_buf(), "t".into(), wake.clone(), |_| Ok(())));
        if known {
            relay.link.waiting_heard(&none_waiting());
        }
        if !few {
            until(why, || backend.count("term_view_pending") >= 8).await;
        } else {
            for _ in 0..6 {
                tokio::time::sleep(Duration::from_millis(600)).await;
                relay.link.waiting_heard(&none_waiting());
            }
            let asked = backend.count("term_view_pending");
            assert!((1..=2).contains(&asked), "{why}：一小時問了 {asked} 次，平常是 60 次");
            wake.notify_one();
            until("通知來了馬上問", || backend.count("term_view_pending") == asked + 1).await;
            relay.link.polls.set(Health::Lost, || true);
            until("斷線後照原節奏", || backend.count("term_view_pending") >= asked + 5).await;
        }
        task.abort();
    }
}

#[tokio::test]
async fn _8860_看畫面請求_通知來了去問剛好失敗_照原節奏問到後台回答才等通知() {
    use crate::link_asks_tests::{none_waiting, settle};
    let dir = tempfile::tempdir().unwrap();
    bridge::update_settings(dir.path(), |s| s.allow_remote_launch = true).unwrap();
    let backend = FakeBackend::start(vec![]);
    let relay = Arc::new(Relay::new(backend.url.clone(), "k".into(), "t".into(), "w".into()));
    let (_ear, wake) = (relay.link.subscribe(), Arc::new(tokio::sync::Notify::new()));
    relay.link.polls.hasten(100);
    settle(&relay.link);
    relay.link.waiting_heard(&none_waiting());
    let task = tokio::spawn(run_view_poller(Arc::new(FakeHost::default()), relay.clone(), dir.path().to_path_buf(), "t".into(), wake.clone(), |_| Ok(())));
    let asked = || backend.count("term_view_pending");
    until("先問到空的", || asked() >= 1).await;
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let quiet = asked();
    assert!(quiet <= 2, "問到空的就等通知：{quiet}");
    backend.break_down("term_view_pending");
    wake.notify_one();
    until("失敗了照原節奏再問", || asked() >= quiet + 3).await;
    backend.break_down("後台好了");
    let back = asked();
    until("後台好了問到", || asked() > back).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let settled = asked();
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert!(asked() <= settled + 1, "後台回答了才等通知：{settled} → {}", asked());
    task.abort();
}
