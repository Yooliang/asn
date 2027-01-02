use super::quota_it::{auth_line, quota_line, HOUR, RESETS_S, TQ};
use super::rooms_launch::{rmsg, room, set_rooms};
use super::*;
use crate::bridge::mail::quota_late_line;
use std::sync::atomic::Ordering;

const H8: u64 = 8 * HOUR;

fn resets() -> WorkerLine {
    quota_line(RESETS_S + H8 / 1000)
}

#[tokio::test]
async fn _8809_時間往回調_重開後等不到人的照樣十二小時退回() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    restart_with_known(&mut h, &["T-乙", "T-丙"], T0 + H8).await;
    h.fr.put(mail(1, json!({"to_agent": "T-丙"})));
    h.core.pull("test", T0 + H8 + HOUR).await;
    h.core.clock_back(H8, T0 + HOUR);
    h.core.pull("test", T0 + 12 * HOUR - 60_000).await;
    assert!(h.fr.acked().is_empty());
    h.core.pull("test", T0 + 12 * HOUR).await;
    assert_eq!(h.fr.acked(), vec![uid(1)]);
}

#[tokio::test]
async fn _8809_時鐘先跳快再調回來_重開後等人的時間不縮短() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    restart_with_known(&mut h, &["T-乙", "T-丙"], T0).await;
    h.fr.put(mail(1, json!({"to_agent": "T-丙"})));
    h.core.pull("test", T0 + HOUR).await;
    h.core.tick(T0 + H8 + HOUR).await;
    h.core.clock_back(H8, T0 + HOUR);
    h.core.pull("test", T0 + 12 * HOUR - 60_000).await;
    assert!(h.fr.acked().is_empty());
}

#[tokio::test]
async fn _8809_時間往回調_本人寄給沒開的夥伴照樣十二小時退回() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    h.core.refresh_roster(T0 + H8).await;
    h.fr.put(mail(1, json!({"trust": "owner", "from_node": "P", "from_agent": "u:3cda66252c34", "sender_display": "擁有者", "to_agent": "T-丙"})));
    h.core.pull("test", T0 + H8).await;
    h.core.clock_back(H8, T0);
    h.core.refresh_roster(T0 + 12 * HOUR).await;
    h.core.pull("test", T0 + 12 * HOUR - 60_000).await;
    assert!(h.fr.acked().is_empty());
    h.core.pull("test", T0 + 12 * HOUR).await;
    assert_eq!(h.fr.acked(), vec![uid(1)]);
}

#[tokio::test]
async fn _8809_時間往回調_收發室通知的有效期照樣十分鐘() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.on_worker_line(res(&reply_block("T-乙", "[RELAY 寄信] to=W\n忘了寫")), T0 + H8).await;
    h.core.clock_back(H8, T0);
    h.core.on_worker_line(res(&reply_block("T-乙", "過很久才說的")), T0 + 601_000).await;
    assert!(!h.core.log.has("answer to a bridge notice"));

    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.on_worker_line(res(&reply_block("T-乙", "[RELAY 寄信] to=W\n忘了寫")), T0 + H8).await;
    h.core.clock_back(H8, T0);
    h.core.on_worker_line(res(&reply_block("T-乙", "好的我補上")), T0 + 5).await;
    assert!(h.core.log.has("answer to a bridge notice"));
}

#[tokio::test]
async fn _8809_時間往回調_開關補報失敗的照樣隔十秒再試() {
    let fr = FakeRelay::start();
    let (work, sessions, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    put_session(sessions.path(), 5001, "T-甲", "idle", 10);
    crate::settings::account_security::put(data.path(), "remote_launch", true).unwrap();
    let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), T0 + H8);
    core.cfg.data_dir = Some(data.path().to_path_buf());
    core.refresh_roster(T0 + H8).await;
    crate::settings::account_security::put(data.path(), "remote_launch", false).unwrap();
    fr.st.lock().unwrap().roster_fail_n = 1;
    assert!(!core.watch_local(T0 + H8).await);
    core.clock_back(H8, T0);
    assert!(!core.watch_local(T0 + 9_000).await);
    assert!(core.watch_local(T0 + 10_000).await);
}

#[tokio::test]
async fn _8809_時間往回調_額度扣住的信照原順序重送_寫的是真的收到的時間() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", TQ + H8).await;
    h.core.on_worker_line(resets(), TQ + H8 + 1_000).await;
    h.fr.put(mail(2, json!({})));
    h.core.pull("test", TQ + H8 + 600_000).await;
    h.core.clock_back(H8, TQ + 660_000);
    h.core.tick(TQ + 660_000).await;
    worker_ok(&mut h.core, &uid(1), TQ + 661_000).await;
    h.core.tick(TQ + 670_000).await;
    let said = h.said();
    assert_eq!(said.len(), 3, "{said:?}");
    for (line, (n, at)) in said[1..].iter().zip([(1, TQ), (2, TQ + 600_000)]) {
        assert!(line.contains(&uid(n)) && line.contains(&quota_late_line(at)), "{line}");
    }
}

#[tokio::test]
async fn _8809_時間往回調_轉交到一半才用完額度的信和群組訊息_也寫真的收到的時間() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    h.fr.put(mail(1, json!({"to_agent": "T-視窗甲"})));
    h.core.pull("test", TQ + H8).await;
    h.core.clock_back(H8, TQ + 600_000);
    h.core.on_worker_line(quota_line(RESETS_S), TQ + 601_000).await;
    h.core.tick(TQ + 601_000 + HOUR).await;
    let said = h.said();
    assert!(said.len() == 2 && said[1].contains(&quota_late_line(TQ)), "{said:?}");

    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    h.core.pull_rooms(TQ + H8).await;
    h.core.clock_back(H8, TQ + 600_000);
    h.core.on_worker_line(quota_line(RESETS_S), TQ + 601_000).await;
    h.core.tick(TQ + 601_000 + HOUR).await;
    let said = h.said();
    assert!(said.len() == 2 && said[1].contains(&quota_late_line(TQ)), "{said:?}");
}

#[tokio::test]
async fn _8809_時間往回調_重新拉回來的信仍寫第一次收到的時間() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", TQ + H8).await;
    h.core.on_worker_line(resets(), TQ + H8 + 1_000).await;
    h.sink.down.store(true, Ordering::SeqCst);
    h.core.tick(TQ + H8 + 1_000 + HOUR).await;
    h.core.clock_back(H8, TQ + HOUR + 60_000);
    h.sink.down.store(false, Ordering::SeqCst);
    h.core.pull("test", TQ + HOUR + 60_000).await;
    h.core.tick(TQ + HOUR + 60_000).await;
    let said = h.said();
    assert!(said.last().unwrap().contains(&quota_late_line(TQ)), "{said:?}");
}

#[tokio::test]
async fn _8809_時間往回調_已經扣住的群組訊息也寫真的收到的時間() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    h.core.pull_rooms(TQ + H8).await;
    h.core.on_worker_line(resets(), TQ + H8 + 1_000).await;
    h.core.clock_back(H8, TQ + 600_000);
    h.core.tick(TQ + 600_000).await;
    let said = h.said();
    assert!(said.len() == 2 && said[1].contains(&quota_late_line(TQ)), "{said:?}");
}

#[tokio::test]
async fn _8809_時間往回調_扣住的信和群組訊息混著_還是先試送先到的信() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    h.fr.put(mail(1, json!({"to_agent": "T-視窗甲"})));
    h.core.pull("test", TQ + H8).await;
    h.core.on_worker_line(resets(), TQ + H8 + 1_000).await;
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    h.core.pull_rooms(TQ + H8 + 300_000).await;
    h.core.clock_back(H8, TQ + 600_000);
    h.core.tick(TQ + 600_000).await;
    let said = h.said();
    assert!(said.len() == 2 && said[1].contains(&uid(1)) && said[1].contains(&quota_late_line(TQ)), "{said:?}");
}

#[tokio::test]
async fn _8809_時間往回調_重新登入了照樣馬上試送() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", TQ + H8).await;
    h.core.on_worker_line(auth_line(), TQ + H8 + 1_000).await;
    h.core.clock_back(H8, TQ + 60_000);
    h.core.tick(TQ + 60_000).await;
    h.core.on_worker_line(auth_line(), TQ + 61_000).await;
    let before = h.said().len();
    let signed_in = TQ + 120_000;
    h.core.relogin_since = Some(Arc::new(move |since| signed_in > since));
    h.core.tick(TQ + 125_000).await;
    assert_eq!(h.said().len(), before + 1);
}

const M: u64 = 60_000;

#[tokio::test]
async fn _8809_時間往回調_先到的信記的時間沒超過現在_後到的超過_還是先送先到的() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", TQ + HOUR).await;
    h.core.on_worker_line(quota_line(RESETS_S + 3600), TQ + HOUR + 1_000).await;
    h.fr.put(mail(2, json!({})));
    h.core.pull("test", TQ + HOUR + 50 * M).await;
    h.core.clock_back(HOUR, TQ + 61 * M);
    h.core.tick(TQ + 61 * M).await;
    let first = if h.said().last().unwrap().contains(&uid(1)) { 1 } else { 2 };
    worker_ok(&mut h.core, &uid(first), TQ + 61 * M + 1_000).await;
    h.core.tick(TQ + 62 * M).await;
    let said = h.said();
    let order: Vec<_> = said[1..].iter().map(|l| if l.contains(&uid(1)) { 1 } else { 2 }).collect();
    assert_eq!(order, [1, 2]);
}

#[tokio::test]
async fn _8809_時間往回調_先到的是群組訊息_記的時間沒超過現在_後到的信超過_還是先試送群組訊息() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    h.core.on_worker_line(quota_line(RESETS_S + 3600), TQ + HOUR).await;
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    h.core.pull_rooms(TQ + HOUR + 1_000).await;
    h.fr.put(mail(1, json!({"to_agent": "T-視窗甲"})));
    h.core.pull("test", TQ + HOUR + 50 * M).await;
    assert!(h.said().is_empty(), "前提：兩則都扣著 {:?}", h.said());
    h.core.clock_back(HOUR, TQ + 61 * M);
    h.core.tick(TQ + 61 * M).await;
    let said = h.said();
    assert!(said.len() == 1 && !said[0].contains(&uid(1)), "{said:?}");
}

#[tokio::test]
async fn _8809_時間往回調_先到的是信_記的時間沒超過現在_後到的群組訊息超過_還是先試送信() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    h.fr.put(mail(1, json!({"to_agent": "T-視窗甲"})));
    h.core.pull("test", TQ + HOUR).await;
    h.core.on_worker_line(quota_line(RESETS_S + 3600), TQ + HOUR + 1_000).await;
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    h.core.pull_rooms(TQ + HOUR + 50 * M).await;
    h.core.clock_back(HOUR, TQ + 61 * M);
    h.core.tick(TQ + 61 * M).await;
    let said = h.said();
    assert!(said.len() == 2 && said[1].contains(&uid(1)), "{said:?}");
}

#[tokio::test]
async fn _8809_時間往回調_先到的信試送時又用完額度_下一次還是先送它() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", TQ + HOUR).await;
    h.core.on_worker_line(quota_line(RESETS_S + 3600), TQ + HOUR + 1_000).await;
    h.fr.put(mail(2, json!({})));
    h.core.pull("test", TQ + HOUR + 50 * M).await;
    h.core.clock_back(HOUR, TQ + 61 * M);
    h.core.tick(TQ + 61 * M).await;
    h.core.on_worker_line(quota_line(RESETS_S + 7200), TQ + 61 * M + 1_000).await;
    h.core.tick(TQ + 122 * M).await;
    let said = h.said();
    assert_eq!(said.len(), 3, "{said:?}");
    assert!(said[1].contains(&uid(1)) && said[2].contains(&uid(1)), "{said:?}");
}

#[tokio::test]
async fn _8809_時間往回調_三則混著_前兩則記的時間沒超過現在_還是先試送最先到的() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    h.core.on_worker_line(quota_line(RESETS_S + 3600), TQ + HOUR).await;
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    h.core.pull_rooms(TQ + HOUR + 1_000).await;
    h.fr.put(mail(1, json!({"to_agent": "T-視窗甲"})));
    h.core.pull("test", TQ + HOUR + 30 * M).await;
    h.fr.put(mail(2, json!({"to_agent": "T-視窗甲"})));
    h.core.pull("test", TQ + HOUR + 50 * M).await;
    assert!(h.said().is_empty());
    h.core.clock_back(HOUR, TQ + HOUR + 40 * M);
    h.core.tick(TQ + HOUR + 40 * M).await;
    let said = h.said();
    assert!(said.len() == 1 && !said[0].contains(&uid(1)) && !said[0].contains(&uid(2)), "{said:?}");
}
