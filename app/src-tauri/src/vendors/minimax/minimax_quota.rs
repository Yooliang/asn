use crate::claude_accounts::normalize_email;
use crate::i18n::text;
use crate::quota_core::iso_secs;
use crate::quota_readers::{change_settings, client, get_json, load_settings, window, Change, Failure, Login, Place, QuotaSource, Reading, Reads, Settings};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;

pub const MAX_MINIMAX: usize = 2;
const URL: &str = "https://api.minimax.io/v1/token_plan/remains";
const ID: &str = "minimax";

pub struct MiniMaxQuota;

fn login_id(email: &str) -> String {
    format!("{ID}:{email}")
}

impl QuotaSource for MiniMaxQuota {
    fn vendor(&self) -> &'static str {
        ID
    }

    fn label(&self, _login: &Login) -> String {
        "MiniMax".into()
    }

    fn keeps(&self, s: &Settings, email: &str) -> bool {
        s.minimax.iter().any(|e| e == email)
    }

    fn logins(&self, _at: &Place, s: &Settings) -> Vec<Login> {
        s.minimax.iter().map(|email| Login { id: login_id(email), account: email.clone(), mark: None, ready: true }).collect()
    }

    fn reads_again_when_login_changes(&self) -> bool {
        false
    }

    fn read<'a>(&'a self, at: &'a Place<'a>, login: &'a Login) -> Reads<'a> {
        Box::pin(async move {
            let key = vault::read(&login.account).ok_or(Failure::Other(text("zh-Hant", "quota_read.minimax_no_key", &[])))?;
            let req = client()?.get(URL).bearer_auth(key).header("user-agent", "asn-quota-reader");
            Ok(Some(Reading { email: login.account.clone(), windows: windows_of(&get_json(req).await?, at.now_ms)?, odd: None }))
        })
    }

    fn sign_in_again(&self, _login: &Login) -> String {
        text("zh-Hant", "quota_read.minimax_again", &[])
    }

    fn switch(&self, _home: &Path, _source: &str, _on: bool) -> Option<Result<Change, String>> {
        None
    }

    fn show(&self, _home: &Path, s: &Settings, failures: &HashMap<String, String>, page: &mut Value) {
        show_with(s, failures, page, cfg!(windows), |email| vault::read(email).is_some());
    }

    fn rows(&self, read: &HashMap<String, Vec<Value>>, _listed: &[String]) -> Vec<Value> {
        let mut emails: Vec<&String> = read.keys().collect();
        emails.sort();
        emails.into_iter().take(MAX_MINIMAX).map(|e| json!({ "vendor": ID, "email": e, "plan": "", "current": true, "windows": read[e] })).collect()
    }
}

fn show_with(s: &Settings, failures: &HashMap<String, String>, page: &mut Value, supported: bool, has_key: impl Fn(&str) -> bool) {
    page["minimax"] = s.minimax.iter().map(|e| json!({ "email": e, "has_key": has_key(e) })).collect();
    page["minimax_supported"] = json!(supported);
    page["status"]["minimax"] = s.minimax.iter().filter_map(|e| failures.get(&login_id(e)).map(|f| (e.clone(), json!(f)))).collect::<serde_json::Map<_, _>>().into();
}

fn windows_of(v: &Value, now_ms: i64) -> Result<Vec<Value>, Failure> {
    if v["base_resp"]["status_code"].as_i64() != Some(0) {
        return Err(Failure::Other("回傳失敗狀態".into()));
    }
    let list = v["model_remains"].as_array().ok_or(Failure::Other("缺少額度欄位".into()))?;
    let row = list.iter().find(|m| m["model_name"] == "general").ok_or(Failure::Other("缺少額度欄位".into()))?;
    let ms_iso = |k: &str| row[k].as_i64().filter(|ms| *ms > 0).map(iso_secs);
    let mut out = vec![];
    if let Some(left) = row["current_interval_remaining_percent"].as_f64() {
        out.extend(window("five_hour", left, ms_iso("end_time"), now_ms));
    }
    if matches!(row["current_weekly_status"].as_i64(), Some(1 | 2)) {
        if let Some(left) = row["current_weekly_remaining_percent"].as_f64() {
            out.extend(window("weekly", left, ms_iso("weekly_end_time"), now_ms));
        }
    }
    Ok(out)
}

fn clean_key(key: &str) -> Option<&str> {
    let k = key.trim();
    (!k.is_empty() && k.len() <= 512 && !k.chars().any(char::is_control)).then_some(k)
}

pub fn add(home: &Path, email: &str, key: &str) -> Result<(), String> {
    let email = normalize_email(email).ok_or("email 格式不對")?;
    let key = clean_key(key).ok_or("key 格式不對")?;
    let saved = load_settings(home).minimax;
    if !saved.contains(&email) && saved.len() >= MAX_MINIMAX {
        return Err("帳號已滿".into());
    }
    vault::write(&email, key)?;
    change_settings(home, |s| {
        if !s.minimax.contains(&email) {
            s.minimax.push(email);
        }
    })
}

pub fn remove(home: &Path, email: &str) -> Result<(), String> {
    let email = normalize_email(email).ok_or("email 格式不對")?;
    change_settings(home, |s| s.minimax.retain(|e| *e != email))?;
    vault::delete(&email);
    Ok(())
}

#[cfg(windows)]
mod vault {
    use crate::quota_readers::cred;

    #[cfg(not(test))]
    const PREFIX: &str = "ASN/quota-minimax/";
    #[cfg(test)]
    const PREFIX: &str = "ASN-TEST/quota-minimax/";

    fn target(email: &str) -> String {
        format!("{PREFIX}{email}")
    }

    pub fn read(email: &str) -> Option<String> {
        cred::read(&target(email))
    }

    pub fn write(email: &str, key: &str) -> Result<(), String> {
        cred::write(&target(email), key)
    }

    pub fn delete(email: &str) {
        cred::delete(&target(email));
    }
}

#[cfg(not(windows))]
mod vault {
    pub fn read(_email: &str) -> Option<String> {
        None
    }

    pub fn write(_email: &str, _key: &str) -> Result<(), String> {
        Err("這台電腦不支援".into())
    }

    pub fn delete(_email: &str) {}
}

#[path = "minimax_quota/tests.rs"]
#[cfg(test)]
mod tests;
