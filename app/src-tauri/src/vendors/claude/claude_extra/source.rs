use super::*;
use crate::i18n::text;
use crate::quota_readers::{load_settings, Change, Login, Place, QuotaSource, Reading, Reads, Settings};

const USAGE: &str = "extra_claude";
const REFRESH: &str = "extra_claude_refresh";

pub struct ClaudeExtraQuota;

fn login_id(folder: &str) -> String {
    format!("claude:{folder}")
}

impl QuotaSource for ClaudeExtraQuota {
    fn vendor(&self) -> &'static str {
        "claude"
    }

    fn label(&self, login: &Login) -> String {
        text("zh-Hant", "quota_read.claude_extra_name", &[("name", &login.account)])
    }

    fn keeps(&self, s: &Settings, _email: &str) -> bool {
        s.extra_claude_usage
    }

    fn logins(&self, at: &Place, s: &Settings) -> Vec<Login> {
        if !s.extra_claude_usage {
            return vec![];
        }
        dirs(at.home).into_iter().map(|(name, dir)| Login { id: login_id(&name), account: name, mark: modified_ms(&dir), ready: true }).collect()
    }

    fn reads_again_when_login_changes(&self) -> bool {
        false
    }

    fn mark_after_failure(&self, at: &Place, login: &Login) -> Option<i64> {
        modified_ms(&root(at.home).join(&login.account))
    }

    fn read<'a>(&'a self, at: &'a Place<'a>, login: &'a Login) -> Reads<'a> {
        Box::pin(async move {
            let may_refresh = load_settings(at.home).extra_claude_refresh;
            let (email, windows) = read_dir(at.home, &login.account, &root(at.home).join(&login.account), may_refresh, at.now_ms).await?;
            Ok(Some(Reading { email, windows, odd: None }))
        })
    }

    fn sign_in_again(&self, login: &Login) -> String {
        text("zh-Hant", "quota_read.claude_extra_again", &[("name", &login.account)])
    }

    fn other_reason(&self, login: &Login, why: String) -> String {
        text("zh-Hant", "quota_read.claude_extra_why", &[("name", &login.account), ("why", &why)])
    }

    fn switch(&self, home: &Path, source: &str, on: bool) -> Option<Result<Change, String>> {
        match source {
            USAGE => Some(Ok(Box::new(move |s| {
                s.extra_claude_usage = on;
                s.extra_claude_refresh = s.extra_claude_refresh && on;
            }))),
            REFRESH if on && !load_settings(home).extra_claude_usage => Some(Err(text("zh-Hant", "quota_read.turn_on_first", &[]))),
            REFRESH => {
                clear_stops(home);
                Some(Ok(Box::new(move |s| s.extra_claude_refresh = on)))
            }
            _ => None,
        }
    }

    fn show(&self, home: &Path, s: &Settings, failures: &HashMap<String, String>, page: &mut Value) {
        page[USAGE] = json!(s.extra_claude_usage);
        page[REFRESH] = json!(s.extra_claude_refresh);
        page["extra_claude_dirs"] = dirs(home).into_iter().map(|(name, _)| json!({ "name": name, "status": failures.get(&login_id(&name)) })).collect();
    }

    fn fills(&self, row: &Value) -> bool {
        row.get("windows").is_none()
    }

    fn rows(&self, read: &HashMap<String, Vec<Value>>, listed: &[String]) -> Vec<Value> {
        let mut emails: Vec<&String> = read.keys().filter(|email| !listed.contains(email)).collect();
        emails.sort();
        emails.into_iter().map(|email| json!({ "vendor": self.vendor(), "email": email, "plan": "", "current": false, "extra": true, "windows": read[email] })).collect()
    }
}

#[cfg(test)]
#[path = "source_tests.rs"]
mod source_tests;
