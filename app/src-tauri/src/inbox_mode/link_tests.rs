use super::link::*;
use super::*;
use crate::bell::{BellKind, Ring};
use crate::cli::testsupport::{Fake, Req, Resp};
use crate::link_run_tests::{hello, pace, resumed, server, token, Do, Seen, Server};
use std::sync::Mutex;
use std::time::Duration;

const A: &str = "aaaaaaaa-0000-0000-0000-000000000001";
const B: &str = "bbbbbbbb-0000-0000-0000-000000000002";
const C: &str = "cccccccc-0000-0000-0000-000000000003";

fn mail(id: &str) -> Value {
    json!({
        "id": id, "from_node": "W", "from_agent": "W-甲", "to_node": "T", "to_agent": "T", "body": format!("內文 {id}"), "reply_to": null,
        "to_partner_id": null, "from_partner_id": null, "about_partner_id": null, "created_at": "2026-12-24T00:00:00Z", "expects_reply": true,
        "fanout_id": null, "voice": false, "kind": null, "from_owner": true, "sender_display": "擁有者", "sender_device": "家用", "sender_engine": "claude",
        "trust": "owner", "attachments": [{"id": "11111111-2222-3333-4444-555555555555", "kind": "image", "name": "貓.webp", "mime": "image/webp", "bytes": 100}],
    })
}

fn frame(seq: i64, id: &str) -> Value {
    json!({"v": 1, "t": "msg", "seq": seq, "kind": "mail", "fmt": 1, "a": "inbox", "b": {"messages": [mail(id)]}})
}

fn mail_ring() -> Ring {
    Ring::Bell(BellKind::Scoped("mail".into()))
}

fn ids(dir: &Path) -> Vec<String> {
    read_jsonl(&dir.join(INBOX_FILE)).iter().map(|m| m["id"].as_str().unwrap().to_string()).collect()
}

struct Desk {
    fake: Fake,
    held: Arc<Mutex<Vec<Value>>>,
    down: Arc<Mutex<bool>>,
    acked: Arc<Mutex<Vec<(String, bool)>>>,
    dir: tempfile::TempDir,
    inflow: Arc<Inflow>,
    wake: Arc<Notify>,
    logs: std::path::PathBuf,
    tasks: Vec<crate::rt::JoinHandle<()>>,
}

impl Drop for Desk {
    fn drop(&mut self) {
        self.tasks.iter().for_each(|t| t.abort());
    }
}

impl Desk {
    fn new() -> Desk {
        let dir = tempfile::tempdir().unwrap();
        let (held, down, acked) = (Arc::new(Mutex::new(vec![])), Arc::new(Mutex::new(false)), Arc::new(Mutex::new(vec![])));
        let (h, d, a, at) = (held.clone(), down.clone(), acked.clone(), dir.path().to_path_buf());
        let fake = Fake::start(move |req: &Req, _| match req.action().as_str() {
            "inbox" if *d.lock().unwrap() => Resp::json(500, json!({"error": "internal"})),
            "inbox" => Resp::ok(json!({ "messages": *h.lock().unwrap() })),
            "ack" => {
                let on_disk = ids(&at);
                for id in req.json()["ids"].as_array().unwrap().iter().map(|i| i.as_str().unwrap().to_string()) {
                    h.lock().unwrap().retain(|m: &Value| m["id"] != id.as_str());
                    a.lock().unwrap().push((id.clone(), on_disk.contains(&id)));
                }
                Resp::ok(json!({"acked": 1}))
            }
            _ => Resp::ok(json!({"ok": true})),
        });
        let logs = dir.path().join("bridge.log");
        Desk { fake, held, down, acked, dir, inflow: Default::default(), wake: Default::default(), logs, tasks: vec![] }
    }

    fn api(&self) -> Arc<Relay> {
        Arc::new(Relay::new(self.fake.url(), "fake-key".into(), "T".into(), "T".into()))
    }

    fn log(&self) -> Arc<BridgeLog> {
        Arc::new(BridgeLog::new(Some(self.logs.clone())))
    }

    fn run(&mut self, backoff_ms: u64) {
        self.run_every(600_000, backoff_ms);
    }

    fn run_every(&mut self, poll_ms: u64, backoff_ms: u64) {
        let dir = self.dir.path();
        let cfg = InboxCfg {
            name: "T".into(),
            engine: "inbox".into(),
            dir: dir.to_path_buf(),
            sessions_dir: dir.join("沒有sessions").into(),
            status_dir: dir.join("沒有status"),
            ledger_home: dir.join("ledger-home"),
            inflow: self.inflow.clone(),
            poll_ms,
            roster_ms: 600_000,
            backoff_ms: vec![backoff_ms],
            roster_403_retry_ms: 600_000,
            legacy_env: Vec::new,
            scan: |_| vec![],
            ops: None,
        };
        let store = InboxStore { dir: dir.to_path_buf(), seen: HashSet::new(), book: None };
        self.tasks.push(crate::rt::spawn(run_loop(self.api(), store, cfg, self.log(), self.wake.clone(), Arc::new(Notify::new()))));
    }

    fn connect(&mut self, link: &Server) -> bool {
        let relay = Arc::new(Relay::new(link.base.clone(), "fake-key".into(), "T".into(), "T".into()));
        let task = start_link_with(relay, self.dir.path(), self.inflow.clone(), self.log(), pace());
        let started = task.is_some();
        self.tasks.extend(task);
        started
    }

    fn turn_on(&self) {
        std::fs::write(self.dir.path().join("settings.json"), r#"{"version":1,"link_enabled":true}"#).unwrap();
    }

    fn pulls(&self) -> usize {
        self.fake.of("inbox").len()
    }

    fn acked(&self) -> Vec<(String, bool)> {
        self.acked.lock().unwrap().clone()
    }
}

async fn until(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..400 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("等不到：{what}");
}

#[tokio::test]
async fn _6217_下行的信直接寫檔再回收據_不必再拉一次() {
    let mut s = server(vec![token("tok-1")], |_, heard| if resumed(heard) { vec![Do::Say(frame(1, A)), Do::Say(frame(2, B))] } else { vec![] }).await;
    let mut desk = Desk::new();
    desk.turn_on();
    desk.run(600_000);
    assert!(desk.connect(&s));
    until("兩封都回收據", || desk.acked().len() == 2).await;
    assert_eq!(desk.acked(), vec![(A.to_string(), true), (B.to_string(), true)], "回收據當下信要已經在檔案裡");
    let mut stored = read_jsonl(&desk.dir.path().join(INBOX_FILE)).remove(0);
    stored["received_at"] = json!("T0");
    assert_eq!(stored, record_of(&mail(A), "T0"), "和拉回來的那一份欄位相同");
    assert_eq!(ids(desk.dir.path()), vec![A, B]);
    let Some(Seen::Token(line)) = s.seen.recv().await else { panic!("先換憑證") };
    assert!(line.starts_with("POST /relay?action=link_token "), "{line}");
    let Some(Seen::Open { path, offer }) = s.seen.recv().await else { panic!("再連線") };
    assert_eq!((path.as_str(), offer.as_str()), ("/link", "asn-link.v1, tok-1"));
}

#[tokio::test]
async fn _6217_寫不進檔就不回收據_修好後自己補收() {
    let s = server(vec![token("tok-1")], |_, heard| if resumed(heard) { vec![Do::Say(frame(1, A))] } else { vec![] }).await;
    let mut desk = Desk::new();
    desk.turn_on();
    std::fs::create_dir(desk.dir.path().join(INBOX_FILE)).unwrap();
    desk.run(300);
    until("啟動先收一次", || desk.pulls() == 1).await;
    desk.connect(&s);
    let log = || std::fs::read_to_string(&desk.logs).unwrap_or_default();
    until("記下寫不進去", || log().contains("1 mail(s) from the link not written")).await;
    assert!(desk.acked().is_empty(), "寫失敗不可回收據：{:?}", desk.acked());
    desk.held.lock().unwrap().push(mail(A));
    std::fs::remove_dir(desk.dir.path().join(INBOX_FILE)).unwrap();
    until("修好後補收", || !desk.acked().is_empty()).await;
    assert_eq!((desk.acked(), ids(desk.dir.path())), (vec![(A.to_string(), true)], vec![A.to_string()]));
    assert!(!log().contains("內文"), "內文不進記錄");
}

#[tokio::test]
async fn _6217_斷線期間的信重連後補讀_不丟也不重複() {
    let mut desk = Desk::new();
    let held = desk.held.clone();
    let s = server(vec![token("tok-1"), token("tok-2")], move |nth, heard| match (nth, resumed(heard)) {
        (1, true) => {
            held.lock().unwrap().push(mail(B));
            vec![Do::Say(frame(1, A)), Do::Close(1000)]
        }
        (2, true) => vec![Do::Say(frame(1, A)), Do::Say(frame(2, C))],
        _ => vec![],
    })
    .await;
    desk.turn_on();
    desk.run(600_000);
    until("啟動先收一次", || desk.pulls() == 1).await;
    desk.connect(&s);
    until("三封都回收據", || desk.acked().len() >= 3).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let mut got = ids(desk.dir.path());
    got.sort();
    assert_eq!((got, desk.acked().len()), (vec![A.to_string(), B.to_string(), C.to_string()], 3), "每封只寫一次、只回一次收據");
}

#[tokio::test]
async fn _6217_重連就補讀_不靠門鈴也不等輪詢() {
    let s = server(vec![token("tok-1"), token("tok-2")], |nth, heard| if nth == 1 && resumed(heard) { vec![Do::Close(1000)] } else { vec![] }).await;
    let mut desk = Desk::new();
    desk.turn_on();
    desk.run(600_000);
    until("啟動先收一次", || desk.pulls() == 1).await;
    desk.connect(&s);
    until("接上與重連各補讀一次", || desk.pulls() == 3).await;
}

#[tokio::test]
async fn _6217_第一個序號很大就整批補讀_之後的直接收() {
    let s = server(vec![token("tok-1")], |_, heard| if resumed(heard) { vec![Do::Say(frame(1_766_000_000, A)), Do::Say(frame(1_766_000_001, B))] } else { vec![] }).await;
    let mut desk = Desk::new();
    desk.turn_on();
    desk.held.lock().unwrap().push(mail(A));
    desk.run(600_000);
    desk.connect(&s);
    until("兩封都到", || desk.acked().len() == 2).await;
    assert_eq!(ids(desk.dir.path()), vec![A, B]);
}

#[tokio::test]
async fn _6217_旗標沒開_不換憑證不連線_照舊靠門鈴與輪詢() {
    let mut s = server(vec![token("tok-1")], |_, _| vec![Do::Say(frame(1, C))]).await;
    let mut desk = Desk::new();
    std::fs::write(desk.dir.path().join("settings.json"), r#"{"version":1,"link_enabled":false}"#).unwrap();
    desk.run(600_000);
    until("啟動先收一次", || desk.pulls() == 1).await;
    assert!(!desk.connect(&s));
    desk.held.lock().unwrap().push(mail(A));
    desk.wake.notify_one();
    until("門鈴照舊", || desk.acked().len() == 1).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(s.seen.try_recv().is_err(), "關著時不能碰後台的連線");
    assert_eq!((ids(desk.dir.path()), desk.pulls()), (vec![A.to_string()], 2));
}

#[tokio::test]
async fn _6217_後台沒開放_退回門鈴與輪詢_只記一行() {
    let s = server(vec![], |_, _| vec![]).await;
    let mut desk = Desk::new();
    desk.turn_on();
    desk.run(600_000);
    assert!(desk.connect(&s));
    let log = || std::fs::read_to_string(&desk.logs).unwrap_or_default();
    until("記下退回的原因", || log().contains("後台沒有開放這台的即時連線")).await;
    desk.held.lock().unwrap().push(mail(A));
    desk.wake.notify_one();
    until("門鈴照舊收信", || desk.acked().len() == 1).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(log().matches("即時連線").count(), 1, "{}", log());
}

#[tokio::test]
async fn _6217_舊信還沒補齊_新的下行不插隊() {
    let mut desk = Desk::new();
    *desk.down.lock().unwrap() = true;
    desk.held.lock().unwrap().extend([mail(A), mail(B)]);
    desk.run(400);
    until("啟動那次拉失敗", || desk.pulls() == 1).await;
    desk.inflow.arrive(&mail_ring(), &frame(1, B));
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(ids(desk.dir.path()).is_empty(), "前面的信還沒補到，先不寫後面的");
    *desk.down.lock().unwrap() = false;
    until("補齊", || desk.acked().len() == 2).await;
    assert_eq!(ids(desk.dir.path()), vec![A, B]);
}

#[tokio::test]
async fn _6217_門鈴先拉到的同一封_下行再來不重寫也不重回收據() {
    let mut desk = Desk::new();
    desk.held.lock().unwrap().push(mail(A));
    desk.run(600_000);
    until("門鈴那條先收到", || desk.acked().len() == 1).await;
    desk.inflow.arrive(&mail_ring(), &frame(1, A));
    desk.inflow.arrive(&mail_ring(), &frame(2, B));
    until("後面那封照收", || desk.acked().len() == 2).await;
    assert_eq!(desk.acked().into_iter().map(|(id, _)| id).collect::<Vec<_>>(), vec![A, B]);
    assert_eq!(ids(desk.dir.path()), vec![A, B]);
}

#[tokio::test]
async fn _6217_看不懂的下行改成拉一次_不是信的不理() {
    let with = |key: &str, value: Value| {
        let mut f = frame(1, A);
        f[key] = value;
        f
    };
    let pull = Arrived { pull: true, mails: vec![] };
    for odd in [with("fmt", json!(2)), with("fmt", Value::Null), with("b", json!({"messages": []})), with("b", json!({"messages": [{"id": ""}]})), with("b", json!({"messages": [mail(A), {"id": B}]})), json!({"v": 1, "t": "bell", "kind": "mail"})] {
        let inflow = Inflow::default();
        inflow.arrive(&mail_ring(), &odd);
        assert_eq!(inflow.take().await, pull, "{odd}");
    }
    let inflow = Inflow::default();
    inflow.arrive(&Ring::Bell(BellKind::Scoped("room".into())), &with("a", json!("room_read")));
    assert_eq!(tokio::time::timeout(Duration::from_millis(50), inflow.take()).await.ok(), Some(pull), "群組的下行只叫醒，內容由拉的那次存");
    for other in ["roster", "perm_req"] {
        let inflow = Inflow::default();
        inflow.arrive(&Ring::Bell(BellKind::Scoped(other.into())), &with("a", json!("roster")));
        assert!(tokio::time::timeout(Duration::from_millis(50), inflow.take()).await.is_err(), "{other} 不是信也不是群組，不叫醒");
    }
}

#[tokio::test]
async fn _6217_一次來太多就改成拉_不無限堆在記憶體() {
    let inflow = Inflow::default();
    for seq in 0..500 {
        inflow.arrive(&mail_ring(), &frame(seq, &format!("{seq:08}-0000-0000-0000-000000000000")));
    }
    let got = inflow.take().await;
    assert_eq!((got.pull, got.mails.len()), (true, WAITING_MAX));
}

#[test]
fn _6217_兩種模式都接上連線層_關閉時一起收掉() {
    let src = crate::settings::src_scan::prod_source(include_str!("../headless.rs")).replace("\r\n", "\n");
    let (normal, inbox) = src.split_once("fn run_inbox(").expect("有收件匣模式");
    let at = |text: &str, needle: &str| text.find(needle).unwrap_or_else(|| panic!("少了 {needle}"));
    assert!(at(normal, "crate::bridge::start_with(cfg, relay.clone(), anon_url, launch)") < at(normal, "crate::link_run::start_logged(relay.clone(), &work_dir, Default::default(), Arc::new({ let log = acct_log.clone(); move |l| log.line(l) }))"), "橋先聽，再連線");
    assert!(at(normal, "BridgeLog::new(Some(work_dir.join(\"bridge.log\")))") < at(normal, "crate::link_run::start_logged("), "連線的狀況記在 bridge.log");
    assert!(normal.contains("link.into_iter().chain(catch).for_each(|t| t.abort());"));
    assert!(at(inbox, "inbox_mode::link::start_link(relay.clone(), &work_dir, cfg.inflow.clone(), log.clone())") < at(inbox, "inbox_mode::run_loop("));
    assert!(inbox.contains("[bell, link].into_iter().flatten()"));
}

#[tokio::test]
async fn _6187_一般模式的連線狀況寫進_bridge_log_旗標關著不寫() {
    let start = |on: bool| {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("settings.json"), json!({"version": 1, "link_enabled": on}).to_string()).unwrap();
        let file = dir.path().join("bridge.log");
        let log = BridgeLog::new(Some(file.clone()));
        let relay = Arc::new(Relay::new("http://127.0.0.1:1".into(), "fake-test-key".into(), "T".into(), "T".into()));
        let task = crate::link_run::start_logged(relay, dir.path(), pace(), Arc::new(move |l| log.line(l)));
        (dir, file, task)
    };
    let (_dir, file, task) = start(true);
    until("連不上要記一行", || std::fs::read_to_string(&file).is_ok_and(|t| t.contains("即時連線暫時不通"))).await;
    task.expect("旗標開了就啟動").abort();
    let (_dir, file, task) = start(false);
    assert!(task.is_none() && !file.exists());
}

#[tokio::test]
async fn _6187_整疊_連線叫醒收過一次_保底輪詢從那次重新算() {
    let mut desk = Desk::new();
    desk.run_every(2_000, 600_000);
    until("啟動先收一次", || desk.pulls() == 1).await;
    tokio::time::sleep(Duration::from_millis(1_200)).await;
    desk.inflow.arrive(&mail_ring(), &json!({"v": 1, "t": "bell", "kind": "mail"}));
    until("連線叫醒收一次", || desk.pulls() == 2).await;
    let since = std::time::Instant::now();
    until("之後照節奏補收", || desk.pulls() == 3).await;
    assert!(since.elapsed() >= Duration::from_millis(1_500), "剛收過，不該隔 {:?} 又拉一次", since.elapsed());
}

#[tokio::test]
async fn _6219_常駐層不認得版本_收件匣模式記一行白話_照舊靠門鈴收信() {
    let refuse = json!({"v": 1, "t": "fallback", "reason": "version", "why": "too_new"});
    let mut s = server(vec![token("tok-1")], move |_, heard| if heard.is_some_and(|t| t.contains("hello")) { vec![Do::Say(refuse.clone()), Do::Close(4426)] } else { vec![] }).await;
    let mut desk = Desk::new();
    desk.turn_on();
    desk.run(600_000);
    until("啟動先收一次", || desk.pulls() == 1).await;
    assert!(desk.connect(&s));
    let log = || std::fs::read_to_string(&desk.logs).unwrap_or_default();
    until("記下版本不合", || log().contains(crate::link_core::version_note("too_new"))).await;
    assert!(matches!(s.seen.recv().await, Some(Seen::Token(_))));
    assert!(matches!(s.seen.recv().await, Some(Seen::Open { .. })));
    assert_eq!(s.seen.recv().await, Some(hello("headless")));
    desk.held.lock().unwrap().push(mail(A));
    desk.wake.notify_one();
    until("門鈴照舊", || desk.acked().len() == 1).await;
    assert_eq!(ids(desk.dir.path()), vec![A]);
}

#[tokio::test]
async fn _8821_只收信模式_來問在線的指令叫醒在線回報_不多拉一次信() {
    let link = server(vec![token("tok-1")], |nth, heard| if nth == 1 && resumed(heard) { vec![Do::Say(json!({"v": 1, "t": "cmd", "kind": "presence_ask"}))] } else { vec![] }).await;
    let d = Desk::new();
    let relay = Arc::new(Relay::new(link.base.clone(), "fake-key".into(), "T".into(), "T".into()));
    d.turn_on();
    let task = start_link_with(relay.clone(), d.dir.path(), d.inflow.clone(), d.log(), pace()).unwrap();
    assert!(d.inflow.take().await.pull, "剛接上補一次");
    let woke = tokio::time::timeout(Duration::from_secs(5), relay.presence_wake.notified()).await.is_ok();
    let more = tokio::time::timeout(Duration::from_millis(100), d.inflow.take()).await.is_ok();
    task.abort();
    assert_eq!((woke, more), (true, false));
}
