use super::*;
use serde_json::json;

fn said(status: u16, data: serde_json::Value) -> String {
    format!("inbox HTTP {status} unauthorized{}", refusal_note(status, Some(&data)))
}

#[test]
fn 後台說了為什麼拒絕_寫進錯誤再讀回來是同一個意思() {
    assert_eq!(refusal_of(&said(401, json!({ "error": "unauthorized", "reason": "revoked" }))), Some(Refusal::Revoked));
    assert_eq!(refusal_of(&said(401, json!({ "error": "unauthorized", "reason": "unknown" }))), Some(Refusal::Unknown));
    for old in [json!({ "error": "unauthorized" }), json!({ "error": "unauthorized", "reason": "xx" }), json!({ "error": "unauthorized", "reason": 1 })] {
        assert_eq!(refusal_of(&said(401, old.clone())), Some(Refusal::Unsaid), "{old}");
    }
    assert_eq!(refusal_note(401, None), "");
}

#[test]
fn 不是金鑰被拒的都不算_別的狀態碼帶同樣的字也不算() {
    for status in [400, 403, 404, 500, 503] {
        assert_eq!(refusal_note(status, Some(&json!({ "reason": "revoked" }))), "", "{status}");
        assert_eq!(refusal_of(&format!("inbox HTTP {status} unauthorized key=revoked")), None, "{status}");
    }
    for other in ["inbox 連線失敗：逾時", "inbox HTTP 401 bad_signature key=revoked", "inbox HTTP 401"] {
        assert_eq!(refusal_of(other), None, "{other}");
    }
    assert_eq!(refusal_of("inbox HTTP 401 unauthorized:說 key=revoked"), Some(Refusal::Unsaid), "後台附的說明文字混不成已撤銷");
}
