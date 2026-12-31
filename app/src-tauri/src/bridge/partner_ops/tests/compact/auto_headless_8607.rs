use super::*;

async fn due(got: &Arc<Mutex<Vec<Value>>>) -> Rig {
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 1);
    write_status(&r, Some(100.0), NOW + 60_000);
    r
}

fn untouched(r: &Rig) -> bool {
    r.terminated().is_empty() && r.launched().is_empty() && r.env.told.lock().unwrap().is_empty()
}

#[tokio::test]
async fn _8607_新視窗看不到的主機_只寄信提醒_不關舊視窗() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = due(&got).await;
    r.env.auto_off.store(true, Ordering::SeqCst);
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(wait_for(|| !got.lock().unwrap().is_empty()).await, "{:?}", r.log.recent());
    assert_eq!(got.lock().unwrap()[0]["kind"], "remind_off");
    assert!(r.terminated().is_empty() && r.launched().is_empty(), "{:?}", r.log.recent());
    assert_eq!(r.ops.compact_probe().0["sid-220"].state, "remind");
}

#[tokio::test]
async fn _8607_開不了新視窗的主機_自動交接在請前任寫交接之前就停() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = due(&got).await;
    *r.env.blocked.lock().unwrap() = Some("這台還沒有內建終端".into());
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(wait_for(|| !got.lock().unwrap().is_empty()).await, "{:?}", r.log.recent());
    assert_eq!(got.lock().unwrap()[0]["kind"], "remind_failed_retry");
    assert!(untouched(&r), "{:?}", r.log.recent());
}
