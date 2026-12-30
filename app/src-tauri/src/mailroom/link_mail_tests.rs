use crate::bell::{BellKind, Ring};
use crate::link_run::Rings;
use crate::poll_pace::{Health, Poll, MAIL_FLOOR, MAIL_SLOW, RESUME_EVERY, WAITING_GOOD_FOR};
use serde_json::{json, Value};
use std::time::Duration;
use tokio::time::Instant;

const BASE: Duration = Duration::from_secs(120);

fn quiet() -> Value {
    json!({ "v": 1, "cursor": {}, "mail": [], "rooms": [], "has_more": false })
}

fn well() -> Rings {
    let rings = Rings::default();
    rings.polls.set(Health::Well, || true);
    rings.polls.bell(true);
    rings
}

fn rung(ear: &mut tokio::sync::broadcast::Receiver<Ring>) -> Vec<String> {
    let mut out = vec![];
    while let Ok(Ring::Bell(BellKind::Scoped(k))) = ear.try_recv() {
        out.push(k);
    }
    out
}

async fn mail_due_after(rings: &Rings, from: Instant) -> Duration {
    let mut polls = rings.polls.watch();
    polls.due(Poll::Mail, BASE, from).await;
    Instant::now() - from
}

#[tokio::test(start_paused = true)]
async fn _8823_補漏回說沒有新信也沒有新群組訊息_收信改成一小時一次_每十分鐘補漏照常() {
    let rings = well();
    let _ear = rings.subscribe();
    let from = Instant::now();
    assert_eq!(mail_due_after(&rings, from).await, MAIL_SLOW, "還沒補漏過照原本十分鐘");
    let from = Instant::now();
    let r = std::sync::Arc::new(rings);
    let to = r.clone();
    let keep = tokio::spawn(async move {
        loop {
            to.mail_from("resume", &Ok(quiet()));
            tokio::time::sleep(RESUME_EVERY).await;
        }
    });
    let waited = mail_due_after(&r, from).await;
    keep.abort();
    assert!(waited >= MAIL_FLOOR - Duration::from_secs(1) && waited <= MAIL_FLOOR + RESUME_EVERY, "一直沒新東西也滿一小時自己收一次：{waited:?}");
    assert!(WAITING_GOOD_FOR > RESUME_EVERY * 2, "漏一次補漏還撐得住");
}

#[tokio::test(start_paused = true)]
async fn _8823_補漏帶回新信或群組新訊息_走門鈴那條路叫醒收信_原節奏不延() {
    for (why, body, want) in [
        ("有新信", json!({ "v": 1, "cursor": {}, "mail": [{ "id": "m1" }], "rooms": [] }), vec!["mail"]),
        ("群組有新訊息", json!({ "v": 1, "cursor": {}, "mail": [], "rooms": [{ "room": "g_1" }] }), vec!["room"]),
        ("一頁裝不下", json!({ "v": 1, "cursor": {}, "mail": [], "rooms": [], "has_more": true }), vec!["mail", "room"]),
        ("都沒有", quiet(), vec![]),
    ] {
        let rings = well();
        let mut ear = rings.subscribe();
        rings.mail_from("resume", &Ok(body));
        assert_eq!(rung(&mut ear), want, "{why}");
        let from = Instant::now();
        let waited = mail_due_after(&rings, from).await;
        if want.is_empty() {
            assert!(waited > MAIL_SLOW, "{why}：沒新東西才延");
        } else {
            assert_eq!(waited, MAIL_SLOW, "{why}：照原本十分鐘");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn _8823_收信延著的時候補漏失敗_馬上回原本十分鐘_早過了就立刻收() {
    let turns: [(&str, fn(&Rings)); 6] = [
        ("補漏失敗", |r| r.mail_from("resume", &Err("resume HTTP 500".into()))),
        ("回應格式不對", |r| r.mail_from("resume", &Ok(json!({ "mail": [], "rooms": [] })))),
        ("舊後台沒回信和群組", |r| r.mail_from("resume", &Ok(json!({ "v": 1, "cursor": {}, "changed": {} })))),
        ("斷線", |r| drop(r.polls.set(Health::Lost, || true))),
        ("關掉放慢", |r| drop(r.polls.set(Health::Well, || false))),
        ("門鈴斷了", |r| r.polls.bell(false)),
    ];
    for (why, turn) in turns {
        let rings = std::sync::Arc::new(well());
        let _ear = rings.subscribe();
        rings.mail_from("resume", &Ok(quiet()));
        let from = Instant::now();
        let to = rings.clone();
        let later = MAIL_SLOW + Duration::from_secs(60);
        let task = tokio::spawn(async move {
            let mut polls = to.polls.watch();
            polls.due(Poll::Mail, BASE, from).await;
            Instant::now() - from
        });
        tokio::time::sleep(later).await;
        assert!(!task.is_finished(), "{why}：之前延著");
        turn(&rings);
        let waited = task.await.unwrap();
        assert!(waited >= later && waited < later + Duration::from_secs(1), "{why}：馬上收：{waited:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn _8823_斷線再接上_斷線那段的信可能漏了門鈴_要再補漏一次才延收信() {
    let rings = well();
    let _ear = rings.subscribe();
    rings.mail_from("resume", &Ok(quiet()));
    rings.polls.set(Health::Lost, || true);
    rings.polls.set(Health::Well, || true);
    assert_eq!(mail_due_after(&rings, Instant::now()).await, MAIL_SLOW, "接上後還沒補漏照原本十分鐘");
    rings.mail_from("resume", &Ok(quiet()));
    assert!(mail_due_after(&rings, Instant::now()).await > MAIL_SLOW, "補漏過才延");
}

#[tokio::test(start_paused = true)]
async fn _8823_沒人聽門鈴_還沒放慢_不是補漏的回應_都不延收信() {
    let rings = well();
    rings.mail_from("resume", &Ok(quiet()));
    assert_eq!(mail_due_after(&rings, Instant::now()).await, MAIL_SLOW, "沒人聽門鈴，叫不醒收信");
    let rings = Rings::default();
    let _ear = rings.subscribe();
    rings.mail_from("resume", &Ok(quiet()));
    assert_eq!(mail_due_after(&rings, Instant::now()).await, BASE, "還沒放慢");
    let rings = well();
    let mut ear = rings.subscribe();
    rings.mail_from("room_list", &Ok(json!({ "mail": [{ "id": "m1" }], "rooms": [] })));
    assert!(rung(&mut ear).is_empty());
    assert_eq!(mail_due_after(&rings, Instant::now()).await, MAIL_SLOW, "群組清單的回應不是補漏");
}

#[tokio::test(start_paused = true)]
async fn _8823_收發室在跑才讓補漏順便看信_沒在跑補漏不讀信_免得沒人收先標成送達() {
    let r = crate::relay::Relay::new("http://127.0.0.1:9".into(), "k".into(), "H".into(), "H-ASN".into());
    r.link.polls.set(Health::Well, || true);
    r.link.polls.bell(true);
    let _ear = r.link.subscribe();
    let ask = || r.resume_asking("resume", Some(json!({ "cursor": {}, "only_marks": true }))).unwrap();
    let asked = ask();
    assert_eq!(asked["only_marks"], json!(true), "收發室沒在跑：只看記號，信不讀");
    r.resume_heard("resume", &Ok(quiet()));
    assert_eq!(mail_due_after(&r.link, Instant::now()).await, MAIL_SLOW, "沒讀信，不能說沒有新信");
    r.set_bridge_running(true);
    let asked = ask();
    assert_eq!((asked.get("only_marks"), asked["cursor"].clone()), (None, json!({ "mail": null })), "收發室在跑：順便看信，信不帶游標");
    r.resume_heard("resume", &Ok(quiet()));
    let from = Instant::now();
    let waited = tokio::time::timeout(MAIL_SLOW * 2, mail_due_after(&r.link, from)).await;
    assert!(waited.is_err(), "看過沒新信，收信延後");
    r.set_bridge_running(false);
    let _ = ask();
    r.resume_heard("resume", &Ok(quiet()));
    assert_eq!(mail_due_after(&r.link, Instant::now()).await, MAIL_SLOW, "收發室停了：回原本十分鐘");
}

#[test]
fn _8904_電腦版的補漏連自己視窗的信也看_結果交給收信() {
    let r = crate::relay::Relay::new("http://127.0.0.1:9".into(), "k".into(), "H".into(), "H-ASN".into());
    assert!(r.active_names().iter().any(|n| n == "H-ASN"), "前提：這台有自己的視窗");
    r.set_bridge_running(true);
    let asked = r.resume_asking("resume", Some(json!({ "cursor": {}, "only_marks": true }))).unwrap();
    assert!(asked.get("exclude").is_none(), "自己視窗的信也由補漏看，有就叫醒畫面收");
    assert_eq!(asked["cursor"], json!({ "mail": null }));
    assert_eq!(r.resume_asking("inbox", Some(json!({}))), Some(json!({})), "只有補漏那支會帶");
    let setup = include_str!("../lib/setup.rs");
    assert!(setup.contains("r.resume_heard(action, &got);"), "電腦版的補漏要把信和群組的結果交過來");
    for kind in ["mail", "room"] {
        assert_ne!(crate::bell::bridge_pull(&Ring::Bell(BellKind::Scoped(kind.into()))), crate::bell::BridgePull::None, "{kind} 叫得醒橋");
    }
}

#[tokio::test(start_paused = true)]
async fn _8904_補漏接住而且信也看過_畫面收信改一小時保底_補漏失敗馬上回十分鐘() {
    let rings = std::sync::Arc::new(well());
    let _ear = rings.subscribe();
    let told = std::sync::Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
    let to = told.clone();
    let task = tokio::spawn(rings.polls.watch().tell(move |v| to.lock().unwrap().push(v)));
    let last = || told.lock().unwrap().last().cloned().unwrap_or(Value::Null);
    let settle = || tokio::time::sleep(Duration::from_millis(10));
    rings.polls.caught(true);
    settle().await;
    assert_eq!(last()["mail_ms"], json!(MAIL_SLOW.as_millis() as u64), "還沒看過信照十分鐘");
    rings.mail_from("resume", &Ok(quiet()));
    settle().await;
    assert_eq!(last()["mail_ms"], json!(MAIL_FLOOR.as_millis() as u64), "補漏看過沒有新信，畫面也不用十分鐘自己收");
    rings.mail_from("resume", &Err("resume HTTP 500".into()));
    settle().await;
    assert_eq!(last()["mail_ms"], json!(MAIL_SLOW.as_millis() as u64), "補漏失敗馬上回十分鐘");
    rings.mail_from("resume", &Ok(quiet()));
    rings.polls.bell(false);
    settle().await;
    assert_eq!(last()["mail_ms"], json!(MAIL_SLOW.as_millis() as u64), "門鈴斷了回十分鐘");
    rings.polls.bell(true);
    rings.mail_from("resume", &Ok(quiet()));
    rings.polls.caught(false);
    settle().await;
    assert_eq!(last()["mail_ms"], json!(MAIL_SLOW.as_millis() as u64), "補漏沒接住回十分鐘");
    task.abort();
}

#[tokio::test(start_paused = true)]
async fn _8904_補漏看過沒有新信之後一直沒再補漏_過了有效期_畫面和代收都回十分鐘() {
    assert_eq!(MAIL_FLOOR, Duration::from_secs(3600), "畫面最多一小時收一次");
    let rings = std::sync::Arc::new(well());
    let _ear = rings.subscribe();
    let told = std::sync::Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
    let to = told.clone();
    let task = tokio::spawn(rings.polls.watch().tell(move |v| to.lock().unwrap().push(v)));
    let last = || told.lock().unwrap().last().cloned().unwrap_or(Value::Null);
    let base = Duration::from_millis(crate::relay::UI_STALE_MS);
    rings.polls.caught(true);
    rings.mail_from("resume", &Ok(quiet()));
    tokio::time::sleep(Duration::from_millis(10)).await;
    assert_eq!(last()["mail_ms"], json!(MAIL_FLOOR.as_millis() as u64), "前提：剛看過信");
    assert_eq!(rings.polls.screen_stale(base), base + MAIL_FLOOR);
    tokio::time::sleep(WAITING_GOOD_FOR + Duration::from_secs(150)).await;
    assert_eq!(last()["mail_ms"], json!(MAIL_SLOW.as_millis() as u64), "補漏的消息過了有效期，畫面回十分鐘");
    assert_eq!(rings.polls.screen_stale(base), base + MAIL_SLOW, "代收門檻也回原本的");
    task.abort();
}

#[tokio::test(start_paused = true)]
async fn _8904_補漏看到自己視窗的信_走門鈴那條路叫醒畫面() {
    let rings = well();
    let mut ear = rings.subscribe();
    rings.mail_from("resume", &Ok(json!({ "v": 1, "cursor": {}, "mail": [{ "id": "m1", "to_agent": "H-ASN" }], "rooms": [] })));
    assert_eq!(rung(&mut ear), vec!["mail"]);
    assert!(crate::bell::ring_actions(&Ring::Bell(BellKind::Scoped("mail".into()))).contains(&crate::bell::BellAction::EmitBell(Some("mail".into()))), "畫面收到 mail 門鈴");
}

#[tokio::test(start_paused = true)]
async fn _8823_收發室在跑時補漏的信不帶游標_先留在信箱的信每次都列出來_收發室照十分鐘補送() {
    let r = crate::relay::Relay::new("http://127.0.0.1:9".into(), "k".into(), "H".into(), "H-ASN".into());
    r.link.polls.set(Health::Well, || true);
    r.link.polls.bell(true);
    let mut ear = r.link.subscribe();
    let cursor = json!({ "v": 1, "mail": { "at": "2026-12-30T00:00:00Z", "id": "m0" }, "rooms": { "g_1": 7 } });
    let ask = || r.resume_asking("resume", Some(json!({ "cursor": cursor.clone(), "only_marks": true }))).unwrap();
    assert_eq!(ask()["cursor"], cursor, "收發室沒在跑：游標照帶");
    r.set_bridge_running(true);
    assert_eq!(ask()["cursor"], json!({ "v": 1, "mail": null, "rooms": { "g_1": 7 } }), "收發室在跑：信不帶游標，群組照帶序號");
    let held = json!({ "v": 1, "cursor": cursor.clone(), "mail": [{ "id": "m1", "to_agent": "小幫手" }], "rooms": [] });
    for round in 0..3 {
        let _ = ask();
        r.resume_heard("resume", &Ok(held.clone()));
        assert_eq!(rung(&mut ear), vec!["mail"], "第 {round} 次補漏：留著的那封還沒確認，照樣叫醒收發室");
        assert_eq!(mail_due_after(&r.link, Instant::now()).await, MAIL_SLOW, "第 {round} 次補漏：信箱有留著的信，收發室照十分鐘再試");
    }
}

#[tokio::test(start_paused = true)]
async fn _8823_收發室一停_收信馬上回原本十分鐘_補漏卡住沒回應_過了有效期也回十分鐘() {
    let r = crate::relay::Relay::new("http://127.0.0.1:9".into(), "k".into(), "H".into(), "H-ASN".into());
    r.link.polls.set(Health::Well, || true);
    r.link.polls.bell(true);
    let _ear = r.link.subscribe();
    let ask = || r.resume_asking("resume", Some(json!({ "cursor": {}, "only_marks": true }))).unwrap();
    r.set_bridge_running(true);
    let _ = ask();
    r.resume_heard("resume", &Ok(quiet()));
    r.set_bridge_running(false);
    let _ = ask();
    r.resume_heard("resume", &Ok(quiet()));
    assert_eq!(mail_due_after(&r.link, Instant::now()).await, MAIL_SLOW, "收發室停了：馬上回十分鐘，不等原本延的有效期過");
    r.set_bridge_running(true);
    let _ = ask();
    r.resume_heard("resume", &Ok(quiet()));
    let waited = mail_due_after(&r.link, Instant::now()).await;
    assert!(waited > MAIL_SLOW && waited <= WAITING_GOOD_FOR, "補漏之後一直沒回應：過了有效期就回十分鐘那條，不等一小時：{waited:?}");
}
