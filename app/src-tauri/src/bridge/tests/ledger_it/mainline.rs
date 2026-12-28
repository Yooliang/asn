use super::super::quota_it::quota_line;
use super::*;
use crate::bridge::rooms::room_uuid;

const MINUTE: u64 = 60_000;
const YI: &str = "T~T-乙";

async fn grouped(last: u64, asked: &[u64], windows: &[(&str, &str)]) -> H {
    let h = harness(windows).await;
    h.fr.st.lock().unwrap().dm.on = true;
    h.group(group(last, &[YI], &asked.iter().map(|s| (*s, "T-乙")).collect::<Vec<_>>()));
    h
}

fn asked_seats(h: &H, last: u64) -> usize {
    h.fr.calls("room_read").iter().filter(|b| b["by_node"] == true && b["since"] == json!(last)).count()
}

fn group_events(h: &H) -> usize {
    std::fs::read_to_string(h.ledger().join("rooms").join(format!("{GROUP}.ledger.jsonl"))).unwrap_or_default().lines().count()
}

fn told_gave_up(h: &H) -> usize {
    h.fr.sent().iter().filter(|b| b["body"].as_str().unwrap().contains("交出去四次都沒有做完")).count()
}

#[tokio::test]
async fn _5162_群組座位只在第一次看到或成員變了才多問一次() {
    let mut h = grouped(6, &[5], &TWO).await;
    h.core.pull("startup", T0 + 1).await;
    for i in 2..5 {
        h.core.pull("poll", T0 + i).await;
    }
    assert_eq!((h.said().len(), asked_seats(&h, 6)), (1, 1));
    h.group(group(6, &["T~T-甲", YI], &[(5, "T-乙")]));
    h.core.pull("poll", T0 + 5).await;
    h.core.pull("poll", T0 + 6).await;
    assert_eq!((h.said().len(), asked_seats(&h, 6)), (1, 2));
}

#[tokio::test]
async fn _5162_關機時才建的群組_第一則點名收得到_舊群組照舊不補播() {
    for (born, got) in [("2023-11-14T21:00:00.000000+00:00", 1), ("2023-11-01T21:00:00.000000+00:00", 0)] {
        let mut h = grouped(3, &[1], &TWO).await;
        let mut g = group(3, &[YI], &[(1, "T-乙")]);
        g["mine"][0]["read_seq"] = json!(0);
        g["created_at"] = json!(born);
        h.group(g);
        h.core.pull("startup", T0 + 1).await;
        assert_eq!(h.said().len(), got, "{born}");
    }
}

#[tokio::test]
async fn _5162_關機期間群組超過一頁_每一則點名都收得到_各一次() {
    let mut h = grouped(260, &[90, 150, 255], &TWO).await;
    h.core.pull("startup", T0 + 1).await;
    h.core.pull("poll", T0 + 2).await;
    let said = h.said();
    for n in [90, 150, 255] {
        assert_eq!(said.iter().filter(|t| t.contains(&format!("群組第 {n} 則\n"))).count(), 1, "第 {n} 則");
    }
    assert_eq!(said.len(), 3);
}

#[tokio::test]
async fn _5162_群組點名送不進去_不等下一次整輪收信_門鈴接著也照原間隔再試() {
    let mut h = grouped(6, &[5], &TWO).await;
    h.core.rooms_bell.store(true, Ordering::Relaxed);
    h.sink.down.store(true, Ordering::SeqCst);
    h.core.pull("startup", T0 + 1).await;
    h.sink.down.store(false, Ordering::SeqCst);
    h.core.pull_unpushed(T0 + 2).await;
    assert_eq!(h.said().len(), 1);
    let lists = h.fr.st.lock().unwrap().room_lists;
    h.core.pull_unpushed(T0 + 3).await;
    assert_eq!(h.fr.st.lock().unwrap().room_lists, lists, "都交出去了就不再每輪查");
}

#[tokio::test]
async fn _5162_自動回信額度用完暫停收_信和群組都留著不領_重開幾次都不算次數_恢復後各交一次() {
    let mut h = harness(&[]).await;
    h.core.cfg.respond = Some("T-乙".into());
    h.core.cfg.default_agent = String::new();
    h.core.on_worker_line(WorkerLine::Started(1), T0).await;
    h.core.refresh_roster(T0).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.group(group(4, &[YI], &[]));
    h.core.pull("startup", T0 + 1).await;
    let reset = T0 / 1000 + 6 * 3600;
    h.core.on_worker_line(quota_line(reset), T0 + 2).await;
    h.fr.say(1, letter(1, json!({})));
    h.group(group(5, &[YI], &[(5, "T-乙")]));
    for i in 1..=6 {
        let now = T0 + i * 20 * MINUTE;
        h.core.pull("poll", now).await;
        assert!(h.said().is_empty() && h.events().is_empty() && group_events(&h) == 0, "第 {i} 次：{:?}", h.events());
        h = h.reopened(now + 1).await;
        h.core.cfg.respond = Some("T-乙".into());
        h.core.cfg.default_agent = String::new();
        h.core.on_worker_line(WorkerLine::Started(1), now + 1).await;
        h.core.refresh_roster(now + 1).await;
    }
    let back = reset * 1000 + 2 * MINUTE;
    h.core.tick(back).await;
    h.core.pull("poll", back + 1).await;
    h.core.pull("poll", back + 2).await;
    let ids: Vec<bool> = [uid(1), room_uuid(GROUP, 5, YI)].iter().map(|id| h.said().iter().filter(|t| t.contains(&format!("id={id} "))).count() == 1).collect();
    assert_eq!((h.said().len(), ids), (2, vec![true, true]), "{:?}", h.said());
}

#[tokio::test]
async fn _5162_夥伴視窗還沒接回來_群組點名留著不領_接回來交一次() {
    let mut h = grouped(6, &[5], &[("T-甲", "idle")]).await;
    super::super::restart_with_known(&mut h, &["T-甲", "T-乙"], T0).await;
    h.core.pull("startup", T0 + 1).await;
    h.core.pull("poll", T0 + 2).await;
    assert_eq!((h.said().len(), group_events(&h)), (0, 0));
    put_session(h.sessions.path(), 5009, "T-乙", "idle", 50);
    h.core.refresh_roster(T0 + 3).await;
    h.core.pull("poll", T0 + 4).await;
    h.core.pull("poll", T0 + 5).await;
    assert_eq!(h.said().len(), 1);
}

#[tokio::test]
async fn _5162_電腦睡了好幾次_手上那封不算沒做完_不跟寄件人說放棄_別人也領不走() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    for i in 1..=6 {
        h.core.ledger_tick_for_test(T0 + i * 3 * HOUR).await;
        h.core.pull("poll", T0 + i * 3 * HOUR + 1).await;
    }
    let ledger = crate::ledger_files::Ledger::at(&h.work.path().join("ledger-home"));
    let other = crate::ledger_hand::ledger_take(&ledger, &json!({ "room": ROOM }), HER, 1, "someone", (T0 + 18 * HOUR + MINUTE) as i64);
    assert_eq!((other["error"].as_str(), told_gave_up(&h), h.said().len()), (Some("taken"), 0, 1));
    worker_ok(&mut h.core, &uid(1), T0 + 18 * HOUR + 2 * MINUTE).await;
    assert_eq!((h.fr.seat(HER).done, h.events().last().unwrap().0.clone()), (vec![1], "done".to_string()));
}

#[tokio::test]
async fn _5162_額度扣住的那封_每天重開電腦又試送_不算沒做完_恢復後交出去() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    let reset = T0 / 1000 + 6 * 24 * 3600;
    h.core.on_worker_line(quota_line(reset), T0 + 3).await;
    assert_eq!(h.core.pending[0].state, State::Held);
    for day in 1..=5 {
        let now = T0 + day * 24 * HOUR;
        h = h.reopened(now).await;
        h.core.pull("startup", now).await;
        h.core.ledger_tick_for_test(now + 20 * MINUTE).await;
        h.core.tick(now + 90 * MINUTE).await;
        assert_eq!(h.said().len(), 1, "第 {day} 天試送一次");
        h.core.on_worker_line(quota_line(reset), now + 91 * MINUTE).await;
        assert_eq!(h.core.pending[0].state, State::Held, "第 {day} 天");
    }
    assert_eq!(told_gave_up(&h), 0);
    let before = h.said().len();
    let back = reset * 1000 + 2 * MINUTE;
    h.core.tick(back).await;
    assert_eq!(h.said().len(), before + 1, "{:?}", h.core.log.recent());
    worker_ok(&mut h.core, &uid(1), back + 1).await;
    assert_eq!((h.fr.seat(HER).done, told_gave_up(&h)), (vec![1], 0));
}

#[tokio::test]
async fn _5162_群組回答時斷線_回答留著補貼一次_那則點名不再交一次() {
    let mut h = grouped(6, &[5], &TWO).await;
    h.core.pull("startup", T0 + 1).await;
    worker_ok(&mut h.core, &room_uuid(GROUP, 5, YI), T0 + 2).await;
    let live = std::mem::replace(&mut h.core.relay, super::super::room_net_it::dead());
    h.core.on_worker_line(res(&reply_block("T-乙", "報價整理好了")), T0 + 3).await;
    assert_eq!(h.core.room_outbox_len(), 1);
    h.core.pull("poll", T0 + 4).await;
    h.core.relay = live;
    for i in 1..4 {
        h.core.room_outbox_tick(T0 + i * 10 * MINUTE).await;
        h.core.pull("poll", T0 + i * 10 * MINUTE + 1).await;
    }
    let posts: Vec<Value> = h.fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].clone()).collect();
    assert_eq!((posts, h.core.room_outbox_len()), (vec![json!("報價整理好了")], 0));
    assert_eq!(h.said().iter().filter(|t| t.contains("群組第 5 則")).count(), 1);
}

#[tokio::test]
async fn _5162_開新夥伴的第一句話和帳本的信一起等_各交一次() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.sink.down.store(true, Ordering::SeqCst);
    h.core.on_launched(super::super::first_line_it::opened(9, "先讀交接檔"), T0 + 2).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull("poll", T0 + 3).await;
    h.sink.down.store(false, Ordering::SeqCst);
    for i in 4..7 {
        h.core.pull("poll", T0 + i).await;
    }
    let count = |n: u32| h.said().iter().filter(|t| t.contains(&format!("id={} ", uid(n)))).count();
    assert_eq!((count(9), count(1)), (1, 1), "{:?}", h.said());
}

#[tokio::test]
async fn _5162_後台一時讀不到對話列表_帳本裡的信不從舊信箱再收一次_好了照收() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.st.lock().unwrap().dm.fail = vec!["room_list".into()];
    h.fr.say(1, letter(1, json!({})));
    h.core.pull("poll", T0 + 2).await;
    assert!(h.said().is_empty());
    assert!(h.core.retry_due(T0 + 2 + HOUR), "讀不到就照失敗的間隔再試");
    h.fr.st.lock().unwrap().dm.fail.clear();
    h.core.pull("retry", T0 + 3).await;
    h.core.pull("poll", T0 + 4).await;
    assert_eq!((h.said().len(), h.events().len()), (1, 1));
}

#[tokio::test]
async fn _5162_附件查不到時後台整次回失敗_那個對話改從信箱收_好了不再交一次() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.st.lock().unwrap().dm.fail = vec!["room_read".into()];
    h.fr.say(1, letter(1, json!({})));
    h.core.pull("poll", T0 + 2).await;
    h.core.pull("poll", T0 + 3).await;
    assert_eq!((h.said().len(), h.events().len()), (1, 0));
    assert!(h.core.log.has("not usable, its mail comes from the inbox"));
    h.fr.st.lock().unwrap().dm.fail.clear();
    h.core.pull("poll", T0 + 4).await;
    worker_ok(&mut h.core, &uid(1), T0 + 5).await;
    h.core.pull("poll", T0 + 6).await;
    assert_eq!((h.said().len(), h.fr.seat(HER).done), (1, vec![1]));
}

#[tokio::test]
async fn _5162_整輪收信時讀不到對話列表_門鈴接著也不等十分鐘_下一輪就補拉群組() {
    let mut h = grouped(4, &[], &TWO).await;
    h.core.rooms_bell.store(true, Ordering::Relaxed);
    h.core.pull("startup", T0 + 1).await;
    h.group(group(5, &[YI], &[(5, "T-乙")]));
    h.fr.st.lock().unwrap().dm.fail = vec!["room_list".into()];
    h.core.pull("bell", T0 + 2).await;
    h.fr.st.lock().unwrap().dm.fail.clear();
    h.core.pull_unpushed(T0 + 3).await;
    assert_eq!(h.said().len(), 1);
}
