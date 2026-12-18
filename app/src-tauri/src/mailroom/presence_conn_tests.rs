use crate::bell::tests::{fake_server, ok_reply};
use crate::presence_conn::*;
use crate::presence_wire::{topic_of, Roster};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::mpsc;

const TENANT: &str = "0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";
const NODE: &str = "node-4f2a";

struct Certs {
    tokens: Arc<Mutex<Vec<String>>>,
    asked: Arc<AtomicUsize>,
}

impl CertSource for Certs {
    fn current(&mut self) -> Option<Credential> {
        let i = self.asked.fetch_add(1, Ordering::SeqCst);
        let list = self.tokens.lock().unwrap();
        let token = list.get(i).or(list.last())?.clone();
        Some(Credential { token, topic: topic_of(TENANT) })
    }
}

fn certs(tokens: &[&str]) -> Certs {
    Certs { tokens: Arc::new(Mutex::new(tokens.iter().map(|t| t.to_string()).collect())), asked: Arc::new(AtomicUsize::new(0)) }
}

fn fast() -> Pace {
    Pace { retry_base_ms: 20, retry_max_ms: 40, refused_base_ms: 10, refused_max_ms: 40, refused_limit: 3, heartbeat_ms: 60_000 }
}

fn meta(phx_ref: &str, state: &str) -> Value {
    json!({"phx_ref": phx_ref, "state": state})
}

fn push(v: &Value, event: &str, payload: Value) -> String {
    json!({"topic": v["topic"], "event": event, "payload": payload, "ref": null}).to_string()
}

struct Rig {
    events: mpsc::UnboundedReceiver<Event>,
    cmds: mpsc::Sender<Command>,
    stop: tokio::sync::oneshot::Sender<()>,
    task: tokio::task::JoinHandle<()>,
}

fn start(url: String, certs: Certs, pace: Pace) -> Rig {
    let (tx, events) = mpsc::unbounded_channel();
    let (cmds, rx) = mpsc::channel(8);
    let (stop, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let task = tokio::spawn(run(crate::relay::entry_global(), url, NODE.to_string(), certs, pace, rx, async move { let _ = stop_rx.await; }, move |e| {
        let _ = tx.send(e);
    }));
    Rig { events, cmds, stop, task }
}

async fn next_event(rx: &mut mpsc::UnboundedReceiver<Event>) -> Event {
    tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.expect("5 秒內要有事件").unwrap()
}

async fn next_seen(rx: &mut mpsc::UnboundedReceiver<Value>) -> Value {
    tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.expect("5 秒內要收到").unwrap()
}

async fn finish(rig: Rig) {
    let _ = rig.stop.send(());
    tokio::time::timeout(Duration::from_secs(5), rig.task).await.unwrap().unwrap();
}

fn roster_of(pairs: &[(&str, &str)]) -> Roster {
    pairs.iter().map(|(k, s)| (k.to_string(), json!({"state": s}))).collect()
}

#[tokio::test]
async fn _5111_加入時送私有旗標憑證與節點代號() {
    let (url, mut seen) = fake_server(|v| if v["event"] == "phx_join" { vec![ok_reply(v)] } else { vec![] }).await;
    let mut rig = start(url, certs(&["token-1"]), fast());
    assert_eq!(next_event(&mut rig.events).await, Event::Joined);
    let join = next_seen(&mut seen).await;
    assert_eq!(join["topic"], format!("realtime:asn-pres-{TENANT}"));
    assert_eq!(join["payload"]["config"]["private"], true);
    assert_eq!(join["payload"]["config"]["presence"]["key"], NODE);
    assert_eq!(join["payload"]["access_token"], "token-1");
    finish(rig).await;
}

#[tokio::test]
async fn _5111_同帳號另一台加入與離開_每次都給整份節點對狀態() {
    let (url, _seen) = fake_server(|v| match v["event"].as_str() {
        Some("phx_join") => vec![
            ok_reply(v),
            push(v, "presence_state", json!({NODE: {"metas": [meta("F1", "idle")]}, "node-b": {"metas": [meta("F2", "busy")]}})),
            push(v, "presence_diff", json!({"joins": {"node-c": {"metas": [meta("F3", "waiting")]}}, "leaves": {"node-b": {"metas": [meta("F2", "busy")]}}})),
        ],
        _ => vec![],
    })
    .await;
    let mut rig = start(url, certs(&["t"]), fast());
    assert_eq!(next_event(&mut rig.events).await, Event::Joined);
    assert_eq!(next_event(&mut rig.events).await, Event::Roster(roster_of(&[(NODE, "idle"), ("node-b", "busy")])));
    assert_eq!(next_event(&mut rig.events).await, Event::Roster(roster_of(&[(NODE, "idle"), ("node-c", "waiting")])));
    finish(rig).await;
}

#[tokio::test]
async fn _5111_斷線重連後先清空再收整份_用新的憑證() {
    let joins = Arc::new(AtomicUsize::new(0));
    let counter = joins.clone();
    let (url, mut seen) = fake_server(move |v| match v["event"].as_str() {
        Some("phx_join") => {
            let n = counter.fetch_add(1, Ordering::SeqCst);
            let state = if n == 0 { json!({"node-a": {"metas": [meta("F1", "busy")]}}) } else { json!({"node-z": {"metas": [meta("F9", "idle")]}}) };
            let mut out = vec![ok_reply(v), push(v, "presence_state", state)];
            if n == 0 {
                out.push("CLOSE".into());
            }
            out
        }
        _ => vec![],
    })
    .await;
    let mut rig = start(url, certs(&["old-token", "new-token"]), fast());
    assert_eq!(next_event(&mut rig.events).await, Event::Joined);
    assert_eq!(next_event(&mut rig.events).await, Event::Roster(roster_of(&[("node-a", "busy")])));
    assert_eq!(next_event(&mut rig.events).await, Event::Down);
    assert_eq!(next_event(&mut rig.events).await, Event::Joined);
    assert_eq!(next_event(&mut rig.events).await, Event::Roster(roster_of(&[("node-z", "idle")])));
    assert_eq!(next_seen(&mut seen).await["payload"]["access_token"], "old-token");
    assert_eq!(next_seen(&mut seen).await["payload"]["access_token"], "new-token");
    finish(rig).await;
}

#[tokio::test]
async fn _5111_送出與撤下狀態_重連後自動再送一次() {
    let joins = Arc::new(AtomicUsize::new(0));
    let (counter, seen_joins) = (joins.clone(), joins.clone());
    let (url, mut seen) = fake_server(move |v| match v["event"].as_str() {
        Some("phx_join") => {
            counter.fetch_add(1, Ordering::SeqCst);
            vec![ok_reply(v)]
        }
        Some("presence") if v["payload"]["event"] == "track" && v["payload"]["payload"]["state"] == "idle" && seen_joins.load(Ordering::SeqCst) == 1 => vec!["CLOSE".into()],
        _ => vec![],
    })
    .await;
    let mut rig = start(url, certs(&["t"]), fast());
    assert_eq!(next_event(&mut rig.events).await, Event::Joined);
    assert_eq!(next_seen(&mut seen).await["event"], "phx_join");
    rig.cmds.send(Command::Track(json!({"state": "busy"}))).await.unwrap();
    let t1 = next_seen(&mut seen).await;
    assert_eq!(t1["payload"], json!({"type": "presence", "event": "track", "payload": {"state": "busy"}}));
    rig.cmds.send(Command::Track(json!({"state": "idle"}))).await.unwrap();
    assert_eq!(next_seen(&mut seen).await["payload"]["payload"]["state"], "idle");
    assert_eq!(next_event(&mut rig.events).await, Event::Down);
    assert_eq!(next_event(&mut rig.events).await, Event::Joined);
    assert_eq!(next_seen(&mut seen).await["event"], "phx_join");
    let again = next_seen(&mut seen).await;
    assert_eq!(again["payload"]["payload"], json!({"state": "idle"}), "重連後送的是最後一次的狀態");
    rig.cmds.send(Command::Untrack).await.unwrap();
    assert_eq!(next_seen(&mut seen).await["payload"], json!({"type": "presence", "event": "untrack"}));
    finish(rig).await;
}

#[tokio::test]
async fn _5111_憑證更新送在同一條連線上() {
    let (url, mut seen) = fake_server(|v| if v["event"] == "phx_join" { vec![ok_reply(v)] } else { vec![] }).await;
    let mut rig = start(url, certs(&["t"]), fast());
    assert_eq!(next_event(&mut rig.events).await, Event::Joined);
    assert_eq!(next_seen(&mut seen).await["event"], "phx_join");
    rig.cmds.send(Command::Token("fresh".into())).await.unwrap();
    let m = next_seen(&mut seen).await;
    assert_eq!(m["event"], "access_token");
    assert_eq!(m["topic"], format!("realtime:asn-pres-{TENANT}"));
    assert_eq!(m["payload"], json!({"access_token": "fresh"}));
    finish(rig).await;
}

#[tokio::test]
async fn _5111_加入被拒_講原因_有上限不重試風暴() {
    let joins = Arc::new(AtomicUsize::new(0));
    let counter = joins.clone();
    let (url, _seen) = fake_server(move |v| match v["event"].as_str() {
        Some("phx_join") => {
            counter.fetch_add(1, Ordering::SeqCst);
            vec![json!({"event": "phx_reply", "topic": v["topic"], "ref": v["ref"], "payload": {"status": "error", "response": {"reason": "Unauthorized: You do not have permissions to read from this Channel topic"}}}).to_string()]
        }
        _ => vec![],
    })
    .await;
    let mut rig = start(url, certs(&["t"]), fast());
    for _ in 0..3 {
        assert_eq!(next_event(&mut rig.events).await, Event::Refused("Unauthorized: You do not have permissions to read from this Channel topic".into()));
    }
    assert_eq!(next_event(&mut rig.events).await, Event::Ended(Ended::RefusedTooMany));
    tokio::time::timeout(Duration::from_secs(5), rig.task).await.unwrap().unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(joins.load(Ordering::SeqCst), 3, "被拒三次就停，不再敲");
}

#[tokio::test]
async fn _5111_拿不到憑證就不連線_有了才連() {
    let (url, mut seen) = fake_server(|v| if v["event"] == "phx_join" { vec![ok_reply(v)] } else { vec![] }).await;
    let list = Arc::new(Mutex::new(Vec::<String>::new()));
    let c = Certs { tokens: list.clone(), asked: Arc::new(AtomicUsize::new(0)) };
    let mut rig = start(url, c, fast());
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(seen.try_recv().is_err(), "沒憑證不該連");
    list.lock().unwrap().push("late".into());
    assert_eq!(next_event(&mut rig.events).await, Event::Joined);
    assert_eq!(next_seen(&mut seen).await["payload"]["access_token"], "late");
    finish(rig).await;
}

#[tokio::test]
async fn _5111_頻道出錯只結束這一條_門鈴那條還在() {
    let bell_joins = Arc::new(AtomicUsize::new(0));
    let bj = bell_joins.clone();
    let (bell_url, _bell_seen) = fake_server(move |v| {
        if v["event"] == "phx_join" {
            bj.fetch_add(1, Ordering::SeqCst);
            vec![ok_reply(v)]
        } else {
            vec![]
        }
    })
    .await;
    let pres_joins = Arc::new(AtomicUsize::new(0));
    let pj = pres_joins.clone();
    let (pres_url, _pres_seen) = fake_server(move |v| {
        if v["event"] == "phx_join" {
            pj.fetch_add(1, Ordering::SeqCst);
            vec![ok_reply(v), push(v, "phx_error", json!({}))]
        } else {
            vec![]
        }
    })
    .await;
    let (ring_tx, mut rings) = mpsc::unbounded_channel();
    let bell = tokio::spawn(crate::bell::run(bell_url, "relay-bell-abc".into(), move |r| {
        let _ = ring_tx.send(format!("{r:?}"));
    }));
    assert_eq!(tokio::time::timeout(Duration::from_secs(5), rings.recv()).await.unwrap().unwrap(), "Joined");
    let mut rig = start(pres_url, certs(&["t"]), fast());
    assert_eq!(next_event(&mut rig.events).await, Event::Joined);
    assert_eq!(next_event(&mut rig.events).await, Event::Down);
    assert_eq!(next_event(&mut rig.events).await, Event::Joined);
    assert!(pres_joins.load(Ordering::SeqCst) >= 2, "Presence 自己重連");
    assert_eq!(bell_joins.load(Ordering::SeqCst), 1, "門鈴那條沒有被牽連重連");
    assert!(!bell.is_finished(), "門鈴那條還在");
    finish(rig).await;
    assert!(!bell.is_finished(), "Presence 收掉之後門鈴也還在");
    bell.abort();
}

#[tokio::test]
async fn _5111_指令端丟掉就收尾() {
    let (url, _seen) = fake_server(|v| if v["event"] == "phx_join" { vec![ok_reply(v)] } else { vec![] }).await;
    let mut rig = start(url, certs(&["t"]), fast());
    assert_eq!(next_event(&mut rig.events).await, Event::Joined);
    drop(rig.cmds);
    assert_eq!(next_event(&mut rig.events).await, Event::Ended(Ended::CommandsClosed));
    tokio::time::timeout(Duration::from_secs(5), rig.task).await.unwrap().unwrap();
}
