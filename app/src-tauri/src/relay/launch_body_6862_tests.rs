use super::*;

#[test]
fn t6862_開新夥伴三個請求_與網頁版讀同一份向量() {
    let v: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/launch-body.json")).unwrap();
    let expect = |c: &Value, got: Result<Value, String>| match c.get("out") {
        Some(out) => assert_eq!(got.as_ref(), Ok(out), "{c}"),
        None => assert_eq!(got, Err(c["error"].as_str().unwrap().to_string()), "{c}"),
    };
    for c in v["launch"].as_array().unwrap() {
        expect(c, build_launch_body(&c["in"]));
    }
    for c in v["launchers"].as_array().unwrap() {
        let ids: Option<Vec<String>> = serde_json::from_value(c["ids"].clone()).unwrap();
        expect(c, build_launchers_body(ids.as_deref()));
    }
    for c in v["cancel"].as_array().unwrap() {
        expect(c, build_launch_cancel_body(c["id"].as_str().unwrap()));
    }
}
