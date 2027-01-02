use super::*;
use crate::quota_readers::set_source;

const NOW: i64 = 1_793_000_000_000;
const HOUR: i64 = 3_600_000;

fn write_settings(home: &Path, text: &str) {
    std::fs::create_dir_all(home.join(".asn")).unwrap();
    std::fs::write(home.join(".asn").join("quota-readers.json"), text).unwrap();
}

fn two() -> Settings {
    Settings { minimax: vec!["a@x.test".into(), "b@x.test".into()], ..Default::default() }
}

fn reply_ok() -> Value {
    json!({"base_resp": {"status_code": 0}, "model_remains": [
        {"model_name": "other", "current_interval_remaining_percent": 1},
        {"model_name": "general", "current_interval_remaining_percent": 80.4, "end_time": NOW + HOUR,
         "current_weekly_status": 1, "current_weekly_remaining_percent": 60, "weekly_end_time": NOW + 24 * HOUR}]})
}

#[test]
fn reads_general() {
    let w = windows_of(&reply_ok(), NOW).unwrap();
    assert_eq!(w.iter().map(|x| (x["name"].as_str().unwrap(), x["left_pct"].as_u64().unwrap())).collect::<Vec<_>>(), [("five_hour", 80), ("weekly", 60)]);
    assert_eq!(w[0]["resets_at"], iso_secs(NOW + HOUR));
}

#[test]
fn http_200_failure_is_failure() {
    for v in [json!({"base_resp": {"status_code": 1004}}), json!({}), json!({"base_resp": {"status_code": 0}}), json!({"base_resp": {"status_code": 0}, "model_remains": []})] {
        assert!(windows_of(&v, NOW).is_err(), "{v}");
    }
}

#[test]
fn 回應說沒成功就不算_就算帶著數字() {
    let mut v = reply_ok();
    v["base_resp"]["status_code"] = json!(1004);
    assert_eq!(windows_of(&v, NOW), Err(Failure::Other("回傳失敗狀態".into())));
}

#[test]
fn weekly_status_and_missing() {
    let mut v = reply_ok();
    v["model_remains"][1]["current_weekly_status"] = json!(2);
    v["model_remains"][1]["current_weekly_remaining_percent"] = json!(0);
    let w = windows_of(&v, NOW).unwrap();
    assert_eq!(w[1]["left_pct"], 0, "status 2 是真的用完");
    v["model_remains"][1]["current_weekly_status"] = json!(3);
    assert_eq!(windows_of(&v, NOW).unwrap().len(), 1, "其他狀態不採用");
    v["model_remains"][1]["current_interval_remaining_percent"] = Value::Null;
    assert!(windows_of(&v, NOW).unwrap().is_empty(), "缺值不補 0");
}

#[test]
fn key_format_checked() {
    assert_eq!(clean_key(" k "), Some("k"));
    assert_eq!(clean_key(""), None);
    assert_eq!(clean_key("   "), None);
    assert_eq!(clean_key("a\nb"), None);
    assert_eq!(clean_key(&"x".repeat(513)), None);
}

#[cfg(windows)]
#[test]
fn add_and_remove_keep_key_out_of_files() {
    let d = tempfile::tempdir().unwrap();
    let email = format!("t{}@quota-test.invalid", std::process::id());
    add(d.path(), &email, "test-value").unwrap();
    assert_eq!(vault::read(&email).as_deref(), Some("test-value"));
    assert!(!std::fs::read_to_string(d.path().join(".asn").join("quota-readers.json")).unwrap().contains("test-value"));
    assert!(!crate::quota_readers::view(d.path()).to_string().contains("test-value"));
    remove(d.path(), &email).unwrap();
    assert_eq!(vault::read(&email), None);
    assert!(load_settings(d.path()).minimax.is_empty());
}

#[test]
fn limit_and_bad_input() {
    let d = tempfile::tempdir().unwrap();
    write_settings(d.path(), r#"{"minimax":["a@x.test","b@x.test"]}"#);
    assert_eq!(add(d.path(), "c@x.test", "k"), Err("帳號已滿".into()));
    assert!(add(d.path(), "壞", "k").is_err());
    assert!(add(d.path(), "a@x.test", "").is_err());
    assert_eq!(load_settings(d.path()).minimax.len(), 2);
}

#[test]
fn 每個帳號各讀各的_拿掉的帳號數字也不留() {
    let at = Place { home: Path::new("."), user_home: Path::new("."), now_ms: NOW, free_bytes: None };
    let ids: Vec<(String, String)> = MiniMaxQuota.logins(&at, &two()).into_iter().map(|l| (l.id, l.account)).collect();
    assert_eq!(ids, [("minimax:a@x.test".into(), "a@x.test".into()), ("minimax:b@x.test".to_string(), "b@x.test".to_string())]);
    assert!(MiniMaxQuota.keeps(&two(), "a@x.test") && !MiniMaxQuota.keeps(&two(), "c@x.test"));
    assert!(MiniMaxQuota.logins(&at, &Settings::default()).is_empty(), "沒加帳號就不讀");
    assert!(set_source(tempfile::tempdir().unwrap().path(), "minimax", true).is_err(), "它沒有開關");
}

#[test]
fn 回報自己一列_照信箱排_最多兩個() {
    let read = HashMap::from(["b@x.test", "c@x.test", "a@x.test"].map(|e| (e.to_string(), vec![json!({ "name": "weekly", "left_pct": 40 })])));
    assert_eq!(MiniMaxQuota.rows(&read, &[]), ["a@x.test", "b@x.test"].map(|e| json!({ "vendor": "minimax", "email": e, "plan": "", "current": true, "windows": [{ "name": "weekly", "left_pct": 40 }] })));
    assert!(MiniMaxQuota.rows(&HashMap::new(), &[]).is_empty());
}

#[test]
fn 設定頁看得到有沒有存金鑰和最近的失敗_看不到金鑰() {
    let mut page = json!({ "status": {} });
    show_with(&two(), &HashMap::from([("minimax:b@x.test".to_string(), "連線失敗".to_string())]), &mut page, true, |e| e == "a@x.test");
    assert_eq!(page, json!({
        "minimax": [{ "email": "a@x.test", "has_key": true }, { "email": "b@x.test", "has_key": false }],
        "minimax_supported": true,
        "status": { "minimax": { "b@x.test": "連線失敗" } },
    }));
    show_with(&Settings::default(), &HashMap::new(), &mut page, false, |_| panic!("沒有帳號不用查金鑰"));
    assert_eq!(page, json!({ "minimax": [], "minimax_supported": false, "status": { "minimax": {} } }));
}

#[tokio::test]
async fn 沒存金鑰就說找不到_不連線() {
    let at = Place { home: Path::new("."), user_home: Path::new("."), now_ms: NOW, free_bytes: None };
    let login = Login { id: login_id("nobody@x.test"), account: "nobody@x.test".into(), mark: None, ready: true };
    let Err(f) = MiniMaxQuota.read(&at, &login).await else { panic!("沒有金鑰不該讀得到") };
    assert_eq!(crate::quota_readers::shown(&MiniMaxQuota, &login, &f), "找不到 key");
    assert_eq!(crate::quota_readers::shown(&MiniMaxQuota, &login, &Failure::Auth), "MiniMax 登入已過期，請重新輸入 key");
}

#[test]
fn 憑證名稱沒變_存過的金鑰照樣讀得到() {
    assert!(include_str!("../minimax_quota.rs").replace("\r\n", "\n").contains("#[cfg(not(test))]\n    const PREFIX: &str = \"ASN/quota-minimax/\";"));
}

#[cfg(windows)]
#[test]
fn 測試存的金鑰只進假的存放區() {
    use crate::quota_readers::cred::fake::STORE;
    let d = tempfile::tempdir().unwrap();
    add(d.path(), "guard@x.test", "test-value").unwrap();
    assert_eq!(STORE.with(|m| m.borrow().keys().cloned().collect::<Vec<_>>()), ["ASN-TEST/quota-minimax/guard@x.test"]);
    remove(d.path(), "guard@x.test").unwrap();
    assert!(STORE.with(|m| m.borrow().is_empty()));
}
