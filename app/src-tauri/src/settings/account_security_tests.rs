use super::*;
use serde_json::json;

#[test]
fn 起始值只讀後台那一份檔_遠端控制關_開新夥伴查看終端權限框切換帳號開() {
    let v: Value = serde_json::from_str(START_JSON).unwrap();
    assert_eq!(v.get("remote_launch"), Some(&Value::Bool(true)));
    assert_eq!(start(), AccountSecurity { remote_launch: true, mobile_view: true, perm_phone: true, remote_control: false, allow_switch: true });
}

#[test]
fn 三種情況分開_沒有副本是還沒讀到_副本壞了是讀不出來_後台回空的照起始值且算讀到() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(read(d.path()), (start(), Known::NotYet));
    std::fs::write(cache_path(d.path()), "{壞").unwrap();
    assert_eq!(read(d.path()), (start(), Known::Unreadable));
    assert!(save_from(d.path(), &json!({ "security": {} })));
    assert_eq!(read(d.path()), (start(), Known::Read));
    assert!(pending_note(Known::Read).is_none());
    for k in [Known::NotYet, Known::Unreadable] {
        assert!(pending_note(k).is_some_and(|n| n.contains("原本關著的不會打開")), "{k:?}");
    }
}

#[test]
fn 還沒讀到時不比這台原本的寬_讀到後只照帳號值() {
    let local = AccountSecurity { remote_launch: false, mobile_view: true, perm_phone: false, remote_control: true, allow_switch: true };
    let s = start();
    for k in [Known::NotYet, Known::Unreadable] {
        assert_eq!(no_looser((s, k), local), AccountSecurity { remote_launch: false, mobile_view: true, perm_phone: false, remote_control: false, allow_switch: true }, "{k:?}");
    }
    assert_eq!(no_looser((s, Known::Read), local), s);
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
    assert_eq!(known(d.path()), Known::Unreadable);
    std::fs::write(cache_path(d.path()), r#"{"remote_launch":1}"#).unwrap();
    assert_eq!(known(d.path()), Known::Unreadable);
}

#[test]
fn 換帳號不沿用上一個帳號的值_清掉副本後照起始值() {
    let d = tempfile::tempdir().unwrap();
    assert!(save_from(d.path(), &json!({ "security": { "remote_control": true, "remote_launch": false } })));
    assert_ne!(current(d.path()), start());
    forget(d.path()).unwrap();
    assert_eq!(read(d.path()), (start(), Known::NotYet));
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

#[cfg(unix)]
#[test]
fn 同步回來的值跟副本一樣就不重寫檔_不一樣才寫() {
    use std::os::unix::fs::MetadataExt;
    let d = tempfile::tempdir().unwrap();
    let reply = json!({ "security": { "remote_launch": true, "perm_phone": false } });
    assert!(save_from(d.path(), &reply));
    let ino = std::fs::metadata(cache_path(d.path())).unwrap().ino();
    assert!(save_from(d.path(), &reply));
    assert_eq!(std::fs::metadata(cache_path(d.path())).unwrap().ino(), ino, "內容沒變不重寫");
    assert!(save_from(d.path(), &json!({ "security": { "remote_launch": true, "perm_phone": true } })));
    assert_ne!(std::fs::metadata(cache_path(d.path())).unwrap().ino(), ino, "內容變了才寫");
    assert!(current(d.path()).perm_phone);
}

#[test]
fn _8930_智慧解讀的開關_沒讀過後台照起始值開著_關了就關_讀不懂時不花額度() {
    let d = tempfile::tempdir().unwrap();
    assert!(screen_reading(d.path()));
    let put = |t: &str| std::fs::write(cache_path(d.path()), t).unwrap();
    put(r#"{"remote_launch":true}"#);
    assert!(screen_reading(d.path()), "後台還沒有這一項");
    put(r#"{"screen_reading":false}"#);
    assert!(!screen_reading(d.path()));
    put(r#"{"screen_reading":true}"#);
    assert!(screen_reading(d.path()));
    put("壞掉");
    assert!(!screen_reading(d.path()));
}
