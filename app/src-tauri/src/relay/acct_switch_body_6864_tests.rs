use super::*;

fn expect(c: &Value, got: Result<Value, String>) {
    match c.get("out") {
        Some(out) => assert_eq!(got.as_ref(), Ok(out), "{c}"),
        None => assert_eq!(got, Err(c["error"].as_str().unwrap().to_string()), "{c}"),
    }
}

#[test]
fn t6864_切換別台帳號四個請求_與網頁版讀同一份向量() {
    let v: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/acct-switch-body.json")).unwrap();
    let text = |c: &Value, k: &str| c[k].as_str().unwrap().to_string();
    for c in v["list"].as_array().unwrap() {
        expect(c, build_acct_list_body(&text(c, "node")));
    }
    for c in v["switch"].as_array().unwrap() {
        expect(c, build_acct_switch_body(&text(c, "node"), c["vendor"].as_str().unwrap_or("claude"), &text(c, "email"), c["client_id"].as_str()));
    }
    for c in v["status"].as_array().unwrap() {
        let ids: Vec<String> = serde_json::from_value(c["ids"].clone()).unwrap();
        expect(c, build_acct_status_body(&ids));
    }
    for c in v["cancel"].as_array().unwrap() {
        expect(c, build_acct_cancel_body(&text(c, "id")));
    }
}
