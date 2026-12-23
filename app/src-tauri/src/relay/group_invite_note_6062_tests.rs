use super::*;
use serde_json::json;

#[test]
fn 建立邀請_身分備註原樣轉給後台_群組與一對一都帶() {
    assert_eq!(
        build_group_body("group_invite_create", &json!({ "kind": "room", "room": "g-1", "ai_note": "財務窗口" })).unwrap(),
        json!({ "kind": "room", "room": "g-1", "ai_note": "財務窗口" })
    );
    assert_eq!(
        build_group_body("group_invite_create", &json!({ "kind": "conversation", "node": "T", "agent": "財務", "seed": 5, "ai_note": "王先生" })).unwrap(),
        json!({ "kind": "conversation", "node": "T", "agent": "財務", "seed": 5, "ai_note": "王先生" })
    );
}

#[test]
fn 建立邀請_身分備註的清理與字數交給後台_這裡不另寫一份() {
    let raw = format!(" 客戶\n王\t先生 {}", "字".repeat(60));
    let out = build_group_body("group_invite_create", &json!({ "kind": "room", "room": "g-1", "ai_note": raw })).unwrap();
    assert_eq!(out["ai_note"], json!(raw));
}

#[test]
fn 建立邀請_沒有身分備註就不送這欄_不是文字就退() {
    for body in [json!({ "kind": "room", "room": "g-1" }), json!({ "kind": "room", "room": "g-1", "ai_note": null })] {
        assert_eq!(build_group_body("group_invite_create", &body).unwrap(), json!({ "kind": "room", "room": "g-1" }));
    }
    for bad in [json!(5), json!(["財務"]), json!({ "n": "財務" }), json!(true)] {
        assert_eq!(build_group_body("group_invite_create", &json!({ "kind": "room", "room": "g-1", "ai_note": bad })).unwrap_err(), "身分備註格式不對", "{bad}");
    }
}

#[test]
fn 身分備註只有建立邀請放行_其他群組動作帶了一樣丟掉() {
    assert_eq!(build_group_body("group_rename", &json!({ "room": "g1", "name": "財務", "ai_note": "王先生" })).unwrap(), json!({ "room": "g1", "name": "財務" }));
    assert_eq!(build_group_body("group_leave", &json!({ "room": "g1", "ai_note": "王先生" })).unwrap(), json!({ "room": "g1" }));
}
