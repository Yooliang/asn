use super::*;
use serde_json::json;

#[test]
fn 起始值只讀後台那一份檔_遠端控制關_開新夥伴查看終端權限框切換帳號開() {
    let v: Value = serde_json::from_str(START_JSON).unwrap();
    assert_eq!(v.get("remote_launch"), Some(&Value::Bool(true)));
    assert_eq!(start(), AccountSecurity { remote_launch: true, mobile_view: true, perm_phone: true, remote_control: false, allow_switch: true });
}

#[test]
fn 沒有帳號值時用起始值_不看這台舊的設定檔() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join("bridge.json"), r#"{"allow_remote_launch":false,"mobile_view_off":true,"perm_phone_off":true}"#).unwrap();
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

#[test]
fn 換帳號不沿用上一個帳號的值_清掉副本後照起始值() {
    let d = tempfile::tempdir().unwrap();
    assert!(save_from(d.path(), &json!({ "security": { "remote_control": true, "remote_launch": false } })));
    assert_ne!(current(d.path()), start());
    forget(d.path()).unwrap();
    assert_eq!(current(d.path()), start());
    forget(d.path()).unwrap();
    std::fs::create_dir(cache_path(d.path())).unwrap();
    assert!(forget(d.path()).is_err(), "清不掉要回錯，不能當成清好了");
}

#[test]
fn 登入與登出都清掉帳號安全性設定的副本() {
    let src = include_str!("../accounts/account.rs").replace("\r\n", "\n");
    for f in ["pub async fn auth_login(", "pub async fn auth_logout("] {
        let body = src.split(f).nth(1).and_then(|r| r.split("\n}\n").next()).unwrap_or_else(|| panic!("找不到 {f}"));
        assert!(body.contains("account_changed(&app.data_dir)?"), "{f} 要清副本");
    }
    let helper = src.split("pub fn account_changed(").nth(1).and_then(|r| r.split("\n}\n").next()).unwrap();
    assert!(helper.contains("account_security::forget(data_dir)"));
}
