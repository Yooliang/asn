use super::acp_policy::{classify_failure, out_of_balance, redact, says_network};
use crate::bridge::mail_id::MailId;
use crate::bridge::roster::Window;
use serde_json::Value;
use std::collections::HashSet;

fn error_of(v: &Value) -> Option<&str> {
    v.get("error").and_then(Value::as_str).filter(|e| !e.is_empty())
}

const BAD_KEY: [&str; 3] = ["incorrect api key", "invalid api key", "api key not valid"];
const RENEW: &str = "oauth refresh failed";
const CUT_OFF: [&str; 8] = ["fetch failed", "enotfound", "eai_again", "econnrefused", "timed out", "timeout", "aborted", "status=5"];

fn renew_cut_off(error: &str) -> bool {
    let e = error.to_lowercase();
    e.contains(RENEW) && !e.contains("invalid_grant") && (says_network(&e) || CUT_OFF.iter().any(|k| e.contains(k)))
}

fn kind_of(error: &str) -> Option<&'static str> {
    match classify_failure(error) {
        Some("auth") if renew_cut_off(error) => None,
        None if BAD_KEY.iter().any(|k| error.to_lowercase().contains(k)) => Some("auth"),
        kind => kind,
    }
}

pub(super) fn provider_of(v: &Value) -> Option<String> {
    v.get("errorProvider").and_then(Value::as_str).filter(|p| !p.is_empty()).map(String::from)
}

pub(super) fn status_of(v: &Value) -> Option<&'static str> {
    match kind_of(error_of(v)?) {
        Some("quota") => Some("quota"),
        Some("auth") => Some("login-required"),
        _ => None,
    }
}

const ABORTED: &str = "aborted";

fn why(shown: &str, error: &str) -> String {
    if error == ABORTED {
        return super::acp_worker::stopped_midway(shown);
    }
    if renew_cut_off(error) {
        return crate::i18n::text("zh-Hant", "pi.renew_cut_off_who", &[("name", &shown.to_string())]);
    }
    match kind_of(error) {
        Some("quota") if error.to_lowercase().contains("extra usage") => crate::i18n::text("zh-Hant", "quota.extra_spent_who", &[("name", &shown.to_string())]),
        Some("quota") if out_of_balance(error) => crate::i18n::text("zh-Hant", "quota.balance_spent_who", &[("name", &shown.to_string())]),
        Some("quota") => format!("{shown} 的額度用完了（或被限流），請稍後再試。"),
        Some("auth") => format!("{shown} 需要登入：帳號登入失效或還沒登入。請在那台電腦登入 pi，好了再寄一次。"),
        _ => format!("{shown} 這一輪出錯：{}", redact(error).chars().take(200).collect::<String>()),
    }
}

pub(crate) fn of_mail(record: &Value, mail: &str) -> Option<String> {
    let shown = record["name"].as_str().unwrap_or("pi");
    record["failedMails"].as_array()?.iter().find(|row| row["mail"] == mail).and_then(error_of).map(|e| why(shown, e))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _594_換登入時斷網說網路_伺服器退回才說要登入_壞金鑰也算() {
        let renew = "OAuth refresh failed for anthropic: Anthropic token refresh request failed. url=https://platform.claude.com/v1/oauth/token; details=";
        for cut in ["TypeError: fetch failed; cause=Error: connect ECONNREFUSED 127.0.0.1:9", "Error: HTTP request failed. status=503; url=https", "TimeoutError: The operation was aborted due to timeout", "TypeError: terminated; cause=Error: read ECONNRESET"] {
            let error = format!("{renew}{cut}");
            assert_eq!(why("小派", &error), "小派 這一輪連不上登入伺服器，不是登入失效。請等網路好了再寄一次。", "{cut}");
            assert_eq!(kind_of(&error), None);
        }
        let timed_out = r#"OAuth refresh failed for openai-codex: OpenAI Codex token refresh failed (400): {"error":"invalid_grant","error_description":"Session timed out"}"#;
        for bad in [format!("{renew}Error: HTTP request failed. status=400; url=https://platform.claude."), timed_out.into(), "400 Incorrect API key provided: sk-x".into(), "API key not valid. Please pass a valid API key.".into()] {
            assert_eq!(kind_of(&bad), Some("auth"), "{bad}");
            assert!(why("小派", &bad).starts_with("小派 需要登入"), "{bad}");
        }
        assert_eq!(kind_of("connect ECONNREFUSED"), None);
        assert_eq!(kind_of("401 timeout"), Some("auth"), "只有換登入那一種要分斷網");
    }
}
