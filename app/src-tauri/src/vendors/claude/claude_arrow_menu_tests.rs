use super::*;

const SETUP: &str = include_str!("../../../tests/fixtures/term-screens/claude-auto-mode-setup-save.txt");

fn pairs(text: &str) -> Vec<(u32, String, OptionKind)> {
    phone_options_full(&classify(text).expect("認得出是選單")).iter().map(|o| (o.n, o.label.clone(), o.kind)).collect()
}

#[test]
fn 認不出的上下選單_每一列拆成一顆按鈕_不自動按() {
    let screen = classify(SETUP).expect("認得出是選單");
    assert_eq!(screen.kind, ClaudeScreenKind::Attention);
    assert!(screen.pickable && screen.arrows && picks_by_arrows(&screen));
    assert_eq!(screen.cursor, 0);
    assert_eq!(pairs(SETUP), vec![(1, "Looks good — save it".to_string(), OptionKind::AllowAlways), (2, "Discard and exit".to_string(), OptionKind::AllowAlways)]);
    assert!(phone_options(&screen, true).is_empty(), "舊手機不給按鈕");
    assert!(!needs_arrows(&screen), "自動送鍵那一條不碰它");
}

#[test]
fn 游標在第二列也一樣_框文字不帶游標() {
    let moved = SETUP.replace("❯ Looks good — save it\n  Discard and exit", "  Looks good — save it\n❯ Discard and exit");
    let screen = classify(&moved).expect("認得出是選單");
    assert!(screen.arrows && screen.cursor == 1, "{screen:?}");
    let boxed = phone_text(&moved).expect("有框的文字");
    assert!(boxed.text.contains("Looks good — save it") && boxed.text.contains("Discard and exit") && !boxed.text.contains('❯'), "{}", boxed.text);
    assert!(boxed.text.contains("36 more lines"), "還有選項要往上看的提示照帶：{}", boxed.text);
    assert!(!boxed.complete, "沒顯示全，標成不完整");
}

#[test]
fn 沒有確認頁尾_或游標列不只一個_不給按鈕() {
    let no_footer = SETUP.replace("enter to confirm · esc to cancel\n", "");
    assert!(!classify(&no_footer).is_some_and(|s| s.arrows));
    let two = SETUP.replace("  Discard and exit", "❯ Discard and exit");
    assert!(!classify(&two).is_some_and(|s| s.arrows));
    let lone = "Pick one\n\n❯ Only choice\nenter to confirm · esc to cancel\n";
    assert!(!classify(lone).is_some_and(|s| s.arrows));
}

#[test]
fn 已認得的選單與一般畫面不變成上下選單() {
    for text in [
        include_str!("../../../tests/fixtures/term-screens/claude-trust-folder.txt"),
        include_str!("../../../tests/fixtures/term-screens/claude-idle-after-reply.txt"),
        include_str!("../../../tests/fixtures/term-screens/claude-model-picker.txt"),
        include_str!("../../../tests/fixtures/term-screens/claude-resume-picker.txt"),
        include_str!("../../../tests/fixtures/term-screens/claude-external-imports.txt"),
    ] {
        let text = text.replace("\r\n", "\n");
        assert!(!classify(&text).is_some_and(|s| s.arrows), "{text}");
    }
}

#[test]
fn 上下選單的每顆都要按住_有編號的不認得選單照舊點一下() {
    let numbered = "● 上一段回覆的內容\n──────────────────────────────\n Choose how to continue\n\n ❯ 1. Keep going\n   2. Stop here\n\n Enter to confirm · Esc to cancel\n";
    let kinds: Vec<OptionKind> = phone_options_full(&classify(numbered).expect("認得出是選單")).iter().map(|o| o.kind).collect();
    assert_eq!(kinds, vec![OptionKind::Other, OptionKind::Other]);
    let lookalike = "Security guide\n\n❯ No, leave\n  Yes, I trust it\n\nEnter to confirm · Esc to cancel\n";
    let screen = classify(lookalike).expect("像信任框但字不同");
    assert!(screen.arrows && phone_options_full(&screen).iter().all(|o| o.kind == OptionKind::AllowAlways), "{screen:?}");
}

#[test]
fn 匯入框與略過權限框改了標題_固定選項字還在_仍不給按鈕() {
    let imports = include_str!("../../../tests/fixtures/term-screens/claude-external-imports.txt").replace("\r\n", "\n").replace("Allow external CLAUDE.md file imports?", "Allow something else?");
    assert!(classify(&imports).is_some_and(|s| s.kind == ClaudeScreenKind::Attention && !s.arrows && !s.pickable), "{imports}");
    let bypass = "Another mode\n\n❯ No, leave\n  Yes, I accept\n\nEnter to confirm · Esc to cancel\n";
    assert!(!classify(bypass).is_some_and(|s| s.arrows), "{bypass}");
}

#[test]
fn 有編號的選單不算上下選單() {
    let numbered = "● 上一段回覆的內容\n──────────────────────────────\n Choose how to continue\n\n ❯ 1. Keep going\n   2. Stop here\n\n Enter to confirm · Esc to cancel\n";
    let screen = classify(numbered).expect("認得出是選單");
    assert!(screen.pickable && !screen.arrows && !picks_by_arrows(&screen));
}
