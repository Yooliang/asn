use super::*;
use serde_json::json;

fn said(status: u16, data: serde_json::Value) -> String {
    format!("inbox HTTP {status} unauthorized{}", revoked_note(status, &data))
}

#[test]
fn 只有後台說這把金鑰被撤銷才算撤銷() {
    let gone = json!({ "error": "unauthorized", "reason": "revoked" });
    assert!(key_revoked(&said(401, gone.clone())));
    for other in [json!({ "error": "unauthorized", "reason": "unknown" }), json!({ "error": "unauthorized" }), json!({ "error": "unauthorized", "reason": 1 }), json!({ "error": "tenant_inactive", "reason": "revoked" }), serde_json::Value::Null] {
        assert_eq!(said(401, other.clone()), "inbox HTTP 401 unauthorized", "{other}");
        assert!(!key_revoked(&said(401, other)));
    }
    for status in [400, 403, 404, 500, 503] {
        assert!(!key_revoked(&said(status, gone.clone())), "{status}");
    }
}

#[test]
fn 連不上與後台附的說明文字混不成撤銷() {
    for other in ["inbox 連線失敗：逾時", "inbox HTTP 401", "inbox HTTP 401 unauthorized", "inbox HTTP 403 unauthorized key=revoked", "inbox HTTP 401 bad_signature key=revoked", "inbox HTTP 401 unauthorized:說 key=revoked", "inbox HTTP 401 unauthorized key=revoked:說"] {
        assert!(!key_revoked(other), "{other}");
    }
}
