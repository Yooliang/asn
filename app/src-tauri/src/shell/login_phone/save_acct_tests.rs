use super::rig::*;
use super::run;
use crate::claude_accounts::{self, AccErr, Fault, Lookup};
use std::path::Path;

fn put_login(home: &Path, email: &str, tag: &str) {
    std::fs::create_dir_all(home.join(".claude")).unwrap();
    std::fs::write(home.join(".claude/.credentials.json"), format!(r#"{{"claudeAiOauth":{{"accessToken":"FAKE-ACCESS-{tag}","refreshToken":"FAKE-REFRESH-{tag}"}}}}"#)).unwrap();
    std::fs::write(home.join(".claude.json"), format!(r#"{{"oauthAccount":{{"accountUuid":"u-{email}","emailAddress":"{email}"}}}}"#)).unwrap();
}

fn who(cred: &[u8]) -> Lookup {
    let text = String::from_utf8_lossy(cred).to_string();
    let Some(rest) = text.split("FAKE-ACCESS-").nth(1) else { return Lookup::Failed };
    let tag = rest.split('"').next().unwrap_or("");
    let email = tag.split('|').next().unwrap_or("").to_string();
    Lookup::Account { uuid: format!("u-{email}"), email }
}

fn emails(home: &Path) -> Vec<String> {
    let mut v: Vec<String> = claude_accounts::list(home).into_iter().map(|a| a.email).collect();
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
    assert!(claude_accounts::list(home)[0].current);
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

#[tokio::test(flavor = "multi_thread")]
async fn 授權前原帳號已在庫_庫裡那份不被動到() {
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
    let files = saved_cred_files(home);
    assert!(files.iter().any(|f| f.contains("FAKE-REFRESH-old@x.test\"")), "原本那份還在");
    assert!(files.iter().all(|f| !f.contains("NEWER")), "授權前不替已在庫的帳號回存");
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
