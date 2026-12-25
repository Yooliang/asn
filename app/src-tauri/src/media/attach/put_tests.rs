use super::tests::{payload, relay_at, serve, ID};
use super::*;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};

const STEPS: [&str; 4] = ["action=attach_init", "/storage/up", "action=attach_commit", "action=send"];

async fn sent(first: impl Fn(&str) -> Option<u16> + Send + Sync + 'static) -> (Result<Value, String>, Vec<&'static str>) {
    let cell = Arc::new(Mutex::new(0u16));
    let pc = cell.clone();
    let seen = Mutex::new(HashSet::new());
    let (port, log) = serve(move |r, _| {
        let step = STEPS.into_iter().find(|s| r.path.contains(s)).unwrap();
        let code = first(step).filter(|c| seen.lock().unwrap().insert(step) || *c == 500).unwrap_or(200);
        let port = *pc.lock().unwrap();
        let body = if code == 200 { json!({ "id": ID, "upload_url": format!("http://127.0.0.1:{port}/storage/up") }) } else { json!({ "error": "x" }) };
        (code, body.to_string().into_bytes(), "application/json")
    });
    *cell.lock().unwrap() = port;
    let relay = relay_at(port).with_connect_retry(&[1, 1, 1]);
    let r = send_attachment(&relay, &reqwest::Client::new(), &payload(json!({}))).await;
    let steps = log.lock().unwrap().iter().map(|q| STEPS.into_iter().find(|s| q.path.contains(s)).unwrap()).collect();
    (r, steps)
}

#[tokio::test]
async fn 要網址_上傳_確認_各斷一次_自己再試_照樣送出() {
    let (r, steps) = sent(|s| (s != "action=send").then_some(502)).await;
    assert!(r.is_ok(), "{r:?}");
    let [a, b, c, d] = STEPS;
    assert_eq!(steps, [a, a, b, b, c, c, d]);
}

#[tokio::test]
async fn 上傳被明確拒絕或一直壞_不寄信() {
    for (code, times) in [(400, 1), (413, 1), (500, 1)] {
        let (r, steps) = sent(move |s| (s == "/storage/up").then_some(code)).await;
        assert_eq!(r.unwrap_err(), format!("上傳失敗（HTTP {code}）"));
        assert_eq!(steps.len(), 1 + times);
    }
}

#[tokio::test]
async fn 上傳其實成功只是回應掉了_再傳時後台說已經有了_交給確認那一步() {
    use std::io::{Read, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/storage/up", l.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        for reply in ["", "HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"] {
            let (mut c, _) = l.accept().unwrap();
            let _ = c.read(&mut [0u8; 4096]);
            let _ = c.write_all(reply.as_bytes());
        }
    });
    assert_eq!(put::put(&reqwest::Client::new(), &url, "text/plain", b"hi", &[1, 1, 1]).await, Ok(()));
    server.join().unwrap();
}
