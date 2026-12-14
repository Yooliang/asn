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
    // login 的提示：這時還沒 run，設定是關的，但認得出接下來會自動開
    assert!(login_hint(&h.primary, NODE).contains("第一次執行 asn-bridge run 時會自動開啟"));
    let o = prepare_work_dir(&h, NODE, &work, NOW).unwrap();
    assert!(matches!(o, Outcome::Fresh { switch: Ok(()), .. }), "{o:?}");
    assert!(crate::bridge::read_settings(&work).allow_remote_launch, "全新機器 run 之後要是開的");
    assert_eq!(marker_kind(&work), "fresh");
    assert!(work.join("bridge.log").exists(), "決定記一行進 bridge.log");
    assert!(!work.join("launch-prefs.json").exists(), "無視窗橋沒有文件資料夾白名單");
    // 套完之後 login 的提示改成「已開啟」
    assert_eq!(login_hint(&h.primary, NODE), "遠端管理已開啟，要關閉請執行 asn-bridge remote off");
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
    assert!(!crate::bridge::read_settings(&work).allow_remote_launch);
    assert_eq!(marker_kind(&work), "existing");
    assert_eq!(login_hint(&h.primary, NODE), "要從手機或電腦遠端管理這台，請執行 asn-bridge remote on");
}

#[test]
fn 測試b2_家目錄有別的東西_即使工作資料夾是空的也算舊機器() {
    let t = tempfile::tempdir().unwrap();
    let h = home_in(t.path());
    login_writes(&h);
    fs::create_dir_all(h.primary.join("handoff")).unwrap(); // 別的程式（asn-cli、外掛）留的
    let work = work_of(&h);
    assert_eq!(prepare_work_dir(&h, NODE, &work, NOW).unwrap(), Outcome::Existing);
    assert!(!crate::bridge::read_settings(&work).allow_remote_launch);
    // 另一個節點的金鑰也不是 login 這次寫的：保守算舊機器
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
    crate::headless_remote::execute(&work, crate::headless_remote::RemoteCmd::Set(crate::headless_remote::Which::Manage, false)).unwrap();
    login_writes(&h); // 又 login 一次
    let o = prepare_work_dir(&h, NODE, &work, NOW + 1000).unwrap();
    assert_eq!(o, Outcome::AlreadyDecided(Kind::Fresh));
    assert!(!crate::bridge::read_settings(&work).allow_remote_launch, "關掉的不能被再打開");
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
        assert!(!crate::bridge::read_settings(&work).allow_remote_launch, "{bad:?}");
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
    assert_eq!(crate::first_run::decide_ignoring(&work, &[&h.primary], &login_written(NODE)), Decision::Existing);
    // 家目錄沒有讀取權限（用 root 跑時權限不擋，這段略過）
    let t2 = tempfile::tempdir().unwrap();
    let h2 = home_in(t2.path());
    login_writes(&h2);
    fs::set_permissions(&h2.primary, fs::Permissions::from_mode(0o000)).unwrap();
    let blocked = fs::read_dir(&h2.primary).is_err();
    let d = crate::first_run::decide_ignoring(&work_of(&h2), &[&h2.primary], &login_written(NODE));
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
