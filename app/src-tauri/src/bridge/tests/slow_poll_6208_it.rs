use super::*;
use crate::poll_pace::Health;
use std::time::Duration;

async fn grew(count: impl Fn() -> usize, from: usize, ms: u64) -> bool {
    let t0 = std::time::Instant::now();
    while count() <= from && t0.elapsed() < Duration::from_millis(ms) {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    count() > from
}

#[tokio::test]
async fn _6208_電腦與無畫面共用的收信迴圈_放慢只放信_開新夥伴與群組這些照原間隔_恢復立刻補拉() {
    let fr = FakeRelay::start();
    let (work, sessions) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    put_session(sessions.path(), 5000, "T-乙", "idle", 1);
    let relay = Arc::new(Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let alive: Arc<dyn Fn(u32) -> bool + Send + Sync> = Arc::new(|p| p < 90_000);
    let mut c = cfg(work.path(), sessions.path());
    (c.poll_ms, c.roster_ms, c.tick_ms, c.watch_ms) = (400, 100_000, 100_000, 100_000);
    let core = Core::new(c, relay.clone(), Arc::new(FakeSink::default()), NONCE, Arc::new(BridgeLog::new(None)), alive, T0);
    let (_ltx, lrx) = tokio::sync::mpsc::unbounded_channel();
    let (_etx, erx) = tokio::sync::mpsc::unbounded_channel();
    let wake = || Arc::new(tokio::sync::Notify::new());
    let stop = wake();
    let task = tokio::spawn(super::super::run_loop(core, lrx, None, erx, wake(), wake(), wake(), stop.clone()));
    let count = || inbox_query_count(&fr);
    assert!(grew(count, 0, 10_000).await, "啟動先收一次");
    assert!(grew(count, 1, 5_000).await, "沒放慢照原間隔收");
    relay.link.polls.set(Health::Well, || true);
    tokio::time::sleep(Duration::from_millis(200)).await;
    let rooms = || fr.st.lock().unwrap().room_lists;
    let (n, m) = (count(), rooms());
    assert!(!grew(count, n, 1300).await, "放慢後三個原間隔都不收信");
    let asked = rooms() - m;
    assert!((2..=4).contains(&asked), "常駐層不會叫醒的那幾樣照原間隔查，查了 {asked} 次");
    relay.link.polls.set(Health::Lost, || true);
    assert!(grew(count, n, 300).await, "恢復立刻補拉");
    assert!(grew(count, n + 1, 5_000).await, "之後照原間隔");
    stop.notify_one();
    let _ = task.await;
}
