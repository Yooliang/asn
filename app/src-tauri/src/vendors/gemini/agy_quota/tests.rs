use super::*;
use crate::nowin::NoWindow;
use crate::quota_readers::{load_settings, read_sources, set_source, Gate, Seat};

const NOW: i64 = 1_793_000_000_000;
const HOUR: i64 = 3_600_000;

type Seats = HashMap<String, Seat>;

fn write_settings(home: &Path, text: &str) {
    std::fs::create_dir_all(home.join(".asn")).unwrap();
    std::fs::write(home.join(".asn").join("quota-readers.json"), text).unwrap();
}

fn gate(seats: &Seats) -> Gate {
    seats.get(ID).map(|seat| seat.gate.clone()).unwrap_or_default()
}

#[test]
fn 開關預設開_舊欄位不讀_關掉就是關() {
    let d = tempfile::tempdir().unwrap();
    assert!(load_settings(d.path()).agy_usage, "沒有檔案");
    write_settings(d.path(), r#"{"agy":false}"#);
    assert!(load_settings(d.path()).agy_usage, "舊欄位的 false 不影響");
    write_settings(d.path(), r#"{"agy_usage":false}"#);
    assert!(!load_settings(d.path()).agy_usage);
    set_source(d.path(), "agy", true).unwrap();
    assert!(load_settings(d.path()).agy_usage);
    set_source(d.path(), "agy", false).unwrap();
    assert!(!load_settings(d.path()).agy_usage);
}

fn here_with(bin: bool) -> Here {
    let dir = std::env::temp_dir().join("asn-test-no-such-agy");
    Here { watch: Watch { usable: true, seen_at: NOW, replied_at: 0 }, bin: bin.then(|| dir.join("agy-missing")) }
}

async fn run_tick(home: &Path, seats: &mut Seats, env: &Here, now_ms: i64, free_bytes: Option<u64>) -> Vec<String> {
    let lines = Mutex::new(vec![]);
    let at = Place { home, user_home: home, now_ms, free_bytes };
    read_sources(&[&AgyQuota(|_| env.clone())], &at, &load_settings(home), seats, &|l| lines.lock().unwrap().push(l)).await;
    lines.into_inner().unwrap()
}

#[tokio::test]
async fn 只在裝了_agy_且有可用夥伴且開關開著時才跑() {
    let d = tempfile::tempdir().unwrap();
    let mut seats = Seats::new();
    run_tick(d.path(), &mut seats, &here_with(false), NOW, None).await;
    assert_eq!(gate(&seats), Gate::default(), "沒裝 agy");
    let mut off = here_with(true);
    off.watch.usable = false;
    run_tick(d.path(), &mut seats, &off, NOW, None).await;
    assert_eq!(gate(&seats), Gate::default(), "沒有可用的 Gemini 夥伴");
    run_tick(d.path(), &mut seats, &here_with(true), NOW + 5 * 60_000, None).await;
    assert_eq!(gate(&seats), Gate::default(), "名單太舊");
    write_settings(d.path(), r#"{"agy_usage":false}"#);
    run_tick(d.path(), &mut seats, &here_with(true), NOW, None).await;
    assert_eq!(gate(&seats), Gate::default(), "開關關掉");
    write_settings(d.path(), r#"{"agy":false}"#);
    run_tick(d.path(), &mut seats, &here_with(true), NOW, None).await;
    assert_ne!(gate(&seats), Gate::default(), "條件都符合就跑");
    assert!(!log_path(d.path()).exists(), "失敗也要刪掉暫存紀錄");
}

#[tokio::test]
async fn low_memory_skips_without_failure() {
    let d = tempfile::tempdir().unwrap();
    let mut seats = Seats::new();
    run_tick(d.path(), &mut seats, &here_with(true), NOW, Some(PAUSE_BELOW_BYTES - 1)).await;
    assert_eq!(gate(&seats), Gate::default(), "沒有動到 agy 的狀態：不算成功也不算失敗");
    run_tick(d.path(), &mut seats, &here_with(true), NOW, Some(PAUSE_BELOW_BYTES)).await;
    assert_ne!(gate(&seats), Gate::default(), "夠了就照常走");
    let mut unknown = Seats::new();
    run_tick(d.path(), &mut unknown, &here_with(true), NOW, None).await;
    assert_ne!(gate(&unknown), Gate::default(), "讀不到空記憶體照跑");
}

fn fake_program(dir: &Path, unix_body: &str, windows_body: &str) -> PathBuf {
    #[cfg(windows)]
    {
        let _ = unix_body;
        let path = dir.join("fake.cmd");
        std::fs::write(&path, format!("@echo off\r\n{windows_body}\r\n")).unwrap();
        path
    }
    #[cfg(unix)]
    {
        let _ = windows_body;
        let path = dir.join("fake.sh");
        let written = std::process::Command::new("sh").no_window().args(["-c", "printf '#!/bin/sh\\n%s\\n' \"$1\" > \"$0\" && chmod 755 \"$0\""]).arg(&path).arg(unix_body).status().unwrap();
        assert!(written.success());
        path
    }
}

#[tokio::test]
async fn 沒登入後停止_夥伴回話或終端新讀數才恢復() {
    let d = tempfile::tempdir().unwrap();
    let calls = d.path().join("calls.txt");
    let bin = fake_program(d.path(), &format!("echo x >> '{}'\necho 'Please sign in'", calls.display()), &format!("echo x>>\"{}\"\r\necho Please sign in", calls.display()));
    let count = || std::fs::read_to_string(&calls).map_or(0, |t| t.lines().count());
    let mut env = Here { watch: Watch { usable: true, seen_at: NOW, replied_at: 0 }, bin: Some(bin) };
    let mut seats = Seats::new();
    run_tick(d.path(), &mut seats, &env, NOW, None).await;
    assert_eq!(count(), 1);
    env.watch.seen_at = NOW + 24 * HOUR;
    run_tick(d.path(), &mut seats, &env, NOW + 24 * HOUR, None).await;
    assert_eq!(count(), 1, "沒有回話就一直停著");
    env.watch.replied_at = NOW + 1;
    run_tick(d.path(), &mut seats, &env, NOW + 24 * HOUR, None).await;
    assert_eq!(count(), 2, "夥伴成功回話就恢復");
    env.watch.seen_at = NOW + 25 * HOUR;
    run_tick(d.path(), &mut seats, &env, NOW + 25 * HOUR, None).await;
    assert_eq!(count(), 2, "又沒登入，舊的回話不算");
    let later = NOW + 26 * HOUR;
    let line = json!({ "email": "me@x.test", "quota": { "gemini-weekly": { "remaining_fraction": 0.9, "reset_time": crate::quota_core::iso_secs(later + 3 * 86_400_000) } } }).to_string();
    crate::gemini_quota::record(d.path(), &crate::gemini_quota::parse_statusline(&line, later).unwrap(), later).unwrap();
    env.watch.seen_at = later;
    run_tick(d.path(), &mut seats, &env, later, None).await;
    assert_eq!(count(), 3, "終端有新讀數就恢復");
}

#[tokio::test]
async fn 逾時時看已經印出來的畫面字() {
    let limit = std::time::Duration::from_secs(5);
    for (word, want) in [("Please sign in", Failure::Auth), ("still working", Failure::Other("逾時".into()))] {
        let d = tempfile::tempdir().unwrap();
        let bin = fake_program(d.path(), &format!("echo '{word}'\nsleep 30"), &format!("echo {word}\r\nping -n 30 127.0.0.1 >NUL"));
        let ran = run_with_timeout(bin.as_os_str(), &["usage"], &[], limit).await;
        assert_eq!(judge(ran, ""), Err(want), "{word}");
    }
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn 逾時要連子程序再開的子程序一起收() {
    let mut tree = crate::bridge::orphans::test_tree::Tree::new();
    let (script, dir) = (tree.script(), tree.dir().to_path_buf());
    let args = [script.into_os_string(), dir.into_os_string(), "stay".into()];
    let (ran, ()) = tokio::join!(run_with_timeout(std::ffi::OsStr::new("sh"), &args, &[], std::time::Duration::from_secs(5)), tree.ready());
    assert_eq!(ran.err().map(|cut| cut.failure), Some(Failure::Other("逾時".into())));
    tree.assert_stopped().await;
}

#[test]
fn 可用夥伴的判斷() {
    let u = |rows: &[(&str, Option<&str>, Option<&str>)]| usable_partner(rows.iter().copied());
    assert!(u(&[("acp", Some("gemini"), Some("idle"))]), "背景");
    assert!(u(&[("gemini", None, None)]), "終端");
    assert!(!u(&[]));
    assert!(!u(&[("claude", None, Some("idle")), ("acp", Some("acp"), Some("idle"))]));
    assert!(!u(&[("acp", Some("gemini"), Some("stopped"))]));
    assert!(!u(&[("acp", Some("gemini"), Some("login-required"))]));
    assert!(!u(&[("gemini", None, Some("idle")), ("acp", Some("gemini"), Some("login-required"))]), "登入是整台共用的");
}

const AGY_USAGE: &str = r#"{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[
  {"name":"Gemini Models","buckets":[{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.5,"reset_time":"2026-10-29T07:33:20Z"},
    {"id":"gemini-5h","window":"5h","remaining_fraction":0.8,"reset_time":"2026-10-26T10:33:20Z"}]},
  {"name":"Claude and GPT models","buckets":[{"id":"3p-5h","window":"5h","remaining_fraction":0.1}]}]}}}"#;

const AGY_LOG: &str = "W1210 rpcs_plugin_auth.go:110] cannot get the signed-in user: You are not logged into Antigravity.
I1210 server_oauth.go:251] applyAuthResult: email=Me@x.test, authMethod=consumer, quotaProject=
I1210 server_oauth.go:258] OAuth: authenticated successfully as me@x.test
";

fn output_of(stdout: &str) -> std::process::Output {
    std::process::Output { status: std::process::ExitStatus::default(), stdout: stdout.as_bytes().to_vec(), stderr: Vec::new() }
}

fn timed_out() -> Cut {
    Failure::Other("逾時".into()).into()
}

async fn read_one(home: &Path, stdout: &'static str, log_text: &'static str) -> Result<(), Failure> {
    read_with(home, NOW, |log| async move {
        std::fs::write(&log, log_text).unwrap();
        Ok(output_of(stdout))
    })
    .await
}

#[tokio::test]
async fn 用同一次執行紀錄的帳號寫進額度紀錄_暫存紀錄刪掉() {
    let d = tempfile::tempdir().unwrap();
    read_one(d.path(), AGY_USAGE, AGY_LOG).await.unwrap();
    let all = crate::gemini_quota::load_all(d.path());
    assert_eq!(all.keys().collect::<Vec<_>>(), ["me@x.test"]);
    let q = &all["me@x.test"].quota;
    assert_eq!((q.five_hour_pct, q.weekly_pct), (Some(80), Some(50)));
    assert!(!log_path(d.path()).exists());
}

#[tokio::test]
async fn 沒有可信帳號就不記() {
    let two = "applyAuthResult: email=a@x.test, authMethod=consumer\nOAuth: authenticated successfully as b@x.test\n";
    for log in ["", "something about c@x.test\n", two] {
        let d = tempfile::tempdir().unwrap();
        let old = crate::gemini_quota::parse_statusline(&json!({ "email": "me@x.test", "quota": { "gemini-weekly": { "remaining_fraction": 0.9, "reset_time": crate::quota_core::iso_secs(NOW + 3 * 86_400_000) } } }).to_string(), NOW).unwrap();
        crate::gemini_quota::record(d.path(), &old, NOW).unwrap();
        let before = crate::gemini_quota::load_all(d.path());
        let dir = d.path().join(".gemini");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("google_accounts.json"), r#"{"active":"me@x.test"}"#).unwrap();
        let e = read_one(d.path(), AGY_USAGE, log).await.unwrap_err();
        assert!(!e.text().contains('@'), "log 不可含 email：{}", e.text());
        assert_eq!(crate::gemini_quota::load_all(d.path()), before, "{log}");
        assert!(!log_path(d.path()).exists());
    }
}

#[test]
fn 沒登入的輸出認得出來_登入成功時的雜訊不算() {
    assert_eq!(log_emails(AGY_LOG).len(), 1);
    assert!(judge(Ok(output_of(AGY_USAGE)), AGY_LOG).is_ok());
    for (out, log) in [
        ("Please sign in to view account usage. Launch the CLI without arguments to sign in.", ""),
        ("Authentication required. Please visit the URL to log in:", ""),
        ("", "Print mode: not logged in and no controlling terminal; cannot complete interactive login"),
    ] {
        assert_eq!(judge(Ok(output_of(out)), log), Err(Failure::Auth), "{out}{log}");
    }
    assert_eq!(judge(Err(timed_out()), "Print mode: silent auth failed"), Err(Failure::Auth), "逾時時看紀錄");
    assert_eq!(judge(Err(timed_out()), ""), Err(Failure::Other("逾時".into())));
    assert!(!signed_out("", "", "You are not logged into Antigravity."));
    assert_eq!(judge(Ok(output_of(r#"{"status":"FAILED"}"#)), AGY_LOG), Err(Failure::Other("沒有回傳額度資料".into())));
}

#[test]
fn 接線_名單與成功回話有通知讀取器() {
    assert!(include_str!("../../../bridge/core/roster_upload.rs").contains("agy_quota::note_roster(&self.roster"));
    assert!(include_str!("../../../bridge/engines/acp_worker/turn_run.rs").contains("agy_quota::note_reply(&self.i.cfg.roster_engine"));
}

const AGY_OK: &str = r#"{"status":"SUCCESS","command":{"data":{"groups":[
  {"name":"Claude and GPT models","buckets":[{"window":"5h","remaining_fraction":0.1,"reset_time":"2030-01-01T00:00:00Z"}]},
  {"name":"Gemini Models","buckets":[{"window":"5h","remaining_fraction":0.8,"reset_time":"2030-01-01T00:00:00Z"},
    {"window":"weekly","remaining_fraction":0.5,"reset_time":"2030-01-02T00:00:00Z"},{"window":"other","remaining_fraction":0.9}]}]}}}"#;

#[test]
fn only_gemini_group_through_statusline_parser() {
    let line = agy_statusline(AGY_OK, "a@x.test").unwrap();
    let r = crate::gemini_quota::parse_statusline(&line, NOW).unwrap();
    assert_eq!(r.email, "a@x.test");
    assert_eq!((r.parsed.five_hour_pct, r.parsed.weekly_pct), (Some(80), Some(50)));
}

#[test]
fn model_reply_is_not_quota() {
    for s in [
        r#"{"status":"SUCCESS","response":"您的額度還有 100%"}"#,
        r#"{"status":"FAILED","command":{"data":{"groups":[]}}}"#,
        r#"{"status":"SUCCESS","command":{"data":{"groups":[{"name":"Other","buckets":[]}]}}}"#,
        "這不是 JSON",
    ] {
        assert_eq!(agy_statusline(s, "a@x.test"), None, "{s}");
    }
}

#[tokio::test]
async fn 沒登入時設定頁和紀錄各寫一句_刪不掉的暫存紀錄也說() {
    let d = tempfile::tempdir().unwrap();
    let bin = fake_program(d.path(), "echo 'Please sign in'", "echo Please sign in");
    let env = Here { watch: Watch { usable: true, seen_at: NOW, replied_at: 0 }, bin: Some(bin) };
    assert_eq!(run_tick(d.path(), &mut Seats::new(), &env, NOW, None).await, ["額度讀取 agy：登入失效，要重新登入"]);
    let login = Login { id: ID.into(), account: String::new(), mark: None, ready: true };
    assert_eq!(crate::quota_readers::shown(&AGY_QUOTA, &login, &Failure::Auth), "Gemini 登入已過期，請在這台開一次 agy 或重新登入");
    let at = Place { home: d.path(), user_home: d.path(), now_ms: NOW, free_bytes: None };
    assert_eq!(AGY_QUOTA.left_behind(&at), None);
    std::fs::write(log_path(d.path()), "x").unwrap();
    assert_eq!(AGY_QUOTA.left_behind(&at).as_deref(), Some("暫存的執行紀錄刪不掉"));
}

#[test]
fn 設定頁看得到開關和最近的失敗() {
    let mut page = json!({ "status": {} });
    AGY_QUOTA.show(Path::new("."), &Settings { agy_usage: false, ..Default::default() }, &HashMap::from([(ID.to_string(), "連線失敗".to_string())]), &mut page);
    assert_eq!(page, json!({ "agy": false, "status": { "agy": "連線失敗" } }));
}
