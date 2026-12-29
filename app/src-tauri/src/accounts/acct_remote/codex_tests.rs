use super::tests::codex;
use super::*;

#[test]
fn _1917_codex_存著的帳號一起回報_使用中的不重複_舊後台的退路不帶() {
    use crate::codex_library::CodexAccount;
    let saved = |email: &str| CodexAccount { email: email.into(), plan: "plus".into(), current: false };
    let attempts = report_attempts(&[], Some(&codex("me@x.test", "pro", "chatgpt")), &HashMap::new(), &[], &[], &[]);
    let out = with_codex_saved(attempts, &[saved("b@x.test"), saved("me@x.test")]);
    assert_eq!(out[0]["accounts"], json!([{ "vendor": "codex", "email": "me@x.test", "plan": "pro", "current": true }, { "vendor": "codex", "email": "b@x.test", "plan": "plus", "current": false }]));
    assert_eq!(out.last().unwrap()["accounts"], json!([]), "只認 Claude 的舊後台那一份不帶");
    let many: Vec<CodexAccount> = (0..30).map(|i| saved(&format!("n{i}@x.test"))).collect();
    let only_saved = with_codex_saved(report_attempts(&[], None, &HashMap::new(), &[], &[], &[]), &many);
    assert_eq!(only_saved[0]["accounts"].as_array().unwrap().len(), 5);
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
