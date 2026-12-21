use super::*;

const FIXTURES: [&str; 8] = [
    "claude-permission-bash.txt",
    "claude-permission-write.txt",
    "claude-permission-long-bash.txt",
    "claude-permission-scrolled-more-lines.txt",
    "claude-trust-folder.txt",
    "claude-limit-menu.real.txt",
    "claude-ask-user-question.txt",
    "claude-bypass-warning.synthetic.txt",
];

fn fixture(file: &str) -> String {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/term-screens/");
    std::fs::read_to_string(format!("{dir}{file}")).unwrap().replace("\r\n", "\n")
}

fn lowercase_footers(text: &str) -> (String, usize) {
    let mut changed = 0;
    let lines: Vec<String> = text
        .lines()
        .map(|l| {
            if is_footer_line(l.trim()) {
                changed += 1;
                l.to_ascii_lowercase()
            } else {
                l.to_string()
            }
        })
        .collect();
    (lines.join("\n"), changed)
}

#[test]
fn 頁尾改成小寫_權限框_額度選單_信任資料夾_問答框照樣認得_結果和大寫版一樣() {
    for file in FIXTURES {
        let text = fixture(file);
        let (low, changed) = lowercase_footers(&text);
        assert!(changed > 0, "{file}：樣本裡找不到可以改小寫的頁尾，測試沒有意義");
        assert_ne!(low, text, "{file}");
        let upper = classify(&text);
        assert!(upper.is_some(), "{file}：大寫版本來就該認得");
        assert_eq!(classify(&low), upper, "{file}：頁尾小寫之後判斷結果要和大寫一樣");
    }
}

#[test]
fn 頁尾換字或不是頁尾_小寫也不認() {
    let text = fixture("claude-ask-user-question.txt");
    let (low, _) = lowercase_footers(&text);
    let changed = low.replace("esc to cancel", "esc to quit");
    assert_ne!(low, changed);
    assert_ne!(classify(&changed), classify(&low), "頁尾換字不能還是同一個判斷");
    assert!(starts_with_ci("esc to cancel · tab to amend", "Esc to cancel"));
    assert!(!starts_with_ci("press esc to cancel", "Esc to cancel"));
    assert!(!starts_with_ci("esc", "Esc to cancel"));
    assert!(!starts_with_ci("────────────", "Esc to cancel"));
}
