use super::*;
use crate::auth::PlainFile;
use crate::device_id;
use crate::key_bind::tests::{plain_keys, FakeApi};
use std::sync::Mutex;

const START_OK: &str = r#"{"user_code":"ABCD-2345","device_code":"DEVICECODE_secret","expires_in":900,"interval":0}"#;
const APPROVED: &str = r#"{"status":"approved","id":"t1-box","key":"SECRETKEY_once_only","bell_topic":"bell-x"}"#;

fn api() -> FakeApi {
    let a = FakeApi::start();
    a.on("device_code_start", 200, START_OK).on("device_code_poll", 200, APPROVED);
    a
}

#[tokio::test]
async fn 新加入_開始時帶這台的公鑰_核准後把那把金鑰收進工作資料夾() {
    let a = api();
    let d = tempfile::tempdir().unwrap();
    let said = Mutex::new(String::new());
    let id = login(&reqwest::Client::new(), &a.url, d.path(), &|m| said.lock().unwrap().push_str(&format!("{m}\n")), &plain_keys()).await.unwrap();
    let sent = a.bodies("device_code_start")[0]["sign_pub"].as_str().unwrap().to_string();
    assert!(device_id::valid_sign_pub(&sent), "{sent}");
    let work = crate::identity::work_dir(d.path(), &id);
    assert_eq!(device_id::load_or_create(&work, &PlainFile).unwrap().public_b64(), sent, "收進資料夾的就是開始時送出去的那一把");
    let out = said.lock().unwrap().clone();
    assert!(out.contains(KEY_SAVED_TEXT) && out.contains("asn-bridge remote status"), "{out}");
    assert!(!out.contains("SECRETKEY_once_only") && !out.contains("DEVICECODE_secret"));
    assert_eq!(a.count("device_key_publish"), 0, "寫進去的是新金鑰，不用另外上傳");
}

#[tokio::test]
async fn 新加入_資料夾已有設備金鑰就沿用它上傳_不另產_不覆蓋() {
    let a = api();
    a.on("device_key_publish", 200, r#"{"ok":true,"signed":false}"#);
    let d = tempfile::tempdir().unwrap();
    let work = crate::identity::work_dir(d.path(), "t1-box");
    let old = device_id::load_or_create(&work, &PlainFile).unwrap().public_b64();
    let before = std::fs::read(work.join(device_id::KEY_FILE)).unwrap();
    let said = Mutex::new(String::new());
    login(&reqwest::Client::new(), &a.url, d.path(), &|m| said.lock().unwrap().push_str(&format!("{m}\n")), &plain_keys()).await.unwrap();
    let sent = a.bodies("device_code_start")[0]["sign_pub"].as_str().unwrap().to_string();
    assert_ne!(sent, old);
    assert_eq!(std::fs::read(work.join(device_id::KEY_FILE)).unwrap(), before, "沒有覆蓋");
    assert_eq!(a.bodies("device_key_publish")[0]["sign_pub"], old, "上傳的是原有那一把");
    let out = said.lock().unwrap().clone();
    assert!(out.contains("沿用它，沒有覆蓋"), "{out}");
    assert!(out.contains("asn-bridge remote bind"), "後台沒把它標成本人，要提示補核准：{out}");
    assert_eq!(crate::key_bind::read_state(&work), Some(crate::key_bind::KeyState::Unsigned));
}

#[tokio::test]
async fn 新加入_沿用的金鑰被後台擋下_當成待核准() {
    let a = api();
    a.on("device_key_publish", 409, r#"{"error":"sign_required"}"#);
    let d = tempfile::tempdir().unwrap();
    let work = crate::identity::work_dir(d.path(), "t1-box");
    device_id::load_or_create(&work, &PlainFile).unwrap();
    let said = Mutex::new(String::new());
    login(&reqwest::Client::new(), &a.url, d.path(), &|m| said.lock().unwrap().push_str(&format!("{m}\n")), &plain_keys()).await.unwrap();
    assert!(said.lock().unwrap().contains("asn-bridge remote bind"));
    assert_eq!(crate::key_bind::read_state(&work), Some(crate::key_bind::KeyState::NeedsBind));
}

#[tokio::test]
async fn 開始_沒有給公鑰就不帶_舊流程與雲端代理不受影響() {
    let a = api();
    start_with_pub(&reqwest::Client::new(), &a.url, None).await.unwrap();
    let body = &a.bodies("device_code_start")[0];
    assert!(body.get("sign_pub").is_none(), "{body}");
    let src = crate::settings::src_scan::prod_source_of("device_login.rs", include_str!("device_login.rs"));
    assert_eq!(src.matches("\"sign_pub\"").count(), 1, "只有 start_with_pub 一處帶公鑰");
    assert_eq!(src.matches("start_with_pub(").count(), 2, "定義一處、login 一處");
}

#[tokio::test]
async fn 新加入_金鑰存不下來就不收編設備金鑰() {
    let a = api();
    a.on("leave", 200, r#"{"ok":true}"#);
    let d = tempfile::tempdir().unwrap();
    let not_dir = d.path().join("occupied");
    std::fs::write(&not_dir, "x").unwrap();
    assert!(login(&reqwest::Client::new(), &a.url, &not_dir, &|_| {}, &plain_keys()).await.is_err());
    assert!(!d.path().join("machine-t1-box").exists());
}

#[tokio::test]
async fn 新加入_寫進設備金鑰後不說已登記_也不在資料夾留狀態檔() {
    let a = api();
    let d = tempfile::tempdir().unwrap();
    let said = Mutex::new(String::new());
    let id = login(&reqwest::Client::new(), &a.url, d.path(), &|m| said.lock().unwrap().push_str(&format!("{m}\n")), &plain_keys()).await.unwrap();
    let out = said.lock().unwrap().clone();
    for affirm in ["已一併登記", "已經登記", "登記為你本人的設備（"] {
        assert!(!out.contains(affirm), "沒跟後台確認過，不能說「{affirm}」：{out}");
    }
    assert!(out.lines().filter(|l| l.contains("已登記為你本人")).all(|l| l.contains("是否")), "只有問句式的說法：{out}");
    assert!(out.contains("確認它是否已登記"), "{out}");
    let work = crate::identity::work_dir(d.path(), &id);
    let mut names: Vec<String> = std::fs::read_dir(&work).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
    names.sort();
    assert_eq!(names, vec![device_id::KEY_FILE.to_string()], "工作資料夾裡只有設備金鑰檔，沒有狀態檔也沒有 log");
    assert_eq!(crate::key_bind::read_state(&work), None);
    assert_eq!(a.count("device_key_publish"), 0);
}

#[tokio::test]
async fn 新加入_沿用的金鑰後台說已登記_輸出與新句子不矛盾() {
    let a = api();
    a.on("device_key_publish", 200, r#"{"ok":true,"signed":true}"#);
    let d = tempfile::tempdir().unwrap();
    let work = crate::identity::work_dir(d.path(), "t1-box");
    device_id::load_or_create(&work, &PlainFile).unwrap();
    let said = Mutex::new(String::new());
    login(&reqwest::Client::new(), &a.url, d.path(), &|m| said.lock().unwrap().push_str(&format!("{m}\n")), &plain_keys()).await.unwrap();
    let out = said.lock().unwrap().clone();
    assert!(out.contains(crate::key_bind::SIGNED_LOG) && out.contains("沿用它，沒有覆蓋"), "{out}");
    assert!(!out.contains(KEY_SAVED_TEXT) && !out.contains("已一併登記"), "{out}");
    assert_eq!(crate::key_bind::read_state(&work), Some(crate::key_bind::KeyState::Signed));
}

#[tokio::test]
async fn 再登入一次_之後就用新的身分_並先說清楚() {
    let a = api();
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join("node"), "t1-old\n").unwrap();
    assert!(crate::identity::read_key(d.path(), "t1-old", None).is_err(), "金鑰檔不見了，run 起不來");
    let said = Mutex::new(vec![]);
    login(&reqwest::Client::new(), &a.url, d.path(), &|m| said.lock().unwrap().push(m.to_string()), &plain_keys()).await.unwrap();
    let node = crate::identity::machine_node(d.path(), None, |_| false).unwrap();
    assert_eq!(node, "t1-box", "run 讀到的就是剛核准的那台");
    assert_eq!(crate::identity::read_key(d.path(), &node, None).unwrap(), "SECRETKEY_once_only");
    let out = said.lock().unwrap().clone();
    let at = |t: &str| out.iter().position(|l| l == t).unwrap_or_else(|| panic!("沒印「{t}」：{out:?}"));
    let code = out.iter().position(|l| l.starts_with("短碼：")).unwrap();
    assert!(at(&relogin_notice("t1-old")) < code, "核准前就要說");
    assert!(at(&switched_text("t1-old", "t1-box")) > code);
}

#[tokio::test]
async fn 第一次登入_不提原本的節點() {
    let a = api();
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join("node"), " \n").unwrap();
    let said = Mutex::new(String::new());
    login(&reqwest::Client::new(), &a.url, d.path(), &|m| said.lock().unwrap().push_str(m), &plain_keys()).await.unwrap();
    let out = said.lock().unwrap().clone();
    assert!(!out.contains("已經登入過") && !out.contains("之後改用"), "{out}");
    assert_eq!(crate::identity::machine_node(d.path(), None, |_| false).unwrap(), "t1-box");
}
