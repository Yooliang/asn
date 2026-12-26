use super::*;
use serde_json::json;

#[test]
fn 建立邀請_額度同意的真假值原樣轉給後台() {
    assert_eq!(
        build_group_body("group_invite_create", &json!({ "kind": "room", "room": "g-1", "consent": true })).unwrap(),
        json!({ "kind": "room", "room": "g-1", "consent": true })
    );
    assert_eq!(
        build_group_body("group_invite_create", &json!({ "kind": "conversation", "node": "T", "agent": "財務", "seed": 5, "ai_note": "王先生", "consent": true })).unwrap(),
        json!({ "kind": "conversation", "node": "T", "agent": "財務", "seed": 5, "ai_note": "王先生", "consent": true })
    );
    assert_eq!(
        build_group_body("group_invite_create", &json!({ "kind": "room", "room": "g-1", "consent": false })).unwrap(),
        json!({ "kind": "room", "room": "g-1", "consent": false })
    );
}

#[test]
fn 建立邀請_沒帶同意或帶空值就不放這個欄位() {
    for body in [json!({ "kind": "room", "room": "g-1" }), json!({ "kind": "room", "room": "g-1", "consent": null })] {
        assert_eq!(build_group_body("group_invite_create", &body).unwrap(), json!({ "kind": "room", "room": "g-1" }));
    }
}

#[test]
fn 建立邀請_同意不是真假值就擋下() {
    for bad in [json!("true"), json!(1), json!(0), json!("4398-v1"), json!({}), json!([true])] {
        assert_eq!(
            build_group_body("group_invite_create", &json!({ "kind": "room", "room": "g-1", "consent": bad })).unwrap_err(),
            "額度同意格式不對",
            "{bad}"
        );
    }
}

#[test]
fn 其他群組動作不放行同意欄位() {
    assert_eq!(build_group_body("group_leave", &json!({ "room": "g-1", "consent": true })).unwrap(), json!({ "room": "g-1" }));
}
