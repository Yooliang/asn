use super::in_plan_mode;

fn screen(footer: &str) -> String {
    let rule = "─".repeat(40);
    format!("● 好\n\n{rule}\n❯ \n{rule}\n  {footer}\n\n\n")
}

#[test]
fn _8036_最底下寫計畫模式才算() {
    for footer in ["⏸ plan mode on (shift+tab to cycle)", "⏸ plan mode on (shift+tab to cycle) · ← for agents", "⏸ plan mode on (shift+tab to cycle)\n  ↓ 1 agent"] {
        assert!(in_plan_mode(&screen(footer)), "{footer}");
    }
    for footer in ["⏵⏵ bypass permissions on (shift+tab to cycle)", "⏵⏵ auto mode on (shift+tab to cycle)", "⏸ manual mode on · ? for shortcuts", "說明裡提到 ⏸ plan mode on"] {
        assert!(!in_plan_mode(&screen(footer)), "{footer}");
    }
    assert!(!in_plan_mode(""));
    let talked = format!("⏸ plan mode on 是什麼\n{}", screen("⏵⏵ auto mode on (shift+tab to cycle)"));
    assert!(!in_plan_mode(&talked));
}
