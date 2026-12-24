use crate::bell::tests::{fake_server, ok_reply};
use crate::presence_conn::Pace;
use crate::presence_pace::{Pacing, States};
use crate::presence_run::*;
use crate::presence_view::Update;
use crate::relay::presence_token::{parse_reply, PresenceCert};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, watch};

const TENANT: &str = "0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";
const NODE: &str = "node-4f2a";
const BUSY: &str = "p_0123456789abcdef0123";
const WAIT: &str = "p_abcdef0123456789abcd";

type Fetched = Result<PresenceCert, String>;

fn cert(token: &str, secs: u64) -> Fetched {
    parse_reply(&json!({"token": token, "expires_in": secs, "topic": format!("asn-pres-{TENANT}")}))
}

fn pacing() -> Pacing {
    Pacing { settle: Duration::from_millis(60), max_hold: Duration::from_millis(600), window: Duration::from_secs(30), max_sends: 6 }
}

fn states(pairs: &[(&str, &'static str)]) -> Option<States> {
    Some(pairs.iter().map(|(k, c)| (k.to_string(), *c)).collect())
}

fn push(v: &Value, event: &str, payload: Value) -> String {
    json!({"topic": v["topic"], "event": event, "payload": payload, "ref": null}).to_string()
}

fn others_state(v: &Value) -> String {
    push(v, "presence_state", json!({"node-b": {"metas": [{"phx_ref": "r1", "v": 1, "p": {WAIT: "w"}}]}}))
}

struct Rig {
    updates: mpsc::UnboundedReceiver<Update>,
    readies: mpsc::UnboundedReceiver<bool>,
    logs: Arc<Mutex<Vec<String>>>,
    states: watch::Sender<Option<States>>,
    calls: Arc<AtomicUsize>,
    task: tokio::task::JoinHandle<()>,
}

fn start(url: String, results: Vec<Fetched>, pacing: Pacing) -> Rig {
    let (utx, updates) = mpsc::unbounded_channel();
    let (rtx, readies) = mpsc::unbounded_channel();
    let logs = Arc::new(Mutex::new(Vec::new()));
    let log_to = logs.clone();
    let sinks = Sinks {
        update: Arc::new(move |u: &Update| {
            utx.send(u.clone()).unwrap();
        }),
        ready: Arc::new(move |b| {
            rtx.send(b).unwrap();
        }),
        log: Arc::new(move |l: &str| log_to.lock().unwrap().push(l.to_string())),
    };
    let queue = Arc::new(Mutex::new(VecDeque::from(results)));
    let calls = Arc::new(AtomicUsize::new(0));
    let (q, c) = (queue.clone(), calls.clone());
    let fetch = move || {
        let (q, c) = (q.clone(), c.clone());
        async move {
            c.fetch_add(1, Ordering::SeqCst);
            q.lock().unwrap().pop_front().unwrap_or_else(|| Err("presence_token 連線失敗：測試沒有更多結果".to_string()))
        }
    };
    let (tx, rx) = watch::channel(None);
    let conn = Pace { retry_base_ms: 20, retry_max_ms: 40, refused_base_ms: 10, refused_max_ms: 40, refused_limit: 3, heartbeat_ms: 60_000 };
    let timing = Timing { conn, pacing, jitter: || 10 };
    let task = tokio::spawn(supervise(crate::relay::entry_global(), url, NODE.to_string(), fetch, rx, timing, sinks));
    Rig { updates, readies, logs, states: tx, calls, task }
}

async fn next<T>(rx: &mut mpsc::UnboundedReceiver<T>) -> T {
    tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.expect("5 秒內要有東西").unwrap()
}

async fn frame_of(rx: &mut mpsc::UnboundedReceiver<Value>, event: &str) -> Value {
    loop {
        let v = next(rx).await;
        if v["event"] == event {
            return v;
        }
    }
}

fn drain<T>(rx: &mut mpsc::UnboundedReceiver<T>) -> Vec<T> {
    std::iter::from_fn(|| rx.try_recv().ok()).collect()
}

fn join_with_state(v: &Value) -> Vec<String> {
    match v["event"].as_str() {
        Some("phx_join") => vec![ok_reply(v), others_state(v)],
        _ => vec![],
    }
}

#[tokio::test]
async fn _5111_換發成功就加入_送出夥伴狀態_收到名單後才報可用() {
    let (url, mut seen) = fake_server(join_with_state).await;
    let mut rig = start(url, vec![cert("tok-1", 1800)], pacing());
    rig.states.send(states(&[(BUSY, "b"), (WAIT, "w")])).unwrap();
    assert!(next(&mut rig.readies).await, "收到名單後報可用");
    let join = frame_of(&mut seen, "phx_join").await;
    assert_eq!(join["payload"]["config"]["private"], true);
    assert_eq!(join["payload"]["access_token"], "tok-1");
    assert_eq!(join["payload"]["config"]["presence"]["key"], NODE);
    let track = frame_of(&mut seen, "presence").await;
    assert_eq!(track["payload"]["event"], "track");
    assert_eq!(track["payload"]["payload"], json!({"v": 1, "p": {BUSY: "b", WAIT: "w"}}));
    let update = next(&mut rig.updates).await;
    assert!(update.joined);
    assert_eq!(update.by_node["node-b"][WAIT], "w", "別台的狀態轉成節點對夥伴編號對狀態碼");
    assert_eq!(rig.calls.load(Ordering::SeqCst), 1);
    rig.task.abort();
}

#[tokio::test]
async fn _5111_加入成功但沒收到名單_不報可用也不通知畫面() {
    let (url, mut seen) = fake_server(|v| if v["event"] == "phx_join" { vec![ok_reply(v)] } else { vec![] }).await;
    let mut rig = start(url, vec![cert("tok-1", 1800)], pacing());
    frame_of(&mut seen, "phx_join").await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert!(drain(&mut rig.readies).is_empty(), "沒收到名單不能報可用");
    assert!(drain(&mut rig.updates).is_empty());
    rig.task.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn _5111_換發被拒_不加入_不報可用_不連打_門鈴照常() {
    let (url, mut seen) = fake_server(join_with_state).await;
    let mut rig = start(url, vec![Err("presence_token HTTP 404 not_found".to_string())], pacing());
    let (bell_url, _bell_seen) = fake_server(|v| if v["event"] == "phx_join" { vec![ok_reply(v), push(v, "broadcast", json!({"event": "bell", "payload": {}}))] } else { vec![] }).await;
    let (ring_tx, mut rings) = mpsc::unbounded_channel();
    let bell = tokio::spawn(crate::bell::run(bell_url, "relay-bell-abc".into(), move |r| {
        ring_tx.send(format!("{r:?}")).unwrap();
    }));
    assert_eq!(next(&mut rings).await, "Joined");
    assert_eq!(next(&mut rings).await, "Bell(Legacy)", "門鈴照常響");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(rig.calls.load(Ordering::SeqCst), 1, "被拒之後不連打");
    assert!(seen.try_recv().is_err(), "沒有憑證就不連線");
    assert!(drain(&mut rig.readies).is_empty() && drain(&mut rig.updates).is_empty());
    let logs = rig.logs.lock().unwrap();
    assert_eq!(logs.len(), 1, "只記一行：{logs:?}");
    assert!(logs[0].contains("後台沒有開放忙閒憑證") && logs[0].contains("HTTP 404"), "{logs:?}");
    rig.task.abort();
    bell.abort();
}

#[tokio::test]
async fn _5111_憑證到期前沒換到_退出頻道_退回名單值並報不可用() {
    let (url, mut seen) = fake_server(join_with_state).await;
    let mut rig = start(url, vec![cert("tok-1", 1), Err("presence_token 連線失敗：timed out".to_string())], pacing());
    rig.states.send(states(&[(BUSY, "b")])).unwrap();
    assert!(next(&mut rig.readies).await);
    assert!(next(&mut rig.updates).await.joined);
    assert!(!next(&mut rig.readies).await, "到期前沒換到，要報不可用");
    let down = next(&mut rig.updates).await;
    assert!(!down.joined && down.by_node.is_empty(), "畫面退回名單值");
    let mut joins = 0;
    tokio::time::sleep(Duration::from_millis(600)).await;
    while let Ok(v) = seen.try_recv() {
        joins += usize::from(v["event"] == "phx_join");
    }
    assert_eq!(joins, 1, "退出之後不再重連");
    assert!(rig.logs.lock().unwrap().iter().any(|l| l.contains("改走名單鈴")), "{:?}", rig.logs.lock().unwrap());
    rig.task.abort();
}

#[tokio::test]
async fn _5111_快到期就換發新憑證_送給頻道_可用狀態不中斷() {
    let (url, mut seen) = fake_server(join_with_state).await;
    let mut rig = start(url, vec![cert("tok-1", 1), cert("tok-2", 1800)], pacing());
    assert!(next(&mut rig.readies).await);
    let renew = frame_of(&mut seen, "access_token").await;
    assert_eq!(renew["payload"]["access_token"], "tok-2");
    tokio::time::sleep(Duration::from_millis(1_300)).await;
    assert!(drain(&mut rig.readies).is_empty(), "換發期間沒有掉下來");
    rig.task.abort();
}

#[tokio::test]
async fn _5111_狀態連著變_安靜之後只送最後一份() {
    let (url, mut seen) = fake_server(join_with_state).await;
    let mut rig = start(url, vec![cert("tok-1", 1800)], Pacing { settle: Duration::from_secs(2), max_hold: Duration::from_secs(10), ..pacing() });
    rig.states.send(states(&[(BUSY, "b")])).unwrap();
    assert!(next(&mut rig.readies).await);
    rig.states.send(states(&[(BUSY, "i")])).unwrap();
    tokio::time::sleep(Duration::from_millis(40)).await;
    rig.states.send(states(&[(BUSY, "w")])).unwrap();
    let track = frame_of(&mut seen, "presence").await;
    assert_eq!(track["payload"]["payload"]["p"][BUSY], "w", "中間那份不送，只送最後一份：{track:?}");
    tokio::time::sleep(Duration::from_millis(300)).await;
    let extra: Vec<Value> = drain(&mut seen).into_iter().filter(|v| v["event"] == "presence").collect();
    assert!(extra.is_empty(), "安靜之後只送一份，不再補送：{extra:?}");
    rig.task.abort();
}

#[tokio::test]
async fn _5111_夥伴都沒了就取消送出_不留舊狀態() {
    let (url, mut seen) = fake_server(join_with_state).await;
    let mut rig = start(url, vec![cert("tok-1", 1800)], pacing());
    rig.states.send(states(&[(BUSY, "b")])).unwrap();
    assert!(next(&mut rig.readies).await);
    assert_eq!(frame_of(&mut seen, "presence").await["payload"]["event"], "track");
    rig.states.send(states(&[])).unwrap();
    assert_eq!(frame_of(&mut seen, "presence").await["payload"]["event"], "untrack");
    rig.task.abort();
}

#[tokio::test]
async fn _5111_加入被拒_不報可用_原因寫進記錄() {
    let (url, _seen) = fake_server(|v| {
        if v["event"] == "phx_join" {
            vec![json!({"event": "phx_reply", "topic": v["topic"], "ref": v["ref"], "payload": {"status": "error", "response": {"reason": "Unauthorized"}}}).to_string()]
        } else {
            vec![]
        }
    })
    .await;
    let mut rig = start(url, vec![cert("tok-1", 1800)], pacing());
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(drain(&mut rig.readies).is_empty());
    assert!(rig.logs.lock().unwrap().iter().any(|l| l.contains("加入被拒") && l.contains("Unauthorized")), "{:?}", rig.logs.lock().unwrap());
    rig.task.abort();
}
