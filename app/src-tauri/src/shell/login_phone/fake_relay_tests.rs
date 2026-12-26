use crate::secret_remote::crypto::seal;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

pub const SECRET_ID: &str = "22222222-2222-2222-2222-222222222222";

#[derive(Default)]
pub struct Script {
    pub presence: Mutex<Value>,
    pub answer: Mutex<Option<String>>,
    pub deny: AtomicBool,
    pub delivered: AtomicBool,
    pub not_owned: AtomicBool,
    pub put_gone: AtomicBool,
    pub hold_secret: AtomicBool,
    pub old_alert: AtomicBool,
    pub last_pub: Mutex<Option<String>>,
    pub fetches: AtomicUsize,
}

pub struct FakeRelay {
    pub url: String,
    pub calls: Arc<Mutex<Vec<(String, String)>>>,
    pub script: Arc<Script>,
}

impl FakeRelay {
    pub fn count(&self, action: &str) -> usize {
        self.calls.lock().unwrap().iter().filter(|(a, _)| a == action).count()
    }

    pub fn total(&self) -> usize {
        self.calls.lock().unwrap().len()
    }

    pub fn bodies(&self, action: &str) -> Vec<Value> {
        self.calls.lock().unwrap().iter().filter(|(a, _)| a == action).map(|(_, b)| serde_json::from_str(b).unwrap_or(Value::Null)).collect()
    }

    pub fn raw_all(&self) -> String {
        self.calls.lock().unwrap().iter().map(|(a, b)| format!("{a} {b}\n")).collect()
    }
}

fn respond(action: &str, body: &Value, s: &Script) -> (u16, Value) {
    match action {
        "asn_presence" => {
            let mut v = s.presence.lock().unwrap().clone();
            if v.is_null() {
                v = json!({});
            }
            (200, v)
        }
        "asn_setup_code_put" if s.put_gone.load(Ordering::SeqCst) => (404, json!({ "error": "not_found" })),
        "device_key_alert" if s.old_alert.load(Ordering::SeqCst) && body["kind"] == "repaired" => (400, json!({ "error": "bad_request" })),
        "secret_request" => {
            if s.not_owned.load(Ordering::SeqCst) {
                return (403, json!({ "error": "not_owned" }));
            }
            *s.last_pub.lock().unwrap() = body.get("pub").and_then(Value::as_str).map(str::to_string);
            (200, json!({ "id": SECRET_ID, "seconds_left": 120 }))
        }
        "secret_fetch" => {
            s.fetches.fetch_add(1, Ordering::SeqCst);
            if s.deny.load(Ordering::SeqCst) {
                return (200, json!({ "status": "denied" }));
            }
            if s.delivered.load(Ordering::SeqCst) {
                return (200, json!({ "status": "delivered" }));
            }
            if s.hold_secret.load(Ordering::SeqCst) {
                return (200, json!({ "status": "pending" }));
            }
            let answer = s.answer.lock().unwrap().clone();
            let pub_b64 = s.last_pub.lock().unwrap().clone();
            match (answer, pub_b64) {
                (Some(a), Some(p)) => (200, json!({ "status": "answered", "cipher": seal(SECRET_ID, &p, a.as_bytes()).unwrap() })),
                _ => (200, json!({ "status": "pending" })),
            }
        }
        _ => (200, json!({ "ok": true })),
    }
}

fn serve(mut c: std::net::TcpStream, calls: &Mutex<Vec<(String, String)>>, script: &Script) {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let (head_end, want) = loop {
        let n = c.read(&mut chunk).unwrap_or(0);
        if n == 0 {
            return;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..i]).to_lowercase();
            let len = head.lines().find_map(|l| l.strip_prefix("content-length:")).and_then(|v| v.trim().parse::<usize>().ok()).unwrap_or(0);
            break (i + 4, len);
        }
    };
    while buf.len() < head_end + want {
        let n = c.read(&mut chunk).unwrap_or(0);
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let action = head.split_whitespace().nth(1).and_then(|t| t.split("action=").nth(1)).unwrap_or("").split('&').next().unwrap_or("").to_string();
    let body_text = String::from_utf8_lossy(&buf[head_end..]).to_string();
    let body: Value = serde_json::from_str(&body_text).unwrap_or(Value::Null);
    calls.lock().unwrap().push((action.clone(), body_text));
    let (code, out) = respond(&action, &body, script);
    let text = out.to_string();
    write!(c, "HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{text}", text.len()).expect("假後台寫不出回應");
}

pub fn start() -> FakeRelay {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
    let calls: Arc<Mutex<Vec<(String, String)>>> = Default::default();
    let script: Arc<Script> = Default::default();
    let (c2, s2) = (calls.clone(), script.clone());
    std::thread::spawn(move || {
        for conn in l.incoming() {
            let Ok(conn) = conn else { break };
            let (c3, s3) = (c2.clone(), s2.clone());
            std::thread::spawn(move || serve(conn, &c3, &s3));
        }
    });
    FakeRelay { url, calls, script }
}
