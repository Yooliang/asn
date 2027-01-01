use super::*;
use crate::login_watch;
use std::ffi::OsString;
use std::sync::Arc;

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

pub(super) async fn report_machine(relay: &Relay, list: &[AccountInfo], homes: Homes, work_dir: &Path, login_failed: bool, log: &impl Fn(String)) -> Result<Value, String> {
    let (listed, work_dir, node) = (list.to_vec(), work_dir.to_path_buf(), relay.node.clone());
    let read = move || {
        let own = crate::inbox_mode::report::account_rows_at(&crate::person::Person::of(work_dir.parent().unwrap_or(&work_dir), &node).home_of("inbox"));
        (crate::vendor_rows::all(&listed, &homes, &work_dir, login_failed), own)
    };
    let (groups, own) = tokio::task::spawn_blocking(read).await.unwrap_or_else(|_| (crate::vendor_rows::only_listed(list, login_failed), vec![]));
    report(relay, &groups, own, log).await
}

static LOGIN_FAILED_TOLD: LoginTold = LoginTold::new();

pub fn claude_screen_says_login() -> bool {
    #[cfg(term_host)]
    return crate::launch::term::login_still_needed(&crate::claude_dirs::logged_in_since);
    #[cfg(not(term_host))]
    false
}

async fn login_failed_now(relay: &Arc<Relay>, list: &[AccountInfo], log: &impl Fn(String)) -> bool {
    let email = list.iter().find(|a| a.current).map(|a| a.email.clone()).unwrap_or_default();
    let notifier = login_watch::RelayNotifier { relay: relay.clone() };
    let seen = tokio::task::spawn_blocking(move || login_watch::tick_real(crate::heartbeat::now_ms() as i64, &login_watch::NoticeCtx { email }, &notifier)).await;
    let (failed, lines) = seen.unwrap_or_else(|e| (false, vec![format!("看 Claude 登入有沒有失效時出錯：{e}")]));
    lines.into_iter().for_each(log);
    failed || claude_screen_says_login()
}

async fn login_turned(relay: &Arc<Relay>, list: &[AccountInfo], log: &impl Fn(String)) -> bool {
    LOGIN_FAILED_TOLD.differs(login_failed_now(relay, list, log).await)
}

fn plan_line(list: &[AccountInfo]) -> Option<String> {
    static PLAN_LOG: Mutex<Option<claude_accounts::PlanLog>> = Mutex::new(None);
    let cur = list.iter().find(|a| a.current && a.saved)?;
    PLAN_LOG.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Default::default).observe(&cur.plan, cur.plan_from)
}

async fn report_live(relay: &Arc<Relay>, list: &[AccountInfo], work_dir: &Path, log: &impl Fn(String)) -> Result<Value, String> {
    plan_line(list).into_iter().for_each(log);
    let login_failed = login_failed_now(relay, list, log).await;
    let sending = report_machine(relay, list, Homes::live(), work_dir, login_failed, log);
    LOGIN_FAILED_TOLD.send(login_failed, sending).await
}

pub async fn report_here(relay: &Arc<Relay>, work_dir: &Path, log: &impl Fn(String)) -> Result<Value, String> {
    let list = crate::headless_acct::accounts_here(log).await?;
    report_live(relay, &list, work_dir, log).await
}

pub async fn login_turned_here(relay: &Arc<Relay>, log: &impl Fn(String)) -> bool {
    match crate::headless_acct::accounts_here(log).await {
        Ok(list) => login_turned(relay, &list, log).await,
        Err(e) => {
            log(e);
            true
        }
    }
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
