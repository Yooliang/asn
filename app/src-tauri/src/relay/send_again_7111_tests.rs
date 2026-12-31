use super::*;
use serde_json::json;

fn mail(id: Value) -> Value {
    json!({ "to_node": "W", "body": "報表好了嗎", "expects_reply": true, "client_id": id })
}

#[test]
fn 重送帶同一個編號_畫面給的編號照樣送出() {
    let id = "11111111-2222-4333-8444-555555555555";
    let body = build_send_body(&mail(json!(id)), "H-ASN").unwrap();
    assert_eq!(body["client_id"], id);
    let (sent, _) = with_client_id("send", Some(body), false);
    assert_eq!(sent.unwrap()["client_id"], id);
}

#[test]
fn 重送帶同一個編號_格式不對就不送_改用新的編號() {
    for bad in [json!("abc"), json!(7), json!(null)] {
        let body = build_send_body(&mail(bad), "H-ASN").unwrap();
        assert!(body.get("client_id").is_none());
        let (sent, _) = with_client_id("send", Some(body), false);
        assert!(sent.unwrap()["client_id"].is_string());
    }
}
