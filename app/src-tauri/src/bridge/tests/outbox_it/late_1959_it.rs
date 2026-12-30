use super::*;

const LATE: &str = "晚到的後半段";
const DAY: u64 = 86_400_000;

fn marker(h: &H) -> std::path::PathBuf {
    format!("{}.gave-up", outbox_file(h).display()).into()
}

fn told(h: &H) -> usize {
    h.said().iter().filter(|s| s.contains("的回信沒有寄出") && s.contains(&uid(1))).count()
}

async fn again(h: &mut H, text: &str, now: u64) {
    let line = reply_block("T-乙", &format!("[RELAY 寄信] to=W/W-政策 re={} reply=no\n{text}", uid(1)));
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
    let line = h.said().into_iter().find(|s| s.contains("的回信沒有寄出")).unwrap();
    assert!(line.contains("[RELAY 寄信] to=W/W-政策 reply=no") && !line.contains(LATE), "{line}");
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
    std::fs::remove_dir(marker(&h)).unwrap();
    std::fs::write(marker(&h), "{}").unwrap();
    h.core.tick(T0 + 60_000).await;
    assert!(!marker(&h).exists(), "下次存檔時清掉");
}
