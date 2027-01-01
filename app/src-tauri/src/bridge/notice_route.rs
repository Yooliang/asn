use serde_json::{json, Value};

#[derive(Debug, PartialEq, Eq)]
pub enum NoticeOutcome {
    /// 後台收下（含限流不寄）：回 true，不退回
    Sent,
    /// 退回舊寄法
    Fallback,
    /// 失敗，不退回，回 false
    Drop,
}

pub fn classify(status: Option<u16>, resp: &Value) -> NoticeOutcome {
    match status {
        Some(200..=299) => NoticeOutcome::Sent,
        Some(404) => NoticeOutcome::Fallback,
        Some(400) if resp.get("error").and_then(Value::as_str) == Some("bad_request") => NoticeOutcome::Fallback,
        Some(409) if resp.get("error").and_then(Value::as_str) == Some("cross_account") => NoticeOutcome::Fallback,
        Some(422) if resp.get("error").and_then(Value::as_str) == Some("no_origin") => NoticeOutcome::Fallback,
        Some(422) if matches!(resp.get("error").and_then(Value::as_str), Some("is_notice" | "not_sent")) => NoticeOutcome::Sent,
        _ => NoticeOutcome::Drop,
    }
}

/// 200 但後台決定不寄（rate_limited／per_mail_limit）時回該原因，給 log 用
pub fn skipped_reason(resp: &Value) -> Option<&str> {
    resp.get("notify").and_then(Value::as_str).filter(|s| *s != "sent").or_else(|| resp.get("error").and_then(Value::as_str))
}

pub(crate) fn falls_back(e: &str) -> bool {
    classify(crate::cli::http_status(e), &json!({ "error": e.split_whitespace().last() })) == NoticeOutcome::Fallback
}

pub fn body(origin_id: &str, (node, agent): (&str, &str), text: &str) -> Value {
    let mut b = json!({ "to_node": node, "body": text });
    for (key, value) in [("reply_to", origin_id), ("to_agent", agent)].into_iter().filter(|(_, value)| !value.is_empty()) {
        b[key] = json!(value);
    }
    b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 判斷結果() {
        assert_eq!(classify(Some(200), &json!({"ok":true,"notify":"sent"})), NoticeOutcome::Sent);
        assert_eq!(classify(Some(200), &json!({"ok":true,"notify":"rate_limited"})), NoticeOutcome::Sent);
        assert_eq!(classify(Some(409), &json!({"error":"cross_account"})), NoticeOutcome::Fallback);
        assert_eq!(classify(Some(409), &json!({"error":"other"})), NoticeOutcome::Drop);
        assert_eq!(classify(Some(404), &json!({"error":"not_found"})), NoticeOutcome::Fallback);
        assert_eq!(classify(Some(404), &Value::Null), NoticeOutcome::Fallback);
        assert_eq!(classify(Some(400), &json!({"error":"bad_request"})), NoticeOutcome::Fallback, "舊後台沒有原信編號就不收");
        assert_eq!(classify(Some(400), &json!({"error":"bad_body"})), NoticeOutcome::Drop);
        assert_eq!(classify(Some(422), &json!({"error":"no_origin"})), NoticeOutcome::Fallback, "舊信照舊寄");
        assert_eq!(classify(Some(422), &json!({"error":"is_notice"})), NoticeOutcome::Sent, "原信是通知：不寄、當作處理完");
        assert_eq!(classify(Some(422), &json!({"error":"not_sent"})), NoticeOutcome::Sent, "對方不能收信：再寄也一樣，當作處理完");
        assert_eq!(classify(Some(429), &json!({"error":"rate_limited"})), NoticeOutcome::Drop, "寄太快：之後再寄");
        for s in [400, 422, 500] {
            assert_eq!(classify(Some(s), &json!({})), NoticeOutcome::Drop);
        }
        assert_eq!(classify(None, &Value::Null), NoticeOutcome::Drop);
    }
    #[test]
    fn 錯誤字串也照同一套判斷() {
        for e in ["bridge_notice HTTP 404 not_found", "bridge_notice HTTP 409 cross_account", "bridge_notice HTTP 422 no_origin", "bridge_notice HTTP 400 bad_request"] {
            assert!(falls_back(e), "{e}");
        }
        for e in ["bridge_notice HTTP 422 is_notice", "bridge_notice HTTP 422 not_sent", "bridge_notice HTTP 429 rate_limited", "bridge_notice HTTP 400 bad_body", "bridge_notice 連線失敗：逾時"] {
            assert!(!falls_back(e), "{e}");
        }
    }
    #[test]
    fn 限流原因() {
        assert_eq!(skipped_reason(&json!({"notify":"rate_limited"})), Some("rate_limited"));
        assert_eq!(skipped_reason(&json!({"notify":"sent"})), None);
    }
    #[test]
    fn 內文帶收件人_沒有的不帶空字串() {
        assert_eq!(body("m1", ("N", "乙"), "hi"), json!({ "reply_to": "m1", "to_node": "N", "to_agent": "乙", "body": "hi" }));
        assert_eq!(body("", ("N", ""), "hi"), json!({ "to_node": "N", "body": "hi" }));
    }
}
