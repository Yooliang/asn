use super::super::tests::{payload, relay_at, serve, ID};
use super::*;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

static FAST: [u64; 3] = [5, 5, 5];
const DUP_400: &str = r#"{"statusCode":"409","error":"Duplicate","message":"The resource already exists"}"#;

type Plan = HashMap<&'static str, Vec<(u16, &'static str)>>;

fn step_of(path: &str) -> &'static str {
    if path.starts_with("/storage/up") { "put" }
    else if path.contains("action=attach_init") { "attach_init" }
    else if path.contains("action=attach_commit") { "attach_commit" }
    else if path.contains("action=send") { "send" }
    else { "other" }
}

fn backend(plan: Plan) -> (u16, Arc<Mutex<HashMap<&'static str, usize>>>) {
    let port_cell = Arc::new(Mutex::new(0u16));
    let pc = port_cell.clone();
    let counts: Arc<Mutex<HashMap<&'static str, usize>>> = Arc::new(Mutex::new(HashMap::new()));
    let c2 = counts.clone();
    let (port, _log) = serve(move |r, _| {
        let step = step_of(&r.path);
        let n = { let mut g = c2.lock().unwrap(); let e = g.entry(step).or_insert(0); *e += 1; *e };
        if let Some((code, body)) = plan.get(step).and_then(|p| p.get(n - 1)) {
            return (*code, body.as_bytes().to_vec(), "application/json");
        }
        let port = *pc.lock().unwrap();
        match step {
            "put" => (200, b"{}".to_vec(), "application/json"),
            "attach_init" => (200, format!(r#"{{"id":"{ID}","upload_url":"http://127.0.0.1:{port}/storage/up?token=t"}}"#).into_bytes(), "application/json"),
            "attach_commit" => (200, br#"{"ok":true}"#.to_vec(), "application/json"),
            "send" => (200, br#"{"id":"00000000-0000-0000-0000-000000000099"}"#.to_vec(), "application/json"),
            _ => (404, b"{}".to_vec(), "application/json"),
        }
    });
    *port_cell.lock().unwrap() = port;
    (port, counts)
}

fn count(c: &Arc<Mutex<HashMap<&'static str, usize>>>, step: &str) -> usize {
    c.lock().unwrap().get(step).copied().unwrap_or(0)
}

fn init() -> Value {
    json!({ "kind": "file", "mime": "text/plain", "name": "a.txt", "bytes": 5 })
}

#[tokio::test]
async fn _7948_三步各斷一次_附件照樣送出_信只寄一封_只帶一個附件() {
    for broken in [0u16, 502, 503, 504] {
        let plan: Plan = [("attach_init", vec![(broken, "")]), ("put", vec![(broken, "")]), ("attach_commit", vec![(broken, "")])].into_iter().collect();
        let (port, counts) = backend(plan);
        let relay = relay_at(port).with_connect_retry(&FAST);
        let out = crate::attach::send_attachment(&relay, &reqwest::Client::new(), &payload(json!({}))).await;
        assert_eq!(out.as_ref().ok().and_then(|v| v["attachment_id"].as_str()), Some(ID), "斷在 {broken}：{out:?}");
        assert_eq!([count(&counts, "attach_init"), count(&counts, "put"), count(&counts, "attach_commit"), count(&counts, "send")], [2, 2, 2, 1], "斷在 {broken}");
    }
}

#[tokio::test]
async fn _7948_上傳其實成功只是回應掉了_再傳時說已經有了_照樣算成功() {
    for already in [(409u16, "{}"), (400, DUP_400)] {
        let plan: Plan = [("put", vec![(0, ""), already])].into_iter().collect();
        let (port, counts) = backend(plan);
        let relay = relay_at(port).with_connect_retry(&FAST);
        let id = upload_one(&relay, &reqwest::Client::new(), init(), "text/plain", b"hello", None).await;
        assert_eq!(id, Ok(ID.to_string()), "{already:?}");
        assert_eq!([count(&counts, "put"), count(&counts, "attach_commit")], [2, 1], "{already:?}");
    }
}

#[tokio::test]
async fn _7948_第一次上傳就說已經有了_不是我們傳的_照實回失敗() {
    for already in [(409u16, "{}"), (400, DUP_400)] {
        let plan: Plan = [("put", vec![already])].into_iter().collect();
        let (port, counts) = backend(plan);
        let relay = relay_at(port).with_connect_retry(&FAST);
        let got = upload_one(&relay, &reqwest::Client::new(), init(), "text/plain", b"hello", None).await;
        assert_eq!(got, Err(UploadFail::PutStatus(already.0)));
        assert_eq!([count(&counts, "put"), count(&counts, "attach_commit")], [1, 0]);
    }
}

#[tokio::test]
async fn _7948_被拒絕的不重試_馬上照原因說() {
    let cases: [(&'static str, u16, &'static str, &str); 5] = [
        ("attach_init", 413, r#"{"error":"quota_exceeded"}"#, "空間滿了"),
        ("attach_init", 429, r#"{"error":"rate_limited"}"#, "太頻繁"),
        ("attach_init", 400, r#"{"error":"unsupported_type"}"#, "不收這種檔案"),
        ("put", 400, r#"{"statusCode":"415","error":"invalid_mime_type"}"#, "照片上傳失敗（HTTP 400）"),
        ("attach_commit", 400, r#"{"error":"has_metadata"}"#, "拍攝資訊"),
    ];
    for (step, code, body, said) in cases {
        let plan: Plan = [(step, vec![(code, body)])].into_iter().collect();
        let (port, counts) = backend(plan);
        let relay = relay_at(port).with_connect_retry(&FAST);
        let e = crate::attach::send_attachment(&relay, &reqwest::Client::new(), &payload(json!({}))).await.unwrap_err();
        assert!(e.contains(said), "{step} {code} → {e}");
        assert_eq!(count(&counts, step), 1, "{step} {code} 只打一次");
        assert_eq!(count(&counts, "send"), 0, "{step} {code} 不寄信");
    }
}

#[tokio::test]
async fn _7948_一直斷線_照寄信的次數用完就放棄_不寄信() {
    for step in ["attach_init", "put", "attach_commit"] {
        let plan: Plan = [(step, vec![(503, ""); 10])].into_iter().collect();
        let (port, counts) = backend(plan);
        let relay = relay_at(port).with_connect_retry(&FAST);
        let got = upload_one(&relay, &reqwest::Client::new(), init(), "text/plain", b"hello", None).await;
        assert!(got.is_err(), "{step}：{got:?}");
        assert_eq!(count(&counts, step), 1 + FAST.len(), "{step}：第一次加三次重試");
    }
}

#[tokio::test]
async fn _7948_上傳逾時不再試() {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let h2 = hits.clone();
    std::thread::spawn(move || {
        let mut held = vec![];
        for c in l.incoming() {
            let Ok(c) = c else { break };
            h2.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            held.push(c);
        }
    });
    let url = format!("http://127.0.0.1:{port}/storage/up?token=t");
    let got = put_bytes(&FAST, &reqwest::Client::new(), &url, "text/plain", b"hello", Duration::from_millis(300)).await;
    assert!(matches!(&got, Err(UploadFail::PutNet(why)) if why.contains(crate::err_code::TIMED_OUT)), "{got:?}");
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 1, "逾時只打一次");
}

#[test]
fn _7948_已經有了_只認儲存端的重複回應() {
    assert!(already_uploaded(409, ""));
    assert!(already_uploaded(400, DUP_400));
    for (s, b) in [(400, r#"{"statusCode":"415"}"#), (403, DUP_400), (500, DUP_400), (200, "")] {
        assert!(!already_uploaded(s, b), "{s} {b}");
    }
}

#[tokio::test]
async fn _8486_斷線重試也算在同一個時限裡_不會超過() {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let h2 = hits.clone();
    std::thread::spawn(move || {
        for c in l.incoming() {
            let Ok(c) = c else { break };
            h2.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(400));
                drop(c);
            });
        }
    });
    let url = format!("http://127.0.0.1:{port}/storage/up?token=t");
    let t0 = std::time::Instant::now();
    let got = put_bytes(&FAST, &reqwest::Client::new(), &url, "text/plain", b"hello", Duration::from_millis(600)).await;
    assert!(matches!(&got, Err(UploadFail::PutNet(_))), "{got:?}");
    assert!(t0.elapsed() < Duration::from_millis(1100), "用了 {:?}", t0.elapsed());
    assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 2, "第一次斷了再試一次，第二次撐到總時限為止");
}
