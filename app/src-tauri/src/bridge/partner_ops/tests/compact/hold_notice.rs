use super::*;
use crate::bridge::compact::Quota;
use crate::bridge::partner_ops::handoff_ask::HANDOFF_DETAIL_RULES;

fn quota_low(_now: i64) -> (Quota, Option<String>) {
    (Quota::Known { five: 8.0, week: 90.0 }, None)
}
fn quota_unknown(_now: i64) -> (Quota, Option<String>) {
    (Quota::Unknown, Some("never_read".into()))
}

#[tokio::test]
async fn _3820_額度不夠不自動換班_夥伴本人收到一則_寫明原因與交接位置_不准自己換班() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 1);
    write_status(&r, Some(94.0), NOW + 60_000);
    r.ops.compact_round(true, 2, 80, quota_low).await;
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await, "給擁有者的提醒照舊：{:?}", r.log.recent());
    let told = r.env.told.lock().unwrap().clone();
    assert_eq!(told.len(), 1, "{told:?}");
    let (to, text) = &told[0];
    assert_eq!(to, "目標");
    assert!(text.starts_with("（收發室）你已壓縮 1 次，照設定該換手了，但這次不會自動換班：5 小時額度只剩 8%，額度用到 80% 以前才會自動換班。"), "{text}");
    assert!(text.contains("不要自己換班，等使用者按「換班接手」"), "{text}");
    assert!(text.contains(&format!("寫到 {}", r.handoff.join(HANDOFF_SUBDIR).display())), "{text}");
    assert!(text.ends_with(HANDOFF_DETAIL_RULES), "{text}");
    assert!(!text.contains("請把交接寫到"), "不是換班那一封：{text}");
    assert!(r.log.has("已告訴「目標」這次不會自動換班"), "{:?}", r.log.recent());
    assert!(r.terminated().is_empty() && r.launched().is_empty(), "沒有換班");
}

#[tokio::test]
async fn _3820_下一輪壓縮額度還是不夠_擁有者照收提醒_夥伴不再收() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 1);
    write_status(&r, Some(94.0), NOW + 60_000);
    r.ops.compact_round(true, 2, 80, quota_low).await;
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await);
    write_compacts(&r, 2);
    r.ops.compact_rewind_throttle();
    r.ops.compact_round(true, 2, 80, quota_low).await;
    assert!(wait_for(|| got.lock().unwrap().len() == 2).await, "第 3 輪擁有者照收：{:?}", r.log.recent());
    assert_eq!(r.env.told.lock().unwrap().len(), 1, "夥伴只收過第一則");
}

#[tokio::test]
async fn _3820_讀不到額度也告訴夥伴_原因寫讀不到() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 1);
    write_status(&r, Some(94.0), NOW + 60_000);
    r.ops.compact_round(true, 2, 80, quota_unknown).await;
    let told = r.env.told.lock().unwrap().clone();
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(told[0].1.contains("這次不會自動換班：讀不到額度，不確定夠不夠。"), "{}", told[0].1);
}

#[tokio::test]
async fn _3820_送不進夥伴視窗_原因寫進_log() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    r.env.tell_fails.store(true, Ordering::SeqCst);
    write_compacts(&r, 1);
    write_status(&r, Some(94.0), NOW + 60_000);
    r.ops.compact_round(true, 2, 80, quota_low).await;
    assert!(r.log.has("沒能告訴「目標」這次不會自動換班：投遞失敗"), "{:?}", r.log.recent());
}
