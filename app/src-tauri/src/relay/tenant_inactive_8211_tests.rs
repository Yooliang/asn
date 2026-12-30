use super::*;
use crate::cli::testsupport::{Fake, Req, Resp};

fn paused() -> Value {
    json!({ "error": "unauthorized", "reason": "unknown", "code": "tenant_inactive" })
}

fn relay_at(body: Value) -> (Fake, Relay) {
    let fake = Fake::start(move |_: &Req, _| Resp::json(401, body.clone()));
    let r = Relay::new(fake.url(), "k".into(), "H".into(), "H-ASN".into());
    (fake, r)
}

#[tokio::test]
async fn 後台說帳號停用_錯誤字串帶停用的代號_不當成被撤銷() {
    let (_fake, r) = relay_at(paused());
    let e = r.api("inbox", None).await.unwrap_err();
    assert_eq!(e, "inbox HTTP 401 tenant_inactive");
    assert!(is_tenant_inactive(&e) && !key_revoked(&e));
    let e = r.api_bytes("speak", json!({}), 10, Duration::from_secs(5)).await.unwrap_err();
    assert_eq!(e, "speak HTTP 401 tenant_inactive");
    let (_fake, r) = relay_at(json!({ "error": "unauthorized", "reason": "unknown" }));
    let e = r.api("inbox", None).await.unwrap_err();
    assert!(e == "inbox HTTP 401 unauthorized" && !is_tenant_inactive(&e), "{e}");
}

#[test]
fn 只認後台給的代號_附的說明文字混不成停用() {
    assert!(is_tenant_inactive("account_bootstrap HTTP 403 tenant_inactive"));
    for e in ["send HTTP 400 bad_request:tenant_inactive", "send HTTP 401 unauthorized tenant_inactive", "tenant_inactive", "send HTTP 500 tenant_inactive", "send 連線失敗：tenant_inactive"] {
        assert!(!is_tenant_inactive(e), "{e}");
    }
    for (status, v) in [(403, paused()), (401, json!({ "error": "x", "code": "tenant_inactive" })), (401, json!({ "error": "unauthorized", "code": 1 })), (401, Value::Null)] {
        assert!(!key_tenant_inactive(status, &v), "{status} {v}");
    }
}

#[test]
fn 停用時每一處都說同一句_不叫人重新登入() {
    let paused = |action: &str| format!("{action} HTTP 401 tenant_inactive");
    for said in [
        device_rename_error(&paused("device_rename")),
        device_replace_error(&paused("device_replace")),
        device_web_error(&paused("device_web_sessions")),
        web_pin_error(&paused("device_web_pin_set")),
        crate::launch::launch_error_text(&paused("launch"), true),
        crate::launch::launch_cancel_error_text(&paused("launch_cancel"), true),
        crate::attach::explain(&paused("attach_init")),
        crate::view_remote::start_error_text(&paused("term_view_start"), crate::view_handshake::Scope::View).to_string(),
        crate::cli::caller::explain(paused("send")),
    ] {
        assert!(said.ends_with(TENANT_INACTIVE_TEXT), "{said}");
        assert!(!said.contains("重新登入") && !said.contains("移除"), "{said}");
    }
}
