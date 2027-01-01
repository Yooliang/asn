use crate::cloud_claim::{Ask, FILE};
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

async fn join(a: &FakeApi, dir: &Path, called: Option<&str>, wait: bool) -> (Result<String, String>, String) {
    let said = Mutex::new(String::new());
    let hear = |m: &str| said.lock().unwrap().push_str(&format!("{m}\n"));
    let got = login_as(&reqwest::Client::new(), &a.url, dir, Some(Ask { name: called, wait }), &hear, &plain_keys()).await;
    (got, said.into_inner().unwrap())
}

async fn not_yet(a: &FakeApi, dir: &Path, called: Option<&str>) -> String {
    let (got, said) = join(a, dir, called, false).await;
    let e = got.unwrap_err();
    assert!(e.contains("分鐘內核准"), "{e}");
    said + &e
}

#[tokio::test]
async fn _9240_印出短碼先結束_核准後再跑同一行就加入_中間不重新申請() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let said = not_yet(&a, d.path(), Some("小雲")).await;
    assert!(said.contains("短碼：ABCD-2345") && !said.contains("DEVICECODE"), "{said}");
    assert!(a.bodies("device_code_poll").is_empty());
    let file = d.path().join(FILE);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    }
    let said = not_yet(&a, d.path(), Some("小風")).await;
    assert!(said.contains("短碼：ABCD-2345") && said.contains("「小風」不會用到"), "{said}");
    a.set("device_code_poll", 200, APPROVED);
    let (got, said) = join(&a, d.path(), Some("小雲"), false).await;
    assert_eq!(got.unwrap(), "t1-cloud");
    assert!(said.contains("已加入") && !said.contains("短碼"), "{said}");
    assert!(!file.exists());
    assert_eq!(a.bodies("device_code_start").len(), 1);
}

#[tokio::test]
async fn _9240_等到一半被切斷_再跑接著等同一組() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let cut = tokio::time::timeout(std::time::Duration::from_millis(300), join(&a, d.path(), None, true)).await;
    assert!(cut.is_err());
    a.on("device_code_poll", 200, PENDING);
    a.on("device_code_poll", 200, APPROVED);
    let (got, said) = join(&a, d.path(), None, true).await;
    assert_eq!(got.unwrap(), "t1-cloud");
    assert_eq!(said.matches("短碼：ABCD-2345").count(), 1, "{said}");
    assert_eq!(a.bodies("device_code_start").len(), 1);
    assert!(!d.path().join(FILE).exists());
}

#[tokio::test]
async fn _9240_過期要說怎麼清掉半途加入的那台() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let file = d.path().join(FILE);
    not_yet(&a, d.path(), None).await;
    a.set("device_code_poll", 410, r#"{"error":"expired"}"#);
    let (got, _) = join(&a, d.path(), None, true).await;
    assert!(got.unwrap_err().contains("撤銷"));
    assert!(!file.exists());
}

#[tokio::test]
async fn _9240_留著的那組不能用就重新申請_過期的要先說() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let file = d.path().join(FILE);
    for (stale, told) in [(Some(r#"{"expires_at":1}"#), true), (Some(r#"{"url":"http://127.0.0.1:1"}"#), false), (None, false)] {
        not_yet(&a, d.path(), None).await;
        let mut kept: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let text = match stale {
            Some(change) => {
                let change: serde_json::Value = serde_json::from_str(change).unwrap();
                change.as_object().unwrap().iter().for_each(|(k, v)| kept[k] = v.clone());
                kept.to_string()
            }
            None => "壞掉".to_string(),
        };
        std::fs::write(&file, text).unwrap();
        let before = a.bodies("device_code_start").len();
        let said = not_yet(&a, d.path(), None).await;
        assert_eq!(a.bodies("device_code_start").len(), before + 1, "{stale:?}");
        assert_eq!(said.contains("上次那組短碼過期了"), told, "{said}");
        std::fs::remove_file(&file).unwrap();
    }
}

#[tokio::test]
async fn _9240_時鐘往回撥_也不說比十分鐘久() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let file = d.path().join(FILE);
    not_yet(&a, d.path(), None).await;
    let mut kept: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    kept["expires_at"] = (crate::heartbeat::now_ms() + 86_400_000).into();
    std::fs::write(&file, kept.to_string()).unwrap();
    assert!(not_yet(&a, d.path(), None).await.contains("10 分鐘內核准"));
}

#[tokio::test]
async fn _9240_後台一時不給問_短碼留著_不認得才丟掉() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let file = d.path().join(FILE);
    not_yet(&a, d.path(), None).await;
    for (status, body, stays) in [(429, r#"{"error":"slow_down"}"#, true), (429, r#"{"error":"rate_limited"}"#, true), (500, r#"{"error":"internal"}"#, true), (404, r#"{"error":"invalid_device_code"}"#, false)] {
        a.set("device_code_poll", status, body);
        join(&a, d.path(), None, false).await.0.unwrap_err();
        assert_eq!(file.exists(), stays, "{body}");
    }
    assert_eq!(a.bodies("device_code_start").len(), 1);
}

#[tokio::test]
async fn _9240_連不上時_說連不上也說短碼還能用() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let file = d.path().join(FILE);
    not_yet(&a, d.path(), None).await;
    let closed = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port())
    };
    let kept = std::fs::read_to_string(&file).unwrap().replace(&a.url, &closed);
    std::fs::write(&file, kept).unwrap();
    let e = login_as(&reqwest::Client::new(), &closed, d.path(), Some(Ask { name: None, wait: false }), &|_| {}, &plain_keys()).await.unwrap_err();
    assert!(e.contains("連不上") && e.contains("分鐘內核准"), "{e}");
    assert!(file.exists());
}

#[tokio::test]
async fn _9240_資料夾寫不進去_先說清楚_不給一組接不回來的短碼() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let blocked = d.path().join("blocked");
    std::fs::write(&blocked, "x").unwrap();
    for wait in [true, false] {
        let (got, said) = join(&a, &blocked, None, wait).await;
        assert!(got.unwrap_err().contains("寫不進去"));
        assert!(!said.contains("短碼"), "{said}");
    }
    assert!(a.bodies("device_code_start").is_empty());
}

#[tokio::test]
async fn _9240_已經加入又跑先結束那種_直接結束_登入失效才重新申請() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    a.set("device_code_poll", 200, APPROVED);
    join(&a, d.path(), None, true).await.0.unwrap();
    for (status, body) in [(200, r#"{"agents":[]}"#), (500, r#"{"error":"internal"}"#)] {
        a.set("list", status, body);
        let (got, said) = join(&a, d.path(), None, false).await;
        assert_eq!(got.unwrap(), "t1-cloud");
        assert!(said.contains("已經加入了（代號 t1-cloud）"), "{said}");
    }
    assert_eq!(a.bodies("device_code_start").len(), 1);
    a.set("list", 401, r#"{"error":"unauthorized"}"#);
    let said = not_yet(&a, d.path(), None).await;
    assert!(said.contains("短碼：ABCD-2345") && said.contains("不能用了") && !said.contains("Ctrl+C"), "{said}");
}

#[tokio::test]
async fn _9240_已經加入_留著的短碼不再問_也不叫人撤銷() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let file = d.path().join(FILE);
    not_yet(&a, d.path(), None).await;
    let left = std::fs::read_to_string(&file).unwrap();
    a.set("device_code_poll", 200, APPROVED);
    join(&a, d.path(), None, true).await.0.unwrap();
    a.set("list", 200, r#"{"agents":[]}"#);
    let mut old: serde_json::Value = serde_json::from_str(&left).unwrap();
    old["expires_at"] = 1.into();
    let asked = a.bodies("device_code_poll").len();
    for kept in [left, old.to_string()] {
        std::fs::write(&file, kept).unwrap();
        let (got, said) = join(&a, d.path(), None, false).await;
        assert_eq!(got.unwrap(), "t1-cloud");
        assert!(!said.contains("撤銷") && !file.exists(), "{said}");
    }
    assert_eq!(a.bodies("device_code_poll").len(), asked);
}

#[tokio::test]
async fn _9240_帳號停用中_照實說_不重新申請() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    a.set("device_code_poll", 200, APPROVED);
    join(&a, d.path(), None, true).await.0.unwrap();
    a.set("list", 401, r#"{"error":"unauthorized","code":"tenant_inactive"}"#);
    let (got, _) = join(&a, d.path(), None, false).await;
    assert_eq!(got.unwrap_err(), crate::relay::TENANT_INACTIVE_TEXT);
    assert_eq!(a.bodies("device_code_start").len(), 1);
}

#[tokio::test]
async fn _9240_兩個同時等_另一個先加入了_不叫人去撤銷() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    not_yet(&a, d.path(), None).await;
    let dir = d.path().to_path_buf();
    let hear = |m: &str| {
        if m.contains("短碼：") {
            crate::device_login::save_key(&dir, "t1-other", "K2").unwrap();
        }
    };
    a.on("device_code_poll", 410, r#"{"error":"expired"}"#);
    let got = login_as(&reqwest::Client::new(), &a.url, d.path(), Some(Ask { name: None, wait: true }), &hear, &plain_keys()).await;
    assert_eq!(got.unwrap(), "t1-other");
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
    assert_eq!(run(&["--no-wait"]), 0);
    a.set("list", 401, r#"{"error":"unauthorized"}"#);
    a.set("device_code_start", 429, r#"{"error":"rate_limited"}"#);
    assert_eq!(run(&["--no-wait"]), 1);
}

#[test]
fn _9240_帳號停用中_短碼還在也不叫人一直重跑() {
    let (a, d) = (api(), tempfile::tempdir().unwrap());
    let words = ["login", "--cloud", "--no-wait", "--home", d.path().to_str().unwrap(), "--url", a.url.as_str()].map(String::from);
    assert_eq!(crate::headless::main_with(&words), 6);
    let paused = r#"{"error":"tenant_inactive","code":"tenant_inactive"}"#;
    a.set("device_code_poll", 403, paused);
    assert_eq!(crate::headless::main_with(&words), 1);
    crate::device_login::save_key(d.path(), "t1-old", "K").unwrap();
    a.set("list", 401, paused);
    assert_eq!(crate::headless::main_with(&words), 1);
    assert!(d.path().join(FILE).exists());
}
