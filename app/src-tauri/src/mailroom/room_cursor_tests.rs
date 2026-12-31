use super::room_cursor::{room_cursor_pending, room_cursor_step, ROOM_ACK_MAX, ROOM_PENDING_MAX};
use serde_json::{json, Value};

#[test]
fn room_cursor_6869_vectors() {
    let vectors: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/room-cursor.json")).expect("vectors parse");
    assert_eq!(vectors["limits"]["ack_max"].as_u64(), Some(ROOM_ACK_MAX as u64));
    assert_eq!(vectors["limits"]["pending_max"].as_i64(), Some(ROOM_PENDING_MAX));
    let cases = vectors["cases"].as_array().expect("cases");
    assert!(cases.len() >= 20);
    for case in cases {
        let name = case["name"].as_str().unwrap_or("");
        let mut cursor = case["cursor"].clone();
        let mut room = case["room"].clone();
        for (i, step) in case["steps"].as_array().expect("steps").iter().enumerate() {
            if !step["room"].is_null() {
                room = step["room"].clone();
            }
            let got = room_cursor_step(&cursor, &room, &step["event"]);
            assert_eq!(got, step["expect"], "{} step {}", name, i + 1);
            if got["ok"] == Value::Bool(true) {
                cursor = got["cursor"].clone();
            }
            if !step["pending"].is_null() {
                assert_eq!(room_cursor_pending(&cursor, &room, &step["limit"]), json!({"ok": true, "seqs": step["pending"]}), "{} step {} pending", name, i + 1);
            }
        }
    }
}

#[test]
fn room_cursor_6869_bad_inputs() {
    let vectors: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/room-cursor.json")).expect("vectors parse");
    let bad = vectors["bad"].as_array().expect("bad");
    assert!(bad.len() >= 10);
    for b in bad {
        let name = b["name"].as_str().unwrap_or("");
        assert_eq!(room_cursor_step(&b["cursor"], &b["room"], &b["event"]), json!({"error": "bad_request"}), "{}", name);
        if b["pending_bad"] == Value::Bool(true) {
            assert_eq!(room_cursor_pending(&b["cursor"], &b["room"], &Value::Null), json!({"error": "bad_request"}), "{} pending", name);
        }
    }
}
