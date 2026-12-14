//! 改寫沒套上（not-applied）就立刻重測原文替換的自我測試（#2945）：Claude 換版後 hook 的改寫失效時，
//! 不等一小時；沒套上的那一封走退回重打，重測通過才恢復原文替換。假後端、假 worker、假自我測試，全是假資料。
use super::*;
use crate::bridge::forward_gate;
use crate::bridge::forward_selftest::Outcome;
use std::sync::atomic::AtomicU32;

pub(super) fn on(h: &mut H, forced: bool) {
    h.core.cfg.forward_exact = true;
    h.core.cfg.forward_exact_unverified = forced;
    h.core.cfg.forward_hook = true;
}

/// 假自我測試：依序回這些結果（最後一個重複），數呼叫次數
pub(super) fn set_fake(h: &mut H, outs: Vec<Outcome>) -> Arc<AtomicU32> {
    let n = Arc::new(AtomicU32::new(0));
    let n2 = n.clone();
    h.core.test_set_selftest(move |_: &str, _: &std::path::Path| {
        let i = n2.fetch_add(1, Ordering::SeqCst) as usize;
        (Some("9.9.9".to_string()), outs[i.min(outs.len() - 1)].clone())
    });
    n
}

pub(super) async fn selftest_round(h: &mut H, now: u64) {
    h.core.tick(now).await;
    for _ in 0..400 {
        if !h.core.test_selftest_busy() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        h.core.tick(now).await;
    }
}

/// worker 照佔位行送了，但 hook 的改寫沒套上（沒有已套用紀錄）
pub(super) async fn not_applied(h: &mut H, n: u32, now: u64) {
    let id = uid(n);
    let (to, _) = h.core.fwd_probe(&id).unwrap();
    let placeholder = forward_gate::placeholder_line(&id);
    for l in ok_send_lines(&format!("toolu_{id}"), &to, &placeholder) {
        h.core.on_worker_line(l, now).await;
    }
    h.core.on_worker_line(res(&format!("SENT {id}")), now).await;
}

pub(super) async fn rig(outs: Vec<Outcome>) -> (H, Arc<AtomicU32>) {
    let mut h = harness(&[("T-乙", "idle")]).await;
    on(&mut h, false);
    let n = set_fake(&mut h, outs);
    selftest_round(&mut h, T0).await; // 通過：原文替換生效
    assert!(h.core.test_exact_active());
    assert_eq!(n.load(Ordering::SeqCst), 1);
    (h, n)
}

#[tokio::test]
async fn 偵測到沒套上_立刻標成未驗證_馬上重測_沒套上的那一封走退回重打() {
    let (mut h, n) = rig(vec![Outcome::Passed("ok".into()), Outcome::Passed("again".into())]).await;
    std::fs::write(h.work.path().join(crate::bridge::forward_selftest::SELFTEST_FILE), r#"{"claude":"9.9.9","asn":"x"}"#).unwrap();
    h.fr.put(mail(1, json!({"body": "第二行內文\n第三行"})));
    h.core.pull("test", T0 + 10).await;
    assert!(h.work.path().join(forward_gate::BODY_DIR).join(uid(1)).exists(), "一開始走原文替換");
    not_applied(&mut h, 1, T0 + 20).await;
    assert!(h.core.log.has("forward-not-applied id="));
    assert!(!h.core.test_exact_active(), "立刻標成未驗證，原文替換不生效");
    assert!(!h.work.path().join(crate::bridge::forward_selftest::SELFTEST_FILE).exists(), "通過紀錄作廢，重測才會真的跑探針");
    assert!(h.core.log.has("rerunning the selftest now"));
    // 沒套上的這一封：在退回重打路徑重送，不再走原文替換
    assert_eq!(h.said().len(), 2, "重送一次");
    let last = h.said().last().cloned().unwrap();
    assert!(last.contains("<<<MAIL\n") && last.contains("第二行內文"), "整封交給 worker：{last}");
    assert!(h.work.path().join(forward_gate::FULL_DIR).join(uid(1)).exists(), "整封核對用的全文檔存在");
    assert!(!h.work.path().join(forward_gate::BODY_DIR).join(uid(1)).exists(), "不寫（也不留）forward-body");
    assert!(forward_gate::read_inflight(h.work.path()).unwrap().get(&uid(1)).unwrap().body.is_none());
    // 馬上重測（離上一次測試只過了 20 毫秒，不等一小時）：通過就恢復
    selftest_round(&mut h, T0 + 30).await;
    assert_eq!(n.load(Ordering::SeqCst), 2, "立刻重跑了一次");
    assert!(h.core.test_exact_active(), "重測通過：恢復原文替換");
    h.fr.put(mail(2, json!({"body": "下一封"})));
    h.core.pull("test", T0 + 40).await;
    assert!(h.work.path().join(forward_gate::BODY_DIR).join(uid(2)).exists(), "之後的信又走原文替換");
}

#[tokio::test]
async fn 重測期間連續偵測不重複觸發_已經未驗證就不重設() {
    let (mut h, n) = rig(vec![Outcome::Passed("ok".into()), Outcome::Failed("內容不同".into())]).await;
    h.fr.put(mail(1, json!({})));
    h.fr.put(mail(2, json!({})));
    h.core.pull("test", T0 + 10).await;
    not_applied(&mut h, 1, T0 + 20).await;
    not_applied(&mut h, 2, T0 + 21).await; // 同時還在途的另一封也沒套上
    assert!(h.core.log.has("already unverified"), "第二封只走退回重打，不再重設");
    assert_eq!(h.core.log.count("rerunning the selftest now"), 1);
    assert!(h.work.path().join(forward_gate::FULL_DIR).join(uid(2)).exists());
    selftest_round(&mut h, T0 + 30).await;
    assert_eq!(n.load(Ordering::SeqCst), 2, "兩封只重測一次");
}

#[tokio::test]
async fn 重測沒過維持退回_一小時等待期內再偵測也不提早重測_滿一小時才再試() {
    let (mut h, n) = rig(vec![Outcome::Passed("ok".into()), Outcome::Failed("內容不同".into()), Outcome::Passed("later".into())]).await;
    h.fr.put(mail(1, json!({})));
    h.fr.put(mail(2, json!({}))); // 兩封都還在途、都走原文替換
    h.core.pull("test", T0 + 10).await;
    not_applied(&mut h, 1, T0 + 20).await;
    selftest_round(&mut h, T0 + 30).await;
    assert_eq!(n.load(Ordering::SeqCst), 2);
    assert!(!h.core.test_exact_active() && h.core.log.has("selftest FAILED"), "沒過：維持退回");
    // 等待期內在途的另一封也沒套上：不重設重測時間
    not_applied(&mut h, 2, T0 + 50).await;
    assert!(h.core.log.has("already unverified"));
    selftest_round(&mut h, T0 + 600_000).await;
    assert_eq!(n.load(Ordering::SeqCst), 2, "一小時內不重測");
    selftest_round(&mut h, T0 + 30 + 3_600_000).await;
    assert_eq!(n.load(Ordering::SeqCst), 3, "滿一小時照現有規則再試");
    assert!(h.core.test_exact_active(), "這次通過就恢復");
}

#[tokio::test]
async fn 剛重測通過的十分鐘內_別封的沒套上不再觸發重測() {
    let (mut h, n) = rig(vec![Outcome::Passed("ok".into())]).await;
    h.fr.put(mail(1, json!({})));
    h.fr.put(mail(2, json!({})));
    h.core.pull("test", T0 + 10).await;
    not_applied(&mut h, 1, T0 + 20).await;
    selftest_round(&mut h, T0 + 30).await;
    assert!(h.core.test_exact_active() && n.load(Ordering::SeqCst) == 2);
    not_applied(&mut h, 2, T0 + 60_000).await; // 重測通過後一分鐘，舊信又沒套上
    assert!(h.core.test_exact_active(), "不再標成未驗證");
    assert!(h.core.log.has("not retesting again"));
    selftest_round(&mut h, T0 + 61_000).await;
    assert_eq!(n.load(Ordering::SeqCst), 2);
    assert!(h.work.path().join(forward_gate::FULL_DIR).join(uid(2)).exists(), "這一封仍走退回重打");
}

#[tokio::test]
async fn 強制生效時沒有自我測試_只有這一封走退回重打() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    on(&mut h, true);
    let n = set_fake(&mut h, vec![Outcome::Passed("ok".into())]);
    h.fr.put(mail(1, json!({"body": "第二行"})));
    h.core.pull("test", T0).await;
    not_applied(&mut h, 1, T0 + 20).await;
    assert!(h.core.log.has("selftest is off or forced"));
    assert!(h.core.test_exact_active(), "強制生效照舊");
    assert!(h.said().last().unwrap().contains("<<<MAIL\n"), "這一封走退回重打");
    selftest_round(&mut h, T0 + 30).await;
    assert_eq!(n.load(Ordering::SeqCst), 0, "不跑自我測試");
}
