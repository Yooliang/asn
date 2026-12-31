use super::rooms_launch::{rmsg, room};
use super::*;
use crate::relay::Relay;

const DAY: u64 = 86_400_000;

pub(super) fn dead() -> Arc<Relay> {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    drop(l);
    Arc::new(Relay::new(format!("http://127.0.0.1:{port}/relay"), "fake-test-key".into(), "T".into(), "T-ASN".into()))
}

async fn asked(n: u64) -> (H, Vec<String>) {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    let msgs = (0..n).map(|i| rmsg(2 + i, json!({"forMe": {"T-視窗甲": true}}))).collect();
    h.fr.st.lock().unwrap().rooms = vec![room(msgs, json!([{"member": "T~T-視窗甲", "read_seq": 1}]))];
    h.core.pull("test", T0).await;
    let ids: Vec<String> = h.core.pending.iter().map(|p| p.id.clone()).collect();
    for id in &ids {
        worker_ok(&mut h.core, id, T0 + 1).await;
    }
    (h, ids)
}

async fn answer(h: &mut H, text: &str, at: u64) {
    h.core.on_worker_line(res(&reply_block("T-視窗甲", text)), at).await;
}

fn posted(h: &H) -> Vec<String> {
    h.fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].as_str().unwrap_or("").to_string()).collect()
}

#[tokio::test]
async fn 群組回答時剛好斷線_網路回來後自己貼上_只貼一次_也不叫視窗重寄() {
    let (mut h, _) = asked(1).await;
    let live = std::mem::replace(&mut h.core.relay, dead());
    let before = h.said().len();
    answer(&mut h, "報價整理好了", T0 + 2).await;
    assert_eq!(h.core.room_outbox_len(), 1);
    assert!(!h.said()[before..].iter().any(|s| s.contains("回信沒有送出去")), "{:?}", h.said());
    h.core.room_outbox_tick(T0 + 20_000).await;
    assert_eq!(h.core.room_outbox_len(), 1, "還沒好就留著");
    h.core.relay = live;
    h.core.room_outbox_tick(T0 + 21_000).await;
    assert!(posted(&h).is_empty(), "還沒到下一次的時間");
    h.core.room_outbox_tick(T0 + 20_000 + 60_000).await;
    h.core.room_outbox_tick(T0 + 200_000).await;
    assert_eq!(posted(&h), vec!["報價整理好了".to_string()]);
    assert_eq!(h.core.room_outbox_len(), 0);
}

#[tokio::test]
async fn 留著的回答每次重貼都用同一個編號() {
    let (mut h, _) = asked(1).await;
    let live = std::mem::replace(&mut h.core.relay, dead());
    answer(&mut h, "只算一則", T0 + 2).await;
    let saved = std::fs::read_to_string(h.work.path().join("room-reply-outbox.json")).unwrap();
    let kept = serde_json::from_str::<Value>(&saved).unwrap()[0]["client_id"].as_str().unwrap().to_string();
    h.core.relay = live;
    h.core.room_outbox_tick(T0 + 20_000).await;
    let sent = h.fr.st.lock().unwrap().room_posts[0]["client_id"].as_str().unwrap_or("").to_string();
    assert!(!kept.is_empty());
    assert_eq!(sent, kept);
}

#[tokio::test]
async fn 前一則還在等時_後一則排在後面_貼上的順序不變() {
    let (mut h, _) = asked(2).await;
    let live = std::mem::replace(&mut h.core.relay, dead());
    answer(&mut h, "第一則", T0 + 2).await;
    h.core.relay = live;
    answer(&mut h, "第二則", T0 + 3).await;
    assert!(posted(&h).is_empty(), "{:?}", posted(&h));
    h.core.room_outbox_tick(T0 + 20_000).await;
    assert_eq!(posted(&h), vec!["第一則".to_string(), "第二則".to_string()]);
}

#[tokio::test]
async fn 斷線時把電腦重開_留著的回答照樣貼上() {
    let (mut h, _) = asked(1).await;
    let live = std::mem::replace(&mut h.core.relay, dead());
    answer(&mut h, "重開前答好的", T0 + 2).await;
    drop(live);
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 5_000);
    assert_eq!(h.core.room_outbox_len(), 1);
    h.core.room_outbox_tick(T0 + 5_001).await;
    assert_eq!(posted(&h), vec!["重開前答好的".to_string()]);
}

#[tokio::test]
async fn 連上後後台不收_告訴視窗一次_不一直重貼() {
    let (mut h, _) = asked(1).await;
    let live = std::mem::replace(&mut h.core.relay, dead());
    answer(&mut h, "機密內文", T0 + 2).await;
    h.core.relay = live;
    h.fr.st.lock().unwrap().room_post_status = 500;
    let before = h.said().len();
    h.core.room_outbox_tick(T0 + 20_000).await;
    h.core.room_outbox_tick(T0 + 200_000).await;
    let said: Vec<String> = h.said()[before..].iter().filter(|s| s.contains("回信沒有送出去")).cloned().collect();
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(!said[0].contains("機密內文"));
    assert_eq!((posted(&h).len(), h.core.room_outbox_len()), (1, 0));
}

#[tokio::test]
async fn 斷線超過一天_放棄並告訴視窗() {
    let (mut h, _) = asked(1).await;
    h.core.relay = dead();
    answer(&mut h, "過期的", T0 + 2).await;
    h.core.room_outbox_tick(T0 + DAY - 10).await;
    assert_eq!(h.core.room_outbox_len(), 1);
    let before = h.said().len();
    h.core.room_outbox_tick(T0 + DAY + 200_000).await;
    assert_eq!(h.core.room_outbox_len(), 0);
    assert!(h.said()[before..].iter().any(|s| s.contains("回信沒有送出去")), "{:?}", h.said());
}

#[tokio::test]
async fn 留太多則時一輪只貼十則_下一輪接著貼() {
    let (mut h, _) = asked(1).await;
    let kept: Vec<Value> = (0..13)
        .map(|i| json!({"id": format!("i{i}"), "from": "T-視窗甲", "room": "r1", "seq": 2, "window": "T-視窗甲", "member": "T~T-視窗甲",
            "body": format!("第{i}則"), "first_failed_at": T0, "client_id": format!("c{i}")}))
        .collect();
    std::fs::write(h.work.path().join("room-reply-outbox.json"), serde_json::to_string(&kept).unwrap()).unwrap();
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 5_000);
    h.core.room_outbox_tick(T0 + 5_001).await;
    assert_eq!((posted(&h).len(), h.core.room_outbox_len()), (10, 3));
    h.core.room_outbox_tick(T0 + 5_002).await;
    assert_eq!(posted(&h), (0..13).map(|i| format!("第{i}則")).collect::<Vec<_>>());
}

#[tokio::test]
async fn 存檔壞掉時改名留著_之後的回答不會蓋掉它() {
    let (mut h, _) = asked(1).await;
    let file = h.work.path().join("room-reply-outbox.json");
    std::fs::write(&file, "[{\"body\":\"只剩一半").unwrap();
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 5_000);
    assert_eq!(h.core.room_outbox_len(), 0);
    assert!(!file.exists());
    assert_eq!(std::fs::read_to_string(h.work.path().join("room-reply-outbox.json.bad")).unwrap(), "[{\"body\":\"只剩一半");
}

#[test]
fn 後台回的錯誤內文寫著連線階段_不算沒送到() {
    use crate::relay::{never_sent, server_error_line};
    let odd = "room_post 連線失敗：error sending request（連線階段：connection refused）";
    assert!(never_sent(odd));
    assert!(never_sent("room_post 連線失敗：error sending request（連線階段）"));
    assert!(!never_sent(&server_error_line("room_post", 500, 1, odd)));
    assert!(!never_sent(&format!("room_post HTTP 500 {odd}")));
    assert!(!never_sent("room_post HTTP 400 （連線階段"));
    assert!(!never_sent("room_post 連線失敗：operation timed out（逾時：（連線階段）"));
    assert!(!never_sent("room_post 連線失敗：error reading a body（讀回應：（連線階段：x））"));
    assert!(!never_sent(""));
}

#[tokio::test]
async fn 真的連不上時的錯誤_認得出沒送到() {
    let e = dead().api("room_post", Some(json!({"room": "r1", "body": "x"}))).await.unwrap_err();
    assert!(crate::relay::never_sent(&e), "{e}");
}

fn long_answer() -> String {
    ["甲", "乙", "丙"].map(|w| w.repeat(15_000)).join("\n\n")
}

#[tokio::test]
async fn 很長的回答斷線時整份留著_連回來照順序貼完() {
    let (mut h, _) = asked(1).await;
    let live = std::mem::replace(&mut h.core.relay, dead());
    answer(&mut h, &long_answer(), T0 + 2).await;
    let kept = h.core.room_outbox_len();
    assert!(kept > 1, "{kept}");
    h.core.relay = live;
    h.core.room_outbox_tick(T0 + 20_000).await;
    let got = posted(&h);
    assert_eq!((got.len(), h.core.room_outbox_len()), (kept, 0));
    let order: String = got.concat().chars().filter(|c| "甲乙丙".contains(*c)).collect();
    assert_eq!(order, long_answer().replace('\n', ""));
}

#[tokio::test]
async fn 很長的回答有一段後台不收_後面幾段不貼_只告訴視窗一次() {
    let (mut h, _) = asked(1).await;
    let live = std::mem::replace(&mut h.core.relay, dead());
    answer(&mut h, &long_answer(), T0 + 2).await;
    h.core.relay = live;
    h.fr.st.lock().unwrap().room_post_status = 500;
    let before = h.said().len();
    h.core.room_outbox_tick(T0 + 20_000).await;
    let said = h.said()[before..].iter().filter(|s| s.contains("回信沒有送出去")).count();
    assert_eq!((said, posted(&h).len(), h.core.room_outbox_len()), (1, 1, 0));
}

pub(super) fn wall() -> (std::net::TcpListener, Arc<Relay>) {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let r = Relay::new(format!("https://127.0.0.1:{port}/relay"), "fake-test-key".into(), "T".into(), "T-ASN".into()).with_connect_retry(&[1, 1, 1]);
    (l, Arc::new(r))
}

fn silent() -> (Arc<Relay>, Arc<Mutex<Vec<String>>>) {
    use std::io::Read;
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let seen = Arc::new(Mutex::new(vec![]));
    let s2 = seen.clone();
    std::thread::spawn(move || {
        let mut open = vec![];
        for c in l.incoming().flatten() {
            let (mut c, mut buf) = (c, vec![0u8; 65_536]);
            let n = c.read(&mut buf).unwrap_or(0);
            s2.lock().unwrap().push(String::from_utf8_lossy(&buf[..n]).into_owned());
            open.push(c);
        }
    });
    (Arc::new(Relay::new(format!("http://127.0.0.1:{port}/relay"), "fake-test-key".into(), "T".into(), "T-ASN".into())), seen)
}

#[tokio::test]
async fn _8337_外線斷了_連線一直沒接通_回答留著_接回來貼一次() {
    let (mut h, _) = asked(1).await;
    let (_l, r) = wall();
    let live = std::mem::replace(&mut h.core.relay, r);
    let (before, t) = (h.said().len(), std::time::Instant::now());
    answer(&mut h, "外線斷掉時答好的", T0 + 2).await;
    assert!(t.elapsed() < std::time::Duration::from_millis(3_500), "接不通就先收著，不在原地重試：{:?}", t.elapsed());
    assert_eq!(h.core.room_outbox_len(), 1);
    h.core.room_outbox_tick(T0 + 20_000).await;
    assert_eq!(h.core.room_outbox_len(), 1, "還沒好就留著");
    assert!(!h.said()[before..].iter().any(|s| s.contains("回信沒有送出去")), "{:?}", h.said());
    h.core.relay = live;
    h.core.room_outbox_tick(T0 + 20_000 + 60_000).await;
    h.core.room_outbox_tick(T0 + 300_000).await;
    assert_eq!(posted(&h), vec!["外線斷掉時答好的".to_string()]);
}

fn ids_sent(h: &H) -> Vec<String> {
    h.fr.st.lock().unwrap().room_posts.iter().map(|p| p["client_id"].as_str().unwrap_or("").to_string()).collect()
}

fn told_to_resend(h: &H, before: usize) -> usize {
    h.said()[before..].iter().filter(|s| s.contains("回信沒有送出去")).count()
}

#[tokio::test]
async fn _1683_已經送出去等不到回應_留著_用同一個編號再貼_不叫視窗重寄() {
    let (mut h, _) = asked(1).await;
    let (r, seen) = silent();
    let live = std::mem::replace(&mut h.core.relay, r);
    let before = h.said().len();
    answer(&mut h, "送到了", T0 + 2).await;
    assert_eq!((seen.lock().unwrap().len(), h.core.room_outbox_len()), (1, 1));
    h.core.relay = live;
    h.core.room_outbox_tick(T0 + 200_000).await;
    assert_eq!((posted(&h), h.core.room_outbox_len()), (vec!["送到了".to_string()], 0));
    let first = seen.lock().unwrap()[0].clone();
    assert!(!ids_sent(&h)[0].is_empty() && first.contains(&ids_sent(&h)[0]), "{first}");
    assert_eq!(told_to_resend(&h, before), 0, "{:?}", h.said());
}

#[tokio::test]
async fn _1683_可能已經貼上的_再貼時後台剛好出錯或太頻繁_照樣留著_不叫視窗重寄() {
    for (status, fresh) in [(500, false), (429, false), (500, true)] {
        let (mut h, _) = asked(1).await;
        let (r, seen) = silent();
        let live = std::mem::replace(&mut h.core.relay, if fresh { dead() } else { r });
        let before = h.said().len();
        answer(&mut h, "送到了", T0 + 2).await;
        if fresh {
            h.core.relay = silent().0;
            h.core.room_outbox_tick(T0 + 20_000).await;
        } else {
            assert_eq!(seen.lock().unwrap().len(), 1);
        }
        h.core.relay = live;
        h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 100_000);
        h.fr.st.lock().unwrap().room_post_status = status;
        h.core.room_outbox_tick(T0 + 200_000).await;
        assert_eq!((h.core.room_outbox_len(), told_to_resend(&h, before)), (1, 0), "{status} {fresh}");
        h.fr.st.lock().unwrap().room_post_status = 0;
        h.core.room_outbox_tick(T0 + 400_000).await;
        assert_eq!((h.core.room_outbox_len(), told_to_resend(&h, before)), (0, 0), "{status} {fresh}");
        assert!(ids_sent(&h).windows(2).all(|w| w[0] == w[1]), "{:?}", ids_sent(&h));
    }
}

#[tokio::test]
async fn _1683_閘道說不通_可能已經貼上了_一樣用同一個編號再貼() {
    for status in [502, 503, 504] {
        let (mut h, _) = asked(1).await;
        let before = h.said().len();
        h.fr.st.lock().unwrap().room_post_status = status;
        answer(&mut h, "閘道斷在半路", T0 + 2).await;
        assert_eq!(h.core.room_outbox_len(), 1, "{status}");
        h.fr.st.lock().unwrap().room_post_status = 0;
        h.core.room_outbox_tick(T0 + 20_000).await;
        let ids = ids_sent(&h);
        assert!(ids.len() > 1 && !ids[0].is_empty() && ids.iter().all(|i| *i == ids[0]), "{status} {ids:?}");
        assert_eq!((h.core.room_outbox_len(), told_to_resend(&h, before)), (0, 0), "{status}");
    }
}

#[tokio::test]
async fn _1683_後台自己說不收或太頻繁_照舊不留_只告訴視窗一次() {
    for status in [403, 429, 500] {
        let (mut h, _) = asked(1).await;
        let before = h.said().len();
        h.fr.st.lock().unwrap().room_post_status = status;
        answer(&mut h, "不收", T0 + 2).await;
        assert_eq!((h.core.room_outbox_len(), told_to_resend(&h, before)), (0, 1), "{status}");
    }
}

#[tokio::test]
async fn _1683_一個群組一直貼不上_別的群組照貼_自己的順序不變() {
    let (mut h, _) = asked(1).await;
    let item = |room: &str, body: &str| json!({ "id": body, "from": "", "room": room, "seq": 1, "window": "", "member": "", "body": body, "first_failed_at": T0, "client_id": crate::relay::new_client_id() });
    let file = json!([item("甲群", "甲一"), item("甲群", "甲二"), item("乙群", "乙一")]);
    std::fs::write(h.work.path().join("room-reply-outbox.json"), file.to_string()).unwrap();
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 5_000);
    h.fr.st.lock().unwrap().room_post_status = 503;
    h.core.room_outbox_tick(T0 + 5_001).await;
    let tried = posted(&h).len();
    h.fr.st.lock().unwrap().room_post_status = 0;
    h.core.room_outbox_tick(T0 + 200_000).await;
    assert_eq!(posted(&h)[tried..], ["乙一", "甲一", "甲二"]);
    assert!(posted(&h)[..tried].iter().all(|b| b == "甲一"), "{:?}", posted(&h));
}

#[tokio::test]
async fn 補說一直貼不出去_不擋住排在後面的回答() {
    let (mut h, _) = asked(1).await;
    let item = |body: &str, notice: bool| json!({ "id": body, "from": "", "room": body, "seq": 1, "window": "", "member": "", "body": body, "done": 0, "first_failed_at": T0, "client_id": crate::relay::new_client_id(), "notice": notice });
    let file = json!([item("補說", true), item("回答", false)]);
    std::fs::write(h.work.path().join("room-reply-outbox.json"), file.to_string()).unwrap();
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 5_000);
    h.fr.st.lock().unwrap().room_post_status = 503;
    h.core.room_outbox_tick(T0 + 5_001).await;
    h.core.room_outbox_tick(T0 + 200_000).await;
    assert_eq!(posted(&h)[..2], ["補說".to_string(), "回答".to_string()]);
}
