use super::*;
use ClaudeScreenKind as K;

const THEME: &str = include_str!("../../../tests/fixtures/claude-2.1.358/first-run-theme.txt");
const THEME_OLD: &str = include_str!("../../../tests/fixtures/term-screens/claude-firstrun-theme.txt");
const THEME_COMMAND: &str = include_str!("../../../tests/fixtures/claude-2.1.358/theme-command.txt");
const NOTES: &str = include_str!("../../../tests/fixtures/claude-2.1.358/first-run-notes.txt");
const BYPASS: &str = include_str!("../../../tests/fixtures/claude-2.1.358/bypass-warning.txt");

fn kind_of(text: &str) -> Option<K> {
    classify(text).map(|s| s.kind)
}

#[test]
fn _7993_第一次開的兩頁_手機有一顆繼續_點一下就好() {
    for text in [THEME, THEME_OLD, NOTES] {
        let s = classify(text).unwrap();
        assert_eq!((s.kind, s.cursor), (K::FirstRun, 0));
        assert_eq!((s.allow_once, s.deny, s.pickable), (None, None, false));
        assert_eq!(phone_options_full(&s), vec![FullOption { n: 1, label: "繼續".into(), kind: OptionKind::Other }]);
        assert!(goes_to_phone(status_code(s.kind)) && goes_to_window_ask(status_code(s.kind)));
    }
}

#[test]
fn _7993_選顏色那頁寫明會用哪一種() {
    let t = phone_text(THEME).unwrap();
    assert!(t.complete);
    assert_eq!(t.text, "這台電腦第一次用 Claude Code，先選畫面的顏色。\n按「繼續」就用「Auto (match terminal)」，之後可以在它的終端打 /theme 換。");
    assert!(phone_text(THEME_OLD).unwrap().text.contains("就用「Dark mode」"));
    let moved = THEME.replace("❯ ✔ Auto (match terminal)", "  ✔ Auto (match terminal)").replace("    Light mode\n", "❯   Light mode\n");
    assert_ne!(moved, THEME);
    assert!(phone_text(&moved).unwrap().text.contains("就用「Light mode」"), "本人在電腦上移過游標，照新的寫");
}

#[test]
fn _7993_視窗很矮_開頭捲出去了也認得選顏色那頁() {
    let short = include_str!("../../../tests/fixtures/claude-2.1.358/first-run-theme-short.txt");
    assert!(!short.contains("Let's get started."));
    assert_eq!(kind_of(short), Some(K::FirstRun));
    assert_eq!(phone_text(short), phone_text(THEME));
}

#[test]
fn _7993_安全說明整段都看得到_不帶歡迎圖() {
    let t = phone_text(NOTES).unwrap();
    assert!(t.complete);
    for line in ["看完它的安全說明再按「繼續」", "Security notes:", "Claude can make mistakes.", "review them, especially when running code.", "only use it with code you trust", "https://code.claude.com/docs/en/security"] {
        assert!(t.text.contains(line), "{line}：{}", t.text);
    }
    assert!(!t.text.contains("Welcome to Claude Code") && !t.text.contains("Press Enter"), "{}", t.text);
}

#[test]
fn _7993_不是第一次開的畫面不算() {
    assert_ne!(kind_of(THEME_COMMAND), Some(K::FirstRun), "自己打 /theme");
    assert_eq!(kind_of(BYPASS), Some(K::BypassWarning));
    let quoted = format!("● 第一次開會看到：\n{NOTES}");
    assert_ne!(kind_of(&quoted), Some(K::FirstRun), "夥伴講到這一頁");
    assert_ne!(kind_of(&THEME_OLD.replace("Let's get started.", "")), Some(K::FirstRun), "分不出是不是自己打的 /theme");
    assert_ne!(kind_of(&THEME.replace("Choose the text style", "Choose the font")), Some(K::FirstRun));
    assert_ne!(kind_of(&THEME.replace("    Dark mode\n", "❯   Dark mode\n")), Some(K::FirstRun), "兩個游標");
    assert_ne!(kind_of(&THEME.replace("❯ ✔ Auto (match terminal)", "❯ ✔")), Some(K::FirstRun), "看不到選的是哪一種");
    assert_ne!(kind_of(&NOTES.replace("Security notes:", "")), Some(K::FirstRun), "開頭捲出畫面，本人看不到全部");
    assert_ne!(kind_of(&NOTES.replace("Press Enter to continue", "Press Enter to continue\n more")), Some(K::FirstRun));
}

#[test]
fn _7993_真的略過權限警告_手機看得到整頁_兩項都要按住() {
    let s = classify(BYPASS).unwrap();
    let full = phone_options_full(&s);
    assert_eq!(full.iter().map(|o| (o.n, o.label.as_str(), o.kind)).collect::<Vec<_>>(), [(1, "No, exit", OptionKind::AllowAlways), (2, "Yes, I accept", OptionKind::AllowAlways)]);
    assert!(phone_text(BYPASS).unwrap().complete);
}
