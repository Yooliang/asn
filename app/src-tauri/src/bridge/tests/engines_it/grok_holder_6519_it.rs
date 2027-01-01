use super::*;

#[tokio::test]
async fn _6519_對話有背景夥伴在用_關閉那位以後還是擋_移除以後放行() {
    let state = tempfile::tempdir().unwrap();
    let (h, admin, who) = rename_rig(&state, vec![]).await;
    assert_eq!(admin.session_holder("sess-grok1").as_ref(), Some(&who));
    let (a, w) = (admin.clone(), who.clone());
    tokio::task::spawn_blocking(move || a.stop(&w)).await.unwrap().unwrap();
    assert_eq!(admin.session_holder("sess-grok1").as_ref(), Some(&who), "重開 ASN 它會載入同一段對話");
    remove_blocking(&admin, &who).await.unwrap();
    assert_eq!(admin.session_holder("sess-grok1"), None);
    h.set.stop();
}
