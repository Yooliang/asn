use super::*;

#[test]
fn _4072_帶本人證明的公鑰每個帳號傳一次() {
    assert!(!live::needs_signed_publish(None, None), "沒登入不傳");
    assert!(live::needs_signed_publish(None, Some("a@x.y")), "登入了要傳");
    assert!(!live::needs_signed_publish(Some("a@x.y"), Some("a@x.y")), "傳過不重傳");
    assert!(live::needs_signed_publish(Some("a@x.y"), Some("b@x.y")), "換帳號要再傳");
    assert!(!live::needs_signed_publish(Some("a@x.y"), None));
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    assert!(lib.contains("spawn(publish_signed_when_signed_in("), "啟動上傳公鑰時要一起排帶證明的上傳");
}

#[tokio::test]
async fn _4072_帶本人證明的上傳有帶簽章標頭_一般上傳沒有() {
    let (url, seen) = crate::relay::tests::fake_server_with(200, r#"{"ok":true}"#);
    let r = crate::relay::Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
    let d = tempfile::tempdir().unwrap();
    live::publish_signed(&r, d.path(), "USERTOKEN-123").await.unwrap();
    live::publish(&r, d.path()).await.unwrap();
    let s = seen.lock().unwrap();
    assert!(s.iter().all(|q| q.starts_with("POST /relay?action=device_key_publish")), "{}", s.len());
    assert!(s[0].to_lowercase().contains("x-asn-user: bearer usertoken-123"), "{}", s[0]);
    assert!(!s[1].to_lowercase().contains("x-asn-user"), "{}", s[1]);
}
