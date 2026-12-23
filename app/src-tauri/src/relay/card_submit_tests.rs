use super::*;
use serde_json::json;

#[test]
fn 群組動作_送出執行卡_只帶群組_請求編號_送出與否() {
    let u = "6f1c2a90-3b7d-4e1a-9c55-0d8e7f2b4a11";
    assert!(GROUP_ACTIONS.contains(&"group_card_submit"));
    assert_eq!(build_group_body("group_card_submit", &json!({ "room": "g-5908", "id": u, "submit": true, "p_user": "偷塞" })).unwrap(), json!({ "room": "g-5908", "id": u, "submit": true }));
    assert_eq!(build_group_body("group_card_submit", &json!({ "room": "g-5908", "id": u, "submit": false })).unwrap(), json!({ "room": "g-5908", "id": u, "submit": false }));
    for bad in [json!({ "room": "g-5908", "id": u }), json!({ "room": "g-5908", "id": u, "submit": "yes" }), json!({ "room": "g-5908", "id": "不是編號", "submit": true }), json!({ "room": "a&b", "id": u, "submit": true }), json!({ "id": u, "submit": true })] {
        assert!(build_group_body("group_card_submit", &bad).is_err(), "{bad}");
    }
}
