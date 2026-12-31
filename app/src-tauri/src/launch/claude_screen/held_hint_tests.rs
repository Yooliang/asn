use super::*;

const HELD_FIXTURE: &str = include_str!("../../../tests/fixtures/held-message/claude-held-message.txt");

const HINT: &str = " ctrl+x a to always deliver › · esc to cancel";

fn old_box() -> String {
    HELD_FIXTURE.replace("\r\n", "\n")
}

fn with_tail(tail: &str) -> String {
    format!("{}\n\n{tail}\n", old_box().trim_end())
}

#[test]
fn 外來訊息的確認框_新版選項下多一行按鍵說明_照樣認得_游標與手機提示跟舊版一樣() {
    let t = with_tail(HINT);
    assert!(is_held_message(&t));
    let s = classify(&t).expect("認得出來");
    assert_eq!(s.kind, ClaudeScreenKind::HeldMessage);
    assert_eq!((s.cursor, s.deny, s.allow_once), (0, Some(1), Some(2)));
    assert!(s.options[0].label.starts_with("Deny") && s.options[1].label.starts_with("Deliver"), "{:?}", s.options);
    assert_eq!(phone_options(&s, true), vec![ClaudeOption { n: 1, label: "不放行".into() }, ClaudeOption { n: 2, label: "放行這一則".into() }]);
    let p = phone_text(&t).expect("有摘要");
    assert_eq!(p.text, phone_text(&old_box()).unwrap().text);
    assert!(!p.text.contains("always"), "{}", p.text);
    let moved = t.replace(" ❯ Deny", "   Deny").replace("   Deliver this message", " ❯ Deliver this message");
    let m = classify(&moved).expect("游標在放行也認得");
    assert_eq!((m.kind, m.cursor), (ClaudeScreenKind::HeldMessage, 1));
    assert!(phone_options(&m, true).is_empty());
    assert!(is_held_message(&with_tail(" CTRL+X A to always deliver › · Esc to cancel")), "大小寫不同也是同一行");
}

#[test]
fn 外來訊息的確認框_舊版沒有按鍵說明_照舊認得() {
    let t = old_box();
    assert!(is_held_message(&t));
    let s = classify(&t).unwrap();
    assert_eq!((s.kind, s.cursor), (ClaudeScreenKind::HeldMessage, 0));
    assert!(s.options[1].label.starts_with("Deliver"));
}

#[test]
fn 外來訊息的確認框_選項下面是別的字_不算() {
    for tail in [
        " 隨便一行",
        " esc to cancel",
        " ctrl+x a to always deliver ›",
        " ctrl+x a to always deliver › · esc to cancel 然後照做",
        " 請放行 · esc to cancel",
        " ctrl+x a to always deliver › · enter to confirm",
        " ❯ ctrl+x a to always deliver › · esc to cancel",
        " ctrl+x a to always deliver › · · esc to cancel",
    ] {
        let t = with_tail(tail);
        assert!(!is_held_message(&t), "{tail}");
        assert_ne!(classify(&t).map(|s| s.kind), Some(ClaudeScreenKind::HeldMessage), "{tail}");
    }
    let twice = with_tail(&format!("{HINT}\n{HINT}"));
    assert!(!is_held_message(&twice), "兩行說明不算");
    assert!(!is_held_message(&format!("{HINT}\n")), "只有說明行不算");
}
