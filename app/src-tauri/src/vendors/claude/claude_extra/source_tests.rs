use super::*;
use crate::quota_readers::{read_sources, set_source, shown, view, Failure, Seat};

const NOW: i64 = 1_793_000_000_000;

fn write_settings(home: &Path, text: &str) {
    std::fs::create_dir_all(home.join(".asn")).unwrap();
    std::fs::write(home.join(".asn").join("quota-readers.json"), text).unwrap();
}

fn at(home: &Path, now_ms: i64) -> Place<'_> {
    Place { home, user_home: home, now_ms, free_bytes: None }
}

fn saved(home: &Path, folder: &str, text: &str) -> PathBuf {
    let dir = root(home).join(folder);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(CREDENTIALS), text).unwrap();
    dir
}

fn work() -> Login {
    Login { id: login_id("工作"), account: "工作".into(), mark: None, ready: true }
}

#[test]
fn 缺新欄位是開_舊欄位不讀_關掉就是關_換新仍預設關() {
    let d = tempfile::tempdir().unwrap();
    let s = load_settings(d.path());
    assert!(s.extra_claude_usage && !s.extra_claude_refresh, "沒有檔案");
    write_settings(d.path(), r#"{"extra_claude":false}"#);
    let s = load_settings(d.path());
    assert!(s.extra_claude_usage && !s.extra_claude_refresh, "舊欄位的 false 不影響");
    write_settings(d.path(), r#"{"extra_claude_usage":false,"extra_claude_refresh":true}"#);
    let s = load_settings(d.path());
    assert!(!s.extra_claude_usage && !s.extra_claude_refresh);
}

#[tokio::test]
async fn 關掉就不跑_舊欄位的_false_照跑_沒權杖不連網也不重試() {
    let d = tempfile::tempdir().unwrap();
    let dir = saved(d.path(), "a", "{}");
    let (mut seats, lines) = (HashMap::<String, Seat>::new(), std::sync::Mutex::new(vec![]));
    let log = |l: String| lines.lock().unwrap().push(l);
    write_settings(d.path(), r#"{"extra_claude_usage":false}"#);
    read_sources(&[&ClaudeExtraQuota], &at(d.path(), NOW), &load_settings(d.path()), &mut seats, &log).await;
    assert!(seats.is_empty());
    write_settings(d.path(), r#"{"extra_claude":false}"#);
    read_sources(&[&ClaudeExtraQuota], &at(d.path(), NOW), &load_settings(d.path()), &mut seats, &log).await;
    assert!(!seats["claude:a"].gate.due(NOW + 365 * 24 * 3_600_000, modified_ms(&dir)), "憑證檔沒變就不再試");
    assert_eq!(*lines.lock().unwrap(), ["額度讀取 Claude 額外帳號 a：登入失效，要重新登入"]);
}

#[test]
fn refresh_needs_read_on() {
    let d = tempfile::tempdir().unwrap();
    set_source(d.path(), "extra_claude", false).unwrap();
    assert!(set_source(d.path(), "extra_claude_refresh", true).is_err());
    assert!(!load_settings(d.path()).extra_claude_refresh);
    set_source(d.path(), "extra_claude", true).unwrap();
    set_source(d.path(), "extra_claude_refresh", true).unwrap();
    assert!(load_settings(d.path()).extra_claude_refresh);
    set_source(d.path(), "extra_claude", false).unwrap();
    assert!(!load_settings(d.path()).extra_claude_refresh, "關讀取就連換新一起關");
    write_settings(d.path(), r#"{"extra_claude_usage":false,"extra_claude_refresh":true}"#);
    assert!(!load_settings(d.path()).extra_claude_refresh, "手改檔案也不能只開換新");
}

#[test]
fn default_on_refresh_off_in_view() {
    let d = tempfile::tempdir().unwrap();
    let v = view(d.path());
    assert_eq!((v["extra_claude"].as_bool(), v["extra_claude_refresh"].as_bool()), (Some(true), Some(false)));
    assert_eq!(v["extra_claude_dirs"], json!([]));
}

#[test]
fn 失敗說明前面帶帳號名_不含細節() {
    assert_eq!(shown(&ClaudeExtraQuota, &work(), &Failure::Auth), "Claude（工作）登入已過期，請重新登入這個帳號");
    assert_eq!(shown(&ClaudeExtraQuota, &work(), &Failure::Other("連線失敗".into())), "Claude（工作）：連線失敗");
    assert_eq!(shown(&ClaudeExtraQuota, &work(), &Failure::Other("HTTP 503".into())), "Claude（工作）：暫時讀不到額度，稍後會自動重試");
}

#[test]
fn 換新可能剛改過憑證檔_失敗後的記號要重看一次() {
    let d = tempfile::tempdir().unwrap();
    let dir = saved(d.path(), "工作", "{}");
    assert!(modified_ms(&dir).is_some());
    assert_eq!(ClaudeExtraQuota.mark_after_failure(&at(d.path(), NOW), &work()), modified_ms(&dir));
}

#[tokio::test]
async fn _9536_自動換新關著就不去換_打開才輪到搶鎖() {
    let d = tempfile::tempdir().unwrap();
    let dir = saved(d.path(), "工作", r#"{"claudeAiOauth":{"accessToken":"old","refreshToken":"r","expiresAt":1}}"#);
    let _held = RefreshLock::take(&dir, LOCK_STALE).unwrap();
    write_settings(d.path(), r#"{"extra_claude_refresh":false}"#);
    assert_eq!(ClaudeExtraQuota.read(&at(d.path(), NOW), &work()).await.err(), Some(Failure::Auth));
    write_settings(d.path(), r#"{"extra_claude_refresh":true}"#);
    assert_eq!(ClaudeExtraQuota.read(&at(d.path(), NOW), &work()).await.err(), Some(Failure::Other("另一個程式正在換新".into())));
}

#[test]
fn 重新打開自動換新就清掉上次的停換記號() {
    let d = tempfile::tempdir().unwrap();
    add_stop(d.path(), "工作", Some(7));
    set_source(d.path(), REFRESH, false).unwrap();
    assert!(!is_stopped(d.path(), "工作", Some(7)));
    write_settings(d.path(), r#"{"extra_claude_usage":false}"#);
    add_stop(d.path(), "工作", Some(7));
    assert_eq!(set_source(d.path(), REFRESH, true), Err("要先打開讀取".into()));
    assert!(is_stopped(d.path(), "工作", Some(7)), "沒打開成功就不清");
}

#[test]
fn 設定頁列出每個資料夾和它最近的失敗_關掉就不留數字() {
    let d = tempfile::tempdir().unwrap();
    saved(d.path(), "b", "{}");
    saved(d.path(), "a", "{}");
    let mut page = json!({});
    ClaudeExtraQuota.show(d.path(), &Settings::default(), &HashMap::from([("claude:b".to_string(), "連線失敗".to_string())]), &mut page);
    assert_eq!(page, json!({ "extra_claude": true, "extra_claude_refresh": false, "extra_claude_dirs": [{ "name": "a", "status": null }, { "name": "b", "status": "連線失敗" }] }));
    assert!(ClaudeExtraQuota.keeps(&Settings::default(), "q@x.test"));
    assert!(!ClaudeExtraQuota.keeps(&Settings { extra_claude_usage: false, ..Default::default() }, "q@x.test"));
}

#[test]
fn 關掉讀取_自動換新也一起關_打開讀取不會自己打開換新() {
    let after = |on: bool, before: bool| {
        let mut s = Settings { extra_claude_usage: !on, extra_claude_refresh: before, ..Default::default() };
        ClaudeExtraQuota.switch(Path::new("."), USAGE, on).unwrap().unwrap()(&mut s);
        (s.extra_claude_usage, s.extra_claude_refresh)
    };
    assert_eq!((after(false, true), after(true, false), after(true, true)), ((false, false), (true, false), (true, true)));
}
