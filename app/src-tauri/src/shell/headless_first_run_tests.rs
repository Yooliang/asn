//! 無視窗橋的新裝預設（#2863）：先 login（會往家目錄寫金鑰檔）才 run，「全新」的判斷不能被 login 弄髒。
//! 全部用真的暫存資料夾與真的檔案（login 的寫入走真的 `device_login::save_key`），判斷本身不換成假的。
use super::*;
use crate::first_run::{Decision, Kind, Outcome, MARKER};
use std::fs;
use std::path::{Path, PathBuf};

const NOW: i64 = 1_800_000_000_000;
const NODE: &str = "box1";

/// 暫存家目錄（還不存在，由 login 建）＋它的 HomeInfo
fn home_in(t: &Path) -> crate::home::HomeInfo {
    crate::home::HomeInfo { primary: t.join(".asn"), fallback: None, state: crate::home::State::Fresh }
}
fn work_of(h: &crate::home::HomeInfo) -> PathBuf {
    crate::identity::work_dir(&h.primary, NODE)
}
/// 模擬 `asn-bridge login` 成功的寫入：用的就是 login 自己的存檔函式
fn login_writes(h: &crate::home::HomeInfo) {
    crate::device_login::save_key(&h.primary, NODE, "KEY_for_test").unwrap();
    assert!(h.primary.join(format!("{NODE}.key")).exists() && h.primary.join("node").exists(), "login 的寫入要真的發生");
}
fn marker_kind(work: &Path) -> String {
    let v: serde_json::Value = serde_json::from_str(&fs::read_to_string(work.join(MARKER)).unwrap()).unwrap();
    v["kind"].as_str().unwrap().to_string()
}

#[test]
fn 測試a_全新機器_先_login_再_run_仍判為全新_遠端管理打開() {
    let t = tempfile::tempdir().unwrap();
    let h = home_in(t.path());
    login_writes(&h);
    let work = work_of(&h);
    assert!(login_hint(&h.primary, NODE).contains("設定 → 安全性"), "#5998 新裝的機器也不再自己打開遠端管理，改看全帳號的值");
    let o = prepare_work_dir(&h, NODE, &work, NOW).unwrap();
    assert!(matches!(o, Outcome::Fresh { switch: Ok(()), .. }), "{o:?}");
    assert!(crate::bridge::read_settings_file(&work).allow_remote_launch, "全新機器 run 之後要是開的");
    assert_eq!(marker_kind(&work), "fresh");
    assert!(work.join("bridge.log").exists(), "決定記一行進 bridge.log");
    assert!(!work.join("launch-prefs.json").exists(), "無視窗橋沒有文件資料夾白名單");
    assert!(login_hint(&h.primary, NODE).contains("設定 → 安全性"), "#5998 遠端管理改成全帳號，提示指到安全性頁");
}

#[test]
fn 測試a2_空的工作資料夾已存在_也還是全新() {
    let t = tempfile::tempdir().unwrap();
    let h = home_in(t.path());
    login_writes(&h);
    fs::create_dir_all(work_of(&h)).unwrap();
    assert!(matches!(prepare_work_dir(&h, NODE, &work_of(&h), NOW).unwrap(), Outcome::Fresh { .. }));
}

#[test]
fn 測試b_已裝過的機器_login_再_run_不會被動到() {
    let t = tempfile::tempdir().unwrap();
    let h = home_in(t.path());
    let work = work_of(&h);
    // 舊機器：橋設定本來就關著、有 ui.log、工作資料夾裡有內容
    fs::create_dir_all(&work).unwrap();
    crate::bridge::update_settings(&work, |s| s.allow_remote_launch = false).unwrap();
    fs::write(work.join("ui.log"), "old\n").unwrap();
    fs::write(work.join("bridge.log"), "old\n").unwrap();
    login_writes(&h); // 又跑了一次 login
    let before = fs::read(work.join("bridge.json")).unwrap();
    let o = prepare_work_dir(&h, NODE, &work, NOW).unwrap();
    assert_eq!(o, Outcome::Existing);
    assert_eq!(fs::read(work.join("bridge.json")).unwrap(), before, "bridge.json 一個位元組都不能動");
    assert!(!crate::bridge::read_settings_file(&work).allow_remote_launch);
    assert_eq!(marker_kind(&work), "existing");
    assert!(login_hint(&h.primary, NODE).starts_with("還沒從帳號讀到遠端管理的設定"), "#5998 還沒讀到帳號值，不說成開或關");
    crate::settings::account_security::put(&work, "remote_launch", true).unwrap();
    assert!(login_hint(&h.primary, NODE).starts_with("遠端管理已開啟（全帳號）"), "#5998 讀到帳號值後，這台舊的關不再算");
}

#[test]
fn 測試b2_家目錄有別的東西_即使工作資料夾是空的也算舊機器() {
    let t = tempfile::tempdir().unwrap();
    let h = home_in(t.path());
    login_writes(&h);
    fs::create_dir_all(h.primary.join("handoff")).unwrap();
    let work = work_of(&h);
    assert_eq!(prepare_work_dir(&h, NODE, &work, NOW).unwrap(), Outcome::Existing);
    assert!(!crate::bridge::read_settings_file(&work).allow_remote_launch);
    let t2 = tempfile::tempdir().unwrap();
    let h2 = home_in(t2.path());
    login_writes(&h2);
    fs::write(h2.primary.join("other.key"), "k").unwrap();
    assert_eq!(prepare_work_dir(&h2, NODE, &work_of(&h2), NOW).unwrap(), Outcome::Existing);
}

#[test]
fn 測試c_標記寫過不再套用_使用者關掉的維持關() {
    let t = tempfile::tempdir().unwrap();
    let h = home_in(t.path());
    login_writes(&h);
    let work = work_of(&h);
    assert!(matches!(prepare_work_dir(&h, NODE, &work, NOW).unwrap(), Outcome::Fresh { .. }));
    crate::bridge::update_settings(&work, |s| s.allow_remote_launch = false).unwrap();
    login_writes(&h);
    let o = prepare_work_dir(&h, NODE, &work, NOW + 1000).unwrap();
    assert_eq!(o, Outcome::AlreadyDecided(Kind::Fresh));
    assert!(!crate::bridge::read_settings_file(&work).allow_remote_launch, "關掉的不能被再打開");
}

#[test]
fn 測試d_判斷不了_保守不開_標記壞掉() {
    let t = tempfile::tempdir().unwrap();
    for (i, bad) in ["不是 json{{", "{\"kind\":\"???\"}", ""].iter().enumerate() {
        let h = crate::home::HomeInfo { primary: t.path().join(format!("h{i}")), fallback: None, state: crate::home::State::Fresh };
        login_writes(&h);
        let work = work_of(&h);
        fs::create_dir_all(&work).unwrap();
        fs::write(work.join(MARKER), bad).unwrap();
        assert_eq!(prepare_work_dir(&h, NODE, &work, NOW).unwrap(), Outcome::Existing, "{bad:?}");
        assert!(!crate::bridge::read_settings_file(&work).allow_remote_launch, "{bad:?}");
    }
}

#[cfg(unix)]
#[test]
fn 測試d2_判斷不了_保守不開_讀不到家目錄或它是檔案() {
    use std::os::unix::fs::PermissionsExt;
    // 家目錄其實是一個檔案
    let t = tempfile::tempdir().unwrap();
    let h = home_in(t.path());
    fs::write(&h.primary, "x").unwrap();
    let work = t.path().join("work");
    assert_eq!(crate::first_run::decide_ignoring(&work, &work_written(&work), &[&h.primary], &login_written(NODE)), Decision::Existing);
    let t2 = tempfile::tempdir().unwrap();
    let h2 = home_in(t2.path());
    login_writes(&h2);
    fs::set_permissions(&h2.primary, fs::Permissions::from_mode(0o000)).unwrap();
    let blocked = fs::read_dir(&h2.primary).is_err();
    let d = crate::first_run::decide_ignoring(&work_of(&h2), &work_written(&work_of(&h2)), &[&h2.primary], &login_written(NODE));
    fs::set_permissions(&h2.primary, fs::Permissions::from_mode(0o755)).unwrap();
    if blocked {
        assert_eq!(d, Decision::Existing, "讀不到就保守當舊機器");
    }
}

#[test]
fn 守門_run_先套新裝預設_才建工作資料夾_也在收件匣模式之前() {
    let src = include_str!("../headless.rs").replace("\r\n", "\n");
    let run = &src[src.find("\nfn run(o: RunOpts)").expect("有 run")..];
    let run = &run[..run.find("\n}\n").unwrap()];
    let prep = run.find("prepare_work_dir(").expect("run 要呼叫 prepare_work_dir");
    assert!(!run.contains("create_dir_all"), "run 自己不能先建資料夾");
    assert!(prep < run.find("run_inbox(").expect("有收件匣分支"), "收件匣模式也要先套新裝預設");
    assert!(prep < run.find("sweep_stale_in_background").unwrap(), "清暫存檔之前就要判斷完");
}

#[tokio::test]
async fn 登記設備金鑰_login_把設備金鑰寫進工作資料夾後_仍判為全新_遠端管理打開() {
    use crate::key_bind::tests::{plain_keys, FakeApi};
    let api = FakeApi::start();
    api.on("device_code_start", 200, r#"{"user_code":"ABCD-2345","device_code":"DEV","expires_in":900,"interval":0}"#);
    api.on("device_code_poll", 200, r#"{"status":"approved","id":"box1","key":"KEY_for_test","bell_topic":"b"}"#);
    let t = tempfile::tempdir().unwrap();
    let h = home_in(t.path());
    crate::device_login::login(&reqwest::Client::new(), &api.url, &h.primary, &|_| {}, &plain_keys()).await.unwrap();
    let work = work_of(&h);
    assert!(work.join(crate::device_id::KEY_FILE).exists(), "login 要把設備金鑰寫進工作資料夾");
    let o = prepare_work_dir(&h, NODE, &work, NOW).unwrap();
    assert!(matches!(o, Outcome::Fresh { switch: Ok(()), .. }), "{o:?}");
    assert!(crate::bridge::read_settings_file(&work).allow_remote_launch);
}

#[tokio::test]
async fn _9240_登成雲端夥伴之後第一次啟動_仍判為全新() {
    use crate::key_bind::tests::{plain_keys, FakeApi};
    let api = FakeApi::start();
    api.on("device_code_start", 200, r#"{"user_code":"ABCD-2345","device_code":"DEV","expires_in":600,"interval":0}"#);
    api.on("device_code_poll", 200, r#"{"status":"approved","id":"box1","key":"KEY_for_test","bell_topic":"b"}"#);
    let t = tempfile::tempdir().unwrap();
    let h = home_in(t.path());
    crate::device_login::login_as(&reqwest::Client::new(), &api.url, &h.primary, Some(crate::cloud_claim::Ask { name: None, wait: true }), &|_| {}, &plain_keys()).await.unwrap();
    let work = work_of(&h);
    fs::write(h.primary.join(crate::cloud_claim::FILE), "{}").unwrap();
    assert!(work.join(crate::cloud_node::FILE).is_file());
    assert!(matches!(prepare_work_dir(&h, NODE, &work, NOW).unwrap(), Outcome::Fresh { .. }));
}

#[test]
fn 登記設備金鑰_工作資料夾除了設備金鑰還有別的東西_仍算舊機器() {
    let t = tempfile::tempdir().unwrap();
    let h = home_in(t.path());
    let work = work_of(&h);
    fs::create_dir_all(&work).unwrap();
    fs::write(work.join(crate::device_id::KEY_FILE), "k").unwrap();
    fs::write(work.join("bridge.json"), "{}").unwrap();
    assert_eq!(crate::first_run::decide_ignoring(&work, &work_written(&work), &[&h.primary], &login_written(NODE)), Decision::Existing);
}

#[test]
fn 登記設備金鑰_共用判斷預設不忽略設備金鑰檔_電腦版行為不變() {
    let t = tempfile::tempdir().unwrap();
    let work = t.path().join("data");
    fs::create_dir_all(&work).unwrap();
    fs::write(work.join(crate::device_id::KEY_FILE), "k").unwrap();
    assert_eq!(crate::first_run::decide(&work, &[]), Decision::Existing);
    assert_eq!(crate::first_run::decide_ignoring(&work, &[], &[], &[]), Decision::Existing);
    assert_eq!(crate::first_run::decide_ignoring(&work, &work_written(&work), &[], &[]), Decision::Fresh);
}

#[tokio::test]
async fn 登記設備金鑰_login_再_remote_bind_之後第一次_run_仍判為全新() {
    use crate::key_bind::tests::{plain_keys, plain_loader, relay_of, FakeApi};
    use crate::login_phone::bind_cmd::{execute, Setup};
    let api = FakeApi::start();
    api.on("device_code_start", 200, r#"{"user_code":"ABCD-2345","device_code":"DEV","expires_in":900,"interval":0}"#);
    api.on("device_code_poll", 200, r#"{"status":"approved","id":"box1","key":"KEY_for_test","bell_topic":"b"}"#);
    api.on("device_key_publish", 200, r#"{"ok":true,"signed":false}"#).on("device_key_publish", 200, r#"{"ok":true,"signed":true}"#);
    api.on("device_key_bind_start", 200, r#"{"user_code":"ABCD-2345","expires_in":600}"#);
    let t = tempfile::tempdir().unwrap();
    let h = home_in(t.path());
    crate::device_login::login(&reqwest::Client::new(), &api.url, &h.primary, &|_| {}, &plain_keys()).await.unwrap();
    let work = work_of(&h);
    let relay = relay_of(&api);
    let owner_of = |_: &Path| None;
    let setup = Setup { dir: &work, partner_window: false, service_uid: 0, owner_of: &owner_of, relay: &relay, load: plain_loader(), poll: std::time::Duration::from_millis(20) };
    execute(&setup, &|_| {}).await.unwrap();
    assert!(work.join(crate::key_bind::KEY_STATE_FILE).exists() && work.join("bridge.log").exists(), "bind 真的寫了狀態檔和 bridge.log");
    assert_eq!(crate::first_run::decide_ignoring(&work, &[], &[&h.primary], &login_written(NODE)), Decision::Existing, "不傳忽略清單就會被誤判成舊機器");
    assert!(login_hint(&h.primary, NODE).contains("設定 → 安全性"), "#5998 新裝的機器也不再自己打開遠端管理，改看全帳號的值");
    let o = prepare_work_dir(&h, NODE, &work, NOW).unwrap();
    assert!(matches!(o, Outcome::Fresh { switch: Ok(()), .. }), "{o:?}");
    assert!(crate::bridge::read_settings_file(&work).allow_remote_launch);
}

#[test]
fn 登記設備金鑰_真的跑過_run_的舊機器_有狀態檔也仍算舊機器() {
    let t = tempfile::tempdir().unwrap();
    let h = home_in(t.path());
    let work = work_of(&h);
    fs::create_dir_all(&work).unwrap();
    fs::write(work.join(crate::device_id::KEY_FILE), "k").unwrap();
    fs::write(work.join(crate::key_bind::KEY_STATE_FILE), "signed").unwrap();
    fs::write(work.join("bridge.log"), "1800000000000 bind: x\n1800000000001 first-run: y\n").unwrap();
    assert_eq!(crate::first_run::decide_ignoring(&work, &work_written(&work), &[&h.primary], &login_written(NODE)), Decision::Existing, "bridge.log 有 bind 以外的行就是跑過");
    fs::write(work.join("bridge.log"), "1800000000000 bind: x\n").unwrap();
    fs::write(work.join("ui.log"), "old\n").unwrap();
    assert_eq!(crate::first_run::decide_ignoring(&work, &work_written(&work), &[&h.primary], &login_written(NODE)), Decision::Existing, "有別的檔就是舊機器");
}

#[test]
fn 登記設備金鑰_bridge_log_只有_bind_行才不算舊痕跡() {
    let t = tempfile::tempdir().unwrap();
    let log = t.path().join("bridge.log");
    let only = |body: &str| {
        fs::write(&log, body).unwrap();
        crate::key_bind::log_is_bind_only(&log)
    };
    assert!(only("1800000000000 bind: a\n1800000000001 bind: b\n"));
    assert!(only(""));
    assert!(!only("1800000000000 bind: a\n1800000000001 first-run: b\n"));
    assert!(!only("bind: 沒有時間\n"));
    assert!(!only("1800000000000 bind-x: a\n"));
    fs::write(&log, [0xff, 0xfe]).unwrap();
    assert!(!crate::key_bind::log_is_bind_only(&log));
    assert!(!crate::key_bind::log_is_bind_only(&t.path().join("沒有")));
}

#[test]
fn 開啟時把收件匣搬進個人資料夾_記一行在_bridge_log() {
    let t = tempfile::tempdir().unwrap();
    let h = home_in(t.path());
    login_writes(&h);
    fs::create_dir_all(h.primary.join("inbox")).unwrap();
    fs::write(h.primary.join("inbox").join("inbox.jsonl"), "{}\n").unwrap();
    let work = work_of(&h);
    prepare_work_dir(&h, NODE, &work, NOW).unwrap();
    assert_eq!(fs::read_to_string(work.join("inbox").join("inbox.jsonl")).unwrap(), "{}\n");
    assert!(fs::read_to_string(work.join("bridge.log")).unwrap().contains("inbox copied into this person's folder"));
}

#[test]
fn 搬家排在收信和開橋之前_兩種模式都先搬() {
    let src = crate::settings::src_scan::prod_source(&crate::settings::src_scan::module_source("headless.rs"));
    let call = src.find(concat!("prepare_work_dir(&home, ", "&id.node")).unwrap();
    for later in [concat!("return run_", "inbox("), concat!("Config::from_env(", "&id.node, work_dir.clone())")] {
        assert!(call < src.find(later).unwrap(), "{later}");
    }
}
