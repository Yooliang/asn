use super::*;

fn quiet(_: &str) {}

#[test]
fn _7965_系統下載資料夾叫下載_停在下載底下的asn_不多建downloads() {
    let home = tempfile::tempdir().unwrap();
    let d = first_save_dir(Some(home.path().join("下載")), home.path(), &quiet);
    assert_eq!(d, home.path().join("下載").join("ASN"));
    assert!(d.is_dir(), "下載/ASN 要建好");
    assert!(!home.path().join("Downloads").exists(), "家目錄不能多出 Downloads");
}

#[test]
fn _7965_下載搬到別的磁碟_停在新位置() {
    let home = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let d = first_save_dir(Some(other.path().join("我的下載")), home.path(), &quiet);
    assert_eq!(d, other.path().join("我的下載").join("ASN"));
    assert!(d.is_dir());
    assert!(!home.path().join("Downloads").exists());
}

#[test]
fn _7965_系統沒有設定_照舊是downloads底下的asn() {
    let home = tempfile::tempdir().unwrap();
    let d = first_save_dir(None, home.path(), &quiet);
    assert_eq!(d, home.path().join("Downloads").join("ASN"));
    assert!(d.is_dir());
}

#[test]
fn _7965_系統給的不是完整路徑_當作沒有設定() {
    let home = tempfile::tempdir().unwrap();
    let d = first_save_dir(Some(PathBuf::from("下載")), home.path(), &quiet);
    assert_eq!(d, home.path().join("Downloads").join("ASN"));
}

#[test]
fn _7965_建不起來_記一行log_照樣回這個位置() {
    let home = tempfile::tempdir().unwrap();
    let blocker = home.path().join("下載");
    std::fs::write(&blocker, b"x").unwrap();
    let logs = std::cell::RefCell::new(Vec::new());
    let d = first_save_dir(Some(blocker.clone()), home.path(), &pusher(&logs));
    assert_eq!(d, blocker.join("ASN"));
    let logs = logs.borrow();
    assert_eq!(logs.len(), 1, "建不起來要記一行");
    assert!(logs[0].starts_with("[存檔位置] 另存的預設資料夾建不起來："), "{logs:?}");
}

#[test]
fn _7965_另存對話框第一次的位置問系統的下載資料夾() {
    let src = include_str!("../../lib/relay_ui_cmds.rs").replace("\r\n", "\n");
    let at = src.find("fn relay_attachment_save(").expect("找不到另存指令");
    let body = &src[at..at + src[at..].find("\n}\n").unwrap()];
    assert!(body.contains("saved_loc::first_save_dir(handle.path().download_dir().ok(), &identity::home_dir(), "), "第一次的位置要走 first_save_dir，並帶系統的下載資料夾");
    assert!(!body.contains("\"Downloads\""), "不能再寫死 Downloads");
}
