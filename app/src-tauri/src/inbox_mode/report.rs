use crate::settings::atomic;
use crate::timeutil::iso_secs;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const REPORT_FILE: &str = "report.json";
const HOUR_MS: u64 = 3_600_000;
pub const LONGEST_MS: u64 = 8 * 24 * HOUR_MS;
const AGE_MAX_S: u64 = 604_800;
const LOGIN_HOLD_MS: u64 = 6 * HOUR_MS;
const LOGIN_HOLD_SLACK_MS: u64 = 600_000;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Report {
    pub at: u64,
    pub model: Option<String>,
    pub cwd: Option<String>,
    pub started_at: Option<u64>,
    pub context_used: Option<u64>,
    pub context_limit: Option<u64>,
    pub usage: Option<Usage>,
    pub limit: Option<Limit>,
    pub cleared: Option<u64>,
    pub quota: Vec<Left>,
    pub account: Option<Account>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Usage {
    pub session_id: String,
    pub new_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub sub_tokens: u64,
    pub compact: Option<u64>,
    pub at: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Limit {
    pub login: bool,
    pub at: u64,
    pub until: u64,
    pub known: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Left {
    pub span: String,
    pub left_pct: u8,
    pub read_at: u64,
    pub resets_at: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Account {
    pub vendor: String,
    pub email: String,
    #[serde(default)]
    pub plan: String,
}

impl Limit {
    pub fn held_until(&self, now: u64) -> u64 {
        let step = now.saturating_sub(self.at) / LOGIN_HOLD_MS + 1;
        if self.login { self.at + step * LOGIN_HOLD_MS + LOGIN_HOLD_SLACK_MS } else { self.until }
    }
}

impl Report {
    pub fn limited(&mut self, login: bool, until: Option<u64>, now: u64) {
        let known = until.filter(|t| *t > now && *t <= now + LONGEST_MS);
        let since = self.limit.as_ref().filter(|l| l.login == login && (login || now < l.until)).map_or(now, |l| l.at);
        self.limit = Some(Limit { login, at: since, until: known.unwrap_or(now + HOUR_MS), known: known.is_some() });
    }

    pub fn fine(&mut self, now: u64) {
        self.cleared = self.limit.take().map(|l| l.held_until(now)).or(self.cleared);
    }

    pub fn owned_by(&mut self, vendor: String, email: Option<String>, fallback: String) {
        let kept = self.account.take().filter(|old| old.vendor == vendor && email.as_ref().is_none_or(|e| *e == old.email));
        if kept.is_none() {
            self.quota.clear();
        }
        self.account = kept.or(Some(Account { vendor, email: email.unwrap_or(fallback), plan: String::new() }));
    }

    pub fn left(&mut self, rows: Vec<Left>, now: u64) {
        self.quota.retain(|old| old.resets_at.is_none_or(|t| t > now) && !rows.iter().any(|new| new.span == old.span));
        self.quota.extend(rows);
    }

    pub fn limit_now(&self, now: u64) -> Option<&Limit> {
        self.limit.as_ref().filter(|l| l.login || now < l.until)
    }

    pub fn context_pct(&self) -> Option<u8> {
        let (used, size) = (self.context_used?, self.context_limit.filter(|n| *n > 0)?);
        crate::bridge::roster::usage_pct(used, size)
    }

    pub fn usage_row(&self, now: u64) -> Option<Value> {
        let u = self.usage.as_ref()?;
        let mut row = json!({ "session_id": u.session_id, "new_tokens": u.new_tokens, "output_tokens": u.output_tokens, "cache_read_tokens": u.cache_read_tokens, "sub_tokens": u.sub_tokens, "age_s": (now.saturating_sub(u.at) / 1000).min(AGE_MAX_S) });
        match u.compact {
            Some(n) => row["compact"] = json!(n),
            None => row["compact_none"] = json!(true),
        }
        Some(row)
    }

    pub fn account_row(&self) -> Option<Value> {
        let who = self.account.as_ref()?;
        let mut row = json!({ "vendor": who.vendor, "email": who.email, "plan": who.plan, "current": true });
        if !self.quota.is_empty() {
            row["windows"] = self.quota.iter().map(window_of).collect();
        }
        Some(row)
    }
}

fn window_of(w: &Left) -> Value {
    let mut row = json!({ "name": w.span, "left_pct": w.left_pct, "read_at": iso_secs(w.read_at as i64) });
    if let Some(t) = w.resets_at {
        row["resets_at"] = json!(iso_secs(t as i64));
    }
    row
}

pub fn limit_text(limit: &Limit) -> String {
    match (limit.login, limit.known) {
        (true, _) => crate::i18n::text("zh-Hant", "partner.login_lost", &[]),
        (false, true) => crate::i18n::text("zh-Hant", "partner.quota_out_until", &[("at", &crate::cli::taipei_minute(limit.until))]),
        (false, false) => crate::i18n::text("zh-Hant", "partner.quota_out", &[]),
    }
}

fn file_in(dir: &Path) -> PathBuf {
    dir.join(REPORT_FILE)
}

pub fn read(dir: &Path) -> Result<Report, String> {
    crate::json_state::load_or_default(&file_in(dir), "report file is not valid JSON", "report file unreadable")
}

pub fn change(dir: &Path, edit: impl FnOnce(&mut Report)) -> Result<(), String> {
    super::ensure_dir(dir).map_err(|e| e.to_string())?;
    let _alone = crate::file_lock::exclusive(&dir.join("report.lock")).map_err(|e| e.to_string())?;
    let mut all = read(dir).unwrap_or_else(|e| {
        elog!("[inbox] {e}; starting a new one");
        Report::default()
    });
    edit(&mut all);
    atomic::write(&file_in(dir), json!(all).to_string().as_bytes(), atomic::STATE).map_err(|e| e.to_string())
}

pub fn account_rows_at(work_dir: &Path) -> Vec<Value> {
    let dir = super::inbox_dir(work_dir);
    if !super::host_state::lately(&dir) {
        return vec![];
    }
    match read(&dir) {
        Ok(r) => r.account_row().into_iter().collect(),
        Err(e) => {
            elog!("[inbox] {e}");
            vec![]
        }
    }
}
