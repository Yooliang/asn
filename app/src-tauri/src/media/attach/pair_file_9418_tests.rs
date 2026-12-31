use super::tests::{payload, relay_at, serve, ID};
use super::*;
use std::sync::{Arc, Mutex};

const PAIR: &str = "dm-0123456789abcdef0123";
const LETTER: &str = "94180000-0000-4000-8000-000000000001";
const CID: &str = "94180000-0000-4000-8000-000000000002";

fn backend(answer: (u16, &'static str)) -> (Relay, Arc<Mutex<Vec<super::tests::Req>>>) {
    let at = Arc::new(Mutex::new(0u16));
    let seen = at.clone();
    let (port, log) = serve(move |r, _| {
        let port = *seen.lock().unwrap();
        if r.path.contains("action=attach_init") { return (200, format!(r#"{{"id":"{ID}","upload_url":"http://127.0.0.1:{port}/storage/up?token=t"}}"#).into_bytes(), "application/json"); }
        if r.path.contains("action=room_post") { return (answer.0, answer.1.as_bytes().to_vec(), "application/json"); }
        (200, format!(r#"{{"ok":true,"id":"{LETTER}"}}"#).into_bytes(), "application/json")
    });
    *at.lock().unwrap() = port;
    (relay_at(port), log)
}

fn posted(log: &Arc<Mutex<Vec<super::tests::Req>>>) -> Vec<Value> {
    log.lock().unwrap().iter().filter(|r| r.path.contains("action=room_post")).map(|r| serde_json::from_slice(&r.body).unwrap()).collect()
}

#[tokio::test]
async fn 檔案寄進兩人對話_帶要回信和引用序號_不帶舊位址_把信件編號帶回來() {
    let (relay, log) = backend((200, r#"{"seq":5,"id":"94180000-0000-4000-8000-000000000001","duplicate":false}"#));
    let p = payload(json!({ "room": PAIR, "reply_to": 3, "client_id": CID }));
    let r = send_attachment_signed(&relay, &reqwest::Client::new(), &p, Some("tok-1")).await.unwrap();
    assert_eq!(posted(&log), [json!({ "room": PAIR, "body": photo_text("photo", &clean_name("貓(1).webp"), "看這隻"), "attachment_ids": [ID], "client_id": CID, "reply_to": 3, "expects_reply": true })]);
    assert_eq!((&r["id"], &r["seq"], &r["duplicate"], &r["attachment_id"]), (&json!(LETTER), &json!(5), &json!(false), &json!(ID)));
}

#[tokio::test]
async fn 檔案寄進群組_照舊不帶要不要回信_也不多回信件編號() {
    let (relay, log) = backend((200, r#"{"seq":5,"id":"94180000-0000-4000-8000-000000000001"}"#));
    let r = send_attachment_signed(&relay, &reqwest::Client::new(), &payload(json!({ "room": "g-1", "client_id": CID })), Some("tok-1")).await.unwrap();
    assert!(posted(&log)[0].get("expects_reply").is_none());
    assert!(r.get("id").is_none() && r.get("duplicate").is_none());
}

#[tokio::test]
async fn 檔案寄進兩人對話被後台拒絕_錯誤留著動作和代碼_畫面才認得出要走舊路() {
    let (relay, _log) = backend((403, r#"{"error":"not_member"}"#));
    let e = send_attachment_signed(&relay, &reqwest::Client::new(), &payload(json!({ "room": PAIR, "client_id": CID })), Some("tok-1")).await.unwrap_err();
    assert!(e.starts_with("room_post HTTP 403") && e.contains("not_member"), "{e}");
    let e = send_attachment_signed(&relay, &reqwest::Client::new(), &payload(json!({ "room": PAIR, "client_id": CID })), None).await.unwrap_err();
    assert!(e.contains("尚未登入"), "{e}");
}

#[tokio::test]
async fn 兩人對話剛關掉或剛打開_改走舊路時同一個檔案不再上傳一次() {
    for (n, answer) in [(3, (404, r#"{"error":"not_found"}"#)), (4, (400, r#"{"error":"bad_attachment"}"#))] {
        let (relay, log) = backend(answer);
        let k = format!("94180000-0000-4000-8000-00000000000{n}");
        let http = reqwest::Client::new();
        assert!(send_attachment_signed(&relay, &http, &payload(json!({ "room": PAIR, "client_id": k })), Some("tok-1")).await.is_err());
        let r = send_attachment_signed(&relay, &http, &payload(json!({ "client_id": k })), Some("tok-1")).await.unwrap();
        assert_eq!(r["attachment_id"], ID);
        let paths: Vec<String> = log.lock().unwrap().iter().map(|r| r.path.clone()).collect();
        assert_eq!(paths.iter().filter(|p| p.starts_with("/storage/up")).count(), 1);
        assert_eq!(paths.iter().filter(|p| p.contains("action=send")).count(), 1);
    }
}
