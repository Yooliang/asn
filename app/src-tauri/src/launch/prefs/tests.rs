use super::{launch_prefs_get_sync, launch_prefs_set_sync};
use serde_json::json;

#[cfg(unix)]
#[test]
fn 啟動設定暫時讀不到要回錯誤_不能當成空設定() {
    let d = tempfile::tempdir().unwrap();
    let path = d.path().join("launch-prefs.json");
    std::os::unix::fs::symlink(&path, &path).unwrap();
    let e = launch_prefs_get_sync(d.path()).unwrap_err();
    assert!(e.starts_with(crate::settings::CODE_UNREADABLE), "{e}");
    assert!(launch_prefs_set_sync(d.path(), json!({"cwdAllow": []})).is_err(), "讀不到時也不准寫");
}

#[test]
fn 啟動設定檔壞掉的錯誤帶代碼_畫面才知道可以照舊改() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join("launch-prefs.json"), "{壞掉").unwrap();
    assert!(launch_prefs_get_sync(d.path()).unwrap_err().starts_with("[settings:corrupt] "));
}
