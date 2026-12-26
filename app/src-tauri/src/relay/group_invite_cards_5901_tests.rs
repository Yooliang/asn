use super::*;
use serde_json::json;
use super::builders::GROUP_CARDS_MAX;

const TOO_MANY: &str = "卡片張數要是 0 以上、不超過卡片上限的整數，請改小一點再送。";

#[test]
fn 建立邀請_詢問卡執行卡張數轉給後台_群組與一對一都帶() {
    assert_eq!(
        build_group_body("group_invite_create", &json!({ "kind": "room", "room": "g-1", "ask_cards": 10, "exec_cards": 0 })).unwrap(),
        json!({ "kind": "room", "room": "g-1", "ask_cards": 10, "exec_cards": 0 })
    );
    assert_eq!(
        build_group_body("group_invite_create", &json!({ "kind": "conversation", "node": "T", "seed": 5, "ask_cards": 3, "exec_cards": GROUP_CARDS_MAX, "ai_note": "王先生" })).unwrap(),
        json!({ "kind": "conversation", "node": "T", "seed": 5, "ask_cards": 3, "exec_cards": GROUP_CARDS_MAX, "ai_note": "王先生" })
    );
}

#[test]
fn 建立邀請_沒帶張數就不帶_交給後台用主人的預設() {
    for body in [json!({ "kind": "room", "room": "g-1" }), json!({ "kind": "room", "room": "g-1", "ask_cards": null, "exec_cards": null })] {
        assert_eq!(build_group_body("group_invite_create", &body).unwrap(), json!({ "kind": "room", "room": "g-1" }));
    }
    assert_eq!(
        build_group_body("group_invite_create", &json!({ "kind": "room", "room": "g-1", "exec_cards": 2 })).unwrap(),
        json!({ "kind": "room", "room": "g-1", "exec_cards": 2 })
    );
}

#[test]
fn 建立邀請_負數小數字串與超過卡片上限_在本機就擋下() {
    for k in ["ask_cards", "exec_cards"] {
        for bad in [json!(-1), json!(1.5), json!("3"), json!(true), json!(GROUP_CARDS_MAX + 1)] {
            let mut body = json!({ "kind": "room", "room": "g-1" });
            body[k] = bad.clone();
            assert_eq!(build_group_body("group_invite_create", &body).unwrap_err(), TOO_MANY, "{k} {bad}");
        }
    }
}
