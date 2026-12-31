use super::room_net_it::dead;
use super::rooms_launch::{rmsg, room};
use super::*;

const MIN: u64 = 60_000;

async fn rig(only: &str) -> H {
    let mut h = harness(&[(only, "idle")]).await;
    h.core.cfg.forward_hook = true;
    h
}

async fn offline_tick(h: &mut H, at: u64) {
    let live = std::mem::replace(&mut h.core.relay, dead());
    h.core.tick(at).await;
    h.core.relay = live;
}

async fn later(h: &mut H, from: u64, minutes: u64) {
    for i in 1..=minutes {
        h.core.tick(from + i * MIN).await;
        h.core.pull("test", from + i * MIN + 1).await;
    }
}

fn handed(h: &H, id: &str) -> usize {
    h.said().iter().filter(|s| s.contains(id)).count()
}

fn bodies(h: &H) -> Vec<String> {
    h.fr.sent().iter().map(|m| m["body"].as_str().unwrap_or("").to_string()).collect()
}

fn posts(h: &H) -> Vec<String> {
    h.fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].as_str().unwrap_or("").to_string()).collect()
}

async fn reboot(h: &mut H, now: u64) {
    h.core.flush();
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), now);
    h.core.cfg.forward_hook = true;
    h.core.refresh_roster(now).await;
}

async fn call(h: &mut H, id: &str, now: u64) {
    let (to, text) = h.core.fwd_probe(id).unwrap();
    let call = json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "toolu_c", "name": "SendMessage", "input": {"to": to, "message": text, "summary": "s"}}]}});
    h.core.on_worker_line(WorkerLine::Line(call.to_string()), now).await;
}

#[tokio::test]
async fn 還沒送進視窗就斷線_接回再交一次_送到才收走() {
    let mut h = rig("T-乙").await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0).await;
    offline_tick(&mut h, T0 + 121_000).await;
    assert!(h.core.pending.is_empty() && h.core.outbox_ids().is_empty() && h.core.test_ack_retry().is_empty());
    assert!(h.core.retry_due(T0 + 121_000), "一接回就再拉一次");
    h.core.pull("test", T0 + 122_000).await;
    assert_eq!(handed(&h, &uid(1)), 2);
    assert!(h.fr.acked().is_empty());
    worker_ok(&mut h.core, &uid(1), T0 + 123_000).await;
    later(&mut h, T0 + 123_000, 3).await;
    assert_eq!((handed(&h, &uid(1)), h.fr.acked(), bodies(&h)), (2, vec![uid(1)], vec![]));
}

#[tokio::test]
async fn 還沒送進視窗的信_只再交一次_又斷線就留著說明() {
    let mut h = rig("T-乙").await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0).await;
    offline_tick(&mut h, T0 + 121_000).await;
    h.core.pull("test", T0 + 122_000).await;
    offline_tick(&mut h, T0 + 250_000).await;
    later(&mut h, T0 + 250_000, 5).await;
    assert_eq!((handed(&h, &uid(1)), h.fr.acked()), (2, vec![uid(1)]));
    assert_eq!(bodies(&h), ["轉交給 T-乙 逾時（收發室沒有完成轉交）"]);
}

#[tokio::test]
async fn 可能已經送進視窗的信_不再交_說明留著補寄一次() {
    let mut h = rig("T-乙").await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0).await;
    call(&mut h, &uid(1), T0 + 1_000).await;
    offline_tick(&mut h, T0 + 121_000).await;
    assert_eq!(h.core.outbox_ids().len(), 1);
    reboot(&mut h, T0 + 125_000).await;
    later(&mut h, T0 + 125_000, 5).await;
    assert_eq!((handed(&h, &uid(1)), h.fr.acked()), (1, vec![uid(1)]));
    assert_eq!(bodies(&h), ["轉交給 T-乙 逾時（收發室沒有完成轉交）"]);
}

#[tokio::test]
async fn 做不完的說明寄不出去_留著_接回來以那位夥伴的名義寄一次() {
    let mut h = rig("T-乙").await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0).await;
    let live = std::mem::replace(&mut h.core.relay, dead());
    let before = h.said().len();
    h.core.on_worker_line(res(&format!("FAIL {} 視窗關了", uid(1))), T0 + 1_000).await;
    assert!(!h.said()[before..].iter().any(|s| s.contains("自動重寄")), "說明是收發室寫的，不用告訴視窗");
    h.core.relay = live;
    later(&mut h, T0 + 1_000, 5).await;
    let sent = h.fr.sent();
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!((&sent[0]["from_agent"], &sent[0]["reply_to"]), (&json!("T-乙"), &json!(uid(1))));
    assert!(sent[0]["body"].as_str().unwrap().contains("轉交給 T-乙 失敗：視窗關了"), "{sent:?}");
    assert_eq!((h.core.outbox_ids().len(), h.fr.acked()), (0, vec![uid(1)]));
}

#[tokio::test]
async fn 說明被後台明確拒絕_不留著() {
    let mut h = rig("T-乙").await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0).await;
    h.fr.st.lock().unwrap().send_fail_reply_to = vec![uid(1)];
    h.core.on_worker_line(res(&format!("FAIL {} 視窗關了", uid(1))), T0 + 1_000).await;
    assert_eq!((h.core.outbox_ids().len(), h.fr.acked()), (0, vec![uid(1)]));
}

fn ask(h: &H, seqs: &[u64]) {
    let msgs = seqs.iter().map(|s| rmsg(*s, json!({"forMe": {"T-視窗甲": true}, "body": format!("點名-{s}")}))).collect();
    h.fr.st.lock().unwrap().rooms = vec![room(msgs, json!([{"member": "T~T-視窗甲", "read_seq": 1}]))];
}

fn named(h: &H, seq: u64) -> usize {
    h.said().iter().filter(|s| s.contains(&format!("\n點名-{seq}\n"))).count()
}

async fn two_asked() -> H {
    let mut h = rig("T-視窗甲").await;
    ask(&h, &[2, 3]);
    h.core.pull("test", T0).await;
    let first = h.core.pending[0].id.clone();
    worker_ok(&mut h.core, &first, T0 + 1_000).await;
    assert_eq!((named(&h, 2), named(&h, 3)), (1, 1));
    h
}

#[tokio::test]
async fn 群組點名還沒送進視窗就斷線_接回只補那一則() {
    let mut h = two_asked().await;
    offline_tick(&mut h, T0 + 121_000).await;
    h.core.pull("test", T0 + 122_000).await;
    assert_eq!((named(&h, 2), named(&h, 3)), (1, 2));
    let again = h.core.pending.iter().find(|p| p.state == State::Forwarding).unwrap().id.clone();
    worker_ok(&mut h.core, &again, T0 + 123_000).await;
    later(&mut h, T0 + 123_000, 5).await;
    assert_eq!((named(&h, 2), named(&h, 3), posts(&h)), (1, 2, vec![]));
}

#[tokio::test]
async fn 群組點名可能已經送進視窗_斷線時的說明留著補貼一次() {
    let mut h = rig("T-視窗甲").await;
    ask(&h, &[2]);
    h.core.pull("test", T0).await;
    let id = h.core.pending[0].id.clone();
    call(&mut h, &id, T0 + 1_000).await;
    offline_tick(&mut h, T0 + 121_000).await;
    assert_eq!(h.core.room_outbox_len(), 1);
    later(&mut h, T0 + 121_000, 5).await;
    let got = posts(&h);
    assert_eq!((named(&h, 2), got.len()), (1, 1), "{got:?}");
    assert!(got[0].contains("可能沒有轉交給 T-視窗甲"), "{got:?}");
}

#[tokio::test]
async fn 群組點名正在轉交時重開_只再交那一則() {
    let mut h = two_asked().await;
    reboot(&mut h, T0 + 10_000).await;
    h.core.pull("test", T0 + 11_000).await;
    assert_eq!((named(&h, 2), named(&h, 3)), (1, 2));
    let again = h.core.pending.iter().find(|p| p.state == State::Forwarding).unwrap().id.clone();
    worker_ok(&mut h.core, &again, T0 + 12_000).await;
    reboot(&mut h, T0 + 20_000).await;
    later(&mut h, T0 + 20_000, 3).await;
    assert_eq!((named(&h, 2), named(&h, 3)), (1, 2), "送到以後再重開就不再交");
}

#[tokio::test]
async fn 群組點名轉交時關機兩天_開機後照樣交() {
    let mut h = two_asked().await;
    reboot(&mut h, T0 + 2 * 86_400_000).await;
    h.core.pull("test", T0 + 2 * 86_400_000 + 1).await;
    assert_eq!((named(&h, 2), named(&h, 3)), (1, 2));
}

#[tokio::test]
async fn 群組點名剛送進視窗就重開_不交兩次() {
    let mut h = rig("T-視窗甲").await;
    ask(&h, &[2]);
    h.core.pull("test", T0).await;
    let id = h.core.pending[0].id.clone();
    let applied = h.work.path().join(crate::bridge::forward_gate::APPLIED_DIR);
    std::fs::create_dir_all(&applied).unwrap();
    std::fs::write(applied.join(&id), "hash").unwrap();
    reboot(&mut h, T0 + 10_000).await;
    assert_eq!((h.core.pending[0].id.as_str(), h.core.pending[0].state), (id.as_str(), State::Waiting));
    later(&mut h, T0 + 10_000, 3).await;
    assert_eq!(named(&h, 2), 1);
}

async fn looked_first() -> H {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0).await;
    h.core.on_worker_line(res(&reply_block("T-乙", "收到，我先查")), T0 + 1_000).await;
    h.core.tick(T0 + 601_000).await;
    h
}

#[tokio::test]
async fn 先回我先查_結果出來時斷線_結果留著補寄() {
    let mut h = looked_first().await;
    let live = std::mem::replace(&mut h.core.relay, dead());
    h.core.on_worker_line(res(&reply_block("T-乙", "查好了：報價是 3 萬")), T0 + 700_000).await;
    assert_eq!(h.core.outbox_ids().len(), 1);
    h.core.relay = live;
    later(&mut h, T0 + 700_000, 5).await;
    let got = bodies(&h);
    assert_eq!(got.len(), 2, "{got:?}");
    assert!(got[1].ends_with("查好了：報價是 3 萬"), "{got:?}");
}

#[tokio::test]
async fn 先回我先查_很長的結果切成兩則寄_被拒時告訴視窗() {
    let mut h = looked_first().await;
    h.core.on_worker_line(res(&reply_block("T-乙", &"字".repeat(25_000))), T0 + 700_000).await;
    let long: Vec<usize> = bodies(&h)[1..].iter().map(|b| b.encode_utf16().count()).collect();
    assert_eq!(long.len(), 2);
    assert!(long.iter().all(|n| *n <= 20_000), "{long:?}");

    let mut h = looked_first().await;
    h.fr.st.lock().unwrap().send_fail_reply_to = vec![uid(1)];
    let before = h.said().len();
    h.core.on_worker_line(res(&reply_block("T-乙", "結果")), T0 + 700_000).await;
    assert!(h.said()[before..].iter().any(|s| s.contains("你剛才的回信沒有寄出去")));
}

#[tokio::test]
async fn 視窗已經收下的紀錄還在_斷線也不再交() {
    let mut h = rig("T-乙").await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0).await;
    crate::bridge::forward_gate::write_applied(h.work.path(), &uid(1), "收下了").unwrap();
    offline_tick(&mut h, T0 + 121_000).await;
    assert_eq!(h.core.outbox_ids().len(), 1);
    later(&mut h, T0 + 121_000, 5).await;
    assert_eq!((handed(&h, &uid(1)), h.fr.acked()), (1, vec![uid(1)]));
    assert_eq!(bodies(&h), ["轉交給 T-乙 逾時（收發室沒有完成轉交）"]);
}
