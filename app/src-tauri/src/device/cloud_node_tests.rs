use crate::cloud_node::{tell, FILE};
use crate::device_login::{login, login_as};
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
        let id = login_as(&reqwest::Client::new(), &a.url, d.path(), Some(name), &hear, &plain_keys()).await.unwrap();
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
    let want = |name: Option<&str>| Ok(Cmd::Login(LoginOpts { cloud: true, name: name.map(String::from), ..Default::default() }));
    assert_eq!(args(&["login", "--cloud"]), want(None));
    assert_eq!(args(&["login", "--cloud", "--name", " 小雲 "]), want(Some("小雲")));
    assert!(args(&["login", "--name", "小雲"]).unwrap_err().contains("--cloud"));
    let long = "雲".repeat(41);
    for bad in ["", "  ", "--url", "a\nb", &long] {
        assert!(args(&["login", "--cloud", "--name", bad]).unwrap_err().contains("1 到 40 個字"), "{bad:?}");
    }
    assert!(args(&["login", "--cloud", "--name"]).is_err());
    assert_eq!(args(&["login"]), Ok(Cmd::Login(LoginOpts::default())));
}
