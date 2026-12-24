use super::*;
use serde_json::json;

const REF: &str = "22222222-2222-2222-2222-222222222222";

#[test]
fn 改身分備註_只留群組_成員_備註_權限與同意欄位不送() {
    assert!(GROUP_ACTIONS.contains(&"group_member_update"));
    let body = build_group_body("group_member_update", &json!({ "room": "g1", "member": format!("x:{REF}"), "ai_note": "案主", "perm": "act", "consent": "v1", "p_user": "偷塞" })).unwrap();
    assert_eq!(body, json!({ "room": "g1", "member": format!("x:{REF}"), "ai_note": "案主" }));
}

#[test]
fn 改身分備註_清掉時送空值_五十字剛好可以() {
    let body = build_group_body("group_member_update", &json!({ "room": "g1", "member": format!("x:{REF}"), "ai_note": null })).unwrap();
    assert_eq!(body, json!({ "room": "g1", "member": format!("x:{REF}"), "ai_note": null }));
    let fifty = "案".repeat(50);
    let body = build_group_body("group_member_update", &json!({ "room": "g1", "member": format!("x:{REF}"), "ai_note": fifty })).unwrap();
    assert_eq!(body["ai_note"], json!("案".repeat(50)));
}

#[test]
fn 改身分備註_格式不對都不送() {
    for bad in [
        json!({ "room": "g1", "member": format!("x:{REF}"), "ai_note": "案".repeat(51) }),
        json!({ "room": "g1", "member": format!("x:{REF}"), "ai_note": "第一行\n第二行" }),
        json!({ "room": "g1", "member": format!("x:{REF}"), "ai_note": "a\u{2028}b" }),
        json!({ "room": "g1", "member": format!("x:{REF}"), "ai_note": 5 }),
        json!({ "room": "g1", "member": format!("x:{REF}"), "ai_note": ["案主"] }),
        json!({ "room": "g1", "member": format!("x:{REF}") }),
        json!({ "room": "g1", "member": format!("~u:{REF}"), "ai_note": "案主" }),
        json!({ "room": "g1", "member": "x:not-a-uuid", "ai_note": "案主" }),
        json!({ "member": format!("x:{REF}"), "ai_note": "案主" }),
    ] {
        assert!(build_group_body("group_member_update", &bad).is_err(), "{bad}");
    }
}
