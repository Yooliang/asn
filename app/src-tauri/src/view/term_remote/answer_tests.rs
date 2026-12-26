use super::*;
use std::io::{Read, Write};
use std::sync::Arc;
use tempfile::TempDir;

const ID_A: &str = "11111111-1111-1111-1111-111111111111";
const ID_B: &str = "22222222-2222-2222-2222-222222222222";

struct Backend {
    relay: Relay,
    seen: Arc<Mutex<Vec<String>>>,
    refuse: Arc<Mutex<bool>>,
}

impl Backend {
    fn new() -> Self {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
        let (seen, refuse) = (Arc::new(Mutex::new(vec![])), Arc::new(Mutex::new(false)));
        let (s, r) = (seen.clone(), refuse.clone());
        std::thread::spawn(move || {
            let mut made = 0;
            for conn in l.incoming() {
                let Ok(mut conn) = conn else { break };
                let mut buf = vec![0u8; 32768];
                let n = conn.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let (code, body) = if req.contains("action=term_req_create") {
                    if *r.lock().unwrap() {
                        ("429 Too Many Requests", json!({ "error": "rate_limited" }))
                    } else {
                        made += 1;
                        ("200 OK", json!({ "id": if made == 1 { ID_A } else { ID_B }, "expires_at": "2099-01-01T00:00:00Z" }))
                    }
                } else {
                    ("200 OK", json!({ "ok": true }))
                };
                s.lock().unwrap().push(req);
                let body = body.to_string();
                let _ = write!(conn, "HTTP/1.1 {code}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            }
        });
        Backend { relay: Relay::new(url, "k".into(), "W".into(), "W".into()), seen, refuse }
    }

    fn count(&self, needles: &[&str]) -> usize {
        self.seen.lock().unwrap().iter().filter(|r| needles.iter().all(|n| r.contains(n))).count()
    }
}

fn opts() -> Vec<TermOption> {
    vec![TermOption { n: 1, label: "Yes".into() }, TermOption { n: 2, label: "No".into() }]
}

async fn ask(b: &Backend, d: &TempDir, text: &str) -> Result<String, String> {
    offer_question(&b.relay, d.path(), "3", "demo", "menu", text, &opts()).await
}

fn status(state: &str, cursor: Option<i64>, prompt: bool) -> crate::launch::term::TermStatus {
    crate::launch::term::TermStatus {
        state: state.into(),
        profile: "grok".into(),
        cursor_x: cursor,
        cursor_y: cursor,
        reason: String::new(),
        prompt: prompt.then(|| crate::launch::term::TermPrompt { kind: "menu".into(), text: "第一題".into(), options: opts() }),
    }
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn _7430_同一題還在等_重複叫只建一筆() {
    let _g = super::super::tests::serial();
    let (b, d) = (Backend::new(), TempDir::new().unwrap());
    for _ in 0..4 {
        ask(&b, &d, "第一題").await.unwrap();
    }
    assert_eq!(b.count(&["term_req_create"]), 1);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn _7430_換了題目_舊的撤回_改問新的() {
    let _g = super::super::tests::serial();
    let (b, d) = (Backend::new(), TempDir::new().unwrap());
    ask(&b, &d, "第一題").await.unwrap();
    ask(&b, &d, "第二題").await.unwrap();
    assert_eq!(b.count(&["term_req_result", "cancelled", ID_A]), 1);
    assert_eq!(b.count(&["term_req_create"]), 2);
    let now = pending_views();
    assert_eq!(now.iter().map(|v| (v.id.as_str(), v.preview.as_str())).collect::<Vec<_>>(), vec![(ID_B, "第二題")]);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn _7430_手機拒絕後同一題不再問_換題或消失後再出現才問() {
    let _g = super::super::tests::serial();
    let (b, d) = (Backend::new(), TempDir::new().unwrap());
    ask(&b, &d, "第一題").await.unwrap();
    handle_closed(d.path(), &json!({ "id": ID_A, "status": "denied" })).await;
    assert!(pending_views().is_empty());
    for _ in 0..3 {
        ask(&b, &d, "第一題").await.unwrap();
    }
    assert_eq!(b.count(&["term_req_create"]), 1, "拒絕過的不再問");
    follow_screen(&b.relay, d.path(), "3", &status("waiting_user", Some(1), true)).await;
    ask(&b, &d, "第一題").await.unwrap();
    assert_eq!(b.count(&["term_req_create"]), 1, "題目還在畫面上");
    follow_screen(&b.relay, d.path(), "3", &status("idle", Some(1), false)).await;
    ask(&b, &d, "第一題").await.unwrap();
    assert_eq!(b.count(&["term_req_create"]), 2, "消失後又出現是新的一次");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn _7430_沒人理而過期的_照舊再問一次() {
    let _g = super::super::tests::serial();
    let (b, d) = (Backend::new(), TempDir::new().unwrap());
    ask(&b, &d, "第一題").await.unwrap();
    handle_closed(d.path(), &json!({ "id": ID_A, "status": "expired" })).await;
    ask(&b, &d, "第一題").await.unwrap();
    assert_eq!(b.count(&["term_req_create"]), 2);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn _7430_後台不收_不會每一輪都再打() {
    let _g = super::super::tests::serial();
    let (b, d) = (Backend::new(), TempDir::new().unwrap());
    *b.refuse.lock().unwrap() = true;
    assert!(ask(&b, &d, "第一題").await.is_err());
    for _ in 0..4 {
        ask(&b, &d, "第一題").await.unwrap();
    }
    assert_eq!(b.count(&["term_req_create"]), 1);
    *b.refuse.lock().unwrap() = false;
    ask(&b, &d, "第二題").await.unwrap();
    assert_eq!(b.count(&["term_req_create"]), 2, "換了題目不用等");
    assert!(RETRY >= Duration::from_secs(60) && SETTLE < RETRY);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn _7430_直接在終端裡答完就撤回_讀不到畫面時不撤() {
    let _g = super::super::tests::serial();
    let (b, d) = (Backend::new(), TempDir::new().unwrap());
    ask(&b, &d, "第一題").await.unwrap();
    follow_screen(&b.relay, d.path(), "3", &status("unknown", None, false)).await;
    follow_screen(&b.relay, d.path(), "3", &status("waiting_user", Some(1), true)).await;
    follow_screen(&b.relay, d.path(), "4", &status("idle", Some(1), false)).await;
    assert_eq!(pending_views().len(), 1);
    follow_screen(&b.relay, d.path(), "3", &status("busy", Some(1), false)).await;
    assert!(pending_views().is_empty());
    assert_eq!(b.count(&["term_req_result", "cancelled", ID_A]), 1);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn _7430_畫面閒下來_不動等手機確認的送字() {
    let _g = super::super::tests::serial();
    let (b, d) = (Backend::new(), TempDir::new().unwrap());
    register_fake_outgoing("3", ID_A, "要送的字", true);
    follow_screen(&b.relay, d.path(), "3", &status("idle", Some(1), false)).await;
    ask(&b, &d, "第一題").await.unwrap();
    assert_eq!(pending_views().iter().map(|v| v.kind.as_str()).collect::<Vec<_>>(), vec!["send"]);
    assert_eq!(b.count(&["term_req_result"]), 0);
}

#[test]
fn _7430_兩個代答入口都交出題目與選項_狀態查詢會跟著收() {
    let src = crate::settings::src_scan::prod_source(include_str!("../term_remote.rs"));
    assert_eq!(src.matches("terms.answer(").count(), 2);
    assert_eq!(src.matches(", Asked::shown(").count(), 2, "只給種類的不算");
    let lib = crate::settings::src_scan::module_source("lib.rs");
    let cmd = lib.split("async fn term_status(").nth(1).unwrap().split("\n}").next().unwrap();
    assert!(cmd.contains("term_remote::follow_screen("));
}
