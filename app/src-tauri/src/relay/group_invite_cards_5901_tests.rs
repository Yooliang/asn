use super::*;
use serde_json::json;

#[test]
fn 建立邀請_詢問卡執行卡張數轉給後台_群組與一對一都帶() {
    assert_eq!(
        build_group_body("group_invite_create", &json!({ "kind": "room", "room": "g-1", "ask_cards": 10, "exec_cards": 0 })).unwrap(),
        json!({ "kind": "room", "room": "g-1", "ask_cards": 10, "exec_cards": 0 })
    );
    assert_eq!(
        build_group_body("group_invite_create", &json!({ "kind": "conversation", "node": "T", "seed": 5, "ask_cards": 3, "exec_cards": 1, "ai_note": "王先生" })).unwrap(),
        json!({ "kind": "conversation", "node": "T", "seed": 5, "ask_cards": 3, "exec_cards": 1, "ai_note": "王先生" })
    );
}

#[test]
fn 建立邀請_張數上限交給後台_這裡只擋不是零以上整數的() {
    let out = build_group_body("group_invite_create", &json!({ "kind": "room", "room": "g-1", "ask_cards": 100 })).unwrap();
    assert_eq!(out["ask_cards"], json!(100));
    for body in [json!({ "kind": "room", "room": "g-1" }), json!({ "kind": "room", "room": "g-1", "ask_cards": null, "exec_cards": null })] {
        assert_eq!(build_group_body("group_invite_create", &body).unwrap(), json!({ "kind": "room", "room": "g-1" }));
    }
    for k in ["ask_cards", "exec_cards"] {
        for bad in [json!(-1), json!(1.5), json!("3"), json!(true)] {
            let mut body = json!({ "kind": "room", "room": "g-1" });
            body[k] = bad.clone();
            assert_eq!(build_group_body("group_invite_create", &body).unwrap_err(), "卡片張數要填 0 以上的整數", "{k} {bad}");
        }
    }
}
