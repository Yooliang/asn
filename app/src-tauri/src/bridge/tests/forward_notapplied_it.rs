//! 改寫沒套上之後的兩個補測（#2945）：
//! ①「改走退回重打」的那一封，即使原文替換已恢復（重測通過）或強制開著，之後內容不符被擋到上限仍會改交短版（看這一封的實際模式，不看全域旗標）；
//! ②沒套上時舊的已套用紀錄與通過紀錄都要清掉，重測通過前原文替換不能恢復、也不震盪。
use super::forward_reselftest_it::{not_applied, on, rig, selftest_round, set_fake};
use super::*;
use crate::bridge::core::short_fwd::SHORT_LINE;
use crate::bridge::forward_gate;
use crate::bridge::forward_selftest::Outcome;

async fn mismatch3(h: &mut H, n: u32, now: u64) {
    let (to, text) = h.core.fwd_probe(&uid(n)).unwrap();
    let msg = format!("{}\n改過的內容", crate::bridge::mail::frame::head_of(&text).unwrap_or_else(|| text.split('\n').next().unwrap().to_string()));
    for i in 0..3 {
        let tid = format!("toolu_m{n}_{now}_{i}");
        let call = json!({"type": "assistant", "message": {"model": "claude-haiku", "content": [{"type": "tool_use", "id": tid, "name": "SendMessage", "input": {"to": to, "message": msg, "summary": "s"}}]}});
        let result = json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "is_error": true, "content": "PreToolUse:SendMessage hook blocking error: 訊息內容和原信不一致：從第 2 行開始不一樣"}]}});
        h.core.on_worker_line(WorkerLine::Line(call.to_string()), now).await;
        h.core.on_worker_line(WorkerLine::Line(result.to_string()), now).await;
    }
}

fn is_short(h: &H, n: u32) -> bool {
    h.core.fwd_probe(&uid(n)).unwrap().1.contains(SHORT_LINE)
}

#[tokio::test]
async fn 改走退回重打的那一封_重測通過恢復原文替換之後_內容不符仍可改交短版() {
    let (mut h, _n) = rig(vec![Outcome::Passed("ok".into()), Outcome::Passed("again".into())]).await;
    h.fr.put(mail(1, json!({"body": "第一封內文"})));
    h.fr.put(mail(2, json!({"body": "第二封內文"})));
    h.core.pull("test", T0 + 10).await;
    not_applied(&mut h, 1, T0 + 20).await; // 第 1 封沒套上：改走退回重打
    selftest_round(&mut h, T0 + 30).await;
    assert!(h.core.test_exact_active(), "重測通過：全域原文替換恢復");
    mismatch3(&mut h, 1, T0 + 40).await;
    assert!(is_short(&h, 1), "這一封看的是自己的模式（退回重打）：可以改交短版");
    assert!(h.core.log.has(&format!("short-forward id={}", uid(1))));
    // 對照：恢復後仍走原文替換的第 2 封，守衛照舊不切
    mismatch3(&mut h, 2, T0 + 50).await;
    assert!(!is_short(&h, 2), "原文替換生效中的那一封不切短版");
}

#[tokio::test]
async fn 改走退回重打的那一封_強制生效時_內容不符仍可改交短版() {
    let mut h = frame_mail_it::old_harness(&[("T-乙", "idle")]).await;
    on(&mut h, true); // ASN_FORWARD_EXACT_UNVERIFIED=1
    let _n = set_fake(&mut h, vec![Outcome::Passed("ok".into())]);
    h.fr.put(mail(1, json!({"body": "第一封內文"})));
    h.fr.put(mail(2, json!({"body": "第二封內文"})));
    h.core.pull("test", T0).await;
    assert!(h.core.test_exact_active(), "強制生效");
    not_applied(&mut h, 1, T0 + 20).await;
    assert!(h.core.log.has("selftest is off or forced"));
    assert!(h.core.test_exact_active(), "全域仍然生效");
    mismatch3(&mut h, 1, T0 + 40).await;
    assert!(is_short(&h, 1), "這一封改走退回重打：可以改交短版");
    mismatch3(&mut h, 2, T0 + 50).await;
    assert!(!is_short(&h, 2), "強制生效中仍走原文替換的那一封不切");
}

/// 正常流程裡，收到 SENT 時一般的清理會先把這一封的舊紀錄清掉；直接走「改寫沒套上」的處理，看它自己有沒有清
#[tokio::test]
async fn 改寫沒套上的處理自己會清掉這一封的舊已套用紀錄與內文檔() {
    let (mut h, _n) = rig(vec![Outcome::Passed("ok".into())]).await;
    h.fr.put(mail(1, json!({"body": "內文"})));
    h.core.pull("test", T0 + 10).await;
    assert!(h.work.path().join(forward_gate::BODY_DIR).join(uid(1)).exists(), "一開始走原文替換");
    forward_gate::write_applied(h.work.path(), &uid(1), "舊紀錄").unwrap();
    h.core.test_rewrite_failed(&uid(1));
    assert!(forward_gate::read_applied(h.work.path(), &uid(1)).is_none(), "舊的已套用紀錄被清掉");
    assert!(!h.work.path().join(forward_gate::BODY_DIR).join(uid(1)).exists(), "內文檔被清掉");
}

#[tokio::test]
async fn 沒套上時清掉舊的已套用紀錄與通過紀錄_重測通過前不恢復_恢復後不震盪() {
    let (mut h, n) = rig(vec![Outcome::Passed("ok".into()), Outcome::Passed("again".into())]).await;
    h.fr.put(mail(1, json!({"body": "內文"})));
    h.core.pull("test", T0 + 10).await;
    let record = h.work.path().join(crate::bridge::forward_selftest::SELFTEST_FILE);
    std::fs::write(&record, r#"{"claude":"9.9.9","asn":"x"}"#).unwrap();
    forward_gate::write_applied(h.work.path(), &uid(1), "過期的舊紀錄").unwrap(); // 舊的已套用紀錄（雜湊對不上）
    not_applied(&mut h, 1, T0 + 20).await;
    assert!(h.core.log.has("forward-not-applied id="));
    assert!(forward_gate::read_applied(h.work.path(), &uid(1)).is_none(), "舊的已套用紀錄被清掉");
    assert!(!record.exists(), "通過紀錄被清掉：重測才會真的跑探針");
    assert!(!h.core.test_exact_active(), "重測通過前不恢復");
    selftest_round(&mut h, T0 + 30).await;
    assert_eq!(n.load(Ordering::SeqCst), 2, "重測了一次");
    assert!(h.core.test_exact_active(), "通過才恢復");
    for k in 1..=5u64 {
        selftest_round(&mut h, T0 + 30 + k * 60_000).await;
    }
    assert_eq!(n.load(Ordering::SeqCst), 2, "恢復後不再重測、不震盪");
    assert!(h.core.test_exact_active());
}
