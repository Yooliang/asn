use super::*;

fn expect(c: &Value, got: Result<Value, String>) {
    match c.get("out") {
        Some(out) => assert_eq!(got.as_ref(), Ok(out), "{c}"),
        None => assert_eq!(got, Err(c["error"].as_str().unwrap().to_string()), "{c}"),
    }
}

#[test]
fn t6863_管理夥伴四個請求_與網頁版讀同一份向量() {
    let v: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/partner-op-body.json")).unwrap();
    for c in v["op"].as_array().unwrap() {
        expect(c, build_partner_op_body(&c["in"]));
    }
    for c in v["ops"].as_array().unwrap() {
        let ids: Vec<String> = serde_json::from_value(c["ids"].clone()).unwrap();
        expect(c, build_partner_ops_body(&ids));
    }
    for c in v["archive"].as_array().unwrap() {
        expect(c, build_partner_archive_body(&c["in"]));
    }
    for c in v["usage_since"].as_array().unwrap() {
        expect(c, build_partner_usage_since_body(&c["in"]));
    }
}
