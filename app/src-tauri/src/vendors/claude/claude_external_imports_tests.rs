use super::*;

const SCREEN: &str = include_str!("../../../tests/fixtures/term-screens/claude-external-imports.txt");
const TRUST: &str = include_str!("../../../tests/fixtures/term-screens/claude-trust-folder.txt");
const RESUME: &str = include_str!("../../../tests/fixtures/term-screens/claude-resume-picker.txt");
const MODEL_TEXT: &str = include_str!("../../../tests/fixtures/term-screens/claude-lookalike-model-text.txt");

fn kind_of(text: &str) -> Option<ClaudeScreenKind> {
    classify(text).map(|s| s.kind)
}

#[test]
fn 真畫面_認成匯入資料夾外的檔_游標在不允許_不給代答的選項() {
    let s = classify(SCREEN).expect("認得出");
    assert_eq!(s.kind, ClaudeScreenKind::ExternalImports);
    assert_eq!(status_code(s.kind), "external_imports");
    assert_eq!((s.cursor, s.allow_once, s.deny, s.pickable), (0, None, None, false));
    let labels: Vec<&str> = s.options.iter().map(|o| o.label.as_str()).collect();
    assert_eq!(labels, ["No, disable external imports", "Yes, allow external imports"]);
}

#[test]
fn 只通知不代答_不上手機的選項也不進視窗代答() {
    let s = classify(SCREEN).unwrap();
    assert!(phone_options(&s, true).is_empty());
    assert!(phone_text(SCREEN).is_none());
    assert!(!goes_to_phone("external_imports"));
    assert!(!goes_to_window_ask("external_imports"));
}

#[test]
fn 長得像的畫面不算_缺標題_標題在回覆裡_游標在允許_第三個選項() {
    let no_title = SCREEN.replace("Allow external CLAUDE.md file imports?", "Allow something else");
    assert_ne!(kind_of(&no_title), Some(ClaudeScreenKind::ExternalImports));
    let quoted = format!("● 它問的是：\n  Allow external CLAUDE.md file imports?\n\n{}", MODEL_TEXT.replace("Quick safety check", "x"));
    assert_ne!(kind_of(&quoted), Some(ClaudeScreenKind::ExternalImports));
    let lower_title = SCREEN.replace("  Allow external CLAUDE.md file imports?\n\n", "  Note: Allow external CLAUDE.md file imports?\n\n");
    assert_ne!(kind_of(&lower_title), Some(ClaudeScreenKind::ExternalImports));
    let three = SCREEN.replace("    Yes, allow external imports\n", "    Yes, allow external imports\n    Maybe\n");
    assert_ne!(kind_of(&three), Some(ClaudeScreenKind::ExternalImports));
    let numbered = SCREEN.replace("❯ No, disable", "❯ 1. No, disable").replace("    Yes, allow", "  2. Yes, allow");
    assert_ne!(kind_of(&numbered), Some(ClaudeScreenKind::ExternalImports));
    assert_eq!(kind_of(TRUST), Some(ClaudeScreenKind::TrustFolder));
    assert_ne!(kind_of(RESUME), Some(ClaudeScreenKind::ExternalImports));
}

#[test]
fn 游標在允許那一項_一樣認得_游標位置照實回報() {
    let moved = SCREEN.replace("❯ No, disable", "  No, disable").replace("    Yes, allow", "  ❯ Yes, allow");
    let s = classify(&moved).unwrap();
    assert_eq!((s.kind, s.cursor), (ClaudeScreenKind::ExternalImports, 1));
}
