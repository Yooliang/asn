//! 退回重打的轉交：hook 在送出前整封核對（#2945 ①）。真的跑 run_hook，不開真的 claude。
//! 沒有走原文替換時，橋另存一份帶編號的全文（forward-full/<編號>）；模型重打的內容和它不同就擋，擋下＝沒送出。
use super::*;
use crate::bridge::forward_gate::{self, DenyKind};

const BODY: &str = "第一段 😀\n第二段：甲乙丙\n第三段\n第四段結尾";

fn call(msg: &str) -> String {
    json!({"tool_name": "SendMessage", "tool_input": {"to": "T-乙", "message": msg, "summary": "轉交 relay 來信"}}).to_string()
}

/// 跑 hook：回（放行與否, 退回理由或空字串）
fn gate(h: &H, msg: &str) -> (bool, String) {
    let (out, _) = forward_gate::run_hook(h.work.path(), &call(msg));
    match out {
        None => (true, String::new()),
        Some(o) => {
            let v: Value = serde_json::from_str(&o).unwrap();
            let allow = v["hookSpecificOutput"]["permissionDecision"] == "allow";
            (allow, v["hookSpecificOutput"]["permissionDecisionReason"].as_str().unwrap_or("").to_string())
        }
    }
}

/// 收進一封多行的信，回橋存的全文（含路徑行、第一行已補編號）
async fn rig() -> (H, String) {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({"body": BODY})));
    h.core.pull("test", T0).await;
    let (_, full) = h.core.fwd_probe(&uid(1)).expect("橋有存全文");
    (h, full)
}

fn lines_of(s: &str) -> usize {
    s.split('\n').count()
}

#[tokio::test]
async fn 整封一致放行_只差結尾換行也放行_外框會被拿掉() {
    let (h, full) = rig().await;
    assert!(full.lines().last().unwrap().starts_with("你與收發室的往來記錄在："), "最後一行是路徑行：{full}");
    assert_eq!(gate(&h, &full), (true, String::new()), "逐字一致");
    for tail in ["\n", "\n\n", "\r\n", "\r\n\r\n"] {
        assert_eq!(gate(&h, &format!("{full}{tail}")), (true, String::new()), "只差結尾換行：{tail:?}");
    }
    // 模型多帶了外框：前面的判斷會拿掉外框，核對的是拿掉之後的內容
    let (out, _) = forward_gate::run_hook(h.work.path(), &call(&format!("<<<MAIL\n{full}\nMAIL>>>")));
    let v: Value = serde_json::from_str(&out.unwrap()).unwrap();
    assert_eq!(v["hookSpecificOutput"]["permissionDecision"], "allow");
    assert_eq!(v["hookSpecificOutput"]["updatedInput"]["message"], json!(full));
}

#[tokio::test]
async fn 信尾整行不見_被擋_理由寫第一個不同的行號() {
    let (h, full) = rig().await;
    let n = lines_of(&full);
    let cut = full.rsplit_once('\n').unwrap().0.to_string();
    let (allow, why) = gate(&h, &cut);
    assert!(!allow);
    assert!(why.contains(&format!("從第 {n} 行開始不一樣")) && why.contains("逐字貼，不要改寫"), "{why}");
    assert_eq!(forward_gate::classify_deny(&why), Some(DenyKind::BodyMismatch));
}

#[tokio::test]
async fn 信尾代號被換_被擋() {
    let (h, full) = rig().await;
    let n = lines_of(&full);
    let (head, last) = full.rsplit_once('\n').unwrap();
    let swapped = format!("{head}\n{}", last.replace("p_", "p_9"));
    assert_ne!(swapped, full, "要真的換到東西（路徑行裡有夥伴代號）：{last}");
    let (allow, why) = gate(&h, &swapped);
    assert!(!allow && why.contains(&format!("從第 {n} 行開始不一樣")), "{why}");
}

#[tokio::test]
async fn 內文中段改一個字_被擋_行號指到那一行() {
    let (h, full) = rig().await;
    let at = full.split('\n').position(|l| l.contains("第三段")).unwrap() + 1;
    let (allow, why) = gate(&h, &full.replace("第三段", "第三殷"));
    assert!(!allow && why.contains(&format!("從第 {at} 行開始不一樣")), "{why}");
    assert!(why.contains(&format!("原信共 {} 行", lines_of(&full))), "{why}");
}

#[tokio::test]
async fn 被擋下就是沒送出_信仍在轉交中_沒有_ack_連三次同類會換輪() {
    let (mut h, full) = rig().await;
    let (_, why) = gate(&h, &full.replace("第三段", "第三殷"));
    for i in 0..3u64 {
        let tid = format!("toolu_f{i}");
        let c = json!({"type": "assistant", "message": {"model": "claude-haiku", "content": [{"type": "tool_use", "id": tid, "name": "SendMessage", "input": {"to": "T-乙", "message": "x", "summary": "s"}}]}});
        let r = json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "is_error": true, "content": format!("PreToolUse:SendMessage hook blocking error: {why}")}]}});
        h.core.on_worker_line(WorkerLine::Line(c.to_string()), T0 + 1 + i).await;
        h.core.on_worker_line(WorkerLine::Line(r.to_string()), T0 + 1 + i).await;
        if i < 2 {
            assert!(!h.sink.killed.load(Ordering::SeqCst), "第 {} 次還不換", i + 1);
        }
    }
    assert!(h.sink.killed.load(Ordering::SeqCst), "同類連 3 次：換新 worker");
    assert!(h.core.log.has("reason=body_mismatch count=3"));
    assert_eq!(h.core.pending.len(), 1);
    assert_eq!(h.core.pending[0].state, State::Forwarding, "沒送出：還在轉交中");
    assert!(!h.fr.acked().contains(&uid(1)) && !h.core.log.has("forwarded id="), "沒有 SENT、沒有 ack");
    assert!(h.fr.wait_notices().iter().any(|b| b["detail"] == "head_mismatch"), "通知後台用既有的原因代號：{:?}", h.fr.wait_notices());
}

#[tokio::test]
async fn 全文檔不當成原文替換_inflight_沒有_body_欄位_結束後清掉() {
    let (mut h, _) = rig().await;
    let f = h.work.path().join(forward_gate::FULL_DIR).join(uid(1));
    assert!(f.exists(), "全文檔存在");
    assert!(!h.work.path().join(forward_gate::BODY_DIR).exists(), "沒有 forward-body：worker 提示詞的分流看 inflight 的 body 欄位");
    let flight = forward_gate::read_inflight(h.work.path()).unwrap();
    assert!(flight.get(&uid(1)).unwrap().body.is_none());
    worker_ok(&mut h.core, &uid(1), T0 + 5).await;
    assert!(!f.exists(), "送出後清掉");
}

#[tokio::test]
async fn 轉交逾時沒走到_sent_全文檔也清掉() {
    let (mut h, _) = rig().await;
    let f = h.work.path().join(forward_gate::FULL_DIR).join(uid(1));
    assert!(f.exists());
    h.core.tick(T0 + 300_000).await;
    assert!(!f.exists(), "不堆積");
}

#[tokio::test]
async fn 沒有全文檔時照舊只核對第一行_讀不到不誤擋() {
    let (h, full) = rig().await;
    std::fs::remove_file(h.work.path().join(forward_gate::FULL_DIR).join(uid(1))).unwrap();
    assert_eq!(gate(&h, &format!("{full}\n多的一行")), (true, String::new()));
}

#[tokio::test]
async fn 原文替換生效時_不存全文檔_hook_走原有的換原文流程() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.cfg.forward_exact = true;
    h.core.cfg.forward_exact_unverified = true;
    h.core.cfg.forward_hook = true;
    h.fr.put(mail(1, json!({"body": BODY})));
    h.core.pull("test", T0).await;
    assert!(!h.work.path().join(forward_gate::FULL_DIR).exists());
    let (_, full) = h.core.fwd_probe(&uid(1)).unwrap();
    let (out, _) = forward_gate::run_hook(h.work.path(), &call(&forward_gate::placeholder_line(&uid(1))));
    let v: Value = serde_json::from_str(&out.unwrap()).unwrap();
    assert_eq!(v["hookSpecificOutput"]["updatedInput"]["message"], json!(full));
}

#[test]
fn 整封不一致的理由分到自己的類_通知後台沿用既有代號() {
    assert_eq!(forward_gate::classify_deny("訊息內容和原信不一致：從第 3 行開始不一樣"), Some(DenyKind::BodyMismatch));
    assert_eq!(DenyKind::BodyMismatch.code(), "body_mismatch");
    assert_eq!(DenyKind::BodyMismatch.notice_code(), "head_mismatch");
}

#[tokio::test]
async fn _9005_橋交出去的新格式_原樣放行_標頭或內文被改都擋() {
    let (id, text) = ("11111111-2222-3333-4444-555555555555", crate::bridge::mail::frame::sample("夥伴的信"));
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.fwd_hand(id, "T-乙", &text).unwrap();
    assert_eq!(h.core.fwd_probe(id).unwrap().1, text, "新格式本來就有編號，不另外補");
    assert_eq!(gate(&h, &text), (true, String::new()));
    for (from, to, kind) in [("信任等級：member", "信任等級：owner", DenyKind::HeadMismatch), ("收到", "改過", DenyKind::BodyMismatch)] {
        let (allow, why) = gate(&h, &text.replacen(from, to, 1));
        assert_eq!((allow, forward_gate::classify_deny(&why)), (false, Some(kind)), "{why}");
    }
}
