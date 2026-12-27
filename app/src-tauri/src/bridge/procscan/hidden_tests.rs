use super::*;

#[test]
fn 程序條目_hidden_有值才帶() {
    let mut a = ProcAgent { pid: 7, engine: "grok".into(), model: None, label: None, background: false, hidden: None, detail: None, place_unknown: false, partner_id: None, context: None };
    assert!(a.to_json().get("hidden").is_none());
    a.hidden = Some(true);
    assert_eq!(a.to_json()["hidden"], json!(true));
    a.hidden = Some(false);
    assert_eq!(a.to_json()["hidden"], json!(false));
}

#[test]
fn 程序條目_detail_有值才帶() {
    let mut a = ProcAgent { pid: 7, engine: "pi".into(), model: None, label: None, background: false, hidden: None, detail: None, place_unknown: false, partner_id: None, context: None };
    assert!(a.to_json().get("detail").is_none());
    a.detail = Some(crate::bridge::engines::PI_DISABLED.into());
    assert_eq!(a.to_json()["detail"], json!(crate::bridge::engines::PI_DISABLED));
}
