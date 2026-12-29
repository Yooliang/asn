use super::*;

#[tokio::test]
async fn _8734_時間往回調_巡檢下一輪就跑_不等時鐘追上() {
    let r = rig_notice(Opt::default(), Arc::new(Mutex::new(Vec::new())));
    write_compacts(&r, 3);
    r.ops.compact_ran_at(NOW + 8 * 3_600_000);
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(wait_for(|| !r.env.told.lock().unwrap().is_empty()).await, "{:?}", r.log.recent());
}
