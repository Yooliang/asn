use super::super::room_net_it::dead;
use super::*;

const DAY: u64 = 86_400_000;

async fn two() -> H {
    let mut h = rig().await;
    h.forward(mail(2, json!({})), T0 + 1).await;
    h
}

async fn answer(h: &mut H, n: u32, text: &str, now: u64) {
    h.core.tick(now).await;
    h.core.on_reply("T-乙", text, Some(uid(n))).await;
}

fn got(h: &H) -> Vec<String> {
    h.fr.sent().iter().map(|m| m["body"].as_str().unwrap_or("").to_string()).collect()
}

async fn ticks(h: &mut H, from: u64, to: u64) {
    let mut t = from;
    while t < to {
        t += 5_000;
        h.core.tick(t).await;
    }
}

#[tokio::test]
async fn 斷線一小時_接回來兩分鐘內補上_先答的先到() {
    let mut h = two().await;
    let live = std::mem::replace(&mut h.core.relay, dead());
    answer(&mut h, 1, "第一題的答案", T0 + 2_000).await;
    let back = T0 + 2_000 + 600_000;
    let mut t = T0 + 2_000;
    while t < back {
        t += 30_000;
        h.core.tick(t).await;
    }
    h.core.relay = live;
    answer(&mut h, 2, "第二題的答案", back + 1).await;
    ticks(&mut h, back + 1, back + 120_000).await;
    assert_eq!(got(&h), ["第一題的答案", "第二題的答案"]);
}

#[tokio::test]
async fn 前一則還在等連線_後一則排後面_不先寄也不多說() {
    let mut h = two().await;
    h.core.outbox_test_push(&uid(1), vec![], T0, T0 + 1_000_000);
    let before = h.said().len();
    answer(&mut h, 2, "第二題的答案", T0 + 2_000).await;
    h.core.tick(T0 + 10_000).await;
    assert!(got(&h).is_empty(), "{:?}", got(&h));
    assert_eq!(h.said().len(), before);
    h.core.tick(T0 + 1_000_000).await;
    assert_eq!(got(&h), ["附件信", "第二題的答案"]);
}

#[tokio::test]
async fn 一則一直被後台退_不擋住給同一位的後面幾則() {
    let mut h = two().await;
    h.core.tick(T0 + 2_000).await;
    set_fail(&h, 1, 500);
    h.core.on_reply("T-乙", "第一題的答案", Some(uid(1))).await;
    answer(&mut h, 2, "第二題的答案", T0 + 3_000).await;
    h.core.tick(T0 + 8_000).await;
    assert_eq!(got(&h), ["第二題的答案"]);
    h.core.tick(T0 + 20_000).await;
    assert_eq!(got(&h).len(), 2);
}

#[tokio::test]
async fn 後台壞一小時_好了以後先補早的那則() {
    let mut h = two().await;
    set_fail(&h, 100_000, 503);
    answer(&mut h, 1, "第一題的答案", T0 + 2_000).await;
    ticks(&mut h, T0 + 2_000, T0 + 3_600_000).await;
    set_fail(&h, 0, 0);
    let tried = attempts(&h).len();
    answer(&mut h, 2, "第二題的答案", T0 + 3_605_000).await;
    assert_eq!(attempts(&h).len(), tried, "排在後面，不搶先");
    h.core.tick(T0 + 3_610_000).await;
    assert_eq!(got(&h), ["第一題的答案", "第二題的答案"]);
}

#[tokio::test]
async fn 有一則寄成功_其他人的也馬上補() {
    let mut h = rig().await;
    h.core.outbox_test_push(&uid(50), vec![], T0, T0 + 1_000_000);
    h.forward(mail(3, json!({"from_node": "X", "from_agent": "X-甲"})), T0 + 1).await;
    answer(&mut h, 3, "給別人的", T0 + 2_000).await;
    h.core.tick(T0 + 7_000).await;
    assert_eq!(got(&h), ["給別人的", "附件信"]);
}

#[tokio::test]
async fn 收信接回來了_待寄的馬上補() {
    let mut h = rig().await;
    h.core.outbox_test_push(&uid(1), vec![], T0, T0 + 1_000_000);
    h.fr.st.lock().unwrap().fail_inbox = 1;
    h.core.pull("test", T0 + 1_000).await;
    h.core.tick(T0 + 2_000).await;
    assert!(got(&h).is_empty());
    h.core.pull("test", T0 + 3_000).await;
    h.core.tick(T0 + 4_000).await;
    assert_eq!(got(&h), ["附件信"]);
}

async fn failed_offline() -> H {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0).await;
    let live = std::mem::replace(&mut h.core.relay, dead());
    h.core.on_worker_line(res(&format!("FAIL {} 視窗關了", uid(1))), T0 + 1_000).await;
    h.core.relay = live;
    assert_eq!(h.core.outbox_ids().len(), 1);
    h
}

#[tokio::test]
async fn 說明留著時電腦關兩天_開機接上網照樣寄() {
    let h = failed_offline().await;
    let mut c = new_core(&h.fr, h.work.path(), h.sessions.path(), Arc::new(FakeSink::default()), T0 + 2 * DAY);
    c.tick(T0 + 2 * DAY + 1).await;
    assert_eq!((got(&h).len(), c.outbox_ids().len()), (1, 0));
    assert!(got(&h)[0].contains("視窗關了"), "{:?}", got(&h));
}

#[tokio::test]
async fn 說明過了一天還是寄不出去_就不再試() {
    let mut h = failed_offline().await;
    set_fail(&h, 100, 503);
    h.core.tick(T0 + DAY + 2_000).await;
    assert!(h.core.outbox_ids().is_empty() && got(&h).is_empty());
    assert!(h.core.log.has("undeliverable for 24h"));
}

#[tokio::test]
async fn 前面還有待寄給同一個人的_說明排在後面() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0).await;
    h.core.outbox_test_push(&uid(9), vec![], T0, T0 + 60_000);
    h.core.on_worker_line(res(&format!("FAIL {} 視窗關了", uid(1))), T0 + 1_000).await;
    assert_eq!((got(&h).len(), h.core.outbox_ids().len()), (0, 2));
    for i in 1..=5 {
        h.core.tick(T0 + i * 60_000).await;
    }
    assert_eq!(got(&h).len(), 2);
    assert_eq!(got(&h)[0], "附件信");
    assert!(got(&h)[1].contains("視窗關了"), "{:?}", got(&h));
}
