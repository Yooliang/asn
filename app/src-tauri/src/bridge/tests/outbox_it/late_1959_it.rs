use super::*;
use crate::bridge::engines::EngineEvent;

const LATE: &str = "晚到的後半段";
const DAY: u64 = 86_400_000;

fn marker(h: &H) -> std::path::PathBuf {
    format!("{}.gave-up", outbox_file(h).display()).into()
}

fn told(h: &H) -> usize {
    h.said().iter().filter(|s| s.contains("這一段不會再接著寄") && s.contains(&uid(1))).count()
}

async fn again(h: &mut H, text: &str, now: u64) {
    answer(h, 1, text, now).await;
}

async fn answer(h: &mut H, n: u32, text: &str, now: u64) {
    let line = reply_block("T-乙", &format!("[RELAY 寄信] to=W/W-政策 re={} reply=no\n{text}", uid(n)));
    h.core.on_worker_line(res(&line), now).await;
}

async fn given_up_and_told() -> (H, u64) {
    let mut h = rig().await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    set_fail(&h, 100, 503);
    reply(&mut h, "前半段", T0 + 3_000).await;
    let t = T0 + 3_000 + DAY + 1_000;
    h.core.tick(t).await;
    assert_eq!((h.fr.st.lock().unwrap().bridge_notices.len(), h.core.outbox_ids().len()), (1, 0), "放棄通知送達了");
    set_fail(&h, 0, 503);
    (h, t)
}

#[tokio::test]
async fn 放棄通知送達之後_後段才到也不寄_視窗知道一次_別封照寄() {
    let (mut h, t) = given_up_and_told().await;
    let before = attempts(&h).len();
    again(&mut h, LATE, t + 1_000).await;
    again(&mut h, "再晚一點的一段", t + 2_000).await;
    assert_eq!((attempts(&h).len(), h.core.outbox_ids().len()), (before, 0), "沒有寄、也沒有排進去");
    assert!(h.core.log.has("later part dropped"));
    assert_eq!(told(&h), 1, "{:?}", h.said());
    assert!(!h.said().iter().any(|s| s.contains("寄送失敗")), "擋下來不算寄送失敗：{:?}", h.said());
    h.forward(mail(2, json!({})), t + 3_000).await;
    reply(&mut h, "另一封的回信", t + 4_000).await;
    assert_eq!(h.fr.sent().len(), 1, "別封照寄");
}

#[tokio::test]
async fn 放棄通知滿一天送不出去被丟掉_後段一樣不寄() {
    let mut h = rig().await;
    {
        let mut s = h.fr.st.lock().unwrap();
        (s.bridge_notice_on, s.notice_fail_n) = (true, 1_000);
    }
    set_fail(&h, 100, 503);
    reply(&mut h, "前半段", T0 + 3_000).await;
    let t = T0 + 3_000 + DAY + 1_000;
    h.core.tick(t).await;
    assert_eq!(h.core.outbox_pending_notices(), 1);
    h.core.tick(t + DAY + 1_000).await;
    assert_eq!(h.core.outbox_ids().len(), 0);
    set_fail(&h, 0, 503);
    let before = attempts(&h).len();
    again(&mut h, LATE, t + DAY + 2_000).await;
    assert_eq!((attempts(&h).len(), told(&h)), (before, 1));
}

#[tokio::test]
async fn 寄件匣滿了被放棄的那封_後段一樣不寄() {
    let mut h = rig().await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    set_fail(&h, 1, 503);
    reply(&mut h, "前半段", T0 + 3_000).await;
    for n in 0..199 {
        h.core.outbox_test_push(&uid(5000 + n), vec![], T0, T0 + 1_000_000);
    }
    h.forward(mail(2, json!({})), T0 + 4_000).await;
    set_fail(&h, 1, 503);
    reply(&mut h, "另一封", T0 + 5_000).await;
    assert!(!h.core.outbox_reply_tos().contains(&uid(1)), "最舊的那封放棄了");
    let before = attempts(&h).len();
    again(&mut h, LATE, T0 + 6_000).await;
    assert_eq!((attempts(&h).len(), told(&h)), (before, 1), "{:?}", h.said());
}

#[tokio::test]
async fn 背景工作後來的結果是另一件事_先前那則放棄了也照寄() {
    let mut h = rig().await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    set_fail(&h, 1, 503);
    reply(&mut h, "先回一句", T0 + 3_000).await;
    reject_next_resend(&h);
    h.core.tick(T0 + 18_000).await;
    assert_eq!((h.core.outbox_ids().len(), h.fr.sent().len()), (0, 0), "先前那則放棄了");
    h.core.on_engine_event(EngineEvent::Later { from: "T-乙".into(), id: uid(1), text: "跑完的結果".into() }, T0 + 20_000).await;
    let sent: Vec<Value> = h.fr.sent().iter().map(|m| m["body"].clone()).collect();
    assert_eq!(sent, [json!("跑完的結果")], "{:?}", h.core.log.recent());
    again(&mut h, LATE, T0 + 21_000).await;
    assert_eq!((h.fr.sent().len(), h.core.outbox_ids().len(), told(&h)), (1, 0, 1), "先前那則晚到的後段照樣不寄");
}

#[tokio::test]
async fn 背景工作的結果到的時候放棄通知還沒送到_排著等_通知送到後照寄() {
    let mut h = rig().await;
    {
        let mut s = h.fr.st.lock().unwrap();
        (s.bridge_notice_on, s.notice_fail_n) = (true, 1_000);
    }
    set_fail(&h, 1, 503);
    reply(&mut h, "先回一句", T0 + 3_000).await;
    reject_next_resend(&h);
    h.core.tick(T0 + 18_000).await;
    assert_eq!(h.core.outbox_pending_notices(), 1);
    let long = format!("{}\n{}", "甲".repeat(9_000), "乙".repeat(9_000));
    h.core.on_engine_event(EngineEvent::Later { from: "T-乙".into(), id: uid(1), text: long.clone() }, T0 + 20_000).await;
    assert!(h.fr.sent().is_empty() && h.core.outbox_ids().len() > 1, "排在通知後面：{:?}", h.core.log.recent());
    again(&mut h, LATE, T0 + 21_000).await;
    h.fr.st.lock().unwrap().notice_fail_n = 0;
    for n in 1..6 {
        h.core.tick(T0 + 21_000 + n * 120_000).await;
    }
    let sent: String = h.fr.sent().iter().map(|m| m["body"].as_str().unwrap().to_string()).collect();
    assert!(sent.contains(&"甲".repeat(100)) && sent.contains(&"乙".repeat(100)) && !sent.contains(LATE));
    assert_eq!((h.core.outbox_ids().len(), h.fr.st.lock().unwrap().bridge_notices.len()), (0, 1));
}

#[tokio::test]
async fn 放棄通知還沒送到就重開_後段一樣不寄() {
    let mut h = rig().await;
    {
        let mut s = h.fr.st.lock().unwrap();
        (s.bridge_notice_on, s.notice_fail_n) = (true, 1_000);
    }
    set_fail(&h, 1, 503);
    reply(&mut h, "前半段", T0 + 3_000).await;
    reject_next_resend(&h);
    h.core.tick(T0 + 18_000).await;
    assert_eq!(h.core.outbox_pending_notices(), 1);
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), Arc::new(FakeSink::default()), T0 + 19_000);
    let before = attempts(&h).len();
    let line = reply_block("T-乙", &format!("[RELAY 寄信] to=W/W-政策 re={} reply=no\n{LATE}", uid(1)));
    h.core.on_worker_line(res(&line), T0 + 20_000).await;
    assert_eq!((attempts(&h).len(), h.core.outbox_ids().len()), (before, 1), "{:?}", h.core.log.recent());
}

#[tokio::test]
async fn 告訴視窗沒送到_下一段再說一次() {
    let (mut h, t) = given_up_and_told().await;
    h.sink.down.store(true, Ordering::SeqCst);
    again(&mut h, LATE, t + 1_000).await;
    h.sink.down.store(false, Ordering::SeqCst);
    let before = told(&h);
    again(&mut h, "再晚一點的一段", t + 2_000).await;
    again(&mut h, "又一段", t + 3_000).await;
    assert_eq!(told(&h), before + 1);
}

#[tokio::test]
async fn 寄件匣存不進去時_沒擠掉的那封不算放棄() {
    let mut h = rig().await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    set_fail(&h, 1, 503);
    reply(&mut h, "前半段", T0 + 3_000).await;
    for n in 0..199 {
        h.core.outbox_test_push(&uid(5000 + n), vec![], T0, T0 + 1_000_000);
    }
    h.forward(mail(2, json!({})), T0 + 4_000).await;
    let saved = block_next_save(&h);
    set_fail(&h, 1, 503);
    reply(&mut h, "另一封", T0 + 5_000).await;
    unblock_save(&h, saved);
    assert!(h.core.outbox_reply_tos().contains(&uid(1)), "沒存成，原本那封還在");
    again(&mut h, LATE, T0 + 6_000).await;
    assert_eq!(h.core.outbox_reply_tos().iter().filter(|m| **m == uid(1)).count(), 2, "後段接著排：{:?}", h.core.log.recent());
    assert_eq!(told(&h), 0);
}

#[tokio::test]
async fn 背景執行的夥伴_後段不寄_也不發視窗說明() {
    use crate::bridge::engines::{self, EngineCtx, PidBook};
    let (mut h, t) = given_up_and_told().await;
    let home = tempfile::tempdir().unwrap();
    let (events, _rx) = tokio::sync::mpsc::unbounded_channel::<EngineEvent>();
    let work_dir = h.work.path().to_path_buf();
    let ctx = EngineCtx { log: Arc::new(|_| {}), home: home.path().to_path_buf(), agents_file: work_dir.join("agents.json"), env: Arc::new(vec![]), events, notify: Arc::new(|_| {}), pids: PidBook::new(&work_dir), data_dir: None, handoff_dir: None, work_dir };
    let set = engines::build(&ctx, Some("pi")).unwrap();
    let dir = home.path().join(".asn").join("pi-windows");
    std::fs::create_dir_all(&dir).unwrap();
    let rec = json!({ "v": 1, "engine": "pi", "sessionId": "019aaaaa-bbbb", "name": "T-乙", "pid": std::process::id(), "cwd": "D:/g", "state": "idle", "at": crate::heartbeat::now_ms() });
    std::fs::write(dir.join("019aaaaa-bbbb.json"), rec.to_string()).unwrap();
    set.refresh_all().await;
    assert_eq!(set.windows().len(), 1);
    h.core.set_engines(set.clone());
    let before = attempts(&h).len();
    again(&mut h, LATE, t + 1_000).await;
    set.stop();
    assert_eq!((attempts(&h).len(), told(&h)), (before, 0), "{:?}", h.said());
}

#[tokio::test]
async fn 寄件匣滿了放棄的只是收發室的說明_那封信真正的回信照寄() {
    let mut h = rig().await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    let note = h.core.outbox_test_push(&uid(1), vec![], T0, T0 + 1_000_000);
    h.core.outbox_test_as_notice(&note);
    for n in 0..199 {
        h.core.outbox_test_push(&uid(5000 + n), vec![], T0, T0 + 1_000_000);
    }
    h.forward(mail(2, json!({})), T0 + 4_000).await;
    set_fail(&h, 1, 503);
    answer(&mut h, 2, "另一封", T0 + 5_000).await;
    assert!(!h.core.outbox_reply_tos().contains(&uid(1)), "說明被擠掉了");
    again(&mut h, "真正的回信", T0 + 6_000).await;
    assert!(!h.core.log.has("later part dropped"), "{:?}", h.core.log.recent());
}

#[tokio::test]
async fn 放棄記號寫不進去_本人收到一次通知() {
    let mut h = rig().await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    set_fail(&h, 1, 503);
    reply(&mut h, SECRET, T0 + 3_000).await;
    std::fs::create_dir(marker(&h)).unwrap();
    let saved = block_next_save(&h);
    reject_next_resend(&h);
    h.core.tick(T0 + 18_000).await;
    h.core.tick(T0 + 19_000).await;
    h.core.tick(T0 + 90_000).await;
    assert!(h.core.log.has("give-up marker not saved"));
    assert_eq!(bad_notices(&h).len(), 1);
    unblock_save(&h, saved);
    h.forward(mail(2, json!({})), T0 + 91_000).await;
    set_fail(&h, 1, 503);
    reply(&mut h, "另一封", T0 + 92_000).await;
    let saved = block_next_save(&h);
    reject_next_resend(&h);
    h.core.tick(T0 + 120_000).await;
    h.core.tick(T0 + 200_000).await;
    let failed = h.core.log.recent().iter().filter(|l| l.contains("give-up marker not saved")).count();
    assert_eq!((failed, bad_notices(&h).len()), (2, 1), "第二次只留記錄");
    unblock_save(&h, saved);
}

#[tokio::test]
async fn 寄件匣存好了只是記號清不掉_算存成功_留一行記錄_下次再清() {
    let mut h = rig().await;
    {
        let mut s = h.fr.st.lock().unwrap();
        (s.bridge_notice_on, s.notice_fail_n) = (true, 1);
    }
    set_fail(&h, 1, 503);
    reply(&mut h, SECRET, T0 + 3_000).await;
    let saved = block_next_save(&h);
    reject_next_resend(&h);
    h.core.tick(T0 + 18_000).await;
    unblock_save(&h, saved);
    std::fs::remove_file(marker(&h)).unwrap();
    std::fs::create_dir(marker(&h)).unwrap();
    h.forward(mail(2, json!({})), T0 + 19_000).await;
    set_fail(&h, 1, 503);
    reply(&mut h, "另一封", T0 + 20_000).await;
    assert!(h.core.outbox_reply_tos().contains(&uid(2)) && file_items(&h) == 2, "存成功：{:?}", h.core.outbox_reply_tos());
    h.core.tick(T0 + 20_500).await;
    assert!(h.core.log.has("give-up marker could not be removed"));
    h.core.tick(T0 + 40_000).await;
    h.core.tick(T0 + 60_000).await;
    let given_up = h.fr.st.lock().unwrap().bridge_notices.len();
    assert_eq!((given_up, bad_notices(&h).len()), (1, 0), "放棄通知送到了，記號清不掉不通知本人");
    std::fs::remove_dir(marker(&h)).unwrap();
    std::fs::write(marker(&h), "{}").unwrap();
    set_fail(&h, 1, 503);
    again(&mut h, "先前那則", T0 + 70_000).await;
    h.forward(mail(3, json!({})), T0 + 71_000).await;
    reply(&mut h, "第三封", T0 + 72_000).await;
    assert!(!marker(&h).exists(), "下次存檔時清掉：{:?}", h.core.log.recent());
}
