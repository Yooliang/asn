//! #3211 的守門測試：同一批取走多筆、超過一小時上限時，回報的原因是切太多次，不是沒有同意。
use super::tests::{fake_server, switch_to_home, two_accounts};
use super::*;

#[tokio::test]
async fn 簽章_3211_同一批取走四筆_第四筆回報切太多次且不切_不是沒有同意() {
    const Q: [&str; 4] = [
        "32110011-2222-3333-4444-555555555555",
        "32110012-2222-3333-4444-555555555555",
        "32110013-2222-3333-4444-555555555555",
        "32110014-2222-3333-4444-555555555555",
    ];
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let rows = Q.iter().map(|id| json!({ "id": id, "requested_by": "P", "vendor": "claude", "email": "b@x.test", "signed": true })).collect();
    let (url, seen) = fake_server(rows);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    for _ in 0..4 {
        let p = pending(&relay, data.path()).await.unwrap();
        assert!(!p[0].needs_confirm, "取走當下還沒滿，都是免確認");
    }
    for id in &Q[..3] {
        let _ = apply_with(&relay, data.path(), id.to_string(), false, switch_to_home(home.path())).await;
    }
    let called = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let c2 = called.clone();
    let r = apply_with(&relay, data.path(), Q[3].into(), false, move |_: &str| {
        c2.store(true, std::sync::atomic::Ordering::SeqCst);
        Ok("x".into())
    })
    .await;
    assert_eq!(r.err().as_deref(), Some(RATE_LIMITED));
    assert!(!called.load(std::sync::atomic::Ordering::SeqCst), "第四筆不切");
    let sent: Vec<String> = seen.lock().unwrap().iter().filter(|r| r.contains("acct_switch_result") && r.contains(Q[3])).cloned().collect();
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert!(sent[0].contains(r#""status":"failed""#) && sent[0].contains(RATE_LIMITED) && !sent[0].contains("denied") && !sent[0].contains(DENIED_BY_USER), "{sent:?}");
    assert!(apply_with(&relay, data.path(), Q[3].into(), false, switch_to_home(home.path())).await.is_err(), "回報過就不能再憑編號套用");
}
