use super::tests::{codex, fake_server};
use super::*;
use crate::codex_library::tests::Here;

#[test]
fn _1917_codex_存著的帳號一起回報_使用中的不重複_舊後台的退路不帶() {
    use crate::codex_library::CodexAccount;
    let saved = |email: &str| CodexAccount { email: email.into(), plan: "plus".into(), current: false };
    let sent = |login: Option<&CodexLogin>, saved: &[CodexAccount]| {
        let groups = [crate::claude_report::report_rows(&[], &Default::default()), crate::codex_report::report_rows(login, &[], saved)];
        every_attempt(&groups, &Default::default(), vec![])
    };
    let out = sent(Some(&codex("me@x.test", "pro", "chatgpt")), &[saved("b@x.test"), saved("me@x.test")]);
    assert_eq!(out[0]["accounts"], json!([{ "vendor": "codex", "email": "me@x.test", "plan": "pro", "current": true }, { "vendor": "codex", "email": "b@x.test", "plan": "plus", "current": false }]));
    assert_eq!(out.last().unwrap()["accounts"], json!([]), "只認 Claude 的舊後台那一份不帶");
    let many: Vec<CodexAccount> = (0..30).map(|i| saved(&format!("n{i}@x.test"))).collect();
    let only_saved = sent(None, &many);
    assert_eq!(only_saved[0]["accounts"].as_array().unwrap().len(), 5);
}

#[test]
fn _9536_codex_額度最多回報四個視窗() {
    let windows: Vec<Value> = (0..6).map(|i| json!({ "name": format!("w{i}"), "left_pct": i })).collect();
    let got = crate::codex_report::report_rows(Some(&codex("me@x.test", "pro", "chatgpt")), &windows, &[]);
    assert_eq!(got.rows[0]["windows"], json!(windows[..4]));
}

#[test]
fn _9536_整台電腦一起回報_各家照固定順序排() {
    let d = tempfile::tempdir().unwrap();
    let homes = machine::Homes { home: d.path().into(), claude: d.path().into(), claude_env: None };
    let order: Vec<_> = crate::vendor_rows::all(&[], &homes, d.path(), false).iter().map(|g| g.vendor).collect();
    assert_eq!(order, ["claude", "codex", "grok", "gemini", "minimax"]);
}

#[test]
fn _1917_codex_別台送來的切換_入口開了才收() {
    let row = json!({ "id": "11111111-1111-4111-8111-111111111111", "requested_by": "H", "vendor": "codex", "email": "b@x.test" });
    for on in [false, true] {
        crate::launch::codex_open::desk::TEST_MANAGE.set(Some(on));
        assert_eq!(parse_pending(&row).is_ok(), on);
        assert_eq!(row_vendor(&row) == "codex", on);
    }
    crate::launch::codex_open::desk::TEST_MANAGE.set(None);
}

#[test]
fn _1917_存檔裡認不得的廠牌_不當成_claude_讀回來() {
    let d = tempfile::tempdir().unwrap();
    let row = |id: &str, vendor: &str| json!({ "id": id, "email": "b@x.test", "by": "P", "signed": true, "vendor": vendor, "at": crate::heartbeat::now_ms() });
    let (odd, known) = ("e1111111-2222-3333-4444-555555555555", "e2222222-2222-3333-4444-555555555555");
    std::fs::write(taken_path(d.path()), json!([row(odd, "someday"), row(known, "grok")]).to_string()).unwrap();
    assert_eq!(taken_restore(d.path()).into_iter().map(|r| r.0).collect::<Vec<_>>(), [known]);
}

#[tokio::test]
async fn _1917_codex_別台送來的切換_走到_codex_的帳號庫() {
    const ID: &str = "19170001-2222-3333-4444-555555555555";
    let here = Here::with(&["b@x.test", "a@x.test"]);
    let data = tempfile::tempdir().unwrap();
    let (url, seen) = fake_server(vec![json!({ "id": ID, "requested_by": "H", "vendor": "codex", "email": "b@x.test", "signed": true })]);
    let relay = std::sync::Arc::new(Relay::new(url, "k".into(), "W".into(), "W-ASN".into()));
    incoming_round(&relay, data.path(), local_switch_of, ASK_NO_SCREEN, &Mutex::new(String::new()), &|_| {}, &|| {}, &|| true).await.unwrap();
    let off = crate::i18n::fixed("zh-Hant", "codex_account.off");
    assert!(seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(ID) && r.contains(off)), "{seen:?}");
    assert_eq!(here.signed_in(), "a@x.test");
    local_switch_of("codex")("b@x.test").unwrap();
    assert_eq!(here.signed_in(), "b@x.test");
}

#[tokio::test]
async fn _1917_codex_回報真的帶上這台存著的帳號_入口沒開就不帶() {
    let (_here, data) = (Here::with(&["b@x.test", "a@x.test"]), tempfile::tempdir().unwrap());
    for on in [true, false] {
        crate::launch::codex_open::desk::TEST_MANAGE.set(Some(on));
        let (url, seen) = fake_server(vec![]);
        let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
        report(&relay, &[crate::codex_report::read(data.path(), data.path(), 0)], vec![], &|_| {}).await.unwrap();
        let sent = seen.lock().unwrap().iter().find(|r| r.contains("acct_report")).cloned().unwrap();
        assert!(sent.contains("a@x.test") == on && sent.contains("b@x.test") == on && !sent.contains("FAKE"), "{sent}");
    }
}
