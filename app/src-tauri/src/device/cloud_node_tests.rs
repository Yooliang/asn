use crate::cloud_claim::Ask;
use crate::cloud_node::{env_hint, joined, keep_account, tell, FILE};
use crate::device_login::{login, login_as};
use crate::inbox_mode::report;
use crate::headless::{parse_args, Cmd, LoginOpts};
use crate::key_bind::tests::{plain_keys, FakeApi};
use crate::relay::Relay;
use serde_json::json;
use std::sync::Mutex;

fn api() -> FakeApi {
    let a = FakeApi::start();
    a.on("device_code_start", 200, r#"{"user_code":"ABCD-2345","device_code":"DEVICECODE_secret","expires_in":600,"interval":0}"#);
    a.on("device_code_poll", 200, r#"{"status":"approved","id":"t1-cloud","key":"SECRETKEY_once_only","bell_topic":"b"}"#);
    a
}

fn args(words: &[&str]) -> Result<Cmd, String> {
    parse_args(&words.iter().map(|w| w.to_string()).collect::<Vec<_>>(), None)
}

#[tokio::test]
async fn _9240_登成雲端夥伴_申請時說是雲端和名字_核准後記下來() {
    for (name, sent) in [(Some("小雲"), json!({ "kind": "cloud", "name": "小雲" })), (None, json!({ "kind": "cloud" }))] {
        let (a, d, said) = (api(), tempfile::tempdir().unwrap(), Mutex::new(String::new()));
        let hear = |m: &str| said.lock().unwrap().push_str(&format!("{m}\n"));
        let id = login_as(&reqwest::Client::new(), &a.url, d.path(), Some(Ask { name, wait: true }), &hear, &plain_keys()).await.unwrap();
        assert_eq!(a.bodies("device_code_start")[0], sent);
        let work = crate::identity::work_dir(d.path(), &id);
        assert!(work.join(FILE).is_file());
        assert_eq!(std::fs::read_to_string(d.path().join("t1-cloud.key")).unwrap().trim(), "SECRETKEY_once_only");
        let said = said.lock().unwrap().clone();
        assert!(said.contains("短碼：ABCD-2345") && said.contains("＋雲端代理") && said.contains("run --inbox --once"), "{said}");
        assert!(!said.contains("＋雲端設備") && !said.contains("SECRETKEY") && !said.contains("DEVICECODE"), "{said}");
    }
}

#[tokio::test]
async fn _9240_核准時掛的帳號會說出來_第一次收信就記進回報_已經有的不蓋() {
    let (a, d, said) = (api(), tempfile::tempdir().unwrap(), Mutex::new(String::new()));
    a.set("device_code_poll", 200, r#"{"status":"approved","id":"t1-cloud","key":"K","bell_topic":"b","account":{"vendor":"grok","email":"me@x.test"}}"#);
    let hear = |m: &str| said.lock().unwrap().push_str(&format!("{m}\n"));
    let id = login_as(&reqwest::Client::new(), &a.url, d.path(), Some(Ask { name: None, wait: true }), &hear, &plain_keys()).await.unwrap();
    assert!(said.lock().unwrap().contains("grok 的 me@x.test"));
    let (work, inbox) = (crate::identity::work_dir(d.path(), &id), d.path().join("inbox"));
    keep_account(&work, &inbox);
    let row = |inbox: &std::path::Path| report::read(inbox).unwrap().account_row().unwrap();
    assert_eq!((row(&inbox)["vendor"].clone(), row(&inbox)["email"].clone()), (json!("grok"), json!("me@x.test")));
    report::change(&inbox, |r| r.owned_by("claude".into(), Some("new@x.test".into()), String::new())).unwrap();
    keep_account(&work, &inbox);
    assert_eq!(row(&inbox)["email"], "new@x.test");
}

#[tokio::test]
async fn _9240_已經登入過又來_叫人跑收信那種_名字被退就說換一個() {
    let (a, d, said) = (api(), tempfile::tempdir().unwrap(), Mutex::new(String::new()));
    std::fs::write(d.path().join("node"), "t1-old").unwrap();
    let hear = |m: &str| said.lock().unwrap().push_str(&format!("{m}\n"));
    login_as(&reqwest::Client::new(), &a.url, d.path(), Some(Ask { name: None, wait: true }), &hear, &plain_keys()).await.unwrap();
    assert!(said.lock().unwrap().contains("直接執行 asn-bridge run --inbox。"), "{said:?}");
    a.set("device_code_start", 400, r#"{"error":"bad_request"}"#);
    let refused = login_as(&reqwest::Client::new(), &a.url, d.path(), Some(Ask { name: Some("收發室"), wait: true }), &|_| {}, &plain_keys()).await.unwrap_err();
    assert!(refused.contains("換一個"), "{refused}");
}

#[test]
fn _9240_記不下來要說資料夾在哪_自訂位置要提醒之後也要設() {
    let d = tempfile::tempdir().unwrap();
    let blocked = d.path().join("檔案擋住");
    std::fs::write(&blocked, "x").unwrap();
    let said = joined(&blocked.join("work"), "t1", None);
    assert!(said.len() == 2 && said[1].contains("寫不進去") && said[1].contains(&blocked.display().to_string()), "{said:?}");
    assert_eq!(env_hint(None, None), None);
    assert!(env_hint(Some("/data/asn"), Some("http://x/relay")).unwrap().contains("ASN_HOME=/data/asn ASN_RELAY_URL=http://x/relay"));
}

#[tokio::test]
async fn _9240_一般主機登入_送的和存的都照舊() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let id = login(&reqwest::Client::new(), &a.url, d.path(), &|_| {}, &plain_keys()).await.unwrap();
    let sent = a.bodies("device_code_start")[0].clone();
    assert_eq!(sent.as_object().unwrap().keys().collect::<Vec<_>>(), ["sign_pub"]);
    assert!(!crate::identity::work_dir(d.path(), &id).join(FILE).exists());
}

#[test]
fn _9240_只有雲端夥伴才回報是不是一直開著() {
    let d = tempfile::tempdir().unwrap();
    let caps = |stays: bool| {
        let r = Relay::new("http://127.0.0.1:1".into(), "k".into(), "T".into(), "T".into());
        tell(&r, d.path(), stays);
        r.caps()
    };
    assert_eq!((caps(true), caps(false)), (None, None));
    std::fs::write(d.path().join(FILE), "1").unwrap();
    assert_eq!(caps(true), Some(json!({ "cloud_presence": 1, "residency": 1 })));
    assert_eq!(caps(false), Some(json!({ "cloud_presence": 1, "residency": 2 })));
}

#[test]
fn _9240_登入的參數_名字只給雲端夥伴用() {
    let want = |called: Option<&str>| Ok(Cmd::Login(LoginOpts { cloud: true, name: called.map(String::from), ..Default::default() }));
    assert_eq!(args(&["login", "--cloud"]), want(None));
    assert_eq!(args(&["login", "--cloud", "--as", " 小雲 "]), want(Some("小雲")));
    assert!(args(&["login", "--as", "小雲"]).unwrap_err().contains("--cloud"));
    let long = "雲".repeat(41);
    for bad in ["", "  ", "--url", "a\nb", &long] {
        assert!(args(&["login", "--cloud", "--as", bad]).unwrap_err().contains("1 到 40 個字"), "{bad:?}");
    }
    assert!(args(&["login", "--cloud", "--as"]).is_err());
    assert_eq!(args(&["login"]), Ok(Cmd::Login(LoginOpts::default())));
}

#[test]
fn _9240_已經寫著雲端登入的句子_再換一次不會變成兩個() {
    let said = crate::cloud_node::login_with_cloud("執行 asn-bridge login，或 asn-bridge login --cloud");
    assert_eq!((said.matches("--cloud").count(), crate::cloud_node::login_with_cloud(&said)), (2, said.clone()));
}

#[cfg(not(feature = "gui"))]
#[test]
fn _9240_一直開著的雲端代理金鑰被拿掉_記錄裡叫他用雲端那種登入_一般主機照舊() {
    let d = tempfile::tempdir().unwrap();
    for cloud in [false, true] {
        if cloud {
            joined(d.path(), "t1-cloud", None);
        }
        let r = Relay::new("http://127.0.0.1:1".into(), "k".into(), "T".into(), "T".into());
        tell(&r, d.path(), true);
        let ((), said) = crate::elog::capture(|| r.note_trouble(Some("asn_presence HTTP 401 unauthorized")));
        assert!(said[0].contains("asn-bridge login") && said[0].contains("asn-bridge login --cloud") == cloud, "{cloud} {said:?}");
    }
}
