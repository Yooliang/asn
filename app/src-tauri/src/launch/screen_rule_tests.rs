use super::is_rule;

#[test]
fn rule_line_needs_ten_line_chars_from_end_to_end() {
    assert!(is_rule("────────────────────"));
    assert!(is_rule("  ╌╌╌╌╌▔▔▔▔▔  "));
    assert!(is_rule("▁▁▁▁▁▁▁▁▁▁"));
    assert!(!is_rule("─────────"));
    assert!(!is_rule("──────────────────── x"));
    assert!(!is_rule("x ────────────────────"));
    assert!(!is_rule(""));
    assert!(!is_rule("一般文字"));
}
