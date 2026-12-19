use super::rig::*;
use super::run;
use crate::claude_accounts::{self, AccErr, Fault, Lookup};
use std::path::Path;

fn put_login(home: &Path, email: &str, tag: &str) {
    std::fs::create_dir_all(home.join(".claude")).unwrap();
    std::fs::write(home.join(".claude/.credentials.json"), format!(r#"{{"claudeAiOauth":{{"accessToken":"FAKE-ACCESS-{tag}","refreshToken":"FAKE-REFRESH-{tag}"}}}}"#)).unwrap();
    std::fs::write(home.join(".claude.json"), format!(r#"{{"oauthAccount":{{"accountUuid":"u-{email}","emailAddress":"{email}"}}}}"#)).unwrap();
}

pub fn who(cred: &[u8]) -> Lookup {
    let text = String::from_utf8_lossy(cred).to_string();
    let Some(rest) = text.split("FAKE-ACCESS-").nth(1) else { return Lookup::Failed };
    let tag = rest.split('"').next().unwrap_or("");
    let email = tag.split('|').next().unwrap_or("").to_string();
    Lookup::Account { uuid: format!("u-{email}"), email }
}

fn emails(home: &Path) -> Vec<String> {
    let mut v: Vec<String> = claude_accounts::list_in(home, None).into_iter().map(|a| a.email).collect();
    v.sort();
    v
}

fn saved_cred_files(home: &Path) -> Vec<String> {
    let root = home.join(".asn/claude-accounts");
    let mut out = vec![];
    for e in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let f = e.path().join(".credentials.json");
        if let Ok(t) = std::fs::read_to_string(f) {
            out.push(t);
        }
    }
    out
}

fn assert_log_clean(log: &str) {
    for bad in ["FAKE-", "refreshToken", "accessToken", "NEWER", super::fake_claude::GOOD_CODE, "state=", "code_challenge", "claude.com/cai"] {
        assert!(!log.contains(bad), "log 不可含憑證或授權網址內容：{bad}");
    }
}

fn block_store(home: &Path) {
    std::fs::write(home.join(".asn"), "not a folder").unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn 授權成功後_帳號存進帳號庫_清單看得到() {
    let rig = Rig::new();
    rig.pair_phone();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (true, run::DONE_TEXT.to_string()));
    let home = &rig.fake.home;
    assert_eq!(emails(home), vec!["a@example.com".to_string()]);
    let files = saved_cred_files(home);
    assert_eq!(files.len(), 1);
    assert_log_clean(&rig.log());
    assert!(files[0].contains("FAKE-REFRESH-a@example.com"), "庫裡存的是授權後的權杖");
    assert!(claude_accounts::list_in(home, None)[0].current);
}

#[tokio::test(flavor = "multi_thread")]
async fn 授權前原帳號不在庫_先存起來_授權後兩個帳號都在庫_可以切回去() {
    let rig = Rig::new();
    rig.pair_phone();
    let home = &rig.fake.home;
    put_login(home, "old@x.test", "old@x.test");
    rig.fake.set("email", "new@x.test");
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (true, run::DONE_TEXT.to_string()));
    assert_eq!(emails(home), vec!["new@x.test".to_string(), "old@x.test".to_string()]);
    assert!(rig.log().contains("saved before authorization"));
    assert_log_clean(&rig.log());
    let back = claude_accounts::switch_impl(home, "old@x.test", Fault::None, &who);
    assert_ne!(back, Err(AccErr::CurrentUnsaved));
    assert_eq!(back.unwrap().email, "old@x.test");
}

fn lib_cred_of(home: &Path, email: &str) -> String {
    let dir = claude_accounts::list_in(home, None).into_iter().find(|a| a.email == email).map(|_| ()).map(|_| home.join(".asn/claude-accounts"));
    let root = dir.unwrap();
    for e in std::fs::read_dir(root).unwrap().flatten() {
        if let Ok(f) = std::fs::read_to_string(e.path().join("account.json")) {
            if f.contains(email) {
                return std::fs::read_to_string(e.path().join(".credentials.json")).unwrap_or_default();
            }
        }
    }
    String::new()
}

#[tokio::test(flavor = "multi_thread")]
async fn 授權前原帳號已在庫_庫裡那份回存成最新權杖() {
    let rig = Rig::new();
    rig.pair_phone();
    let home = &rig.fake.home;
    put_login(home, "old@x.test", "old@x.test");
    claude_accounts::save_current(home).unwrap();
    put_login(home, "old@x.test", "old@x.test|NEWER");
    rig.fake.set("email", "new@x.test");
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert!(rig.last_result().0);
    assert_eq!(emails(home), vec!["new@x.test".to_string(), "old@x.test".to_string()]);
    assert!(lib_cred_of(home, "old@x.test").contains("NEWER"), "授權前先把最新權杖回存");
    assert_log_clean(&rig.log());
}

#[tokio::test(flavor = "multi_thread")]
async fn 授權前登入檔與庫裡帳號對不上_不回存_庫裡那份不被換掉() {
    let rig = Rig::new();
    rig.pair_phone();
    let home = &rig.fake.home;
    put_login(home, "old@x.test", "old@x.test");
    claude_accounts::save_current(home).unwrap();
    put_login(home, "old@x.test", "other@x.test|SWAPPED");
    rig.fake.set("email", "new@x.test");
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert!(rig.last_result().0);
    let kept = lib_cred_of(home, "old@x.test");
    assert!(kept.contains("FAKE-REFRESH-old@x.test\"") && !kept.contains("SWAPPED"), "對不上的權杖不存到別人名下");
    assert_log_clean(&rig.log());
}

#[tokio::test(flavor = "multi_thread")]
async fn 授權前原帳號已在庫但回存寫不進去_擋下授權() {
    let rig = Rig::new();
    rig.pair_phone();
    let home = &rig.fake.home;
    put_login(home, "old@x.test", "old@x.test");
    claude_accounts::save_current(home).unwrap();
    for e in std::fs::read_dir(home.join(".asn/claude-accounts")).unwrap().flatten() {
        let f = e.path().join(".credentials.json");
        std::fs::remove_file(&f).unwrap();
        std::fs::create_dir(&f).unwrap();
    }
    put_login(home, "old@x.test", "old@x.test|NEWER");
    let before = std::fs::read(home.join(".claude/.credentials.json")).unwrap();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, run::KEEP_FAILED_TEXT.to_string()));
    assert_eq!(rig.fake.spawns(), 0);
    assert_eq!(std::fs::read(home.join(".claude/.credentials.json")).unwrap(), before);
    assert_log_clean(&rig.log());
}

#[tokio::test(flavor = "multi_thread")]
async fn 帳號資訊檔打不開_擋下授權_原登入檔不動() {
    let rig = Rig::new();
    rig.pair_phone();
    let home = &rig.fake.home;
    put_login(home, "old@x.test", "old@x.test");
    std::fs::remove_file(home.join(".claude.json")).unwrap();
    std::fs::create_dir(home.join(".claude.json")).unwrap();
    let before = std::fs::read(home.join(".claude/.credentials.json")).unwrap();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, run::KEEP_FAILED_TEXT.to_string()));
    assert_eq!(rig.fake.spawns(), 0, "沒有開授權程序");
    assert_eq!(std::fs::read(home.join(".claude/.credentials.json")).unwrap(), before);
    assert!(rig.log().contains("cannot open the current login info before authorization"));
    assert_log_clean(&rig.log());
}

#[tokio::test(flavor = "multi_thread")]
async fn 帳號資訊檔內容壞掉_照常授權() {
    let rig = Rig::new();
    rig.pair_phone();
    let home = &rig.fake.home;
    put_login(home, "old@x.test", "old@x.test");
    std::fs::write(home.join(".claude.json"), "{not json").unwrap();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (true, run::DONE_TEXT.to_string()));
}

#[test]
fn 切換與授權前保舊帳號走同一支回存() {
    let sw = crate::settings::src_scan::module_source("vendors/claude/claude_accounts/switching.rs");
    let body = sw.split("pub fn switch_impl(").nth(1).unwrap().split("// 1b.").next().unwrap();
    assert_eq!(body.matches("write_back_current(").count(), 1);
    let acc = crate::settings::src_scan::module_source("vendors/claude/claude_accounts.rs");
    let keep = acc.split("pub fn keep_before_phone_login(").nth(1).unwrap().split("#[path").next().unwrap();
    assert_eq!(keep.matches("switching::write_back_current(").count(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn 同一個帳號重複授權_庫裡只有一筆() {
    let rig = Rig::new();
    rig.pair_phone();
    for _ in 0..2 {
        let (_, ask) = rig.request(None);
        rig.agent.handle(ask).await;
        assert!(rig.last_result().0);
    }
    assert_eq!(emails(&rig.fake.home), vec!["a@example.com".to_string()]);
    assert_eq!(saved_cred_files(&rig.fake.home).len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn 授權成功但存不進帳號庫_手機收到白話失敗_原文進記錄() {
    let rig = Rig::new();
    rig.pair_phone();
    block_store(&rig.fake.home);
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, run::SAVE_FAILED_TEXT.to_string()));
    assert!(rig.log().contains("cannot save authorized account into the library"));
    assert_log_clean(&rig.log());
}

#[tokio::test(flavor = "multi_thread")]
async fn 授權前原帳號存不進帳號庫_擋下授權_原登入檔不動() {
    let rig = Rig::new();
    rig.pair_phone();
    let home = &rig.fake.home;
    put_login(home, "old@x.test", "old@x.test");
    block_store(home);
    let before = std::fs::read(home.join(".claude/.credentials.json")).unwrap();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, run::KEEP_FAILED_TEXT.to_string()));
    assert_eq!(rig.fake.spawns(), 0, "沒有開授權程序");
    assert_eq!(std::fs::read(home.join(".claude/.credentials.json")).unwrap(), before);
    assert!(rig.log().contains("cannot save current account before authorization"));
    assert_log_clean(&rig.log());
}

#[tokio::test(flavor = "multi_thread")]
async fn 授權前沒有登入_照常授權() {
    let rig = Rig::new();
    rig.pair_phone();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert!(rig.last_result().0);
    assert!(!rig.log().contains("saved before authorization"));
}

fn cfg_dir_with(root: &Path, email: &str) -> std::ffi::OsString {
    let dir = root.join("cfg-dir");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(".claude.json"), format!(r#"{{"oauthAccount":{{"accountUuid":"u-x","emailAddress":"{email}"}}}}"#)).unwrap();
    dir.into_os_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn 存進庫的帳號與登入讀到的帳號不同_授權算失敗_不報成功() {
    let root = tempfile::tempdir().unwrap();
    let cfg = cfg_dir_with(root.path(), "other@x.test");
    let rig = Rig::with(|c| c.cfg_env = Some(cfg));
    rig.pair_phone();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, run::SAVE_FAILED_TEXT.to_string()));
    let log = rig.log();
    assert!(log.contains("is not the authorized account other@x.test"), "{log}");
    assert_log_clean(&log);
}
