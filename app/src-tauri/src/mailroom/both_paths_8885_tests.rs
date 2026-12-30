use crate::bell::tests::{fake_server, ok_reply};
use crate::bell::{ring_actions, run_channel_via, Event, Ring};
use crate::link_asks::Ask;
use crate::link_asks_tests::{none_waiting, settle, waits};
use crate::link_run::{hear_with_bell, Rings};
use crate::poll_pace::Poll;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::time::Instant;

const MS: fn(u64) -> Duration = Duration::from_millis;

async fn soon<T>(rx: &mut mpsc::UnboundedReceiver<T>) -> T {
    tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.expect("5 秒內要收到").unwrap()
}

#[test]
fn _8885_門鈴沒通_六種都照原節奏_接回來才等通知() {
    let rings = Rings::default();
    let _ear = rings.subscribe();
    settle(&rings);
    rings.waiting_heard(&none_waiting());
    assert_eq!(waits(&rings).len(), Ask::ALL.len());
    rings.polls.bell(false);
    assert!(waits(&rings).is_empty(), "只剩常駐連線一條路");
    rings.waiting_heard(&none_waiting());
    assert!(waits(&rings).is_empty(), "補漏正常也不算兩條都通");
    rings.polls.bell(true);
    assert_eq!(waits(&rings).len(), Ask::ALL.len());
}

#[tokio::test]
async fn _8885_等到一半門鈴斷了_早過了原節奏的時間就馬上問() {
    let rings = Arc::new(Rings::default());
    let _ear = rings.subscribe();
    settle(&rings);
    rings.waiting_heard(&none_waiting());
    let mut polls = rings.polls.watch();
    let from = Instant::now();
    let quiet = tokio::time::timeout(MS(400), polls.due(Poll::Asked(Ask::Secret), MS(50), from)).await;
    assert!(quiet.is_err(), "兩條都通時不照原節奏問");
    let to = rings.clone();
    tokio::spawn(async move {
        tokio::time::sleep(MS(50)).await;
        to.polls.bell(false);
    });
    let asked = tokio::time::timeout(Duration::from_secs(5), polls.due(Poll::Asked(Ask::Secret), MS(50), from)).await;
    assert!(asked.is_ok(), "門鈴斷了要照原節奏問");
}

#[tokio::test]
async fn _8885_只丟掉其中一條的通知_另一條照樣叫得醒() {
    let (knock, knocks) = tokio::sync::watch::channel(false);
    let (url, _seen) = fake_server(move |v| match v["event"].as_str() {
        Some("phx_join") if *knocks.borrow() => vec![ok_reply(v), json!({"event": "broadcast", "topic": v["topic"], "payload": {"event": "bell", "payload": {}}}).to_string()],
        Some("phx_join") => vec![ok_reply(v)],
        _ => vec![],
    })
    .await;
    for by_bell in [true, false] {
        knock.send_replace(by_bell);
        let rings = Arc::new(Rings::default());
        let (tx, mut heard) = mpsc::unbounded_channel();
        let ear = tokio::spawn(hear_with_bell(rings.subscribe(), url.clone(), "relay-bell-abc".into(), |_| {}, move |ring| drop(tx.send(ring.clone()))));
        assert_eq!(soon(&mut heard).await, Ring::Joined);
        if !by_bell {
            let mut body = none_waiting();
            body["pending"]["secret_req"] = json!(true);
            rings.waiting_heard(&body);
        }
        let ring = soon(&mut heard).await;
        #[cfg(desktop)]
        assert!(ring_actions(&ring).contains(&crate::bell::BellAction::WakeSecret), "只有門鈴={by_bell}：{ring:?}");
        #[cfg(not(desktop))]
        assert!(!ring_actions(&ring).is_empty());
        assert!(tokio::time::timeout(MS(100), heard.recv()).await.is_err(), "另一條真的沒送");
        ear.abort();
    }
}

async fn channel(reply: impl Fn(&Value) -> Vec<String> + Send + Sync + 'static) -> (mpsc::UnboundedReceiver<&'static str>, mpsc::UnboundedReceiver<Value>, tokio::task::JoinHandle<()>) {
    let (url, seen) = fake_server(reply).await;
    let (tx, events) = mpsc::unbounded_channel();
    let on_event = move |e: Event| {
        let _ = tx.send(match e {
            Event::Joined => "接上",
            Event::Down => "斷線",
            Event::Broadcast { .. } => "訊息",
        });
    };
    let task = tokio::spawn(run_channel_via(crate::relay::entry_global(), MS(150), url, "relay-bell-abc".into(), false, None, std::future::pending(), on_event));
    (events, seen, task)
}

#[tokio::test]
async fn _8885_心跳沒有回應就當成斷線_重新連() {
    let (mut events, mut seen, task) = channel(|v| if v["event"] == "phx_join" { vec![ok_reply(v)] } else { vec![] }).await;
    assert_eq!([soon(&mut events).await, soon(&mut events).await, soon(&mut events).await], ["接上", "斷線", "接上"]);
    let mut asked = vec![];
    while asked.iter().filter(|e| *e == "phx_join").count() < 2 {
        asked.push(soon(&mut seen).await["event"].as_str().unwrap().to_string());
    }
    assert_eq!(asked, ["phx_join", "heartbeat", "phx_join"], "送過一次心跳沒回，下一次就重連");
    task.abort();
}

#[tokio::test]
async fn _8885_心跳有回應就一直接著_加入沒有回應也會重連() {
    let (mut events, _seen, task) = channel(|v| vec![ok_reply(v)]).await;
    assert_eq!(soon(&mut events).await, "接上");
    assert!(tokio::time::timeout(MS(1200), events.recv()).await.is_err(), "好好的連線不能自己斷");
    task.abort();
    let (_events, mut seen, task) = channel(|_| vec![]).await;
    assert_eq!([soon(&mut seen).await["event"].clone(), soon(&mut seen).await["event"].clone()], ["phx_join", "phx_join"]);
    task.abort();
}

#[tokio::test]
async fn _8885_心跳剛送出電腦就睡著_醒來先等一輪回應_不當成斷線() {
    let (mut events, _seen, task) = channel(|v| {
        if v["event"] == "heartbeat" {
            std::thread::sleep(MS(500));
        }
        vec![ok_reply(v)]
    })
    .await;
    assert_eq!(soon(&mut events).await, "接上");
    assert!(tokio::time::timeout(Duration::from_secs(8), events.recv()).await.is_err(), "睡著的時間不能算成沒回應");
    task.abort();
}

#[test]
fn _8885_連線死掉一分鐘內就發現_比最短的請求有效期早() {
    assert!(crate::bell::BEAT_EVERY * 2 < Duration::from_secs(60));
}
