use super::tests::fake_server;
use super::*;
use crate::nowin::NoWindow;
use std::sync::Arc;

const ROLE: &str = "WHOLE_MACHINE_8607_ROLE";
const HERE: &str = "acct_remote::whole_machine_tests::子程序入口_那台電腦";

fn put(home: &Path, rel: &str, text: &str) {
    let file = home.join(rel);
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(file, text).unwrap();
}

fn signed_in(home: &Path, email: &str) {
    put(home, ".claude.json", &json!({ "numStartups": 3, "oauthAccount": { "accountUuid": "3f9c2a40-8f1e-4c55-9a77-1b2c3d4e5f60", "emailAddress": email } }).to_string());
}

fn login_expired_line(minutes_ago: i64) -> String {
    let at = crate::quota_core::iso_secs(crate::heartbeat::now_ms() as i64 - minutes_ago * 60_000);
    let text = "Login expired · Please run /login";
    json!({ "type": "assistant", "isApiErrorMessage": true, "error": "authentication_failed", "timestamp": at, "message": { "model": "<synthetic>", "content": [{ "type": "text", "text": text }] } }).to_string() + "\n"
}

fn machine(home: &Path, role: &str) {
    let mut c = std::process::Command::new(std::env::current_exe().unwrap());
    c.no_window().args(["--exact", HERE, "--nocapture"]).env(ROLE, role).env("HOME", home).env("USERPROFILE", home).env("ASN_HOME", home.join(".asn"));
    for k in ["CLAUDE_CONFIG_DIR", "ASN_CLAUDE_HOME", "IRORI_ASN_CLAUDE_HOME", "CODEX_HOME", "GROK_HOME"] {
        c.env_remove(k);
    }
    let out = c.output().unwrap();
    let said = String::from_utf8_lossy(&out.stdout);
    assert!(out.status.success() && said.contains("1 passed"), "{role}：{said}\n{}", String::from_utf8_lossy(&out.stderr));
}

fn bodies(seen: &Mutex<Vec<String>>, action: &str) -> Vec<Value> {
    let head = format!("POST /relay?action={action} ");
    seen.lock().unwrap().iter().filter(|r| r.starts_with(&head)).map(|r| serde_json::from_str(r.split_once("\r\n\r\n").unwrap().1).unwrap()).collect()
}

#[cfg(feature = "gui")]
async fn report_as_this_build(relay: &Arc<Relay>, work: &Path) -> (Result<Value, String>, bool, String) {
    let sent = crate::report_accounts(relay.clone(), work.into()).await;
    let turned = crate::login_turned(relay.clone(), work.into()).await;
    (sent, turned, std::fs::read_to_string(work.join("ui.log")).unwrap_or_default())
}

#[cfg(not(feature = "gui"))]
async fn report_as_this_build(relay: &Arc<Relay>, work: &Path) -> (Result<Value, String>, bool, String) {
    let log = crate::bridge::core::BridgeLog::new(Some(work.join("bridge.log")));
    let sent = crate::headless_acct::report_once(relay, &log, &Mutex::new(ReportLog::new()), work).await;
    let turned = login_turned_here(relay, &|l: String| log.line(&l)).await;
    (sent, turned, std::fs::read_to_string(work.join("bridge.log")).unwrap_or_default())
}

#[tokio::test]
async fn 子程序入口_那台電腦() {
    let Ok(role) = std::env::var(ROLE) else { return };
    let home = crate::identity::home_dir();
    let work = home.join("work");
    std::fs::create_dir_all(&work).unwrap();
    let (url, seen) = fake_server(vec![]);
    let relay = Arc::new(Relay::new(url, "k".into(), "W".into(), "W-ASN".into()));
    let (sent, turned, log) = report_as_this_build(&relay, &work).await;
    sent.unwrap();
    assert!(!turned, "剛回報過，沒有再變：不用馬上重報");
    let told = bodies(&seen, "acct_login_alert");
    let rows = bodies(&seen, "acct_report").remove(0)["accounts"].clone();
    match role.as_str() {
        "登入失效" => {
            assert_eq!(rows, json!([{ "vendor": "claude", "email": "me@x.test", "plan": "", "current": true, "login_failed": true }]));
            assert_eq!(told.len(), 1, "本人只收到一次通知：{told:?}");
            assert!(told[0].to_string().contains("me@x.test"), "{told:?}");
            assert!(log.contains("登入失效通知已送出（首次）"), "{log}");
        }
        "還沒存進帳號庫" => {
            assert_eq!(rows, json!([{ "vendor": "claude", "email": "me@x.test", "plan": "", "current": true }]));
            assert!(told.is_empty(), "{told:?}");
        }
        "讀不到登入檔" => {
            assert_eq!(rows, json!([]));
            assert_eq!(log.matches("讀不到這台的 Claude 登入").count(), 1, "看兩次只記一行：{log}");
        }
        other => panic!("{other}"),
    }
}

#[test]
fn _8607_對話記錄出現登入失效_通知本人_回報標上失效() {
    let d = tempfile::tempdir().unwrap();
    signed_in(d.path(), "me@x.test");
    put(d.path(), ".claude/projects/-srv-work/s.jsonl", &(login_expired_line(3) + &login_expired_line(2)));
    machine(d.path(), "登入失效");
}

#[test]
fn _8607_登入了但還沒存進帳號庫_也回報這個帳號() {
    let d = tempfile::tempdir().unwrap();
    signed_in(d.path(), "me@x.test");
    machine(d.path(), "還沒存進帳號庫");
}

#[test]
fn _8607_讀不到登入檔_送空名單並記一行() {
    let d = tempfile::tempdir().unwrap();
    put(d.path(), ".claude.json", "{ \"oauthAccount\": { \"emailAddress\": \"me@x.test\" ");
    machine(d.path(), "讀不到登入檔");
}

#[tokio::test]
async fn _9240_代理自己回報的額度真的跟著帳號回報送出去() {
    let d = tempfile::tempdir().unwrap();
    let work = crate::identity::work_dir(d.path(), "W");
    let (_, now) = (std::fs::create_dir_all(&work).unwrap(), crate::heartbeat::now_ms());
    crate::inbox_mode::report::change(&crate::inbox_mode::inbox_dir(&work), |r| r.owned_by("muse".into(), Some("me@x.test".into()), String::new())).unwrap();
    let _ = crate::inbox_mode::host_state::HostState::begin(&crate::inbox_mode::inbox_dir(&work));
    let (url, seen) = tests::fake_server(vec![]);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    let homes = || machine::Homes { home: d.path().into(), claude: d.path().into(), claude_env: None };
    machine::report_machine(&relay, &[], homes(), &work, false, &|_| {}).await.unwrap();
    crate::inbox_mode::report::change(&crate::inbox_mode::inbox_dir(&work), |r| r.left(vec![crate::inbox_mode::report::Left { span: "weekly".into(), left_pct: 7, read_at: now, resets_at: None }], now)).unwrap();
    machine::report_machine(&relay, &[], homes(), &work, false, &|_| {}).await.unwrap();
    let sent: Vec<String> = seen.lock().unwrap().iter().filter(|r| r.starts_with("POST /relay?action=acct_report")).cloned().collect();
    assert!(sent[0].contains(r#""vendor":"muse""#) && sent[0].contains("me@x.test") && !sent[0].contains("left_pct"), "{}", sent[0]);
    assert!(sent[1].contains(r#""left_pct":7"#), "{}", sent[1]);
}
