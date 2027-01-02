use super::claude_auth::*;
use crate::device_id::{self, load_or_create, DeviceKey, KnownPeers};
use crate::device_relay::pair;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

const NODE: &str = "TNODE";
const PHONE: &str = "PNODE";
const CODE: &str = "7QK2M9XD4TH8WPVC";

type Script = Arc<dyn Fn(&str, &str) -> (u16, String) + Send + Sync>;

struct Fake {
    url: String,
    hits: Arc<Mutex<Vec<(String, String)>>>,
}

impl Fake {
    fn count(&self, action: &str) -> usize {
        self.hits.lock().unwrap().iter().filter(|(a, _)| a == action).count()
    }
    fn total(&self) -> usize {
        self.hits.lock().unwrap().len()
    }
    fn body(&self, action: &str) -> Value {
        let h = self.hits.lock().unwrap();
        serde_json::from_str(&h.iter().find(|(a, _)| a == action).unwrap().1).unwrap()
    }
}

fn fake(script: Script) -> Fake {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/relay", listener.local_addr().unwrap());
    let hits = Arc::new(Mutex::new(Vec::new()));
    let log = hits.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut s) = stream else { continue };
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            let (head_end, len) = loop {
                let n = s.read(&mut chunk).unwrap_or(0);
                buf.extend_from_slice(&chunk[..n]);
                if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..i]).to_lowercase();
                    let len = head.lines().find_map(|l| l.strip_prefix("content-length:")).and_then(|v| v.trim().parse::<usize>().ok()).unwrap_or(0);
                    break (i + 4, len);
                }
                if n == 0 {
                    break (buf.len(), 0);
                }
            };
            while buf.len() < head_end + len {
                let n = s.read(&mut chunk).unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
            }
            let first = String::from_utf8_lossy(&buf).lines().next().unwrap_or("").to_string();
            let action = first.split("action=").nth(1).and_then(|r| r.split(' ').next()).unwrap_or("").to_string();
            let body = String::from_utf8_lossy(&buf[head_end..(head_end + len).min(buf.len())]).to_string();
            log.lock().unwrap().push((action.clone(), body.clone()));
            let (code, out) = script(&action, &body);
            let _ = write!(s, "HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{out}", out.len());
        }
    });
    Fake { url, hits }
}

fn key() -> (tempfile::TempDir, DeviceKey) {
    let d = tempfile::tempdir().unwrap();
    let k = load_or_create(d.path(), &crate::auth::PlainFile).unwrap();
    (d, k)
}

struct World {
    dir: tempfile::TempDir,
    phone: DeviceKey,
    node: DeviceKey,
    _keep: Vec<tempfile::TempDir>,
}

fn world() -> World {
    let (d1, phone) = key();
    let (d2, node) = key();
    World { dir: tempfile::tempdir().unwrap(), phone, node, _keep: vec![d1, d2] }
}

impl World {
    fn node_pub(&self) -> String {
        self.node.public_b64()
    }
    fn trust(&self) {
        device_id::live::see(self.dir.path(), NODE, "工作機", &self.node_pub(), 1).unwrap();
        assert!(device_id::live::confirm(self.dir.path(), NODE, &device_id::fingerprint(&self.node_pub()), 2).unwrap());
    }
    fn known(&self) -> KnownPeers {
        device_id::live::known(self.dir.path()).unwrap()
    }
}

fn accepting() -> Script {
    Arc::new(|action, _| match action {
        "node_setup_request" => (200, json!({ "ok": true, "already": false, "state": "pending" }).to_string()),
        _ => (404, "{}".into()),
    })
}

fn client() -> reqwest::Client {
    reqwest::Client::new()
}

fn now_s() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

async fn send(w: &World, f: &Fake, code: Option<&str>) -> Result<Value, String> {
    send_request(&client(), &f.url, "tok", &w.known(), &w.phone, NODE, PHONE, code, now_s()).await
}

#[tokio::test]
async fn 未核對的那台_手機不送任何請求() {
    let w = world();
    let f = fake(accepting());
    assert_eq!(send(&w, &f, Some(CODE)).await.unwrap(), json!({ "state": "untrusted" }));
    device_id::live::see(w.dir.path(), NODE, "工作機", &w.node_pub(), 1).unwrap();
    assert!(w.known().peer(NODE).unwrap().confirmed_at.is_none(), "只記住候選，還不算信任");
    assert_eq!(send(&w, &f, Some(CODE)).await.unwrap(), json!({ "state": "untrusted" }));
    assert_eq!(f.total(), 0, "未核對就不送出");
}

#[tokio::test]
async fn 核對過_帶對的配對碼_才送一筆_本文是第二版_模式是授權() {
    let w = world();
    w.trust();
    let f = fake(accepting());
    let out = send(&w, &f, Some("7qk2-m9xd-4th8-wpvc")).await.unwrap();
    assert!(out["rid"].as_str().is_some_and(|r| r.len() == 22), "{out}");
    assert_eq!(f.count("node_setup_request"), 1);
    let b = f.body("node_setup_request");
    assert_eq!((b["kind"].as_str(), b["mode"].as_str(), b["node"].as_str(), b["p_node"].as_str()), (Some("claude"), Some(MODE), Some(NODE), Some(PHONE)));
    let payload: Value = serde_json::from_str(b["payload"].as_str().unwrap()).unwrap();
    assert_eq!(payload["v"], "asn-device-login-req-v2");
    assert_eq!(payload["pair_proof"].as_str().unwrap().len(), 64);
    assert!(device_id::verify(&w.phone.public_b64(), b["payload"].as_str().unwrap().as_bytes(), b["sig"].as_str().unwrap()));
    assert!(!f.hits.lock().unwrap()[0].1.contains(CODE), "配對碼本身不上後台");
    assert!(super::pending_logins().lock().unwrap().contains_key(out["rid"].as_str().unwrap()));
}

#[tokio::test]
async fn 配對碼格式不對_不送_沒配對也沒碼_不送() {
    let w = world();
    w.trust();
    let f = fake(accepting());
    for bad in ["", "   ", "7QK2", "7QK2M9XD4TH8WPV!", "7QK2M9XD4TH8WPVCX"] {
        let out = send(&w, &f, Some(bad)).await.unwrap();
        assert_eq!(out["state"], if bad.trim().is_empty() { "need_pair" } else { "bad_code" }, "{bad:?}");
    }
    assert_eq!(send(&w, &f, None).await.unwrap(), json!({ "state": "need_pair" }));
    assert_eq!(f.total(), 0);
}

#[tokio::test]
async fn 已配對的那台_免碼_送第一版本文() {
    let w = world();
    w.trust();
    mark_paired_after_ready(w.dir.path(), NODE, "claude", 5);
    let f = fake(accepting());
    let out = send(&w, &f, None).await.unwrap();
    assert!(out["rid"].is_string(), "{out}");
    let payload: Value = serde_json::from_str(f.body("node_setup_request")["payload"].as_str().unwrap()).unwrap();
    assert_eq!(payload["v"], "asn-device-login-req-v1");
    assert!(payload.get("pair_proof").is_none());
}

#[tokio::test]
async fn 那台已經有進行中的授權_不留私鑰() {
    let w = world();
    w.trust();
    let f = fake(Arc::new(|_, _| (200, json!({ "ok": true, "already": true, "kind": "claude" }).to_string())));
    let out = send(&w, &f, Some(CODE)).await.unwrap();
    assert_eq!(out, json!({ "already": true, "kind": "claude" }));
}

#[test]
fn 已配對的標記只在授權成功時記_別家不記_清得掉() {
    let w = world();
    w.trust();
    mark_paired_after_ready(w.dir.path(), NODE, "codex", 9);
    assert_eq!(node_state(&w.known(), NODE), json!({ "trusted": true, "paired": false }));
    mark_paired_after_ready(w.dir.path(), NODE, "claude", 9);
    assert_eq!(node_state(&w.known(), NODE), json!({ "trusted": true, "paired": true }));
    assert!(device_id::live::set_node_paired(w.dir.path(), NODE, false, 0).unwrap());
    assert_eq!(node_state(&w.known(), NODE), json!({ "trusted": true, "paired": false }));
    assert_eq!(node_state(&KnownPeers::default(), "X"), json!({ "trusted": false, "paired": false }));
}

fn key_script(sign_pub: String) -> Script {
    Arc::new(move |action, _| if action == "node_device_key" { (200, json!({ "sign_pub": sign_pub }).to_string()) } else { (404, "{}".into()) })
}

async fn fetch(w: &World, f: &Fake) -> Result<Adopted, String> {
    fetch_node_key(&client(), &f.url, "tok", w.dir.path(), NODE, "工作機", 7).await
}

#[tokio::test]
async fn 後台回的公鑰只是候選_記住但不算信任_畫面拿不到公鑰與指紋() {
    let w = world();
    let f = fake(key_script(w.node_pub()));
    let out = fetch(&w, &f).await.unwrap();
    assert_eq!(out.view["state"], "candidate");
    assert!(out.changed_pub.is_none());
    let shown = out.view.to_string();
    assert!(!shown.contains(&w.node_pub()) && !shown.contains(&device_id::fingerprint(&w.node_pub())), "{shown}");
    let peer = w.known().peer(NODE).cloned().unwrap();
    assert_eq!((peer.sign_pub.as_str(), peer.confirmed_at), (w.node_pub().as_str(), None));
    assert_eq!(f.body("node_device_key"), json!({ "node": NODE }));
    assert_eq!(send(&w, &f, Some(CODE)).await.unwrap(), json!({ "state": "untrusted" }), "候選不能拿來發請求");
}

#[tokio::test]
async fn 後台換了公鑰給已記住的那台_拒絕_不覆蓋_也不送請求() {
    let w = world();
    w.trust();
    let (_d, other) = key();
    let f = fake(key_script(other.public_b64()));
    let out = fetch(&w, &f).await.unwrap();
    assert_eq!(out.view["state"], "changed");
    assert_eq!(out.changed_pub.as_deref(), Some(other.public_b64().as_str()));
    let peer = w.known().peer(NODE).cloned().unwrap();
    assert_eq!(peer.sign_pub, w.node_pub(), "釘住的公鑰不被後台覆蓋");
    assert!(peer.confirmed_at.is_some());
    let g = fake(accepting());
    let sent = send(&w, &g, Some(CODE)).await.unwrap();
    assert!(sent["rid"].is_string());
    let payload = g.body("node_setup_request");
    let parsed: Value = serde_json::from_str(payload["payload"].as_str().unwrap()).unwrap();
    let rid = parsed["rid"].as_str().unwrap();
    let want = pair::proof(CODE, &pair::ProofParts { t_node: NODE, t_sign_pub: &w.node_pub(), p_node: PHONE, p_sign_pub: &w.phone.public_b64(), rid });
    assert_eq!(parsed["pair_proof"], want, "證明綁的是釘住的公鑰，不是後台給的");
}

#[tokio::test]
async fn 後台說帶本人證明_直接算信任_公鑰換了也換掉() {
    let w = world();
    w.trust();
    let (_d, other) = key();
    let sent = other.public_b64();
    let f = fake(Arc::new(move |action, _| if action == "node_device_key" { (200, json!({ "sign_pub": sent, "signed": true }).to_string()) } else { (404, "{}".into()) }));
    let out = fetch(&w, &f).await.unwrap();
    assert_eq!(out.view["state"], "trusted");
    assert!(out.changed_pub.is_none());
    assert_eq!(w.known().peer(NODE).unwrap().sign_pub, other.public_b64());
}

#[tokio::test]
async fn 後台各種回應對應成固定狀態() {
    let w = world();
    let cases: Vec<(u16, &str, Option<&str>)> = vec![
        (404, r#"{"error":"no_key"}"#, Some("no_key")),
        (403, r#"{"error":"forbidden"}"#, Some("not_found")),
        (400, r#"{"error":"bad_request"}"#, Some("unsupported")),
        (404, "not json", Some("unsupported")),
        (200, r#"{"sign_pub":"bad"}"#, Some("no_key")),
        (200, "{}", Some("no_key")),
        (500, r#"{"error":"internal"}"#, None),
    ];
    for (code, body, want) in cases {
        let b = body.to_string();
        let f = fake(Arc::new(move |_, _| (code, b.clone())));
        let out = fetch(&w, &f).await;
        match want {
            Some(state) => assert_eq!(out.unwrap().view["state"], state, "{code} {body}"),
            None => assert_eq!(out.err().as_deref(), Some("setup:internal")),
        }
    }
    assert!(w.known().peer(NODE).is_none(), "壞回應不記住任何東西");
}

#[test]
fn 守門_指令先查核對過才交給送出函式() {
    let src = include_str!("../../accounts/account.rs").replace("\r\n", "\n");
    let body = src.split(concat!("pub async fn setup_device_", "request(")).nth(1).unwrap().split("\n}\n").next().unwrap();
    let (check, untrusted, send) = (body.find("confirmed_at.is_some()").unwrap(), body.find("\"state\": \"untrusted\"").unwrap(), body.find("claude_auth::send_request(").unwrap());
    assert!(check < untrusted && untrusted < send, "沒核對過就回 untrusted，不走送出函式");
    let plan = include_str!("claude_auth.rs");
    let first = plan.split("pub fn plan_request(").nth(1).unwrap();
    assert!(first.find("confirmed_at.is_some()").unwrap() < first.find("new_paired_request(").unwrap(), "函式裡也要再查一次");
}

#[test]
fn 守門_配對碼與公鑰不進記錄() {
    let src = include_str!("claude_auth.rs");
    for line in src.lines().filter(|l| l.contains("elog!")) {
        assert!(!line.contains("code") && !line.contains("sign_pub") && !line.contains("proof"), "{line}");
    }
}
