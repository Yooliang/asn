use super::tests::fake_server;
use super::*;
use crate::minimax_accounts::tests::Here;

fn sent_by(groups: &[VendorRows]) -> Vec<Value> {
    every_attempt(groups, &Default::default(), vec![])
}

#[test]
fn _9272_minimax_存著的帳號一起回報_舊後台的退路不帶() {
    let row = |email: &str, current: bool| json!({ "vendor": "minimax", "email": email, "plan": "", "current": current });
    let groups = |mine| [crate::claude_report::report_rows(&[], &Default::default()), mine];
    let here = Here::two();
    let out = sent_by(&groups(crate::minimax_report::read()));
    assert_eq!(out[0]["accounts"], json!([row("b@x.test", true), row("a@x.test", false)]));
    assert_eq!(out.last().unwrap()["accounts"], json!([]));
    drop(here);
    assert_eq!(sent_by(&groups(crate::minimax_report::read()))[0]["accounts"], json!([]), "開關沒開就不帶");
}

#[test]
fn _9272_minimax_別台送來的切換_開關開了才收() {
    let row = json!({ "id": "11111111-1111-4111-8111-111111111111", "requested_by": "H", "vendor": "minimax", "email": "a@x.test" });
    assert_eq!(parse_pending(&row), Err(trust::VENDOR_WHY.into()));
    let _here = Here::two();
    assert!(parse_pending(&row).is_ok());
    assert_eq!(row_vendor(&row), "minimax");
}

#[tokio::test]
async fn _9272_minimax_別台送來的切換_走到_minimax_的帳號庫() {
    const ID: &str = "92720001-2222-3333-4444-555555555555";
    let here = Here::two();
    let data = tempfile::tempdir().unwrap();
    let (url, seen) = fake_server(vec![json!({ "id": ID, "requested_by": "H", "vendor": "minimax", "email": "a@x.test", "signed": true })]);
    let relay = std::sync::Arc::new(Relay::new(url, "k".into(), "W".into(), "W-ASN".into()));
    incoming_round(&relay, data.path(), local_switch_of, ASK_NO_SCREEN, &Mutex::new(String::new()), &|_| {}, &|| {}, &|| true).await.unwrap();
    let off = crate::i18n::fixed("zh-Hant", "minimax_account.off");
    assert!(seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(ID) && r.contains(off)), "{seen:?}");
    assert_eq!(here.signed_in().as_deref(), Some("b@x.test"));
    local_switch_of("minimax")("a@x.test").unwrap();
    assert_eq!(here.signed_in().as_deref(), Some("a@x.test"));
}
