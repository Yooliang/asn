use super::*;
use super::ClaudeScreenKind as K;

fn cursor_moved() -> String {
    include_str!("../../../tests/fixtures/term-screens/claude-permission-bash.txt").replace("\r\n", "\n").replacen("❯ 1. Yes", "  1. Yes", 1).replacen("  4. No", "❯ 4. No", 1)
}

const NEW_MENU: &str = "● 上一段回覆的內容\n──────────────────────────────\n Choose how to continue\n\n ❯ 1. Keep going\n   2. Stop here\n   3. Switch to the paid plan\n\n Enter to confirm · Esc to cancel\n";

const NO_RULE: &str = "● 上一段回覆的內容\n\n Choose how to continue\n ❯ 1. Keep going\n   2. Stop here\n\n Enter to confirm · Esc to cancel\n";

fn pairs(text: &str) -> Vec<(u32, OptionKind)> {
    phone_options_full(&classify(text).expect("認得出是選單")).iter().map(|o| (o.n, o.kind)).collect()
}

#[test]
fn 認不出種類的編號選單_每一項都給對話框_點一下就送() {
    for (text, count) in [(cursor_moved(), 4), (NEW_MENU.to_string(), 3), (NO_RULE.to_string(), 2)] {
        let screen = classify(&text).expect("認得出是選單");
        assert_eq!(screen.kind, K::Attention, "{text}");
        assert!(goes_to_phone(status_code(screen.kind)));
        let want: Vec<(u32, OptionKind)> = (1..=count).map(|n| (n, OptionKind::Other)).collect();
        assert_eq!(pairs(&text), want, "{text}");
        assert!(phone_options(&screen, true).is_empty(), "舊手機不給按鈕");
    }
}

#[test]
fn 認不出的框只送框本身_不帶上面的對話() {
    let boxed = phone_text(NEW_MENU).expect("有框的文字");
    assert!(boxed.complete);
    assert!(boxed.text.starts_with(" Choose how to continue"), "{}", boxed.text);
    assert!(boxed.text.contains("3. Switch to the paid plan") && !boxed.text.contains('❯'), "{}", boxed.text);
    let bare = phone_text(NO_RULE).expect("沒有分隔線也有框的文字");
    assert!(bare.text.starts_with(" Choose how to continue"), "{}", bare.text);
    let permission = phone_text(&cursor_moved()).expect("游標移開的權限框");
    assert!(permission.text.contains("Do you want to proceed?"), "{}", permission.text);
}

#[test]
fn 沒有編號_兩個游標_引用的提問_都不給按鈕() {
    let unnumbered = "──────────────────────────────\n Pick one\n\n ❯ Keep going\n   Stop here\n";
    let two_cursors = NEW_MENU.replace("   2. Stop here", " ❯ 2. Stop here");
    let echo = include_str!("../../../tests/fixtures/term-screens/claude-firstrun-theme.txt").replace("\r\n", "\n").replace("Let's get started.", "");
    for text in [unnumbered.to_string(), two_cursors, echo] {
        let Some(screen) = classify(&text) else { continue };
        if screen.kind == K::Attention && !screen.pickable {
            assert!(phone_options_full(&screen).is_empty(), "{text}");
            assert!(phone_text(&text).is_none(), "{text}");
        }
    }
    assert!(!classify(unnumbered).expect("沒有編號的選單").pickable);
    assert!(!classify(&NEW_MENU.replace("   2. Stop here", " ❯ 2. Stop here")).expect("兩個游標").pickable);
}
