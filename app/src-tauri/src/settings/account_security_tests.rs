use super::*;
use serde_json::json;

#[test]
fn 起始值只讀後台那一份檔_開新夥伴與遠端控制關_查看終端權限框切換帳號開() {
    let v: Value = serde_json::from_str(START_JSON).unwrap();
    assert_eq!(v.get("remote_launch"), Some(&Value::Bool(false)));
    assert_eq!(start(), AccountSecurity { remote_launch: false, mobile_view: true, perm_phone: true, remote_control: false, allow_switch: true });
}

#[test]
fn 沒有帳號值時用起始值_不看這台舊的設定檔() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join("bridge.json"), r#"{"allow_remote_launch":true,"mobile_view_off":true,"perm_phone_off":true}"#).unwrap();
    assert_eq!(current(d.path()), start());
}

#[test]
fn 存下後台回的帳號值_之後照帳號值_缺的鍵補起始值() {
    let d = tempfile::tempdir().unwrap();
    assert!(save_from(d.path(), &json!({ "other_account_auto": true, "security": { "remote_launch": true, "mobile_view": false } })));
    let a = current(d.path());
    assert!(a.remote_launch && !a.mobile_view && a.perm_phone && !a.remote_control && a.allow_switch);
}

#[test]
fn 後台回的格式不對就不存_壞掉的快取當沒有() {
    let d = tempfile::tempdir().unwrap();
    for v in [json!({}), json!({ "security": null }), json!({ "security": { "remote_launch": "true" } }), json!({ "security": [true] })] {
        assert!(!save_from(d.path(), &v), "{v}");
    }
    assert!(!cache_path(d.path()).exists());
    std::fs::write(cache_path(d.path()), "{壞").unwrap();
    assert_eq!(current(d.path()), start());
    std::fs::write(cache_path(d.path()), r#"{"remote_launch":1}"#).unwrap();
    assert_eq!(current(d.path()), start());
}
