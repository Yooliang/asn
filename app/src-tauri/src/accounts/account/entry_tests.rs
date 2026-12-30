use super::*;
use crate::relay::entry_tests::{leaked_entry, server, BACKEND_429, CF_1027, OK};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

#[tokio::test]
async fn _4528_帳號呼叫走備援時打到備援_入口壞了會記成走備援() {
    let (ph, fh) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let primary = server(CF_1027, Arc::new(std::sync::Mutex::new(vec![])), ph.clone());
    let fallback = server(OK, Arc::new(std::sync::Mutex::new(vec![])), fh.clone());
    let e = leaked_entry(&primary, &fallback);
    let client = reqwest::Client::new();
    let res = super::call_via(e, None, &client, &primary, "t", "cloud_node_list", None, json!({})).await;
    assert!(res.is_err(), "這一次打到壞的入口");
    assert!(e.on_fallback(), "入口壞了要記成走備援");
    super::call_via(e, None, &client, &primary, "t", "cloud_node_list", None, json!({})).await.expect("下一次打到備援");
    assert_eq!((ph.load(Ordering::SeqCst), fh.load(Ordering::SeqCst)), (1, 1));
}

#[tokio::test]
async fn _4528_帳號呼叫遇到後台自己的_429_不記成走備援() {
    let ph = Arc::new(AtomicUsize::new(0));
    let primary = server(BACKEND_429, Arc::new(std::sync::Mutex::new(vec![])), ph);
    let e = leaked_entry(&primary, "http://127.0.0.1:9/relay");
    let _ = super::call_via(e, None, &reqwest::Client::new(), &primary, "t", "cloud_node_list", None, json!({})).await;
    assert!(!e.on_fallback());
}

#[test]
fn _4528_登入網址走備援時回備援的主機() {
    let e = leaked_entry("http://127.0.0.1:1/relay", "http://127.0.0.1:2/other");
    let c = super::Ctx { client: reqwest::Client::new(), relay_url: "http://127.0.0.1:1/relay".into(), anon: "a".into() };
    assert_eq!(c.auth_base_via(e), "http://127.0.0.1:1");
    e.mark_broken("http://127.0.0.1:1/relay", "測試");
    assert_eq!(c.auth_base_via(e), "http://127.0.0.1:2");
}


#[tokio::test]
async fn _8148_回的不是後台的內容_代碼是_200_也不當成功() {
    let client = reqwest::Client::new();
    let ask = |body: &'static str| {
        let b = crate::cli::testsupport::Fake::start(move |_, _| crate::cli::testsupport::Resp { status: 200, ctype: "text/html", body: body.into() });
        let client = client.clone();
        async move { call(&client, &b.url(), "t", "cloud_node_revoke", None, json!({})).await }
    };
    for page in ["<!doctype html><title>Blocked</title>", ""] {
        let e = ask(page).await.unwrap_err();
        assert_eq!((e.code.as_str(), e.text.as_str()), ("", "連不上後台，請檢查網路"));
        assert_eq!(claim_outcome(Err(e)).state, "pending", "不能說這台電腦已連到帳號");
    }
    assert_eq!(ask(r#"{"ok":true}"#).await.unwrap(), json!({ "ok": true }));
}
