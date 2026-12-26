use super::*;
use serde_json::json;

#[test]
fn 建立群組帶編號_格式對才往下送() {
    let make = |id: Value| build_group_body("group_create", &json!({ "name": "群", "id": id })).unwrap();
    assert_eq!(make(json!("g0123456789ab"))["id"], "g0123456789ab");
    for bad in [json!("g1"), json!("G0123456789AB"), json!("g0123456789abc"), json!("x0123456789ab"), json!(7), json!(null)] {
        assert!(make(bad).get("id").is_none());
    }
}
