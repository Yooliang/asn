//! #2439 ③：信任資料夾、略過權限警告、換帳號給本人看什麼；認不準、看不全就不給按鈕。
use super::*;
use ClaudeScreenKind as K;

fn trust() -> String {
    include_str!("../../../tests/fixtures/term-screens/claude-trust-folder.txt").replace("\r\n", "\n")
}
fn bypass() -> String {
    include_str!("../../../tests/fixtures/term-screens/claude-bypass-warning.synthetic.txt").replace("\r\n", "\n")
}
fn account() -> String {
    include_str!("../../../tests/fixtures/other-account/claude-other-account-menu.synthetic.txt").replace("\r\n", "\n")
}

#[test]
fn 三種畫面都傳到手機_舊版手機一顆按鈕都沒有_每一項都要按住() {
    for (screen, kind, count) in [(trust(), K::TrustFolder, 2), (bypass(), K::BypassWarning, 2), (account(), K::OtherAccount, 4)] {
        let s = classify(&screen).unwrap();
        assert_eq!(s.kind, kind);
        assert!(goes_to_phone(status_code(s.kind)), "{kind:?}");
        assert!(phone_options(&s, true).is_empty(), "{kind:?}：舊版手機沒有「按住」");
        let full = phone_options_full(&s);
        assert_eq!(full.len(), count, "{kind:?}");
        assert!(full.iter().all(|o| option_kind_code(o.kind) == "allow_always"), "{kind:?}：{full:?}");
        assert!(phone_text(&screen).unwrap().complete, "{kind:?}");
    }
}

#[test]
fn 框的開頭句捲出畫面_或字被收掉_就不出框() {
    for (screen, head, kind) in [(trust(), "Accessing workspace:", K::TrustFolder), (bypass(), "WARNING: Claude Code running", K::BypassWarning)] {
        let scrolled = screen.replace(head, "");
        assert_eq!(classify(&scrolled).map(|s| s.kind), Some(kind), "還認得是哪一種");
        assert_eq!(phone_text(&scrolled), None, "{kind:?}：本人看不到全部");
    }
    let cut = trust().replace(r"<scratch>\trustdir", "…");
    assert_eq!(phone_text(&cut), None, "路徑被收掉不能讓人照著按");
}

#[test]
fn 對不上就不給按鈕() {
    // 略過權限警告不是剛好兩項
    let three = bypass().replace("   2. Yes, I accept", "   2. Yes, I accept\n   3. Maybe later");
    let s = classify(&three).unwrap();
    assert_eq!(s.kind, K::BypassWarning);
    assert!(phone_options_full(&s).is_empty());
    // 信任資料夾少了固定那句：不當成信任框
    let unknown = trust().replace("Quick safety check", "Quick check");
    let s = classify(&unknown);
    assert!(s.as_ref().is_none_or(|s| s.kind != K::TrustFolder && phone_options_full(s).is_empty()), "{s:?}");
    // 換帳號的標題不同
    let other = account().replace("This session belongs to another account", "This session belongs to another team");
    assert!(classify(&other).is_none_or(|s| s.kind != K::OtherAccount));
}
