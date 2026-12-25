use super::*;
use serde_json::json;

const REF: &str = "22222222-2222-2222-2222-222222222222";

#[test]
fn 移出成員_只留群組代號與對外代號_多塞的欄位不送() {
    assert!(GROUP_ACTIONS.contains(&"group_member_remove"));
    let body = build_group_body("group_member_remove", &json!({ "room": "g1", "member": format!("x:{REF}"), "p_user": "偷塞", "perm": "view" })).unwrap();
    assert_eq!(body, json!({ "room": "g1", "member": format!("x:{REF}") }));
}

#[test]
fn 移出成員_成員鍵原文_自己的鍵_格式不對_沒給群組都不送() {
    for bad in [
        json!({ "room": "g1", "member": format!("~u:{REF}") }),
        json!({ "room": "g1", "member": "x:not-a-uuid" }),
        json!({ "room": "g1", "member": "T~財務" }),
        json!({ "room": "g1", "member": 5 }),
        json!({ "room": "g1" }),
        json!({ "member": format!("x:{REF}") }),
    ] {
        assert!(build_group_body("group_member_remove", &bad).is_err(), "{bad}");
    }
}
