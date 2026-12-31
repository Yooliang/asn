use super::*;

async fn rig() -> H {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.cfg.forward_hook = true;
    h
}

async fn line(h: &mut H, v: Value, now: u64) {
    h.core.on_worker_line(WorkerLine::Line(v.to_string()), now).await;
}

async fn turn_start(h: &mut H, now: u64) {
    line(h, json!({"type": "system", "subtype": "init"}), now).await;
}

async fn failed_call(h: &mut H, n: u32, why: &str, now: u64) {
    let (to, text) = h.core.fwd_probe(&uid(n)).unwrap();
    line(h, json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "toolu_f", "name": "SendMessage", "input": {"to": to, "message": text, "summary": "s"}}]}}), now).await;
    line(h, json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "toolu_f", "is_error": true, "content": why}]}}), now).await;
}

fn sent_to_w(h: &H, t: u64) {
    let d = h.work.path().join("sent");
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join(crate::bridge::core::sent_mark_name("T-乙", "W", "")), t.to_string()).unwrap();
}

fn handed(h: &H, n: u32) -> usize {
    h.said().iter().filter(|s| s.contains(&format!("id={} to=", uid(n)))).count()
}

async fn give(h: &mut H, now: u64) {
    h.fr.put(mail(1, json!({"body": "內文"})));
    h.core.pull("test", now).await;
    assert_eq!(handed(h, 1), 1);
}

#[tokio::test]
async fn 收發室一輪結束沒有寄出_同一封再交一次_寄成功就照常() {
    let mut h = rig().await;
    give(&mut h, T0).await;
    turn_start(&mut h, T0 + 10).await;
    h.core.on_worker_line(res("好的，我知道了"), T0 + 20).await;
    assert_eq!(handed(&h, 1), 2, "{:?}", h.said());
    assert!(!h.fr.acked().contains(&uid(1)));
    turn_start(&mut h, T0 + 30).await;
    worker_ok(&mut h.core, &uid(1), T0 + 40).await;
    assert_eq!(h.core.pending[0].state, State::Waiting);
    assert!(h.fr.acked().contains(&uid(1)));
    assert_eq!(handed(&h, 1), 2, "寄成功就不再交");
}

#[tokio::test]
async fn 說寄了但工具沒成功_也再交一次() {
    let mut h = rig().await;
    give(&mut h, T0).await;
    turn_start(&mut h, T0 + 10).await;
    failed_call(&mut h, 1, "message must not be empty", T0 + 20).await;
    h.core.on_worker_line(res(&format!("SENT {}", uid(1))), T0 + 30).await;
    assert_eq!(handed(&h, 1), 2);
}

#[tokio::test]
async fn 只多交一次_還是沒寄出就等逾時通知寄件人() {
    let mut h = rig().await;
    give(&mut h, T0).await;
    for i in 1..4 {
        turn_start(&mut h, T0 + i * 100).await;
        h.core.on_worker_line(res("好"), T0 + i * 100 + 50).await;
    }
    assert_eq!(handed(&h, 1), 2);
    sent_to_w(&h, T0 + 5_000);
    h.core.tick(T0 + 200_000).await;
    assert!(h.core.pending.is_empty());
    assert!(h.fr.sent().iter().any(|b| b["body"].as_str().unwrap_or("").contains("收發室沒有完成轉交")), "收件的夥伴只是回了別封信，不能當成這封也到了：{:?}", h.fr.sent());
}

#[tokio::test]
async fn 交出去之前就開始的那一輪結束_不重交() {
    let mut h = rig().await;
    turn_start(&mut h, T0).await;
    give(&mut h, T0 + 10).await;
    h.core.on_worker_line(res("上一輪的話"), T0 + 20).await;
    assert_eq!(handed(&h, 1), 1);
}

#[tokio::test]
async fn 被轉交核對擋下_說轉交失敗_都照原本的流程_不重交() {
    let mut h = rig().await;
    give(&mut h, T0).await;
    turn_start(&mut h, T0 + 10).await;
    failed_call(&mut h, 1, "PreToolUse:SendMessage hook blocking error: 訊息內容和原信不一致：從第 2 行開始不一樣", T0 + 20).await;
    h.core.on_worker_line(res("好"), T0 + 30).await;
    assert_eq!(handed(&h, 1), 1, "擋下的由換一輪對話那套處理");

    let mut h = rig().await;
    give(&mut h, T0).await;
    turn_start(&mut h, T0 + 10).await;
    h.core.on_worker_line(res(&format!("FAIL {} 找不到視窗", uid(1))), T0 + 20).await;
    assert_eq!(handed(&h, 1), 1);
    assert!(h.core.pending.is_empty());
}

#[tokio::test]
async fn 呼叫過但沒等到結果_對方已經寄信來_照舊當成有到() {
    let mut h = rig().await;
    give(&mut h, T0).await;
    turn_start(&mut h, T0 + 10).await;
    let (to, text) = h.core.fwd_probe(&uid(1)).unwrap();
    let call = ok_send_lines("toolu_x", &to, &text).remove(0);
    h.core.on_worker_line(call, T0 + 20).await;
    h.core.on_worker_line(res("好"), T0 + 30).await;
    assert_eq!(handed(&h, 1), 1, "可能已經寄到，不重交");
    sent_to_w(&h, T0 + 5_000);
    h.core.tick(T0 + 200_000).await;
    assert!(h.core.pending.is_empty());
    assert!(!h.fr.sent().iter().any(|b| b["body"].as_str().unwrap_or("").contains("收發室沒有完成轉交")));
}

#[tokio::test]
async fn 沒有轉交核對的電腦_行為不變() {
    let mut h = rig().await;
    h.core.cfg.forward_hook = false;
    give(&mut h, T0).await;
    turn_start(&mut h, T0 + 10).await;
    h.core.on_worker_line(res("好"), T0 + 20).await;
    assert_eq!(handed(&h, 1), 1);
}
