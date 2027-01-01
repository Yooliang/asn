use crate::claude_accounts::normalize_email;
use crate::i18n::text;
use crate::quota_readers::{client, get_json, iso_or_none, iso_shape, modified_ms, parse_iso_flex, window, Change, Failure, Login, Place, QuotaSource, Reading, Reads, Settings};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

const URL: &str = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
const ID: &str = "grok";

pub struct GrokQuota;

fn login_file(user_home: &Path) -> PathBuf {
    user_home.join(".grok").join("auth.json")
}

impl QuotaSource for GrokQuota {
    fn vendor(&self) -> &'static str {
        ID
    }

    fn label(&self, _login: &Login) -> String {
        "Grok".into()
    }

    fn keeps(&self, s: &Settings, _email: &str) -> bool {
        s.grok_usage
    }

    fn logins(&self, at: &Place, s: &Settings) -> Vec<Login> {
        if !s.grok_usage {
            return vec![];
        }
        vec![Login { id: ID.into(), account: String::new(), mark: modified_ms(&login_file(at.user_home)), ready: true }]
    }

    fn reads_again_when_login_changes(&self) -> bool {
        true
    }

    fn read<'a>(&'a self, at: &'a Place<'a>, _login: &'a Login) -> Reads<'a> {
        Box::pin(async move {
            let saved = std::fs::read(login_file(at.user_home)).ok();
            let (email, key) = saved.as_deref().and_then(login_of).ok_or(Failure::Other(text("zh-Hant", "quota_read.grok_no_login", &[])))?;
            let req = client()?.get(URL).bearer_auth(key).header("x-xai-token-auth", "xai-grok-cli").header("user-agent", "asn-quota-reader");
            let reply = get_json(req).await?;
            let odd = reset_shape(&reply).map(|shape| text("zh-Hant", "quota_read.odd_reset", &[("shape", &shape)]));
            Ok(Some(Reading { email, windows: windows_of(&reply, at.now_ms), odd }))
        })
    }

    fn sign_in_again(&self, _login: &Login) -> String {
        text("zh-Hant", "quota_read.grok_again", &[])
    }

    fn switch(&self, _home: &Path, source: &str, on: bool) -> Option<Result<Change, String>> {
        (source == ID).then(|| Ok(Box::new(move |s: &mut Settings| s.grok_usage = on) as Change))
    }

    fn show(&self, _home: &Path, s: &Settings, failures: &HashMap<String, String>, page: &mut Value) {
        page["grok"] = json!(s.grok_usage);
        page["grok_installed"] = json!(crate::agent_tools::resolve_binary("grok").is_some());
        page["status"]["grok"] = json!(failures.get(ID));
    }

    fn rows(&self, _read: &HashMap<String, Vec<Value>>) -> Vec<Value> {
        vec![]
    }
}

fn login_of(bytes: &[u8]) -> Option<(String, String)> {
    let v: Value = serde_json::from_slice(bytes).ok()?;
    let email = crate::grok_accounts::email_of_auth(bytes)?;
    let key = v.as_object()?.values().find(|e| e.get("email").and_then(Value::as_str).and_then(normalize_email).as_deref() == Some(email.as_str()))?.get("key")?.as_str()?;
    (!key.is_empty()).then(|| (email, key.to_string()))
}

fn windows_of(reply: &Value, now_ms: i64) -> Vec<Value> {
    let config = &reply["config"];
    let Some(used) = config["creditUsagePercent"].as_f64() else { return vec![] };
    let reset = iso_or_none(config["currentPeriod"]["end"].as_str());
    window("weekly", 100.0 - used, reset, now_ms).into_iter().collect()
}

fn reset_shape(reply: &Value) -> Option<String> {
    let end = reply["config"]["currentPeriod"]["end"].as_str()?;
    parse_iso_flex(end).is_none().then(|| iso_shape(end))
}

#[path = "grok_quota/tests.rs"]
#[cfg(test)]
mod tests;
