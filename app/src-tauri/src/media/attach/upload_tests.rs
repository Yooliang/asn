use super::tests::{payload, relay_at, serve, ID};
use super::*;
use std::sync::{Arc, Mutex};

#[tokio::test]
async fn 寄照片_上傳時斷線_說連線失敗_不帶網址() {
    let port_cell = Arc::new(Mutex::new(0u16));
    let pc = port_cell.clone();
    let (port, log) = serve(move |r, _| {
        let port = *pc.lock().unwrap();
        if r.path.starts_with("/storage/up") { return (0, vec![], "text/plain"); }
        (200, format!(r#"{{"id":"{ID}","upload_url":"http://127.0.0.1:{port}/storage/up?token=t"}}"#).into_bytes(), "application/json")
    });
    *port_cell.lock().unwrap() = port;
    let e = send_attachment(&relay_at(port), &reqwest::Client::new(), &payload(json!({}))).await.unwrap_err();
    assert!(crate::err_code::is_connect_failed(&e), "{e}");
    assert!(!e.contains("http://") && !e.contains("token="), "{e}");
    assert!(!log.lock().unwrap().iter().any(|r| r.path.contains("action=send")), "沒傳上去就不寄信");
}
