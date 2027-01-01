use crate::claude_accounts::normalize_email;
use crate::i18n::text;
use crate::quota_readers::{dir_of, run_with_timeout, Change, Cut, Failure, Login, Place, QuotaSource, Reads, Settings};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::process::Output;
use std::sync::Mutex;

const ID: &str = "agy";
const TIMEOUT_SECS: u64 = 30;
const PAUSE_BELOW_BYTES: u64 = 3 * 1024 * 1024 * 1024;
const AGY_GROUP: &str = "Gemini Models";
const PRESENCE_FRESH_MS: i64 = 5 * 60_000;
const LOG_DIR: &str = "agy-usage";
const LOG_NAME: &str = "agy.log";
static EMAIL_MARKS: [&str; 2] = ["applyAuthResult: email=", "OAuth: authenticated successfully as "];
const SIGNED_OUT_ANYWHERE: [&str; 4] = ["please sign in", "please visit the url to log in", "cannot complete interactive login", "silent auth failed"];
const SIGNED_OUT_ON_SCREEN: [&str; 2] = ["not signed in", "not logged in"];

#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Watch {
    usable: bool,
    seen_at: i64,
    replied_at: i64,
}

impl Watch {
    fn eligible(&self, now_ms: i64) -> bool {
        self.usable && now_ms - self.seen_at < PRESENCE_FRESH_MS
    }
}

static WATCH: Mutex<Watch> = Mutex::new(Watch { usable: false, seen_at: 0, replied_at: 0 });

#[derive(Clone, Default)]
pub struct Here {
    watch: Watch,
    bin: Option<PathBuf>,
}

fn here(now_ms: i64) -> Here {
    let watch = *WATCH.lock().unwrap_or_else(|e| e.into_inner());
    let bin = if watch.eligible(now_ms) { crate::agent_tools::resolve_binary("agy") } else { None };
    Here { watch, bin }
}

pub struct AgyQuota<F>(F);

pub const AGY_QUOTA: AgyQuota<fn(i64) -> Here> = AgyQuota(here);

impl<F: Fn(i64) -> Here + Sync> QuotaSource for AgyQuota<F> {
    fn vendor(&self) -> &'static str {
        "gemini"
    }

    fn label(&self, _login: &Login) -> String {
        ID.into()
    }

    fn keeps(&self, _s: &Settings, _email: &str) -> bool {
        false
    }

    fn logins(&self, at: &Place, s: &Settings) -> Vec<Login> {
        if !s.agy_usage {
            return vec![];
        }
        let here = (self.0)(at.now_ms);
        let ready = here.bin.is_some() && here.watch.eligible(at.now_ms) && !paused(at.free_bytes);
        vec![Login { id: ID.into(), account: String::new(), mark: None, ready }]
    }

    fn reads_again_when_login_changes(&self) -> bool {
        false
    }

    fn in_use_since(&self, at: &Place, since_ms: i64) -> bool {
        (self.0)(at.now_ms).watch.replied_at > since_ms || terminal_read_since(at.home, since_ms)
    }

    fn read<'a>(&'a self, at: &'a Place<'a>, _login: &'a Login) -> Reads<'a> {
        Box::pin(async move {
            let bin = (self.0)(at.now_ms).bin.ok_or(Failure::Other(text("zh-Hant", "quota_read.cannot_run", &[])))?;
            let bin = crate::agent_setup::agy_install::launchable_async(bin).await.map_err(Failure::Other)?;
            read_with(at.home, at.now_ms, |log| async move {
                let args = ["--log-file".into(), log.into_os_string(), std::ffi::OsString::from("usage"), "--json".into()];
                run_with_timeout(bin.as_os_str(), &args, &[("AGY_CLI_DISABLE_AUTO_UPDATE", "true")], std::time::Duration::from_secs(TIMEOUT_SECS)).await
            })
            .await?;
            Ok(None)
        })
    }

    fn left_behind(&self, at: &Place) -> Option<String> {
        log_path(at.home).exists().then(|| text("zh-Hant", "quota_read.agy_record_left", &[]))
    }

    fn sign_in_again(&self, _login: &Login) -> String {
        text("zh-Hant", "quota_read.agy_again", &[])
    }

    fn switch(&self, _home: &Path, source: &str, on: bool) -> Option<Result<Change, String>> {
        (source == ID).then(|| Ok(Box::new(move |s: &mut Settings| s.agy_usage = on) as Change))
    }

    fn show(&self, _home: &Path, s: &Settings, failures: &HashMap<String, String>, page: &mut Value) {
        page["agy"] = json!(s.agy_usage);
        page["status"]["agy"] = json!(failures.get(ID));
    }

    fn rows(&self, _read: &HashMap<String, Vec<Value>>) -> Vec<Value> {
        vec![]
    }
}

fn paused(free_bytes: Option<u64>) -> bool {
    free_bytes.is_some_and(|b| b < PAUSE_BELOW_BYTES)
}

fn usable_partner<'a>(rows: impl Iterator<Item = (&'a str, Option<&'a str>, Option<&'a str>)>) -> bool {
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

pub fn note_roster(windows: &[crate::bridge::roster::Window], now_ms: i64) {
    let usable = usable_partner(windows.iter().map(|w| (w.engine.as_str(), w.engine_label.as_deref(), w.status.as_deref())));
    let mut watch = WATCH.lock().unwrap_or_else(|e| e.into_inner());
    watch.usable = usable;
    watch.seen_at = now_ms;
}

pub fn note_reply(engine_label: &str, now_ms: i64) {
    if engine_label == "gemini" {
        WATCH.lock().unwrap_or_else(|e| e.into_inner()).replied_at = now_ms;
    }
}

fn terminal_read_since(home: &Path, since_ms: i64) -> bool {
    crate::gemini_quota::load_all(home).values().any(|e| crate::quota_core::parse_iso_secs(&e.quota.at).is_some_and(|at| at > since_ms))
}

fn log_emails(log: &str) -> BTreeSet<String> {
    log.lines()
        .flat_map(|line| EMAIL_MARKS.iter().filter_map(move |mark| line.split_once(*mark)))
        .filter_map(|(_, rest)| normalize_email(rest.split([',', ' ']).next()?))
        .collect()
}

fn signed_out(stdout: &str, stderr: &str, log: &str) -> bool {
    let screen = format!("{stdout}\n{stderr}").to_lowercase();
    let log = log.to_lowercase();
    SIGNED_OUT_ANYWHERE.iter().any(|m| screen.contains(m) || log.contains(m)) || SIGNED_OUT_ON_SCREEN.iter().any(|m| screen.contains(m))
}

fn judge(ran: Result<Output, Cut>, log: &str) -> Result<String, Failure> {
    let emails = log_emails(log);
    let shown = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    let (ok, stdout, stderr) = match &ran {
        Ok(o) => (o.status.success(), shown(&o.stdout), shown(&o.stderr)),
        Err(cut) => (false, shown(&cut.stdout), shown(&cut.stderr)),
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

fn log_path(home: &Path) -> PathBuf {
    dir_of(home).join(LOG_DIR).join(LOG_NAME)
}

struct Discard<'a>(&'a Path);

impl Drop for Discard<'_> {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(self.0);
    }
}

async fn read_with<F, Fut>(home: &Path, now_ms: i64, run: F) -> Result<(), Failure>
where
    F: FnOnce(PathBuf) -> Fut,
    Fut: std::future::Future<Output = Result<Output, Cut>>,
{
    let log = log_path(home);
    crate::private_fs::write_private(&log, b"").map_err(|_| Failure::Other("寫入失敗".into()))?;
    if let Some(dir) = log.parent() {
        crate::private_fs::restrict_dir(dir);
    }
    let _discard = Discard(&log);
    let ran = run(log.clone()).await;
    let text = std::fs::read(&log).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    let line = judge(ran, &text)?;
    let reading = crate::gemini_quota::parse_statusline(&line, now_ms).ok_or(Failure::Other("沒有回傳額度資料".into()))?;
    crate::gemini_quota::record(home, &reading, now_ms).map(|_| ()).map_err(|_| Failure::Other("寫入失敗".into()))
}

fn agy_statusline(stdout: &str, email: &str) -> Option<String> {
    let v: Value = serde_json::from_str(stdout.trim_start_matches('\u{feff}').trim()).ok()?;
    if v["status"] != "SUCCESS" {
        return None;
    }
    let data = v.get("command")?.get("data")?;
    let group = data["groups"].as_array()?.iter().find(|g| g["name"] == AGY_GROUP)?;
    let mut quota = serde_json::Map::new();
    for b in group["buckets"].as_array()? {
        let key = match b["window"].as_str() {
            Some("5h") => "gemini-5h",
            Some("weekly") => "gemini-weekly",
            _ => continue,
        };
        quota.insert(key.into(), b.clone());
    }
    Some(json!({ "email": email, "quota": quota }).to_string())
}

#[path = "agy_quota/tests.rs"]
#[cfg(test)]
mod tests;
