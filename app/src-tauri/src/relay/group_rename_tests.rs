use super::*;
use serde_json::json;

#[test]
fn 群組改名_只留群組代號與修掉頭尾空白的名字_不合格的不送() {
    assert_eq!(build_group_body("group_rename", &json!({ "room": "g1", "name": " 財務小組 ", "p_user": "偷塞" })).unwrap(), json!({ "room": "g1", "name": "財務小組" }));
    for bad in [json!({ "room": "g1", "name": "  " }), json!({ "room": "g1", "name": "字".repeat(61) }), json!({ "room": "g1", "name": "一\n二" }), json!({ "room": "g1" }), json!({ "name": "沒給群組" })] {
        assert!(build_group_body("group_rename", &bad).is_err(), "{bad}");
    }
}

#[test]
fn 群組名稱_建立升級改名同一道檢查_換行字元退_表情照字數算() {
    let bodies = |title: &str| {
        [
            ("group_create", json!({ "name": title })),
            ("group_upgrade", json!({ "extra": ["T~財務"], "name": title })),
            ("group_rename", json!({ "room": "g1", "name": title })),
        ]
    };
    for (action, body) in bodies(&"🎉".repeat(60)) {
        assert!(build_group_body(action, &body).is_ok(), "{action}");
    }
    let long = "🎉".repeat(61);
    for bad in ["上\n下", "上\u{85}下", "上\u{2028}下", "上\u{2029}下", long.as_str()] {
        for (action, body) in bodies(bad) {
            assert!(build_group_body(action, &body).is_err(), "{action} {bad:?}");
        }
    }
}
