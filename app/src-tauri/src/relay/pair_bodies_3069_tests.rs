use super::tests::{FAST_RETRY, client_id_of, flaky_server};
use super::*;
use serde_json::json;

const ROOM: &str = "dm-0123456789abcdef0123";
const PID: &str = "p_0123456789abcdef0123";
const CID: &str = "11111111-2222-4333-8444-555555555555";

#[test]
fn 開對話_夥伴代號或設備加視窗名_二選一_多塞的不送() {
    assert_eq!(build_pair_body("pair_open", &json!({ "partner_id": PID, "person": true }), "T-ASN").unwrap(), json!({ "partner_id": PID }));
    assert_eq!(build_pair_body("pair_open", &json!({ "node": "n70d80d08", "agent": "財務" }), "T-ASN").unwrap(), json!({ "node": "n70d80d08", "agent": "財務" }));
    assert_eq!(build_pair_body("pair_open", &json!({ "node": "n70d80d08", "agent": "" }), "T-ASN").unwrap(), json!({ "node": "n70d80d08" }));
    for bad in [json!({}), json!({ "partner_id": PID, "node": "n1" }), json!({ "partner_id": "p_x" }), json!({ "node": "a b" }), json!({ "node": "n1", "agent": "a~b" }), json!({ "node": "n1", "agent": 3 })] {
        assert!(build_pair_body("pair_open", &bad, "T-ASN").is_err(), "{bad}");
    }
}

#[test]
fn 對話代號_只收兩人對話的格式() {
    assert!(valid_pair_room(ROOM));
    for bad in ["g1", "dm-0123", "dm-0123456789ABCDEF0123", "dm-0123456789abcdef0123x", "xx-0123456789abcdef0123"] {
        assert!(!valid_pair_room(bad), "{bad}");
        assert!(build_pair_body("room_read", &json!({ "room": bad }), "T-ASN").is_err(), "{bad}");
    }
    assert!(build_pair_body("group_create", &json!({ "room": ROOM }), "T-ASN").is_err());
}

#[test]
fn 讀_一定帶標不標已讀_上限夾住() {
    assert_eq!(build_pair_body("room_read", &json!({ "room": ROOM }), "T-ASN").unwrap(), json!({ "room": ROOM, "limit": 50, "mark": false }));
    assert_eq!(build_pair_body("room_read", &json!({ "room": ROOM, "since": 7, "limit": 999, "mark": true, "tail": true, "pending": 1 }), "T-ASN").unwrap(), json!({ "room": ROOM, "since": 7, "limit": 200, "mark": true, "tail": true }));
    assert!(build_pair_body("room_read", &json!({ "room": ROOM, "since": -1 }), "T-ASN").is_err());
    assert!(build_pair_body("room_read", &json!({ "room": ROOM, "mark": "1" }), "T-ASN").is_err());
}

#[test]
fn 寄_只放行內文引用要回信語音() {
    let b = build_pair_body("room_post", &json!({ "room": ROOM, "body": "嗨", "reply_to": 3, "expects_reply": true, "voice": true, "from_agent": "偷", "to_node": "x" }), "T-ASN").unwrap();
    assert_eq!(b, json!({ "room": ROOM, "body": "嗨", "reply_to": 3, "expects_reply": true, "voice": true }));
    assert_eq!(build_pair_body("room_post", &json!({ "room": ROOM, "body": "嗨", "reply_to": 0 }), "T-ASN").unwrap(), json!({ "room": ROOM, "body": "嗨" }));
    assert_eq!(build_pair_body("room_post", &json!({ "room": ROOM, "body": "嗨", "client_id": CID }), "T-ASN").unwrap(), json!({ "room": ROOM, "body": "嗨", "client_id": CID }));
    for bad in [json!("x"), json!(3), json!("")] {
        assert!(build_pair_body("room_post", &json!({ "room": ROOM, "body": "嗨", "client_id": bad }), "T-ASN").is_err());
    }
    assert!(build_pair_body("room_post", &json!({ "room": ROOM, "body": "  " }), "T-ASN").is_err());
    assert!(build_pair_body("room_post", &json!({ "room": ROOM, "body": "x".repeat(20_001) }), "T-ASN").is_err());
}

#[test]
fn 寄_不用回要照樣送出_沒說才不帶() {
    let no = build_pair_body("room_post", &json!({ "room": ROOM, "body": "嗨", "expects_reply": false }), "T-ASN").unwrap();
    assert_eq!(no, json!({ "room": ROOM, "body": "嗨", "expects_reply": false }));
    assert_eq!(build_pair_body("room_post", &json!({ "room": ROOM, "body": "嗨", "expects_reply": null }), "T-ASN").unwrap(), json!({ "room": ROOM, "body": "嗨" }));
    assert_eq!(build_pair_body("room_post", &json!({ "room": ROOM, "body": "嗨" }), "T-ASN").unwrap(), json!({ "room": ROOM, "body": "嗨" }));
    assert!(build_pair_body("room_post", &json!({ "room": ROOM, "body": "嗨", "expects_reply": "no" }), "T-ASN").is_err());
}

#[test]
fn 收下與處理完_要帶編號_一批最多一百() {
    assert_eq!(build_pair_body("room_delivered", &json!({ "room": ROOM, "upto": 4 }), "T-ASN").unwrap(), json!({ "room": ROOM, "upto": 4 }));
    assert!(build_pair_body("room_delivered", &json!({ "room": ROOM }), "T-ASN").is_err());
    assert_eq!(build_pair_body("room_ack", &json!({ "room": ROOM, "seqs": [1, 2] }), "T-ASN").unwrap(), json!({ "room": ROOM, "seqs": [1, 2] }));
    assert_eq!(build_pair_body("room_ack", &json!({ "room": ROOM, "upto": 9 }), "T-ASN").unwrap(), json!({ "room": ROOM, "seqs": [], "upto": 9 }));
    assert!(build_pair_body("room_ack", &json!({ "room": ROOM }), "T-ASN").is_err());
    assert!(build_pair_body("room_ack", &json!({ "room": ROOM, "seqs": [0] }), "T-ASN").is_err());
    assert!(build_pair_body("room_ack", &json!({ "room": ROOM, "seqs": (1..=PAIR_ACK_MAX as u64 + 1).collect::<Vec<_>>() }), "T-ASN").is_err());
    assert!(PAIR_ACTIONS.contains(&"room_ack") && PAIR_ACTIONS.len() == 5);
}

#[tokio::test]
async fn 兩人對話帶了編號_回應讀失敗或閘道503_同一個編號再送一次_沒帶就只送一次() {
    for first in [None, Some(503)] {
        let (port, seen) = flaky_server(first);
        let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
        assert_eq!(r.api("room_post", Some(json!({"room": "x", "body": "y", "client_id": CID}))).await, Ok(json!({"id": "m1", "seq": 1})));
        let g = seen.lock().unwrap();
        assert_eq!(g.iter().map(|q| client_id_of(q)).collect::<Vec<_>>(), vec![Some(CID.to_string()); 2]);
    }
    let (port, seen) = flaky_server(None);
    let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
    assert!(r.api("room_post", Some(json!({"room": "x", "body": "y"}))).await.is_err());
    assert_eq!(seen.lock().unwrap().len(), 1);
}

#[test]
fn 震動_內文由這裡用視窗名組成_跟舊路同一句_前端自填的不算_不能要求回信() {
    let old = crate::relay::build_send_body(&json!({ "to_node": "W", "nudge": true, "expects_reply": false }), "T-ASN").unwrap();
    let b = build_pair_body("room_post", &json!({ "room": ROOM, "nudge": true, "body": "假的", "expects_reply": false, "client_id": CID }), "T-ASN").unwrap();
    assert_eq!(b, json!({ "room": ROOM, "body": old["body"], "expects_reply": false, "client_id": CID }));
    assert!(old["body"].as_str().unwrap().starts_with("（T-ASN 傳送了一個震動）"));
    assert!(build_pair_body("room_post", &json!({ "room": ROOM, "nudge": true, "expects_reply": true }), "T-ASN").unwrap_err().contains("震動不等回信"));
    assert!(build_pair_body("room_post", &json!({ "room": ROOM, "nudge": "yes", "body": "嗨" }), "T-ASN").is_err());
}
