use super::tests::{payload, relay_at, serve, Req, ID};
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

type Log = Arc<Mutex<Vec<Req>>>;

fn backend() -> (u16, Log) {
    backend_saying(r#"{"error":"unauthorized"}"#)
}

fn backend_saying(refused: &'static str) -> (u16, Log) {
    let port_cell = Arc::new(Mutex::new(0u16));
    let pc = port_cell.clone();
    let lapsed = Arc::new(AtomicBool::new(false));
    let (port, log) = serve(move |r, _| {
        let port = *pc.lock().unwrap();
        let user = r.user.clone().unwrap_or_default();
        if r.path.starts_with("/storage/up") {
            lapsed.store(true, Ordering::SeqCst);
            return (200, b"{}".to_vec(), "application/json");
        }
        if user == "Bearer tok-old" && lapsed.load(Ordering::SeqCst) {
            return (401, refused.as_bytes().to_vec(), "application/json");
        }
        if r.path.contains("action=attach_init") { return (200, format!(r#"{{"id":"{ID}","upload_url":"http://127.0.0.1:{port}/storage/up?token=t"}}"#).into_bytes(), "application/json"); }
        if r.path.contains("action=attach_commit") { return (200, br#"{"ok":true}"#.to_vec(), "application/json"); }
        if r.path.contains("action=room_post") || r.path.contains("action=send") {
            return (200, br#"{"seq":1,"id":"00000000-0000-0000-0000-000000000001"}"#.to_vec(), "application/json");
        }
        (404, b"{}".to_vec(), "application/json")
    });
    *port_cell.lock().unwrap() = port;
    (port, log)
}

fn count(log: &Log, what: &str) -> usize {
    log.lock().unwrap().iter().filter(|r| r.path.contains(what)).count()
}

fn users(log: &Log, what: &str) -> Vec<Option<String>> {
    log.lock().unwrap().iter().filter(|r| r.path.contains(what)).map(|r| r.user.clone()).collect()
}

fn tokens(list: &[Option<&str>]) -> Arc<Mutex<VecDeque<Option<String>>>> {
    Arc::new(Mutex::new(list.iter().map(|t| t.map(String::from)).collect()))
}

fn next(q: &Arc<Mutex<VecDeque<Option<String>>>>) -> std::future::Ready<Option<String>> {
    std::future::ready(q.lock().unwrap().pop_front().flatten())
}

fn bearer(t: &str) -> Option<String> {
    Some(format!("Bearer {t}"))
}

#[tokio::test]
async fn 群組傳大檔_登入憑證在上傳中途過期_換新憑證再按一次_不整份重傳() {
    let k = "a0000000-0000-4000-8000-000000000001";
    let (port, log) = backend();
    let relay = relay_at(port);
    let p = payload(json!({ "room": "g-1", "client_id": k }));
    assert!(send_attachment_signed(&relay, &reqwest::Client::new(), &p, Some("tok-old")).await.is_err());
    send_attachment_signed(&relay, &reqwest::Client::new(), &p, Some("tok-new")).await.unwrap();
    assert_eq!((count(&log, "action=attach_init"), count(&log, "/storage/up")), (1, 1), "已經傳好的那份不重傳");
}

#[tokio::test]
async fn 群組傳大檔_上傳中途憑證過期_送出前換新憑證_一次送出_只傳一份() {
    let (port, log) = backend();
    let relay = relay_at(port);
    let q = tokens(&[Some("tok-old"), Some("tok-new")]);
    let p = payload(json!({ "room": "g-1", "client_id": "a0000000-0000-4000-8000-000000000002" }));
    let r = send_attachment_fresh(&relay, &reqwest::Client::new(), &p, || next(&q)).await.unwrap();
    assert_eq!((r["seq"].clone(), r["attachment_id"].clone()), (json!(1), json!(ID)));
    assert_eq!((count(&log, "action=attach_init"), count(&log, "/storage/up"), count(&log, "action=attach_commit")), (1, 1, 1));
    assert_eq!(users(&log, "action=attach_init"), [bearer("tok-old")]);
    assert_eq!(users(&log, "action=room_post"), [bearer("tok-new")], "送出那一步用換好的新憑證");
}

#[tokio::test]
async fn 一對一傳大檔_上傳中途憑證過期_送出前換新憑證_仍標成本人() {
    let (port, log) = backend();
    let relay = relay_at(port);
    let q = tokens(&[Some("tok-old"), Some("tok-new")]);
    let p = payload(json!({ "client_id": "a0000000-0000-4000-8000-000000000003" }));
    send_attachment_fresh(&relay, &reqwest::Client::new(), &p, || next(&q)).await.unwrap();
    assert_eq!(count(&log, "/storage/up"), 1);
    assert_eq!(users(&log, "action=send"), [bearer("tok-new")]);
}

#[tokio::test]
async fn 群組傳大檔_換不到新憑證_說白話_重新登入後再按一次_不整份重傳() {
    let k = "a0000000-0000-4000-8000-000000000004";
    let (port, log) = backend();
    let relay = relay_at(port);
    let p = payload(json!({ "room": "g-1", "client_id": k }));
    let q = tokens(&[Some("tok-old"), None]);
    let e = send_attachment_fresh(&relay, &reqwest::Client::new(), &p, || next(&q)).await.unwrap_err();
    assert_eq!(e, LAPSED_AFTER_UPLOAD);
    assert!(!e.contains("HTTP") && !e.contains("401"), "{e}");
    let q = tokens(&[Some("tok-new"), Some("tok-new")]);
    send_attachment_fresh(&relay, &reqwest::Client::new(), &p, || next(&q)).await.unwrap();
    assert_eq!((count(&log, "action=attach_init"), count(&log, "/storage/up")), (1, 1), "已經傳好的那份不重傳");
    assert_eq!(users(&log, "action=room_post"), [bearer("tok-old"), bearer("tok-new")]);
}

#[tokio::test]
async fn _8211_傳完檔案才碰到帳號停用_說停用_恢復後再按一次不整份重傳() {
    let (port, log) = backend_saying(r#"{"error":"unauthorized","reason":"unknown","code":"tenant_inactive"}"#);
    let relay = relay_at(port);
    let p = payload(json!({ "room": "g-1", "client_id": "a0000000-0000-4000-8000-000000000006" }));
    let q = tokens(&[Some("tok-old"), None]);
    let e = send_attachment_fresh(&relay, &reqwest::Client::new(), &p, || next(&q)).await.unwrap_err();
    assert_eq!(e, crate::relay::TENANT_INACTIVE_TEXT);
    send_attachment_signed(&relay, &reqwest::Client::new(), &p, Some("tok-new")).await.unwrap();
    assert_eq!((count(&log, "action=attach_init"), count(&log, "/storage/up")), (1, 1), "已經傳好的那份不重傳");
}

#[tokio::test]
async fn 沒登入_不再去要憑證_照舊不帶() {
    let (port, log) = backend();
    let relay = relay_at(port);
    let asked = Arc::new(Mutex::new(0));
    let p = payload(json!({ "client_id": "a0000000-0000-4000-8000-000000000005" }));
    send_attachment_fresh(&relay, &reqwest::Client::new(), &p, || { *asked.lock().unwrap() += 1; std::future::ready(None) }).await.unwrap();
    assert_eq!(*asked.lock().unwrap(), 1);
    assert_eq!(users(&log, "action=send"), [None]);
}

struct Signer(Mutex<VecDeque<String>>);

impl Signer {
    async fn token(&self) -> Option<String> {
        tokio::task::yield_now().await;
        self.0.lock().unwrap().pop_front()
    }
}

#[tokio::test]
async fn 指令裡借用登入狀態去要憑證_整段可以交給背景執行() {
    let (port, log) = backend();
    let relay = relay_at(port);
    let signer = Signer(Mutex::new(["tok-old".to_string(), "tok-new".to_string()].into()));
    let p = payload(json!({ "room": "g-1", "client_id": "a0000000-0000-4000-8000-000000000007" }));
    let auth: &Signer = &signer;
    let http = reqwest::Client::new();
    let job = send_attachment_fresh(&relay, &http, &p, move || auth.token());
    fn send_ok<T: Send>(t: T) -> T { t }
    send_ok(job).await.unwrap();
    assert_eq!(users(&log, "action=room_post"), [bearer("tok-new")]);
}
