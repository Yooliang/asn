use super::tests::{payload, relay_at, serve};
use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

async fn three_times(action: &'static str, extra: Value, first: u16) -> Vec<(Value, Value)> {
    let cell = Arc::new(Mutex::new(0u16));
    let pc = cell.clone();
    let (ups, tries) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let (port, log) = serve(move |r, _| {
        let port = *pc.lock().unwrap();
        let (code, body) = if r.path.contains("action=attach_init") {
            let id = format!("00000000-0000-0000-0000-{:012}", ups.fetch_add(1, Ordering::SeqCst));
            (200, json!({ "id": id, "upload_url": format!("http://127.0.0.1:{port}/storage/up") }))
        } else if r.path.contains(action) && tries.fetch_add(1, Ordering::SeqCst) == 0 {
            (first, json!({ "error": "internal" }))
        } else {
            (200, json!({ "id": "x", "seq": 7 }))
        };
        (code, body.to_string().into_bytes(), "application/json")
    });
    *cell.lock().unwrap() = port;
    let (relay, http, p) = (relay_at(port), reqwest::Client::new(), payload(extra));
    let mut ok = vec![];
    for _ in 0..3 {
        ok.push(send_attachment_signed(&relay, &http, &p, Some("tok-1")).await.is_ok());
    }
    assert_eq!(ok, [false, true, true]);
    let g = log.lock().unwrap();
    g.iter().filter(|q| q.path.contains(action)).map(|q| serde_json::from_slice::<Value>(&q.body).unwrap()).map(|b| (b["client_id"].clone(), b["attachment_ids"][0].clone())).collect()
}

#[tokio::test]
async fn 附件沒等到回應再送_同一個編號同一份檔案_送成功後就忘掉() {
    for (n, action, extra) in [(1, "action=room_post", json!({ "room": "g-1" })), (2, "action=send", json!({}))] {
        let key = json!(format!("11111111-2222-4333-8444-00000000000{n}"));
        let mut p = extra;
        p["client_id"] = key.clone();
        let sent = three_times(action, p, 500).await;
        assert!(sent.iter().all(|s| s.0 == key), "{action} {sent:?}");
        assert_eq!(sent[0].1, sent[1].1, "{action}：再送時不重新上傳");
        assert_ne!(sent[1].1, sent[2].1, "{action}：成功之後不再拿舊的那份");
    }
}

#[tokio::test]
async fn 附件被後台明確拒絕_下次重新上傳() {
    let sent = three_times("action=room_post", json!({ "room": "g-1", "client_id": "11111111-2222-4333-8444-000000000003" }), 400).await;
    assert_ne!(sent[0].1, sent[1].1);
}

#[test]
fn 沒送成的只記最近二十份() {
    let kept = again::Uploaded::new();
    for i in 0..200 {
        kept.keep(&i.to_string(), "a");
    }
    let left: Vec<i32> = (0..200).filter(|i| kept.of(&i.to_string()).is_some()).collect();
    assert_eq!((left.len(), left[0]), (again::KEEP, 180));
}
