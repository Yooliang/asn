use super::tests::cfg_for;
use super::*;
use crate::cli::testsupport::{Fake, Req, Resp};
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

const ME: &str = "p_11111111111111111111";

type Rows = Arc<Mutex<Vec<Value>>>;

struct Desk {
    dir: tempfile::TempDir,
    fake: Fake,
    ops: Rows,
    sync: Arc<Mutex<fn(&Value) -> Resp>>,
    down: Arc<AtomicBool>,
    every_ms: (u64, u64),
    stop: Arc<Notify>,
    inflow: Arc<link::Inflow>,
}

fn taken(asked: &Value) -> Resp {
    let ids: Vec<Value> = asked["windows"].as_array().into_iter().flatten().map(|w| json!({ "partner_id": w["partner_id"] })).collect();
    Resp::ok(json!({ "ok": true, "partners": ids, "refused": [], "dropped": [] }))
}

fn asks_new(asked: &Value) -> bool {
    asked.pointer("/windows/0/name") == Some(&json!("小雨"))
}

fn desk() -> Desk {
    let ops: Rows = Default::default();
    let sync: Arc<Mutex<fn(&Value) -> Resp>> = Arc::new(Mutex::new(taken));
    let down: Arc<AtomicBool> = Default::default();
    let (rows, answer, broken) = (ops.clone(), sync.clone(), down.clone());
    let fake = Fake::start(move |req: &Req, _| match req.action().as_str() {
        "inbox" => Resp::ok(json!({ "messages": [] })),
        "partner_claim" => Resp::ok(json!({ "partner_id": ME })),
        "partner_sync" => (*answer.lock().unwrap())(&req.json()),
        "partner_op_pending" => Resp::ok(json!({ "ops": std::mem::take(&mut *rows.lock().unwrap()) })),
        "roster" if broken.load(Ordering::SeqCst) => Resp::json(503, json!({ "error": "down" })),
        _ => Resp::ok(json!({ "ok": true })),
    });
    Desk { dir: tempfile::tempdir().unwrap(), fake, ops, sync, down, every_ms: (600_000, 600_000), stop: Arc::new(Notify::new()), inflow: Default::default() }
}

fn ring_all() -> crate::bell::Ring {
    crate::bell::Ring::Bell(crate::bell::BellKind::Legacy)
}

impl Desk {
    fn start(&self) -> tokio::task::JoinHandle<()> {
        let dir = self.dir.path();
        let relay = Arc::new(Relay::new(self.fake.url(), "k".into(), "T".into(), "T".into()));
        let log = Arc::new(BridgeLog::new(None));
        let mut cfg = InboxCfg { poll_ms: self.every_ms.0, roster_ms: self.every_ms.1, engine: "muse".into(), inflow: self.inflow.clone(), ..cfg_for(dir, "皮皮") };
        ops::arm(&mut cfg, &relay, &log);
        tokio::spawn(run_loop(relay, InboxStore::open(dir).unwrap(), cfg, log, Arc::new(Notify::new()), self.stop.clone()))
    }

    async fn answered(&self, id: &str, op: Value) -> Value {
        let mut row = json!({ "id": id, "partner_id": ME });
        row.as_object_mut().unwrap().extend(op.as_object().unwrap().clone());
        self.ops.lock().unwrap().push(row);
        if self.every_ms.0 > 1_000 {
            self.inflow.arrive(&ring_all(), &json!({}));
        }
        self.told(id).await
    }

    async fn told(&self, id: &str) -> Value {
        for _ in 0..200 {
            if let Some(told) = self.fake.of("partner_op_result").iter().map(|r| r.json()).find(|r| r["id"] == id) {
                return told;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("{id} 沒有回結果");
    }

    async fn rosters(&self, n: usize) -> Vec<Value> {
        for _ in 0..200 {
            let all = self.fake.of("roster");
            if all.len() >= n {
                return all.iter().map(|r| r.json()["agents"][0].clone()).collect();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("名單沒有送到第 {n} 次");
    }

    async fn stop(&self, run: tokio::task::JoinHandle<()>) {
        self.stop.notify_one();
        tokio::time::timeout(Duration::from_secs(3), run).await.unwrap().unwrap();
    }
}

#[tokio::test]
async fn _9236_詳情答得出型號_位置_忙閒和額度_沒回報的不多說() {
    let d = desk();
    let run = d.start();
    let bare = d.answered("a", json!({ "op": "info" })).await;
    assert_eq!((bare["status"].as_str(), &bare["result"]), (Some("ok"), &json!({ "kind": "cloud", "engine": "muse", "status": "idle" })));
    report::change(d.dir.path(), |r| {
        r.limited(false, None, now_ms());
        (r.model, r.cwd, r.started_at, r.context_used, r.context_limit) = (Some("spark-1".into()), Some("/w/專案".into()), Some(5), Some(3), Some(9));
    })
    .unwrap();
    let full = d.answered("b", json!({ "op": "info" })).await;
    assert_eq!(full["result"], json!({ "kind": "cloud", "engine": "muse", "status": "quota", "model": "spark-1", "cwd": "/w/專案", "started_at": 5, "context": { "used": 3, "limit": 9 } }));
    for (id, op, who) in [("c", "close", ME), ("d", "info", "p_22222222222222222222")] {
        let no = d.answered(id, json!({ "op": op, "partner_id": who })).await;
        assert!(no["status"] == "failed" && !no["detail"].as_str().unwrap().is_empty(), "做不到的馬上說：{no}");
    }
    d.stop(run).await;
}

#[tokio::test]
async fn _9236_改名還是同一位_名單帶舊名字_重開和寄信都用新名字() {
    let d = desk();
    let run = d.start();
    let done = d.answered("a", json!({ "op": "rename", "new_name": "小雨" })).await;
    assert_eq!((done["status"].as_str(), &done["result"]), (Some("ok"), &json!({ "new_name": "小雨" })));
    let sent = d.fake.of("partner_sync").iter().map(|r| r.json()).filter(asks_new).map(|b| b["windows"][0]["partner_id"].clone()).collect::<Vec<_>>();
    assert_eq!(sent.first(), Some(&json!(ME)), "用原本的編號配新名字");
    let rows = d.rosters(2).await;
    assert_eq!((rows[1]["name"].as_str(), rows[1]["renamed_from"].as_str()), (Some("小雨"), Some("皮皮")), "群組裡的名字才會跟著改");
    let again = d.answered("b", json!({ "op": "rename", "new_name": "小雪" })).await;
    assert_eq!(again["status"], "ok");
    assert_eq!(d.rosters(3).await[2]["renamed_from"], "小雨");
    d.stop(run).await;
    let run = d.start();
    let after = d.rosters(4).await;
    assert_eq!((after[3]["name"].as_str(), after[3].get("renamed_from")), (Some("小雪"), None), "重開後還是新名字");
    d.stop(run).await;
    assert_eq!(ops::name_here(d.dir.path(), "皮皮"), "小雪");
    assert_eq!(ops::name_here(d.dir.path(), "主機改設的名字"), "主機改設的名字", "主機上另外改過設定就用主機的");
}

#[tokio::test]
async fn _9236_後台不收新名字就不改_沒回應就說還不確定_名字都回到原本的() {
    let d = desk();
    let run = d.start();
    d.rosters(1).await;
    for (id, answer, status) in [
        ("a", (|b: &Value| if asks_new(b) { Resp::ok(json!({ "ok": true, "partners": [], "dropped": ["小雨"] })) } else { taken(b) }) as fn(&Value) -> Resp, "failed"),
        ("b", |b: &Value| if asks_new(b) { Resp::json(403, json!({ "error": "no" })) } else { taken(b) }, "failed"),
        ("c", |b: &Value| if asks_new(b) { Resp::json(502, json!({ "error": "down" })) } else { taken(b) }, "unconfirmed"),
    ] {
        *d.sync.lock().unwrap() = answer;
        let told = d.answered(id, json!({ "op": "rename", "new_name": "小雨" })).await;
        assert!(told["status"] == status && !told["detail"].as_str().unwrap().is_empty(), "{id}：{told}");
        assert_eq!(ops::name_here(d.dir.path(), "皮皮"), "皮皮", "{id}");
    }
    assert_eq!(d.rosters(2).await[1]["name"], "皮皮", "不確定時馬上再報一次，後台回到原本的名字");
    let bad = d.answered("d", json!({ "op": "rename", "new_name": "" })).await;
    assert_eq!(bad["status"], "failed");
    d.stop(run).await;
}

#[tokio::test]
async fn _9236_輪詢也會取走_開起來時已經在等的也做() {
    let mut d = desk();
    d.every_ms.0 = 60;
    d.ops.lock().unwrap().push(json!({ "id": "早就在等", "partner_id": ME, "op": "info" }));
    let run = d.start();
    assert_eq!(d.told("早就在等").await["status"], "ok");
    assert_eq!(d.answered("輪詢", json!({ "op": "info" })).await["status"], "ok");
    d.stop(run).await;
}

#[tokio::test]
async fn _9236_第一份名單沒送成_先不取走_送成了再做_不會說沒有這位() {
    let mut d = desk();
    d.every_ms.1 = 80;
    d.down.store(true, Ordering::SeqCst);
    d.ops.lock().unwrap().push(json!({ "id": "a", "partner_id": ME, "op": "info" }));
    let run = d.start();
    d.rosters(2).await;
    assert!(d.fake.of("partner_op_pending").is_empty());
    d.down.store(false, Ordering::SeqCst);
    assert_eq!(d.told("a").await["status"], "ok");
    d.stop(run).await;
}

#[tokio::test]
async fn _9236_改名後那份名單沒送成_下一份還帶著舊名字() {
    let mut d = desk();
    d.every_ms.1 = 80;
    let run = d.start();
    d.rosters(1).await;
    d.down.store(true, Ordering::SeqCst);
    assert_eq!(d.answered("a", json!({ "op": "rename", "new_name": "小雨" })).await["status"], "ok");
    let failed = d.fake.of("roster").len();
    d.rosters(failed + 2).await;
    d.down.store(false, Ordering::SeqCst);
    let before = d.fake.of("roster").len();
    let rows = d.rosters(before + 3).await;
    let with_old = rows.iter().filter(|r| r["renamed_from"] == "皮皮").count();
    assert!(with_old > 2 && rows.last().unwrap().get("renamed_from").is_none(), "送成了就不再帶：{rows:?}");
    d.stop(run).await;
}

#[tokio::test]
async fn _9236_存不下新名字就不改_馬上報回舊名字() {
    let d = desk();
    let run = d.start();
    d.rosters(1).await;
    std::fs::create_dir(d.dir.path().join("name.json")).unwrap();
    assert_eq!(d.answered("a", json!({ "op": "rename", "new_name": "小雨" })).await["status"], "failed");
    assert_eq!(d.rosters(2).await[1]["name"], "皮皮");
    d.stop(run).await;
}

#[test]
fn _9236_收得到才說自己會收_門鈴和即時連線都斷了又很久才輪詢一次就不說() {
    let d = tempfile::tempdir().unwrap();
    let relay = Arc::new(Relay::new("http://127.0.0.1:9".into(), "k".into(), "T".into(), "T".into()));
    let able = || relay.caps().is_some_and(|c| c["partner_ops"] == 1);
    let armed = |poll_ms: u64| {
        let mut cfg = InboxCfg { poll_ms, ..cfg_for(d.path(), "皮皮") };
        ops::arm(&mut cfg, &relay, &Arc::new(BridgeLog::new(None)));
        cfg.inflow
    };
    armed(90_000);
    assert!(able());
    let inflow = armed(90_001);
    assert!(!able());
    let wake = Notify::new();
    inflow.bell(&crate::bell::Ring::Joined, &wake);
    assert!(able());
    inflow.arrive(&crate::bell::Ring::Joined, &json!({}));
    inflow.bell(&crate::bell::Ring::Down, &wake);
    assert!(able(), "還有即時連線");
    inflow.arrive(&crate::bell::Ring::Down, &json!({}));
    assert!(!able());
}

#[tokio::test]
async fn _9236_門鈴響了_信和操作都去看() {
    let (inflow, wake) = (link::Inflow::default(), Notify::new());
    inflow.bell(&ring_all(), &wake);
    for rung in [&wake, &inflow.ops] {
        tokio::time::timeout(Duration::from_secs(1), rung.notified()).await.unwrap();
    }
    inflow.bell(&crate::bell::Ring::Bell(crate::bell::BellKind::Scoped("room".into())), &wake);
    wake.notified().await;
    assert!(tokio::time::timeout(Duration::from_millis(50), inflow.ops.notified()).await.is_err(), "只有群組的門鈴不用多問一次");
}
