use super::acp_policy::{classify_failure, redact};
use crate::bridge::mail_id::MailId;
use crate::bridge::roster::Window;
use serde_json::Value;
use std::collections::HashSet;

fn error_of(v: &Value) -> Option<&str> {
    v.get("error").and_then(Value::as_str).filter(|e| !e.is_empty())
}

pub(super) fn status_of(v: &Value) -> Option<&'static str> {
    match classify_failure(error_of(v)?) {
        Some("quota") => Some("quota"),
        Some("auth") => Some("login-required"),
        _ => None,
    }
}

const ABORTED: &str = "aborted";

fn why(shown: &str, error: &str) -> String {
    if error == ABORTED {
        return super::acp_worker::half_done(shown, &crate::i18n::text("zh-Hant", "pi.stopped_midway", &[]));
    }
    match classify_failure(error) {
        Some("quota") if error.to_lowercase().contains("extra usage") => crate::i18n::text("zh-Hant", "quota.extra_spent_who", &[("name", &shown.to_string())]),
        Some("quota") => format!("{shown} 的額度用完了（或被限流），請稍後再試。"),
        Some("auth") => format!("{shown} 需要登入：帳號登入失效或還沒登入。請在那台電腦登入 pi，好了再寄一次。"),
        _ => format!("{shown} 這一輪出錯：{}", redact(error).chars().take(200).collect::<String>()),
    }
}

fn error_on<'a>(record: &'a Value, mail: &str) -> Option<&'a str> {
    record["failedMails"].as_array()?.iter().find(|row| row["mail"] == mail).and_then(error_of)
}

pub(crate) fn of_mail(record: &Value, mail: &str) -> Option<String> {
    let shown = record["name"].as_str().unwrap_or("pi");
    error_on(record, mail).map(|e| why(shown, e))
}

pub(crate) fn talk_broken(record: &Value, mail: &str) -> bool {
    error_on(record, mail).is_some_and(|e| e != ABORTED && classify_failure(e).is_none())
}

pub(super) fn fresh(windows: &[Window], record: impl Fn(&Window) -> Option<Value>, told: &mut HashSet<MailId>) -> Vec<(String, String)> {
    let mut out = vec![];
    for w in windows {
        let Some(v) = record(w) else { continue };
        for row in v.get("failedMails").and_then(Value::as_array).into_iter().flatten() {
            let (Some(error), Some(mail)) = (error_of(row), row.get("mail").and_then(Value::as_str).filter(|m| super::pi::valid_mail_id(m))) else { continue };
            if told.insert(mail.into()) {
                out.push((mail.to_string(), why(&w.name, error)));
            }
        }
    }
    out
}
