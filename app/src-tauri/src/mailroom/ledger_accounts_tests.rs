use super::file_lock;
use super::ledger_accounts::{Accounts, Desk, StillSignedIn};
use super::ledger_desk::{ledger_claim, ledger_read};
use super::ledger_kit_tests::{desk, ok, MINUTE, T0};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

fn signed_in() -> StillSignedIn {
    Box::new(|| true)
}

fn roster(rev: &str) -> Value {
    json!({
        "now": rev, "signed_user": "u-1", "accounts": [{
            "vendor": "claude", "account": "a@x.tw", "plan": "claude_max", "shared": false, "seen_at": "2026-12-24T00:00:00Z", "seen_node": "W", "access_token": "sk-1", "raw": {"refresh_token": "rt-1"},
            "windows": [{"name": "weekly", "left_pct": 72, "resets_at": "2026-12-27T00:00:00Z", "read_at": "2026-12-24T00:00:00Z", "read_node": "W", "cookie": "c-1"}],
            "nodes": [{"node": "W", "current": true, "reported_at": "2026-12-24T00:00:00Z", "login_failed": false, "login_incomplete": false, "sub_state": "active", "quota_fail": "timeout", "quota_ok_at": "2026-12-23T00:00:00Z", "ip": "10.0.0.1"}],
        }],
    })
}

fn quota() -> Value {
    json!({"claude|a@x.tw": {
        "vendor": "claude", "vendor_label": "Claude", "account": "a@x.tw", "plan": "Max", "lapsed": false, "token": "t-1",
        "windows": [{"slot": "weekly", "label": "每週", "left_pct": 72, "resets_at_ms": T0 + 9 * MINUTE, "read_at_ms": T0, "read_on": "工作機", "key": "k-1"}],
        "states": [{"from_ms": 0, "state": "ok", "window": null, "over": [], "note": {"deep": "d-1"}}],
    }})
}

fn using(shown: &str) -> Value {
    json!({"claude|a@x.tw": [{"id": "W/p1", "name": shown, "device": "工作機", "mail": "m-1"}]})
}

fn save(book: &Accounts, rev: &str, shown: &str, read_at: i64, now: i64) -> Value {
    let desk = Desk::default();
    desk.remember(signed_in(), &roster(rev), read_at);
    desk.save(book, &json!(rev), &quota(), &using(shown), now)
}

#[test]
fn 收下_畫面要的欄位都在_憑證與多出來的欄位一個都不落盤() {
    let d = desk();
    let book = Accounts::at(d.home.path());
    ok(save(&book, "r1", "皮皮", T0, T0));
    let got = ok(book.read());
    let mut want = roster("r1");
    want.as_object_mut().unwrap().remove("signed_user");
    let one = want["accounts"][0].as_object_mut().unwrap();
    one.retain(|k, _| !["access_token", "raw"].contains(&k.as_str()));
    one["windows"][0].as_object_mut().unwrap().remove("cookie");
    one["nodes"][0].as_object_mut().unwrap().remove("ip");
    assert_eq!(got["data"], want);
    assert_eq!((&got["read_at_ms"], &got["by"], &got["partners"]["claude|a@x.tw"]), (&json!(T0), &json!("app"), &json!([{"id": "W/p1", "name": "皮皮", "device": "工作機"}])));
    let raw = std::fs::read_to_string(d.ledger.root.join("accounts.json")).unwrap();
    for leaked in ["sk-1", "rt-1", "c-1", "10.0.0.1", "u-1", "t-1", "k-1", "d-1", "m-1"] {
        assert!(!raw.contains(leaked), "{leaked} 落盤了");
    }
}

#[test]
fn 該是一小段字的欄位_收到整包東西或過長的字就不存_其他欄位照存() {
    let d = desk();
    let book = Accounts::at(d.home.path());
    let desk = Desk::default();
    let mut odd = roster("r1");
    odd["accounts"][0]["plan"] = json!({"deep": "d-2"});
    odd["accounts"][0]["seen_node"] = json!("長".repeat(201));
    odd["accounts"][0]["account"] = json!("字".repeat(200));
    odd["accounts"][0]["windows"][0]["read_node"] = json!([["d-3"]]);
    desk.remember(signed_in(), &odd, T0);
    ok(desk.save(&book, &json!("r1"), &quota(), &using("皮皮"), T0));
    let one = ok(book.read())["data"]["accounts"][0].clone();
    assert_eq!((one.get("plan"), one.get("seen_node"), one["windows"][0].get("read_node")), (None, None, None));
    assert_eq!((&one["account"], &one["vendor"], &one["windows"][0]["left_pct"]), (&json!("字".repeat(200)), &json!("claude"), &json!(72)));
}

#[cfg(unix)]
#[test]
fn 檔只有本人讀得到_資料夾只有本人進得去() {
    use std::os::unix::fs::PermissionsExt;
    let d = desk();
    std::fs::create_dir(&d.ledger.root).unwrap();
    std::fs::set_permissions(&d.ledger.root, std::fs::Permissions::from_mode(0o755)).unwrap();
    ok(save(&Accounts::at(d.home.path()), "r1", "皮皮", T0, T0));
    let mode = |p: std::path::PathBuf| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!((mode(d.ledger.root.clone()), mode(d.ledger.root.join("accounts.json"))), (0o700, 0o600));
}

#[test]
fn 舊的不蓋新的_同一次讀到的只換夥伴可以蓋_時鐘撥回來不會永遠蓋不掉() {
    let d = desk();
    let book = Accounts::at(d.home.path());
    let name = || book.read()["partners"]["claude|a@x.tw"][0]["name"].clone();
    ok(save(&book, "r2", "新", T0, T0));
    assert_eq!(save(&book, "r1", "舊", T0 - MINUTE, T0), json!({"ok": true, "kept": true}));
    assert_eq!(name(), "新");
    ok(save(&book, "r2", "換人", T0, T0));
    assert_eq!(name(), "換人");
    ok(save(&book, "r9", "撥回去", T0 - 60 * MINUTE, T0 - 60 * MINUTE));
    assert_eq!(name(), "撥回去", "檔案的讀取時間在未來，不能當成比較新");
}

#[test]
fn 只存剛讀到的那一份_後台回錯與對不上的都不存() {
    let d = desk();
    let book = Accounts::at(d.home.path());
    let desk = Desk::default();
    assert_eq!(desk.save(&book, &json!("r1"), &quota(), &using("甲"), T0), json!({"error": "no_snapshot"}));
    desk.remember(signed_in(), &json!({"error": "forbidden", "accounts": []}), T0);
    assert_eq!(desk.save(&book, &Value::Null, &quota(), &using("甲"), T0), json!({"error": "no_snapshot"}));
    desk.remember(signed_in(), &roster("r2"), T0);
    assert_eq!(desk.save(&book, &json!("r1"), &quota(), &using("甲"), T0), json!({"error": "superseded"}));
    assert_eq!(book.read(), json!({"error": "no_snapshot"}));
    assert!(!d.ledger.root.exists(), "沒有要存就不建資料夾");
}

#[test]
fn 登入換了_讀到一半的那份不會寫回來_等鎖的時候才登出也一樣() {
    let d = desk();
    std::fs::create_dir(&d.ledger.root).unwrap();
    let still = Arc::new(AtomicBool::new(true));
    let held = file_lock::exclusive(&d.ledger.root.join("accounts.lock")).unwrap();
    let (home, flag) = (d.home.path().to_path_buf(), still.clone());
    let saving = std::thread::spawn(move || {
        let desk = Desk::default();
        desk.remember(Box::new(move || flag.load(Ordering::SeqCst)), &roster("r1"), T0);
        desk.save(&Accounts::at(&home), &json!("r1"), &quota(), &using("甲"), T0)
    });
    std::thread::sleep(Duration::from_millis(100));
    assert!(!saving.is_finished(), "別人拿著鎖就要等");
    still.store(false, Ordering::SeqCst);
    drop(held);
    assert_eq!(saving.join().unwrap(), json!({"error": "signed_out"}));
    assert!(!d.ledger.root.join("accounts.json").exists());
}

#[test]
fn 清除_連寫到一半的暫存檔一起清_鎖檔留著_要等正在寫的人() {
    let d = desk();
    let book = Accounts::at(d.home.path());
    assert_eq!(book.clear(), json!({"ok": true}), "從來沒存過也算清好了");
    ok(save(&book, "r1", "皮皮", T0, T0));
    std::fs::write(d.ledger.root.join("accounts.json.77.tmp"), "寫到一半").unwrap();
    let held = file_lock::exclusive(&d.ledger.root.join("accounts.lock")).unwrap();
    let home = d.home.path().to_path_buf();
    let clearing = std::thread::spawn(move || Accounts::at(&home).clear());
    std::thread::sleep(Duration::from_millis(100));
    assert!(!clearing.is_finished() && d.ledger.root.join("accounts.json").exists());
    drop(held);
    ok(clearing.join().unwrap());
    let left: Vec<_> = std::fs::read_dir(&d.ledger.root).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(left, vec![std::ffi::OsString::from("accounts.lock")]);
}

#[test]
fn 讀的人等寫的人放鎖_讀的人之間不互等() {
    let d = desk();
    let book = Accounts::at(d.home.path());
    ok(save(&book, "r1", "皮皮", T0, T0));
    let lock = d.ledger.root.join("accounts.lock");
    let reading = file_lock::shared(&lock).unwrap();
    ok(book.read());
    drop(reading);
    let held = file_lock::exclusive(&lock).unwrap();
    let home = d.home.path().to_path_buf();
    let other = std::thread::spawn(move || Accounts::at(&home).read());
    std::thread::sleep(Duration::from_millis(100));
    assert!(!other.is_finished());
    drop(held);
    ok(other.join().unwrap());
}

#[test]
fn 沒有檔_壞掉_不認得的版本_各有自己的代號_壞掉的下次存得回來() {
    let d = desk();
    let book = Accounts::at(d.home.path());
    assert_eq!(book.read(), json!({"error": "no_snapshot"}));
    assert!(!d.ledger.root.exists(), "只是讀，不留下空資料夾");
    std::fs::create_dir(&d.ledger.root).unwrap();
    for (raw, code) in [("{", "broken_state"), ("[]", "broken_state"), (r#"{"v":1,"k":"accounts"}"#, "broken_state"), (r#"{"v":2,"k":"accounts"}"#, "unknown_version")] {
        std::fs::write(d.ledger.root.join("accounts.json"), raw).unwrap();
        assert_eq!(book.read(), json!({"error": code}), "{raw}");
    }
    ok(save(&book, "r1", "皮皮", T0, T0));
    ok(book.read());
}

#[test]
fn 走讀的接口拿到同一份_領不支援() {
    let d = desk();
    let book = Accounts::at(d.home.path());
    assert_eq!(ledger_read(&d.ledger, &json!("accounts"), "p:a", &Value::Null), json!({"error": "no_snapshot"}));
    ok(save(&book, "r1", "皮皮", T0, T0));
    assert_eq!(ok(ledger_read(&d.ledger, &json!("accounts"), "p:a", &Value::Null)), book.read());
    assert_eq!(ledger_claim(&d.ledger, &json!("accounts"), "p:a", "w1", T0), json!({"error": "not_supported"}));
}

#[test]
fn 畫面拿帳號列表時記下登入_登入變了一律走同一個出口清掉_只有這一處寫檔() {
    let cmds = include_str!("../lib/quota_cmds.rs").replace("\r\n", "\n");
    let body = cmds.split("async fn acct_roster(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(body.find("auth.login_watch()").unwrap() < body.find("signing_token(").unwrap(), "先記下是哪一次登入，再向後台讀");
    assert!(body.contains("ACCOUNTS_DESK.remember("));
    assert!(include_str!("../lib.rs").contains("auth_state.on_login_change = shot.is_none().then(|| ledger_upkeep::forget_on_login_change(person::home_here(\"ledger\")));"));
    let auth = include_str!("../accounts/auth.rs");
    assert_eq!(auth.matches("epoch.fetch_add(").count(), 1, "登入換代只有一處，登入、登出、被後台拒絕都經過它");
    assert_eq!(auth.matches("self.login_changed();").count(), 2);
}
