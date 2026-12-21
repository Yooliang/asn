use super::*;

async fn 門鈴抵扣定時收信(full: bool) -> (usize, usize) {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    put_session(sessions.path(), 5000, "T-乙", "idle", 1);
    let relay = Arc::new(Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let alive: Arc<dyn Fn(u32) -> bool + Send + Sync> = Arc::new(|p| p < 90_000);
    let mut c = cfg(work.path(), sessions.path());
    (c.poll_ms, c.roster_ms, c.tick_ms, c.watch_ms) = (1000, 100_000, 100_000, 100_000);
    let core = Core::new(c, relay, Arc::new(FakeSink::default()), NONCE, Arc::new(BridgeLog::new(None)), alive, T0);
    let (_ltx, lrx) = tokio::sync::mpsc::unbounded_channel();
    let (_etx, erx) = tokio::sync::mpsc::unbounded_channel();
    let (wake, mail_wake, room_wake, stop) = (Arc::new(tokio::sync::Notify::new()), Arc::new(tokio::sync::Notify::new()), Arc::new(tokio::sync::Notify::new()), Arc::new(tokio::sync::Notify::new()));
    let task = tokio::spawn(super::super::run_loop(core, lrx, None, erx, wake.clone(), mail_wake.clone(), room_wake, stop.clone()));
    let wait_count = |want: usize| {
        let fr = &fr;
        async move {
            let t0 = std::time::Instant::now();
            while inbox_query_count(fr) < want && t0.elapsed() < std::time::Duration::from_secs(10) {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            inbox_query_count(fr)
        }
    };
    assert_eq!(wait_count(1).await, 1, "啟動先收一次");
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    if full { wake.notify_one(); } else { mail_wake.notify_one(); }
    assert_eq!(wait_count(2).await, 2, "門鈴收第二次");
    tokio::time::sleep(std::time::Duration::from_millis(750)).await;
    let after_old_tick = inbox_query_count(&fr);
    let later = wait_count(3).await;
    stop.notify_one();
    let _ = task.await;
    (after_old_tick, later)
}

#[tokio::test]
async fn 門鈴整份重抓抵扣定時地板_定時輪不緊接著再拉一次_滿間隔才補拉() {
    let (after_old_tick, later) = 門鈴抵扣定時收信(true).await;
    assert_eq!(after_old_tick, 2, "門鈴剛整份拉完，原定時點不該再拉");
    assert!(later >= 3, "滿一個間隔後定時補拉，只收到 {later} 次");
}

#[tokio::test]
async fn 只收信的門鈴不抵扣定時地板_開新視窗等定時面不被信鈴延後() {
    let (after_old_tick, _) = 門鈴抵扣定時收信(false).await;
    assert!(after_old_tick >= 3, "mail-only 沒拉 launch_pending 等面，定時輪照原點拉，只收到 {after_old_tick} 次");
}
