use crate::bell::{bridge_pull, ring_actions, BellAction, BellKind, BridgePull, Ring};
use crate::link_core::LinkConfig;
use crate::link_run::*;
use crate::relay::Relay;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::protocol::{frame::coding::CloseCode, CloseFrame};
use tokio_tungstenite::tungstenite::Message;

const NO_BELL: &str = "ws://127.0.0.1:9/";
const PING: &str = r#"{"v":1,"t":"ping"}"#;

#[derive(Debug, PartialEq)]
pub(crate) enum Seen {
    Token(String),
    Open { path: String, offer: String },
    Text(String),
}

pub(crate) enum Do {
    Say(Value),
    Close(u16),
}

type Say = Box<dyn Fn(usize, Option<&str>) -> Vec<Do> + Send + Sync>;

pub(crate) struct Server {
    pub(crate) base: String,
    pub(crate) seen: mpsc::UnboundedReceiver<Seen>,
}

struct Script {
    tokens: Mutex<VecDeque<(u16, Value)>>,
    opened: Mutex<usize>,
    say: Say,
    tx: mpsc::UnboundedSender<Seen>,
}

pub(crate) fn token(text: &str) -> (u16, Value) {
    (200, json!({"token": text, "expires_in": 90}))
}

fn msg(seq: i64, kind: &str) -> Value {
    json!({"v": 1, "t": "msg", "seq": seq, "kind": kind, "node": "node-b", "b": {"body": "內文"}})
}

async fn answer_token(mut sock: TcpStream, script: &Script) {
    let mut buf = vec![0u8; 8192];
    let n = sock.read(&mut buf).await.unwrap();
    let head = String::from_utf8_lossy(&buf[..n]).to_string();
    let (status, body) = script.tokens.lock().unwrap().pop_front().unwrap_or((404, json!({"error": "not_found"})));
    script.tx.send(Seen::Token(head.lines().next().unwrap_or_default().to_string())).unwrap();
    let body = body.to_string();
    let reply = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
    sock.write_all(reply.as_bytes()).await.unwrap();
}

async fn answer_link(sock: TcpStream, script: &Script) {
    let tx = script.tx.clone();
    #[allow(clippy::result_large_err)]
    let check = |req: &Request, mut res: Response| {
        let offer = req.headers()["sec-websocket-protocol"].to_str().unwrap().to_string();
        tx.send(Seen::Open { path: req.uri().to_string(), offer }).unwrap();
        res.headers_mut().insert("sec-websocket-protocol", "asn-link.v1".parse().unwrap());
        Ok(res)
    };
    let mut ws = tokio_tungstenite::accept_hdr_async(sock, check).await.unwrap();
    let nth = {
        let mut n = script.opened.lock().unwrap();
        *n += 1;
        *n
    };
    let mut heard: Option<String> = None;
    loop {
        for step in (script.say)(nth, heard.as_deref()) {
            match step {
                Do::Say(v) => ws.send(Message::text(v.to_string())).await.unwrap(),
                Do::Close(code) => {
                    ws.close(Some(CloseFrame { code: CloseCode::from(code), reason: "".into() })).await.unwrap();
                }
            }
        }
        let Some(Ok(Message::Text(t))) = ws.next().await else { return };
        script.tx.send(Seen::Text(t.to_string())).unwrap();
        heard = Some(t.to_string());
    }
}

pub(crate) async fn server(tokens: Vec<(u16, Value)>, say: impl Fn(usize, Option<&str>) -> Vec<Do> + Send + Sync + 'static) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/relay", listener.local_addr().unwrap());
    let (tx, seen) = mpsc::unbounded_channel();
    let script = Arc::new(Script { tokens: Mutex::new(tokens.into()), opened: Mutex::new(0), say: Box::new(say), tx });
    tokio::spawn(async move {
        while let Ok((sock, _)) = listener.accept().await {
            let script = script.clone();
            tokio::spawn(async move {
                let mut head = [0u8; 9];
                while sock.peek(&mut head).await.unwrap() < head.len() {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                if &head == b"GET /link" {
                    answer_link(sock, &script).await
                } else {
                    answer_token(sock, &script).await
                }
            });
        }
    });
    Server { base, seen }
}

pub(crate) fn pace() -> Pace {
    Pace { core: LinkConfig { backoff_ms: 20, backoff_max_ms: 40, ..LinkConfig::default() }, rest: |_, _| Duration::from_millis(30), ..Pace::default() }
}

struct Rig {
    relay: Arc<Relay>,
    logs: Arc<Mutex<Vec<String>>>,
    task: Option<crate::rt::JoinHandle<()>>,
    _dir: tempfile::TempDir,
}

impl Drop for Rig {
    fn drop(&mut self) {
        if let Some(t) = &self.task {
            t.abort();
        }
    }
}

fn rig(base: &str, settings: Option<Value>, pace: Pace) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    if let Some(v) = settings {
        std::fs::write(dir.path().join("settings.json"), v.to_string()).unwrap();
    }
    let relay = Arc::new(Relay::new(base.to_string(), "fake-test-key".into(), "node-a".into(), "視窗".into()));
    let logs = Arc::new(Mutex::new(vec![]));
    let log_to = logs.clone();
    relay.set_log_sink(Arc::new(move |l: &str| log_to.lock().unwrap().push(l.to_string())));
    let task = start_with(relay.clone(), dir.path(), pace);
    Rig { relay, logs, task, _dir: dir }
}

fn on() -> Option<Value> {
    Some(json!({"version": 1, "link_enabled": true}))
}

fn listen(rig: &Rig) -> mpsc::UnboundedReceiver<Ring> {
    let (tx, rx) = mpsc::unbounded_channel();
    tokio::spawn(hear(rig.relay.link.subscribe(), NO_BELL.into(), "relay-bell-abc".into(), move |ring| {
        tx.send(ring.clone()).ok();
    }));
    rx
}

async fn next<T>(rx: &mut mpsc::UnboundedReceiver<T>) -> T {
    tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.expect("5 秒內要有東西").unwrap()
}

async fn quiet<T: std::fmt::Debug>(rx: &mut mpsc::UnboundedReceiver<T>, ms: u64) {
    if let Ok(got) = tokio::time::timeout(Duration::from_millis(ms), rx.recv()).await {
        panic!("不該有東西：{got:?}");
    }
}

fn scoped(kind: &str) -> Ring {
    Ring::Bell(BellKind::Scoped(kind.into()))
}

pub(crate) fn resumed(heard: Option<&str>) -> bool {
    heard.is_some_and(|t| t.contains("resume"))
}

pub(crate) fn hello(kind: &str) -> Seen {
    Seen::Text(format!(r#"{{"v":1,"t":"hello","kind":"{kind}","ver":"{}"}}"#, env!("CARGO_PKG_VERSION")))
}

fn once(first: Vec<Value>) -> impl Fn(usize, Option<&str>) -> Vec<Do> {
    move |nth, heard| if nth == 1 && resumed(heard) { first.iter().cloned().map(Do::Say).collect() } else { vec![] }
}

#[tokio::test]
async fn _6221_電腦_收到下行就叫醒對應的迴圈_沿用門鈴的分派() {
    let frames = vec![msg(1, "mail"), json!({"v": 1, "t": "cmd", "seq": 2, "kind": "perm_req"}), json!({"v": 1, "t": "bell", "kind": "room"}), json!({"v": 1, "t": "msg", "seq": 3})];
    let s = server(vec![token("tok-1")], once(frames)).await;
    let rig = rig(&s.base, on(), pace());
    let mut rings = listen(&rig);
    let up = next(&mut rings).await;
    assert_eq!((bridge_pull(&up), &up), (BridgePull::Full, &Ring::Joined), "接上時補拉一次");
    let mail = next(&mut rings).await;
    assert_eq!(bridge_pull(&mail), BridgePull::MailOnly, "信只叫醒收信");
    let cmd = next(&mut rings).await;
    assert_eq!(ring_actions(&cmd), vec![BellAction::WakePerm], "指令只叫醒那一個迴圈");
    assert_eq!(bridge_pull(&cmd), BridgePull::None);
    assert_eq!(bridge_pull(&next(&mut rings).await), BridgePull::RoomOnly);
    let plain = next(&mut rings).await;
    assert_eq!(bridge_pull(&plain), BridgePull::Full, "沒帶種類就保守全叫醒");
    assert!(ring_actions(&plain).contains(&BellAction::WakeAcctSwitch));
}

#[tokio::test]
async fn _6221_手機_收到下行就發門鈴事件給畫面() {
    let s = server(vec![token("tok-1")], once(vec![msg(1, "mail"), msg(2, "room"), msg(3, "roster")])).await;
    let rig = rig(&s.base, on(), pace());
    let mut rings = listen(&rig);
    let mut events = vec![];
    while events.len() < 4 {
        for act in ring_actions(&next(&mut rings).await) {
            if let BellAction::EmitBell(kind) = act {
                events.push(json!({ "kind": kind }));
            }
        }
    }
    assert_eq!(events, vec![json!({"kind": null}), json!({"kind": "mail"}), json!({"kind": "room"}), json!({"kind": "roster"})]);
}

#[test]
fn _6221_手機與電腦走同一段接線_不分平台() {
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    let block = lib.split("if let Some(url) = anon_url.clone() {").nth(1).expect("有門鈴接線").split("link_run::hear(rings, url, topic, ").next().unwrap();
    let at = block.find("link_run::start(r.clone(), ").expect("有啟動連線層");
    let before: Vec<&str> = block[..at].trim_end().lines().rev().take(2).collect();
    assert!(before.iter().all(|l| !l.contains("cfg(")), "啟動連線層不能只給一個平台：{before:?}");
    assert!(block.contains("let rings = r.link.subscribe();"));
}

#[tokio::test]
async fn _6221_旗標沒開或設定檔壞掉_不換憑證也不連線() {
    for settings in [None, Some(json!({"version": 1})), Some(json!({"link_enabled": false})), Some(json!({"link_enabled": "true"})), Some(json!([1]))] {
        let mut s = server(vec![token("tok-1")], |_, _| vec![]).await;
        let rig = rig(&s.base, settings.clone(), pace());
        assert!(rig.task.is_none(), "{settings:?}");
        let mut rings = listen(&rig);
        quiet(&mut s.seen, 150).await;
        quiet(&mut rings, 20).await;
        assert!(rig.logs.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn _6221_換憑證後用子協定帶憑證_網址不帶_心跳一字不差() {
    let mut s = server(vec![token("tok-1")], |_, _| vec![]).await;
    let _rig = rig(&s.base, on(), Pace { core: LinkConfig { ping_ms: 60, ..pace().core }, ..pace() });
    let Seen::Token(line) = next(&mut s.seen).await else { panic!("先換憑證") };
    assert!(line.starts_with("POST /relay?action=link_token "), "{line}");
    assert_eq!(next(&mut s.seen).await, Seen::Open { path: "/link".into(), offer: "asn-link.v1, tok-1".into() });
    assert_eq!(next(&mut s.seen).await, hello("app"));
    assert_eq!(next(&mut s.seen).await, Seen::Text(r#"{"v":1,"t":"resume","cursor":0}"#.into()));
    assert_eq!(next(&mut s.seen).await, Seen::Text(PING.into()));
}

#[tokio::test]
async fn _6221_後台沒開放_當作沒有這個功能_只問一次只記一行_門鈴照常() {
    let mut s = server(vec![], |_, _| vec![]).await;
    let rig = rig(&s.base, on(), Pace { rest: Pace::default().rest, ..pace() });
    let (bell_url, _seen) = crate::bell::tests::fake_server(|v| if v["event"] == "phx_join" { vec![crate::bell::tests::ok_reply(v)] } else { vec![] }).await;
    let (tx, mut rings) = mpsc::unbounded_channel();
    tokio::spawn(hear(rig.relay.link.subscribe(), bell_url, "relay-bell-abc".into(), move |ring| {
        tx.send(ring.clone()).ok();
    }));
    assert_eq!(next(&mut rings).await, Ring::Joined, "現有門鈴照常");
    assert!(matches!(next(&mut s.seen).await, Seen::Token(_)));
    quiet(&mut s.seen, 400).await;
    let logs = rig.logs.lock().unwrap();
    assert_eq!(logs.len(), 1, "{logs:?}");
    assert!(logs[0].contains("後台沒有開放這台的即時連線，300 秒後再試") && logs[0].contains("HTTP 404"), "{logs:?}");
}

#[tokio::test]
async fn _6221_斷線後重連再補拉_還沒到期的憑證沿用() {
    let mut s = server(vec![token("tok-1"), token("tok-2")], |nth, heard| if nth == 1 && resumed(heard) { vec![Do::Close(1000)] } else { vec![] }).await;
    let rig = rig(&s.base, on(), pace());
    let mut rings = listen(&rig);
    assert_eq!(next(&mut rings).await, Ring::Joined);
    assert_eq!(next(&mut rings).await, Ring::Joined, "重連後再補拉一次");
    let mut opens = vec![];
    while opens.len() < 2 {
        if let Seen::Open { offer, .. } = next(&mut s.seen).await {
            opens.push(offer);
        }
    }
    assert_eq!(opens, vec!["asn-link.v1, tok-1"; 2]);
}

#[tokio::test]
async fn _6221_憑證到期被關_換一張新的再連() {
    let mut s = server(vec![token("tok-1"), token("tok-2")], |nth, heard| if nth == 1 && resumed(heard) { vec![Do::Close(4401)] } else { vec![] }).await;
    let _rig = rig(&s.base, on(), pace());
    let mut opens = vec![];
    while opens.len() < 2 {
        if let Seen::Open { offer, .. } = next(&mut s.seen).await {
            opens.push(offer);
        }
    }
    assert_eq!(opens, vec!["asn-link.v1, tok-1", "asn-link.v1, tok-2"]);
}

#[tokio::test]
async fn _6221_被取代或被撤銷_隔久一點才再連_不跟另一條搶() {
    for code in [4409, 4403] {
        let mut s = server(vec![token("tok-1"), token("tok-2")], move |_, heard| if resumed(heard) { vec![Do::Close(code)] } else { vec![] }).await;
        let rig = rig(&s.base, on(), Pace { rest: Pace::default().rest, ..pace() });
        for _ in 0..4 {
            next(&mut s.seen).await;
        }
        quiet(&mut s.seen, 400).await;
        let logs = rig.logs.lock().unwrap();
        let secs: u64 = logs[0].split_once(" 秒後再試").and_then(|(head, _)| head.rsplit('，').next()?.parse().ok()).unwrap();
        assert!(logs.len() == 1 && logs[0].contains(&code.to_string()) && secs >= 300, "{logs:?}");
    }
}

#[tokio::test]
async fn _6221_接上就斷的伺服器_退避逐次拉長_不會每秒狂連() {
    static ASKED: Mutex<Vec<u32>> = Mutex::new(vec![]);
    let s = server(vec![token("tok-1")], |_, heard| if resumed(heard) { vec![Do::Close(1000)] } else { vec![] }).await;
    let _rig = rig(
        &s.base,
        on(),
        Pace {
            rest: |_, n| {
                ASKED.lock().unwrap().push(n);
                Duration::from_millis(10)
            },
            ..pace()
        },
    );
    let t0 = std::time::Instant::now();
    while ASKED.lock().unwrap().len() < 4 && t0.elapsed() < Duration::from_secs(5) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(ASKED.lock().unwrap()[..4], [1, 2, 3, 4], "失敗次數要累加，間隔才會拉長");
    let wait = Pace::default().rest;
    let secs = |n| wait(crate::relay::presence_token::FailKind::Transient, n).as_secs();
    assert_eq!([secs(1), secs(2), secs(5), secs(50)], [5, 10, 60, 60]);
}

#[tokio::test]
async fn _6221_到期前續期_續期回覆不叫醒任何人() {
    let mut s = server(vec![token("tok-1"), token("tok-2")], |_, heard| if heard.is_some_and(|t| t.contains("renew")) { vec![Do::Say(json!({"t": "renewed", "exp": 1}))] } else { vec![] }).await;
    let rig = rig(&s.base, on(), Pace { life: Duration::from_millis(300), jitter: || 10, ..pace() });
    let mut rings = listen(&rig);
    assert_eq!(next(&mut rings).await, Ring::Joined);
    for _ in 0..5 {
        next(&mut s.seen).await;
    }
    assert_eq!(next(&mut s.seen).await, Seen::Text(r#"{"t":"renew","token":"tok-2"}"#.into()));
    quiet(&mut rings, 100).await;
}

#[tokio::test]
async fn _6221_跳號整批補拉一次_之後照新序號繼續() {
    let s = server(vec![token("tok-1")], once(vec![msg(57, "mail"), msg(57, "mail"), msg(58, "mail")])).await;
    let rig = rig(&s.base, on(), pace());
    let mut rings = listen(&rig);
    assert_eq!(next(&mut rings).await, Ring::Joined);
    assert_eq!(next(&mut rings).await, Ring::Joined, "跳號整批補拉");
    assert_eq!(next(&mut rings).await, scoped("mail"), "重複的 57 不叫醒，58 照常");
    quiet(&mut rings, 100).await;
}

#[tokio::test]
async fn _6221_心跳沒人回_收掉連線再連() {
    let mut s = server(vec![token("tok-1")], |_, _| vec![]).await;
    let rig = rig(&s.base, on(), Pace { core: LinkConfig { ping_ms: 40, ..pace().core }, ..pace() });
    let mut opens = 0;
    while opens < 2 {
        opens += usize::from(matches!(next(&mut s.seen).await, Seen::Open { .. }));
    }
    assert!(rig.logs.lock().unwrap()[0].contains("即時連線暫時不通"));
}

#[tokio::test]
async fn _6221_聽眾落後太多就當作剛接上_整批補拉() {
    let rings = Rings::default();
    let rx = rings.subscribe();
    for _ in 0..200 {
        rings.ring(scoped("mail"));
    }
    let (tx, mut got) = mpsc::unbounded_channel();
    tokio::spawn(hear(rx, NO_BELL.into(), "t".into(), move |r| {
        tx.send(r.clone()).ok();
    }));
    assert_eq!(next(&mut got).await, Ring::Joined);
}

#[test]
fn _6221_連線網址跟著後台網址走() {
    assert_eq!(link_url(crate::identity::DEFAULT_URL).as_deref(), Some("wss://relay.myasn.app/link"));
    assert_eq!(link_url("http://127.0.0.1:9/relay").as_deref(), Some("ws://127.0.0.1:9/link"));
    assert_eq!(link_url("ftp://x"), None);
}

fn versioned() -> Pace {
    Pace { core: LinkConfig { version_ms: 300, ..pace().core }, ..pace() }
}

async fn opens(s: &mut Server, want: usize) {
    let mut got = 0;
    while got < want {
        got += usize::from(matches!(next(&mut s.seen).await, Seen::Open { .. }));
    }
}

#[tokio::test]
async fn _6219_無畫面報自己是無畫面_電腦與手機報自己是視窗版() {
    for (mark, kind) in [(None, "app"), (Some("headless"), "headless")] {
        let mut s = server(vec![token("tok-1")], |_, _| vec![]).await;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("settings.json"), on().unwrap().to_string()).unwrap();
        let relay = Arc::new(Relay::new(s.base.clone(), "fake-test-key".into(), "node-a".into(), "視窗".into()));
        mark.into_iter().for_each(|m| relay.set_presence_kind(m));
        let task = start_with(relay, dir.path(), pace()).unwrap();
        opens(&mut s, 1).await;
        assert_eq!(next(&mut s.seen).await, hello(kind));
        task.abort();
    }
}

#[tokio::test]
async fn _6219_舊常駐層不理會版本_照樣收_不重連也不記錯() {
    let s = server(vec![token("tok-1")], once(vec![msg(1, "mail")])).await;
    let rig = rig(&s.base, on(), versioned());
    let mut rings = listen(&rig);
    assert_eq!(next(&mut rings).await, Ring::Joined);
    assert_eq!(next(&mut rings).await, scoped("mail"));
    quiet(&mut rings, 400).await;
    assert!(rig.logs.lock().unwrap().is_empty());
}

#[tokio::test]
async fn _6219_版本不合_只記一行白話_隔很久才再試_門鈴照常_談好後再記一行() {
    let refuse = |why: &str| vec![Do::Say(json!({"v": 1, "t": "fallback", "reason": "version", "why": why})), Do::Close(4426)];
    let mut s = server(vec![token("tok-1")], move |nth, heard| match heard {
        Some(t) if t.contains("hello") && nth <= 2 => refuse("too_old"),
        Some(t) if t.contains("hello") => vec![Do::Say(json!({"v": 1, "t": "hello"}))],
        _ => vec![],
    })
    .await;
    let t0 = std::time::Instant::now();
    let rig = rig(&s.base, on(), versioned());
    let (bell_url, _seen) = crate::bell::tests::fake_server(|v| {
        let bell = json!({"topic": v["topic"], "event": "broadcast", "payload": {"event": "bell", "payload": {"kind": "roster"}}}).to_string();
        if v["event"] == "phx_join" { vec![crate::bell::tests::ok_reply(v), bell] } else { vec![] }
    })
    .await;
    let (tx, mut rings) = mpsc::unbounded_channel();
    tokio::spawn(hear(rig.relay.link.subscribe(), bell_url, "relay-bell-abc".into(), move |ring| {
        tx.send(ring.clone()).ok();
    }));
    while next(&mut rings).await != scoped("roster") {}
    opens(&mut s, 3).await;
    assert!(t0.elapsed() >= Duration::from_millis(600), "每次都要等滿才再試：{:?}", t0.elapsed());
    let note = crate::link_core::version_note("too_old");
    while rig.logs.lock().unwrap().len() < 2 {
        assert!(t0.elapsed() < Duration::from_secs(5), "{:?}", rig.logs.lock().unwrap());
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let logs = rig.logs.lock().unwrap().clone();
    assert_eq!(logs, vec![format!("{note}，0 秒後再試"), "版本對上了，恢復即時連線".to_string()]);
}

#[tokio::test]
async fn _6219_只收到版本不合的關閉碼_也講白話_不說成後台沒開放() {
    let s = server(vec![token("tok-1")], |_, heard| if resumed(heard) { vec![Do::Close(4426)] } else { vec![] }).await;
    let rig = rig(&s.base, on(), Pace { core: LinkConfig { version_ms: 60_000, ..pace().core }, ..pace() });
    let t0 = std::time::Instant::now();
    while rig.logs.lock().unwrap().is_empty() && t0.elapsed() < Duration::from_secs(5) {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let logs = rig.logs.lock().unwrap().clone();
    assert!(logs.len() == 1 && logs[0].starts_with(crate::link_core::version_note("mismatch")), "{logs:?}");
}
