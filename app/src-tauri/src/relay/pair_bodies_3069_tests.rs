use super::*;
use serde_json::json;

const ROOM: &str = "dm-0123456789abcdef0123";
const PID: &str = "p_0123456789abcdef0123";
const CID: &str = "11111111-2222-4333-8444-555555555555";

#[test]
fn 開對話_夥伴代號或設備加視窗名_二選一_多塞的不送() {
    assert_eq!(build_pair_body("pair_open", &json!({ "partner_id": PID, "person": true })).unwrap(), json!({ "partner_id": PID }));
    assert_eq!(build_pair_body("pair_open", &json!({ "node": "n70d80d08", "agent": "財務" })).unwrap(), json!({ "node": "n70d80d08", "agent": "財務" }));
    assert_eq!(build_pair_body("pair_open", &json!({ "node": "n70d80d08", "agent": "" })).unwrap(), json!({ "node": "n70d80d08" }));
    for bad in [json!({}), json!({ "partner_id": PID, "node": "n1" }), json!({ "partner_id": "p_x" }), json!({ "node": "a b" }), json!({ "node": "n1", "agent": "a~b" }), json!({ "node": "n1", "agent": 3 })] {
        assert!(build_pair_body("pair_open", &bad).is_err(), "{bad}");
    }
}

#[test]
fn 對話代號_只收兩人對話的格式() {
    assert!(valid_pair_room(ROOM));
    for bad in ["g1", "dm-0123", "dm-0123456789ABCDEF0123", "dm-0123456789abcdef0123x", "xx-0123456789abcdef0123"] {
        assert!(!valid_pair_room(bad), "{bad}");
        assert!(build_pair_body("room_read", &json!({ "room": bad })).is_err(), "{bad}");
    }
    assert!(build_pair_body("group_create", &json!({ "room": ROOM })).is_err());
}

#[test]
fn 讀_一定帶標不標已讀_上限夾住() {
    assert_eq!(build_pair_body("room_read", &json!({ "room": ROOM })).unwrap(), json!({ "room": ROOM, "limit": 50, "mark": false }));
    assert_eq!(build_pair_body("room_read", &json!({ "room": ROOM, "since": 7, "limit": 999, "mark": true, "tail": true, "pending": 1 })).unwrap(), json!({ "room": ROOM, "since": 7, "limit": 200, "mark": true, "tail": true }));
    assert!(build_pair_body("room_read", &json!({ "room": ROOM, "since": -1 })).is_err());
    assert!(build_pair_body("room_read", &json!({ "room": ROOM, "mark": "1" })).is_err());
}

#[test]
fn 寄_只放行內文引用要回信語音() {
    let b = build_pair_body("room_post", &json!({ "room": ROOM, "body": "嗨", "reply_to": 3, "expects_reply": true, "voice": true, "from_agent": "偷", "to_node": "x" })).unwrap();
    assert_eq!(b, json!({ "room": ROOM, "body": "嗨", "reply_to": 3, "expects_reply": true, "voice": true }));
    assert_eq!(build_pair_body("room_post", &json!({ "room": ROOM, "body": "嗨", "reply_to": 0 })).unwrap(), json!({ "room": ROOM, "body": "嗨" }));
    assert_eq!(build_pair_body("room_post", &json!({ "room": ROOM, "body": "嗨", "client_id": CID })).unwrap(), json!({ "room": ROOM, "body": "嗨", "client_id": CID }));
    for bad in [json!("x"), json!(3), json!("")] {
        assert!(build_pair_body("room_post", &json!({ "room": ROOM, "body": "嗨", "client_id": bad })).is_err());
    }
    assert!(build_pair_body("room_post", &json!({ "room": ROOM, "body": "  " })).is_err());
    assert!(build_pair_body("room_post", &json!({ "room": ROOM, "body": "x".repeat(20_001) })).is_err());
}

#[test]
fn 收下與處理完_要帶編號_一批最多一百() {
    assert_eq!(build_pair_body("room_delivered", &json!({ "room": ROOM, "upto": 4 })).unwrap(), json!({ "room": ROOM, "upto": 4 }));
    assert!(build_pair_body("room_delivered", &json!({ "room": ROOM })).is_err());
    assert_eq!(build_pair_body("room_ack", &json!({ "room": ROOM, "seqs": [1, 2] })).unwrap(), json!({ "room": ROOM, "seqs": [1, 2] }));
    assert_eq!(build_pair_body("room_ack", &json!({ "room": ROOM, "upto": 9 })).unwrap(), json!({ "room": ROOM, "seqs": [], "upto": 9 }));
    assert!(build_pair_body("room_ack", &json!({ "room": ROOM })).is_err());
    assert!(build_pair_body("room_ack", &json!({ "room": ROOM, "seqs": [0] })).is_err());
    assert!(build_pair_body("room_ack", &json!({ "room": ROOM, "seqs": (1..=PAIR_ACK_MAX as u64 + 1).collect::<Vec<_>>() })).is_err());
    assert!(PAIR_ACTIONS.contains(&"room_ack") && PAIR_ACTIONS.len() == 5);
}
