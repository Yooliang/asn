use super::tests::{payload, relay_at, serve, ID};
use super::*;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

#[tokio::test]
async fn 傳檔案回覆群組某一則_發言帶那一則的序號_一對一照舊帶信件編號_8141() {
    let port_cell = Arc::new(Mutex::new(0u16));
    let pc = port_cell.clone();
    let (port, log) = serve(move |r, _| {
        let port = *pc.lock().unwrap();
        if r.path.contains("action=attach_init") { return (200, format!(r#"{{"id":"{ID}","upload_url":"http://127.0.0.1:{port}/storage/up?token=t"}}"#).into_bytes(), "application/json"); }
        (200, format!(r#"{{"id":"{ID}","seq":7}}"#).into_bytes(), "application/json")
    });
    *port_cell.lock().unwrap() = port;
    let caption = "↩ 回覆 報表（阿華）：要哪一種格式？\n@報表（阿華） 用這種";
    for (extra, action, want) in [
        (json!({ "room": "g-1", "reply_to": 12, "caption": caption }), "action=room_post", json!(12)),
        (json!({ "reply_to": ID, "caption": caption }), "action=send", json!(ID)),
    ] {
        send_attachment_signed(&relay_at(port), &reqwest::Client::new(), &payload(extra), Some("tok-1")).await.unwrap();
        let g = log.lock().unwrap();
        let post: Value = serde_json::from_slice(&g.iter().rev().find(|q| q.path.contains(action)).unwrap().body).unwrap();
        assert_eq!(post["reply_to"], want, "{action}");
        assert_eq!(post["body"], format!("〔照片〕貓 1 .webp\n{caption}"));
    }
}
