use super::*;
use serde_json::json;

#[test]
fn 群組改名_只留群組代號與修掉頭尾空白的名字_不合格的不送() {
    assert_eq!(build_group_body("group_rename", &json!({ "room": "g1", "name": " 財務小組 ", "p_user": "偷塞" })).unwrap(), json!({ "room": "g1", "name": "財務小組" }));
    for bad in [json!({ "room": "g1", "name": "  " }), json!({ "room": "g1", "name": "字".repeat(61) }), json!({ "room": "g1", "name": "一\n二" }), json!({ "room": "g1" }), json!({ "name": "沒給群組" })] {
        assert!(build_group_body("group_rename", &bad).is_err(), "{bad}");
    }
}
