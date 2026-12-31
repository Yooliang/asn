use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Instant;

pub(crate) fn leak(s: String) -> &'static str {
    Box::leak(s.into_boxed_str())
}

#[test]
fn _4528_入口壞了才切的判斷表_共用案例檔() {
    let v: Value = serde_json::from_str(include_str!("../../../test/golden/relay-entry-cases.json")).unwrap();
    let cases = v["cases"].as_array().unwrap();
    assert!(cases.len() >= 15);
    for c in cases {
        let status = c["status"].as_u64().map(|n| n as u16);
        let want = if c["broken"].as_bool().unwrap() { Verdict::EntryBroken } else { Verdict::Healthy };
        assert_eq!(judge(status, c["body"].as_str().unwrap()), want, "{}", c["name"]);
    }
}

#[test]
fn _4528_只有預設網址才有備援_自訂網址不動() {
    for url in ["https://relay.myasn.app", "https://relay.myasn.app/", "HTTPS://Relay.MyASN.app:443", "https://relay.myasn.app?x=1"] {
        assert_eq!(fallback_of(url), Some(crate::identity::LEGACY_URL), "{url}");
    }
    for url in [crate::identity::LEGACY_URL, "https://relay.myasn.app/v1/relay", "https://relay.myasn.app.evil.com", "http://relay.myasn.app", "http://127.0.0.1:1/relay", "https://other.example.com"] {
        assert_eq!(fallback_of(url), None, "{url}");
    }
    let e = Entry::new();
    assert!(!e.mark_broken("https://other.example.com", "x"));
    assert!(!e.on_fallback());
    assert_eq!(e.current("https://other.example.com"), "https://other.example.com");
}

#[test]
fn _4528_換過去與換回_探測只在走備援時排隊_間隔內不重複() {
    let e = Entry::new();
    let t0 = Instant::now();
    assert!(!e.probe_due(t0), "走主入口時不探");
    assert!(e.mark_broken("https://relay.myasn.app", "測試"));
    assert_eq!(e.current("https://relay.myasn.app"), crate::identity::LEGACY_URL);
    assert!(!e.probe_due(t0 + Duration::from_secs(59)));
    assert!(e.probe_due(t0 + Duration::from_secs(61)));
    assert!(!e.probe_due(t0 + Duration::from_secs(62)), "剛探過又不探");
    e.mark_primary_ok();
    assert_eq!(e.current("https://relay.myasn.app"), "https://relay.myasn.app");
}

#[test]
fn _4528_登入與門鈴的網址跟著換_只換主機() {
    let e = Entry::new();
    assert_eq!(e.swap_host("wss://relay.myasn.app/realtime/v1/websocket?apikey=k&vsn=1.0.0"), "wss://relay.myasn.app/realtime/v1/websocket?apikey=k&vsn=1.0.0");
    e.mark_broken("https://relay.myasn.app", "測試");
    let h = entry::host_of(crate::identity::LEGACY_URL);
    assert_eq!(e.swap_host("wss://relay.myasn.app/realtime/v1/websocket?apikey=k&vsn=1.0.0"), format!("wss://{h}/realtime/v1/websocket?apikey=k&vsn=1.0.0"));
    assert_eq!(e.swap_host("wss://other.example.com/realtime"), "wss://other.example.com/realtime");
    let base = e.current("https://relay.myasn.app");
    assert_eq!(crate::auth::auth_base_from(&base), format!("https://{h}"));
    assert_eq!(crate::bell::ws_url(&base, "k").unwrap(), format!("wss://{h}/realtime/v1/websocket?apikey=k&vsn=1.0.0"));
}

pub(crate) fn server(reply: &'static str, seen: Arc<std::sync::Mutex<Vec<String>>>, hits: Arc<AtomicUsize>) -> String {
    use std::io::{Read, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
    std::thread::spawn(move || {
        for c in l.incoming() {
            let Ok(mut c) = c else { break };
            let mut buf = vec![0u8; 16384];
            let n = c.read(&mut buf).unwrap_or(0);
            seen.lock().unwrap().push(String::from_utf8_lossy(&buf[..n]).to_string());
            hits.fetch_add(1, Ordering::SeqCst);
            let _ = c.write_all(reply.as_bytes());
        }
    });
    url
}

pub(crate) const OK: &str = "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 21\r\nconnection: close\r\n\r\n{\"ok\":true,\"id\":\"m1\"}";
pub(crate) const CF_1027: &str = "HTTP/1.1 429 Too Many Requests\r\ncontent-type: text/plain\r\ncontent-length: 16\r\nconnection: close\r\n\r\nerror code: 1027";
pub(crate) const BACKEND_429: &str = "HTTP/1.1 429 Too Many Requests\r\ncontent-type: application/json\r\ncontent-length: 24\r\nconnection: close\r\n\r\n{\"error\":\"rate_limited\"}";
const BAD_GATEWAY: &str = "HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n";
const UNAUTH: &str = "HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: 25\r\nconnection: close\r\n\r\n{\"error\":\"unauthorized\"}";

struct Rig {
    relay: Relay,
    entry: &'static Entry,
    primary_hits: Arc<AtomicUsize>,
    fallback_hits: Arc<AtomicUsize>,
    fallback_seen: Arc<std::sync::Mutex<Vec<String>>>,
}

fn rig(primary_reply: &'static str) -> Rig {
    let (ph, fh) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let fseen = Arc::new(std::sync::Mutex::new(vec![]));
    let primary = server(primary_reply, Arc::new(std::sync::Mutex::new(vec![])), ph.clone());
    let fallback = server(OK, fseen.clone(), fh.clone());
    let entry: &'static Entry = Box::leak(Box::new(Entry::between(leak(primary.clone()), leak(fallback))));
    let relay = Relay::new(primary, "k".into(), "H".into(), "H-ASN".into()).with_entry(entry);
    Rig { relay, entry, primary_hits: ph, fallback_hits: fh, fallback_seen: fseen }
}

fn client_id_of(raw: &str) -> String {
    let body = raw.split("\r\n\r\n").nth(1).unwrap_or("");
    serde_json::from_str::<Value>(body).unwrap()["client_id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn _4528_入口回_Cloudflare_的_429_寄信改走備援_帶同一個防重複編號_之後的請求直接走備援() {
    let r = rig(CF_1027);
    let body = json!({ "to": "x", "text": "t", "client_id": "same-id-1" });
    r.relay.api("send", Some(body)).await.expect("備援收下");
    assert_eq!((r.primary_hits.load(Ordering::SeqCst), r.fallback_hits.load(Ordering::SeqCst)), (1, 1));
    assert!(r.entry.on_fallback());
    assert_eq!(client_id_of(&r.fallback_seen.lock().unwrap()[0]), "same-id-1");
    r.relay.api("whoami", None).await.expect("之後直接走備援");
    assert_eq!((r.primary_hits.load(Ordering::SeqCst), r.fallback_hits.load(Ordering::SeqCst)), (1, 2));
}

#[tokio::test]
async fn _4528_入口回_502_空內文_寄信沒帶編號也會自己補一個再送備援() {
    let r = rig(BAD_GATEWAY);
    r.relay.api("send", Some(json!({ "to": "x", "text": "t" }))).await.expect("備援收下");
    assert!(r.entry.on_fallback());
    assert!(!client_id_of(&r.fallback_seen.lock().unwrap()[0]).is_empty());
}

pub(crate) const CF_520: &str = "HTTP/1.1 520 Unknown\r\ncontent-type: text/plain\r\ncontent-length: 15\r\nconnection: close\r\n\r\nerror code: 520";

#[tokio::test]
async fn _4528_帶_Cloudflare_錯誤碼的_5xx_不能證明後台沒做完_非冪等寫入不重送_下一次才走備援() {
    let r = rig(CF_520);
    assert!(r.relay.api("ack", Some(json!({ "id": "m1" }))).await.is_err());
    assert!(r.entry.on_fallback());
    assert_eq!((r.primary_hits.load(Ordering::SeqCst), r.fallback_hits.load(Ordering::SeqCst)), (1, 0), "ack 不重送");
    r.relay.api("ack", Some(json!({ "id": "m1" }))).await.expect("下一次直接走備援");
    assert_eq!(r.fallback_hits.load(Ordering::SeqCst), 1);
    let r2 = rig(CF_520);
    r2.relay.api("send", Some(json!({ "to": "x", "text": "t" }))).await.expect("帶編號的寄信後台去重，可以重送");
    assert_eq!(r2.fallback_hits.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn _4528_後台自己回的_429_與_401_不切_也不重送() {
    for reply in [BACKEND_429, UNAUTH] {
        let r = rig(reply);
        let res = r.relay.api("send", Some(json!({ "to": "x", "text": "t" }))).await;
        assert!(res.is_err());
        assert!(!r.entry.on_fallback(), "{reply}");
        assert_eq!((r.primary_hits.load(Ordering::SeqCst), r.fallback_hits.load(Ordering::SeqCst)), (1, 0));
    }
}

#[tokio::test]
async fn _4528_連不上主入口_唯讀與連線階段失敗的請求改走備援() {
    let (fh, fseen) = (Arc::new(AtomicUsize::new(0)), Arc::new(std::sync::Mutex::new(vec![])));
    let fallback = server(OK, fseen, fh.clone());
    let dead = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port())
    };
    let entry: &'static Entry = Box::leak(Box::new(Entry::between(leak(dead.clone()), leak(fallback))));
    let relay = Relay::new(dead, "k".into(), "H".into(), "H-ASN".into()).with_entry(entry);
    relay.api("ack", Some(json!({ "id": "m1" }))).await.expect("連線根本沒建起來：沒送出去，可以安全重送");
    assert!(entry.on_fallback());
    assert_eq!(fh.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn _4528_備援也壞時不無限重送() {
    let (ph, fh) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let primary = server(CF_1027, Arc::new(std::sync::Mutex::new(vec![])), ph.clone());
    let fallback = server(BAD_GATEWAY, Arc::new(std::sync::Mutex::new(vec![])), fh.clone());
    let entry: &'static Entry = Box::leak(Box::new(Entry::between(leak(primary.clone()), leak(fallback))));
    let relay = Relay::new(primary, "k".into(), "H".into(), "H-ASN".into()).with_entry(entry);
    assert!(relay.api("send", Some(json!({ "to": "x", "text": "t" }))).await.is_err());
    assert_eq!((ph.load(Ordering::SeqCst), fh.load(Ordering::SeqCst)), (1, 1));
}

#[tokio::test]
async fn _4528_自訂網址的收發室壞了也不切() {
    let ph = Arc::new(AtomicUsize::new(0));
    let custom = server(CF_1027, Arc::new(std::sync::Mutex::new(vec![])), ph.clone());
    let relay = Relay::new(custom, "k".into(), "H".into(), "H-ASN".into());
    assert!(relay.api("send", Some(json!({ "to": "x", "text": "t" }))).await.is_err());
    assert!(!entry::global().on_fallback());
    assert_eq!(ph.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn _4528_走備援時主入口恢復_探測成功就換回() {
    let r = rig(UNAUTH);
    r.entry.mark_broken(r.relay.base(), "測試");
    assert!(r.entry.on_fallback());
    r.entry.probe(&r.relay.client).await;
    assert!(!r.entry.on_fallback());
    assert_eq!(r.primary_hits.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn _4528_call_with_key_帶錯誤碼的_5xx_非冪等寫入不重送_下一次才走備援() {
    let r = rig(CF_520);
    let (status, _) = r.relay.call_with_key("k2", "node_rotate", Some(json!({ "x": 1 }))).await.expect("回狀態碼");
    assert_eq!(status, 520);
    assert!(r.entry.on_fallback());
    assert_eq!((r.primary_hits.load(Ordering::SeqCst), r.fallback_hits.load(Ordering::SeqCst)), (1, 0));
    let (status, _) = r.relay.call_with_key("k2", "node_rotate", Some(json!({ "x": 1 }))).await.expect("下一次直接走備援");
    assert_eq!(status, 200);
    let r2 = rig(CF_1027);
    let (status, _) = r2.relay.call_with_key("k2", "node_rotate", Some(json!({ "x": 1 }))).await.expect("Cloudflare 的 429 沒轉給後台，可以重送");
    assert_eq!((status, r2.fallback_hits.load(Ordering::SeqCst)), (200, 1));
}

pub(crate) fn leaked_entry(primary: &str, fallback: &str) -> &'static Entry {
    Box::leak(Box::new(Entry::between(leak(primary.to_string()), leak(fallback.to_string()))))
}

#[tokio::test]
async fn _4528_門鈴連不上主入口就記成走備援_下一輪連到備援的主機() {
    let fallback = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let fallback_port = fallback.local_addr().unwrap().port();
    let dead_port = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let e = leaked_entry(&format!("http://127.0.0.1:{dead_port}"), &format!("http://127.0.0.1:{fallback_port}"));
    let bell = tokio::spawn(crate::bell::run_channel_via(e, Duration::from_secs(25), format!("ws://127.0.0.1:{dead_port}/realtime/v1/websocket?apikey=k"), "t".into(), false, None, std::future::pending(), |_| {}));
    let got = tokio::time::timeout(Duration::from_secs(6), fallback.accept()).await;
    bell.abort();
    assert!(got.is_ok(), "第二輪要連到備援主機");
    assert!(e.on_fallback());
}
