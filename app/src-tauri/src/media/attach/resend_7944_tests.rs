use super::tests::{payload, relay_at, serve, ID};
use super::*;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

struct Backend {
    keys: HashMap<String, u64>,
    posts: Vec<Value>,
    fail_first: Option<u16>,
}

fn backend(fail_first: Option<u16>) -> (u16, Arc<Mutex<Vec<super::tests::Req>>>, Arc<Mutex<Backend>>) {
    let port_cell = Arc::new(Mutex::new(0u16));
    let pc = port_cell.clone();
    let st = Arc::new(Mutex::new(Backend { keys: HashMap::new(), posts: vec![], fail_first }));
    let s2 = st.clone();
    let (port, log) = serve(move |r, _| {
        let port = *pc.lock().unwrap();
        if r.path.starts_with("/storage/up") { return (200, b"{}".to_vec(), "application/json"); }
        if r.path.contains("action=attach_init") { return (200, format!(r#"{{"id":"{ID}","upload_url":"http://127.0.0.1:{port}/storage/up?token=t"}}"#).into_bytes(), "application/json"); }
        if r.path.contains("action=attach_commit") { return (200, br#"{"ok":true}"#.to_vec(), "application/json"); }
        if r.path.contains("action=room_post") || r.path.contains("action=send") {
            let b: Value = serde_json::from_slice(&r.body).unwrap();
            let mut s = s2.lock().unwrap();
            let key = b.get("client_id").and_then(Value::as_str).map(String::from);
            let seq = match key.as_ref().and_then(|k| s.keys.get(k)).copied() {
                Some(seq) => seq,
                None => {
                    s.posts.push(b.clone());
                    let seq = s.posts.len() as u64;
                    if let Some(k) = key { s.keys.insert(k, seq); }
                    if let Some(code) = s.fail_first.take() { return (code, br#"{"error":"x"}"#.to_vec(), "application/json"); }
                    seq
                }
            };
            return (200, format!(r#"{{"seq":{seq},"id":"00000000-0000-0000-0000-0000000000{seq:02}"}}"#).into_bytes(), "application/json");
        }
        (404, b"{}".to_vec(), "application/json")
    });
    *port_cell.lock().unwrap() = port;
    (port, log, st)
}

fn count(log: &Arc<Mutex<Vec<super::tests::Req>>>, what: &str) -> usize {
    log.lock().unwrap().iter().filter(|r| r.path.contains(what)).count()
}

fn keys_of(log: &Arc<Mutex<Vec<super::tests::Req>>>, action: &str) -> Vec<Option<String>> {
    log.lock().unwrap().iter().filter(|r| r.path.contains(action)).map(|r| serde_json::from_slice::<Value>(&r.body).unwrap().get("client_id").and_then(Value::as_str).map(String::from)).collect()
}

#[test]
fn 群組發言的內容_格式正確的編號照放行_格式不對的拿掉() {
    let k = "3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b";
    let b = crate::relay::build_room_post_body(&json!({ "room": "r1", "body": "嗨", "client_id": k })).unwrap();
    assert_eq!(b, json!({ "room": "r1", "body": "嗨", "client_id": k }));
    for bad in [json!("abc"), json!(7), json!(null), json!(format!("{k}x"))] {
        assert_eq!(crate::relay::build_room_post_body(&json!({ "room": "r1", "body": "嗨", "client_id": bad })).unwrap(), json!({ "room": "r1", "body": "嗨" }), "{bad}");
    }
}

#[tokio::test]
async fn 群組發話_第一次回應掉了_再送同一段_後台收到同一個編號_群組裡只有一則() {
    let k = "7944a000-0000-4000-8000-000000000001";
    let (port, log, st) = backend(Some(500));
    let relay = relay_at(port);
    let post = json!({ "room": "g-1", "body": "明天開會", "client_id": k });
    assert!(relay.room_post_signed(&post, Some("tok-1")).await.is_err(), "第一次畫面看到沒送到");
    let again = relay.room_post_signed(&post, Some("tok-1")).await.unwrap();
    assert_eq!(again["seq"], 1, "再送拿到的是第一次那則");
    assert_eq!(keys_of(&log, "action=room_post"), [Some(k.to_string()), Some(k.to_string())]);
    assert_eq!(st.lock().unwrap().posts.len(), 1);
}

#[tokio::test]
async fn 群組傳檔案_第一次回應掉了_再送_編號相同_不重新上傳_群組裡只有一則() {
    let k = "7944a000-0000-4000-8000-000000000002";
    let (port, log, st) = backend(Some(500));
    let relay = relay_at(port);
    let p = payload(json!({ "room": "g-1", "client_id": k }));
    assert!(send_attachment_signed(&relay, &reqwest::Client::new(), &p, Some("tok-1")).await.is_err());
    let r = send_attachment_signed(&relay, &reqwest::Client::new(), &p, Some("tok-1")).await.unwrap();
    assert_eq!((r["seq"].clone(), r["attachment_id"].clone()), (json!(1), json!(ID)));
    assert_eq!((count(&log, "action=attach_init"), count(&log, "/storage/up"), count(&log, "action=attach_commit")), (1, 1, 1), "第二次不重新上傳");
    assert_eq!(keys_of(&log, "action=room_post"), [Some(k.to_string()), Some(k.to_string())]);
    assert_eq!(st.lock().unwrap().posts.len(), 1);
}

#[tokio::test]
async fn 一對一傳檔案_第一次回應掉了_再送_編號相同_不重新上傳_只有一封() {
    let k = "7944a000-0000-4000-8000-000000000003";
    let (port, log, st) = backend(Some(503));
    let relay = relay_at(port);
    let p = payload(json!({ "client_id": k }));
    assert!(send_attachment_signed(&relay, &reqwest::Client::new(), &p, None).await.is_err());
    let r = send_attachment_signed(&relay, &reqwest::Client::new(), &p, None).await.unwrap();
    assert_eq!(r["attachment_id"], ID);
    assert_eq!((count(&log, "action=attach_init"), count(&log, "/storage/up")), (1, 1), "第二次不重新上傳");
    assert_eq!(keys_of(&log, "action=send"), [Some(k.to_string()), Some(k.to_string())]);
    let s = st.lock().unwrap();
    assert_eq!(s.posts.len(), 1);
    assert_eq!(s.posts[0]["attachment_ids"], json!([ID]));
}

#[tokio::test]
async fn 送成功之後再傳一樣的檔案_是新的一則_重新上傳() {
    let (a, b) = ("7944a000-0000-4000-8000-000000000004", "7944a000-0000-4000-8000-000000000005");
    let (port, log, st) = backend(None);
    let relay = relay_at(port);
    for k in [a, b] {
        send_attachment_signed(&relay, &reqwest::Client::new(), &payload(json!({ "room": "g-1", "client_id": k })), Some("tok-1")).await.unwrap();
    }
    assert_eq!(count(&log, "action=attach_init"), 2);
    assert_eq!(keys_of(&log, "action=room_post"), [Some(a.to_string()), Some(b.to_string())]);
    assert_eq!(st.lock().unwrap().posts.len(), 2);
}

#[tokio::test]
async fn 後台明確不收_同一個編號再送_重新上傳() {
    let k = "7944a000-0000-4000-8000-000000000006";
    let (port, log, _) = backend(Some(400));
    let relay = relay_at(port);
    let p = payload(json!({ "room": "g-1", "client_id": k }));
    assert!(send_attachment_signed(&relay, &reqwest::Client::new(), &p, Some("tok-1")).await.is_err());
    send_attachment_signed(&relay, &reqwest::Client::new(), &p, Some("tok-1")).await.unwrap();
    assert_eq!(count(&log, "action=attach_init"), 2);
}

#[tokio::test]
async fn 畫面沒給編號_照舊每次上傳() {
    let (port, log, _) = backend(Some(500));
    let relay = relay_at(port);
    let p = payload(json!({ "room": "g-1" }));
    assert!(send_attachment_signed(&relay, &reqwest::Client::new(), &p, Some("tok-1")).await.is_err());
    send_attachment_signed(&relay, &reqwest::Client::new(), &p, Some("tok-1")).await.unwrap();
    assert_eq!(count(&log, "action=attach_init"), 2);
}
