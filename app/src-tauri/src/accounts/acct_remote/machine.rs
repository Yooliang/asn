use super::*;
use std::ffi::OsString;

#[derive(Clone)]
pub struct Homes {
    pub home: std::path::PathBuf,
    pub claude: std::path::PathBuf,
    pub claude_env: Option<OsString>,
}

impl Homes {
    pub fn live() -> Self {
        Homes { home: crate::identity::home_dir(), claude: claude_accounts::claude_home(), claude_env: crate::claude_dirs::env_value() }
    }
}

#[derive(Default)]
struct Extras {
    others: OtherLogins,
    claude_windows: HashMap<String, Vec<Value>>,
    gemini: Vec<Value>,
    sub: (Option<String>, Sub),
    quota_fail: Option<crate::claude_quota::FailReport>,
}

fn extras(homes: &Homes, work_dir: &Path) -> Extras {
    let now = crate::heartbeat::now_ms() as i64;
    let env = || homes.claude_env.clone();
    Extras {
        others: other_logins(work_dir),
        claude_windows: crate::claude_quota::report_windows(&homes.claude, env(), now),
        gemini: crate::gemini_quota::report_rows(&crate::gemini_quota::load_all(&homes.home), now),
        sub: (crate::claude_quota::live_email(&homes.claude, env()), crate::claude_quota::claude_subscription(&homes.claude, env()).0),
        quota_fail: crate::claude_quota::report_fail(&homes.claude, env(), now),
    }
}

pub async fn report_machine(relay: &Relay, list: &[AccountInfo], homes: Homes, work_dir: &Path, login_failed: bool, log: &impl Fn(String)) -> Result<Value, String> {
    let work_dir = work_dir.to_path_buf();
    let x = tokio::task::spawn_blocking(move || extras(&homes, &work_dir)).await.unwrap_or_default();
    report(relay, list, x.others.codex.as_ref(), &x.claude_windows, &x.others.grok, &x.others.codex_windows, &x.gemini, login_failed, x.sub, x.quota_fail.as_ref(), log).await
}

#[cfg(test)]
#[tokio::test]
async fn _8607_兩版共用的帳號回報_帶著這台讀過的_gemini_額度() {
    let d = tempfile::tempdir().unwrap();
    let now = crate::heartbeat::now_ms() as i64;
    let read = json!({ "email": "me@x.test", "quota": { "gemini-weekly": { "remaining_fraction": 0.4, "reset_time": crate::quota_core::iso_secs(now + 3 * 86_400_000) } } });
    crate::gemini_quota::record(d.path(), &crate::gemini_quota::parse_statusline(&read.to_string(), now).unwrap(), now).unwrap();
    let (url, seen) = tests::fake_server(vec![]);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    let homes = Homes { home: d.path().into(), claude: d.path().into(), claude_env: None };
    report_machine(&relay, &[], homes, d.path(), false, &|_| {}).await.unwrap();
    let sent = seen.lock().unwrap().iter().find(|r| r.starts_with("POST /relay?action=acct_report")).cloned().unwrap();
    assert!(sent.contains(r#""vendor":"gemini""#) && sent.contains("me@x.test"), "{sent}");
}
