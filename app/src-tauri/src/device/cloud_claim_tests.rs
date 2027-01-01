use crate::cloud_claim::{waiting, Ask, FILE};
use crate::device_login::login_as;
use crate::headless::parse_args;
use crate::key_bind::tests::{plain_keys, FakeApi};
use std::path::Path;
use std::sync::Mutex;

const PENDING: &str = r#"{"status":"pending"}"#;
const APPROVED: &str = r#"{"status":"approved","id":"t1-cloud","key":"K","bell_topic":"b"}"#;

fn api() -> FakeApi {
    let a = FakeApi::start();
    a.set("device_code_start", 200, r#"{"user_code":"ABCD-2345","device_code":"DEVICECODE_secret","expires_in":600,"interval":0}"#);
    a.set("device_code_poll", 200, PENDING);
    a
}

async fn join(a: &FakeApi, dir: &Path, name: Option<&str>, wait: bool) -> (Result<String, String>, String) {
    let said = Mutex::new(String::new());
    let hear = |m: &str| said.lock().unwrap().push_str(&format!("{m}\n"));
    let got = login_as(&reqwest::Client::new(), &a.url, dir, Some(Ask { name, wait }), &hear, &plain_keys()).await;
    (got, said.into_inner().unwrap())
}

#[tokio::test]
async fn _9240_印出短碼先結束_核准後再跑同一行就加入_中間不重新申請() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let (got, said) = join(&a, d.path(), Some("小雲"), false).await;
    assert_eq!(got, Err(waiting()));
    assert!(said.contains("短碼：ABCD-2345") && !said.contains("DEVICECODE"), "{said}");
    let file = d.path().join(FILE);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    }
    let (got, said) = join(&a, d.path(), Some("小風"), false).await;
    assert_eq!(got, Err(waiting()));
    assert!(said.contains("短碼：ABCD-2345") && said.contains("接著等") && said.contains("「小風」不會用到"), "{said}");
    a.set("device_code_poll", 200, APPROVED);
    assert_eq!(join(&a, d.path(), Some("小雲"), true).await.0.unwrap(), "t1-cloud");
    assert!(!file.exists());
    assert_eq!(a.bodies("device_code_start").len(), 1);
}

#[tokio::test]
async fn _9240_過期或換了後台就重新申請_過期要說怎麼清掉半途加入的那台() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let file = d.path().join(FILE);
    join(&a, d.path(), None, false).await.0.unwrap_err();
    a.set("device_code_poll", 410, r#"{"error":"expired"}"#);
    let (got, _) = join(&a, d.path(), None, true).await;
    assert!(got.unwrap_err().contains("撤銷"));
    assert!(!file.exists());
    a.set("device_code_poll", 200, PENDING);
    for stale in [r#""expires_at":1"#, r#""url":"http://127.0.0.1:1""#] {
        join(&a, d.path(), None, false).await.0.unwrap_err();
        let mut kept: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let change: serde_json::Value = serde_json::from_str(&format!("{{{stale}}}")).unwrap();
        change.as_object().unwrap().iter().for_each(|(k, v)| kept[k] = v.clone());
        std::fs::write(&file, kept.to_string()).unwrap();
        let before = a.bodies("device_code_start").len();
        join(&a, d.path(), None, false).await.0.unwrap_err();
        assert_eq!(a.bodies("device_code_start").len(), before + 1, "{stale}");
    }
}

#[tokio::test]
async fn _9240_後台一時不給問_短碼留著_不認得才丟掉() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let file = d.path().join(FILE);
    for (status, body, stays) in [(429, r#"{"error":"rate_limited"}"#, true), (500, r#"{"error":"internal"}"#, true), (404, r#"{"error":"invalid_device_code"}"#, false)] {
        a.set("device_code_poll", status, body);
        join(&a, d.path(), None, false).await.0.unwrap_err();
        assert_eq!(file.exists(), stays, "{body}");
    }
    assert_eq!(a.bodies("device_code_start").len(), 1);
}

#[test]
fn _9240_先結束這個用法只給雲端夥伴() {
    let args = |words: &[&str]| parse_args(&words.iter().map(|w| w.to_string()).collect::<Vec<_>>(), None);
    assert!(args(&["login", "--cloud", "--no-wait"]).is_ok());
    assert!(args(&["login", "--no-wait"]).unwrap_err().contains("--cloud"));
}

#[test]
fn _9240_結束碼分得出還沒核准和登入好了() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let home = d.path().to_str().unwrap();
    let run = |more: &[&str]| {
        let words = [&["login", "--cloud", "--home", home, "--url", a.url.as_str()], more].concat();
        crate::headless::main_with(&words.iter().map(|w| w.to_string()).collect::<Vec<_>>())
    };
    assert_eq!(run(&["--no-wait"]), 6);
    a.set("device_code_poll", 200, APPROVED);
    assert_eq!(run(&["--no-wait"]), 0);
    a.set("device_code_poll", 410, r#"{"error":"expired"}"#);
    assert_eq!(run(&["--no-wait"]), 1);
}
