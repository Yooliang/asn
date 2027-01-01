use super::*;
use crate::claude_accounts::normalize_email;
use std::collections::BTreeSet;
use std::process::Output;

const PRESENCE_FRESH_MS: i64 = 5 * 60_000;
const LOG_DIR: &str = "agy-usage";
const LOG_NAME: &str = "agy.log";
static EMAIL_MARKS: [&str; 2] = ["applyAuthResult: email=", "OAuth: authenticated successfully as "];
const SIGNED_OUT_ANYWHERE: [&str; 4] = ["please sign in", "please visit the url to log in", "cannot complete interactive login", "silent auth failed"];
const SIGNED_OUT_ON_SCREEN: [&str; 2] = ["not signed in", "not logged in"];

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct AgyWatch {
    pub(super) usable: bool,
    pub(super) seen_at: i64,
    pub(super) replied_at: i64,
}

impl AgyWatch {
    pub(super) fn eligible(&self, now_ms: i64) -> bool {
        self.usable && now_ms - self.seen_at < PRESENCE_FRESH_MS
    }
}

static WATCH: Mutex<AgyWatch> = Mutex::new(AgyWatch { usable: false, seen_at: 0, replied_at: 0 });

pub(super) fn agy_watch() -> AgyWatch {
    *WATCH.lock().unwrap_or_else(|e| e.into_inner())
}

pub(super) fn usable_partner<'a>(rows: impl Iterator<Item = (&'a str, Option<&'a str>, Option<&'a str>)>) -> bool {
    let mut online = false;
    for (engine, label, status) in rows {
        if engine != "gemini" && label != Some("gemini") {
            continue;
        }
        if status == Some("login-required") {
            return false;
        }
        online |= status != Some("stopped");
    }
    online
}

pub fn note_agy_roster(windows: &[crate::bridge::roster::Window], now_ms: i64) {
    let usable = usable_partner(windows.iter().map(|w| (w.engine.as_str(), w.engine_label.as_deref(), w.status.as_deref())));
    let mut watch = WATCH.lock().unwrap_or_else(|e| e.into_inner());
    watch.usable = usable;
    watch.seen_at = now_ms;
}

pub fn note_agy_reply(engine_label: &str, now_ms: i64) {
    if engine_label == "gemini" {
        WATCH.lock().unwrap_or_else(|e| e.into_inner()).replied_at = now_ms;
    }
}

pub(super) fn terminal_read_since(home: &Path, since_ms: i64) -> bool {
    crate::gemini_quota::load_all(home).values().any(|e| crate::quota_core::parse_iso_secs(&e.quota.at).is_some_and(|at| at > since_ms))
}

pub(super) fn log_emails(log: &str) -> BTreeSet<String> {
    log.lines()
        .flat_map(|line| EMAIL_MARKS.iter().filter_map(move |mark| line.split_once(*mark)))
        .filter_map(|(_, rest)| normalize_email(rest.split([',', ' ']).next()?))
        .collect()
}

pub(super) fn signed_out(stdout: &str, stderr: &str, log: &str) -> bool {
    let screen = format!("{stdout}\n{stderr}").to_lowercase();
    let log = log.to_lowercase();
    SIGNED_OUT_ANYWHERE.iter().any(|m| screen.contains(m) || log.contains(m)) || SIGNED_OUT_ON_SCREEN.iter().any(|m| screen.contains(m))
}

pub(super) fn judge_agy(ran: Result<Output, Cut>, log: &str) -> Result<String, Failure> {
    let emails = log_emails(log);
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    let (ok, stdout, stderr) = match &ran {
        Ok(o) => (o.status.success(), text(&o.stdout), text(&o.stderr)),
        Err(cut) => (false, text(&cut.stdout), text(&cut.stderr)),
    };
    let answered = ok && agy_statusline(&stdout, "probe@agy.invalid").is_some();
    if !answered && emails.is_empty() && signed_out(&stdout, &stderr, log) {
        return Err(Failure::Auth);
    }
    ran.map_err(|cut| cut.failure)?;
    if !ok {
        return Err(Failure::Other("結束碼不是 0".into()));
    }
    let mut emails = emails.into_iter();
    match (emails.next(), emails.next()) {
        (Some(email), None) => agy_statusline(&stdout, &email).ok_or(Failure::Other("沒有回傳額度資料".into())),
        (None, _) => Err(Failure::Other("執行紀錄裡的帳號欄位讀不出來".into())),
        _ => Err(Failure::Other("執行紀錄裡的帳號欄位不只一個".into())),
    }
}

pub(super) fn agy_log_path(home: &Path) -> PathBuf {
    dir_of(home).join(LOG_DIR).join(LOG_NAME)
}

struct Discard<'a>(&'a Path);

impl Drop for Discard<'_> {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(self.0);
    }
}

pub(super) async fn read_agy_with<F, Fut>(home: &Path, now_ms: i64, run: F) -> Result<(), Failure>
where
    F: FnOnce(PathBuf) -> Fut,
    Fut: std::future::Future<Output = Result<Output, Cut>>,
{
    let log = agy_log_path(home);
    crate::private_fs::write_private(&log, b"").map_err(|_| Failure::Other("寫入失敗".into()))?;
    if let Some(dir) = log.parent() {
        crate::private_fs::restrict_dir(dir);
    }
    let _discard = Discard(&log);
    let ran = run(log.clone()).await;
    let text = std::fs::read(&log).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    let line = judge_agy(ran, &text)?;
    let reading = crate::gemini_quota::parse_statusline(&line, now_ms).ok_or(Failure::Other("沒有回傳額度資料".into()))?;
    crate::gemini_quota::record(home, &reading, now_ms).map(|_| ()).map_err(|_| Failure::Other("寫入失敗".into()))
}
