use super::*;
use serde_json::json;

#[test]
fn 補卡帶編號_照著往下送_沒帶就不送_格式不對擋下() {
    let grant = |id: Option<Value>| {
        let mut b = json!({ "room": "g1", "member": "x:22222222-2222-2222-2222-222222222222", "ai": "p_0123456789abcdef0123", "kind": "ask", "count": 5 });
        if let Some(v) = id {
            b["client_id"] = v;
        }
        build_group_body("group_card_grant", &b)
    };
    let id = "0d2f7a10-1111-4222-8333-444455556666";
    assert_eq!(grant(Some(json!(id))).unwrap()["client_id"], id);
    for none in [None, Some(json!(null))] {
        assert!(grant(none).unwrap().get("client_id").is_none());
    }
    for bad in [json!("abc"), json!(7), json!("")] {
        assert!(grant(Some(bad.clone())).is_err(), "{bad}");
    }
}
