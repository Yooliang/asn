use super::*;
use crate::bridge::core::BridgeLog;
use crate::bridge::engines::acp_config::WorkerKey;
use crate::bridge::engines::acp_doing::{board, of_agy, share};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

async fn backend(reached: impl Fn(usize) -> bool + Send + 'static) -> (String, mpsc::UnboundedReceiver<Value>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/relay", listener.local_addr().unwrap());
    let (tx, rx) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        for nth in 0.. {
            let Ok((mut sock, _)) = listener.accept().await else { return };
            let (mut got, mut buf) = (vec![], vec![0u8; 65536]);
            let body: Value = loop {
                let n = sock.read(&mut buf).await.unwrap();
                got.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&got);
                if let Some(v) = text.split_once("\r\n\r\n").and_then(|(_, b)| serde_json::from_str(b).ok()) {
                    assert!(text.contains("action=doing_tell"), "{text}");
                    break v;
                }
            };
            let out = json!({ "reached": reached(nth) }).to_string();
            let said = format!("HTTP/1.1 200 X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{out}", out.len());
            sock.write_all(said.as_bytes()).await.unwrap();
            tx.send(body).ok();
        }
    });
    (base, rx)
}

struct Rig {
    relay: Arc<crate::relay::Relay>,
    heard: mpsc::UnboundedReceiver<Value>,
    task: crate::rt::JoinHandle<()>,
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Rig {
    async fn new(worker: &str, reached: impl Fn(usize) -> bool + Send + 'static) -> Rig {
        let (base, heard) = backend(reached).await;
        let relay = Arc::new(crate::relay::Relay::new(base, "k".into(), "PC".into(), "w".into()));
        let dir = directory();
        dir.state.write().unwrap().workers.insert((Engine("acp".into()), worker.into()), p(1));
        let task = crate::rt::spawn(share::run(relay.clone(), Some(dir), Arc::new(BridgeLog::new(None))));
        tokio::time::sleep(Duration::from_millis(50)).await;
        Rig { relay, heard, task }
    }

    fn ask(&self, fresh: bool) {
        assert!(self.relay.link.doing.caught(&json!({ "v": 1, "t": "cmd", "kind": "doing_ask", "partner": p(1).to_string(), "to": "PHONE", "fresh": fresh })));
    }

    async fn next(&mut self) -> Value {
        tokio::time::timeout(Duration::from_secs(3), self.heard.recv()).await.expect("三秒內要送到").unwrap()
    }

    async fn silent(&mut self) -> bool {
        tokio::time::timeout(Duration::from_millis(2600), self.heard.recv()).await.is_err()
    }
}

fn edit(state: &str) -> Value {
    json!({ "step_index": 1, "state": state, "tool_name": "write_to_file", "tool_info": { "parameters": { "TargetFile": "/w/報價單.xlsx" } } })
}

fn told(v: &Value) -> (bool, Vec<(String, bool)>) {
    let runs = v["runs"].as_array().unwrap();
    (v["all"] == true, runs.iter().map(|r| (r["mail"].as_str().unwrap().to_string(), r["took"].is_null())).collect())
}

#[tokio::test]
async fn _9256_有人看才送_三秒內跟著變_沒變不送_續問也會回一聲() {
    let w = WorkerKey::new("share-a").unwrap();
    board().turn(Some(w.clone()), "m0").over(true);
    let turn = board().turn(Some(w.clone()), "m1");
    let mut rig = Rig::new("share-a", |_| true).await;
    board().step(&w, of_agy(&edit("ACTIVE")));
    assert!(rig.silent().await, "沒有人看就一則都不送");
    rig.ask(true);
    let first = rig.next().await;
    assert_eq!((first["to"].as_str(), first["partner"].as_str()), (Some("PHONE"), Some(p(1).to_string().as_str())));
    assert_eq!(told(&first), (true, vec![("m0".into(), false), ("m1".into(), true)]));
    assert_eq!(first["runs"][1]["steps"][0]["f"], "報價單.xlsx");
    assert!(rig.silent().await, "沒變就不送");
    board().step(&w, of_agy(&edit("DONE")));
    let next = rig.next().await;
    assert_eq!((told(&next), next["runs"][0]["steps"][0]["s"].as_str()), ((false, vec![("m1".into(), true)]), Some("done")), "只送有變的那一輪");
    turn.over(true);
    assert_eq!(told(&rig.next().await), (false, vec![("m1".into(), false)]), "做完也要送到");
    rig.ask(false);
    assert_eq!(told(&rig.next().await), (false, vec![]), "續問要回一聲，讓對方知道還連著");
    rig.ask(true);
    assert_eq!(told(&rig.next().await).1.len(), 2, "重新接上要整份");
}

#[tokio::test]
async fn _9256_看的人不在了就停_再問從頭給() {
    let w = WorkerKey::new("share-b").unwrap();
    let _turn = board().turn(Some(w.clone()), "m1");
    let mut rig = Rig::new("share-b", |nth| nth > 0).await;
    rig.ask(false);
    rig.next().await;
    board().step(&w, of_agy(&edit("ACTIVE")));
    assert!(rig.silent().await, "送不到就不再送");
    rig.ask(false);
    assert_eq!(told(&rig.next().await), (true, vec![("m1".into(), true)]));
}

#[test]
fn _9256_橋一啟動就等人來問_電腦版與無畫面版同一條() {
    let start = source(include_str!("../../bridge/mod/start_run.rs"));
    assert!(start.contains("tasks.push(crate::rt::spawn(engines::acp_doing::share::run(relay.clone(), directory.clone(), log.clone())))"), "橋啟動時沒有接上送步驟的那一條");
}
