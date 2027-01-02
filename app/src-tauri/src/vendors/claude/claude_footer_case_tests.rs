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

#[test]
fn 折行的頁尾下一行_大小寫不同都認得_沒有頁尾在上面或字不對就不認() {
    for (above, tail) in [
        ("Esc to cancel · Tab to amend", "ctrl+e to explain"),
        ("esc to cancel · tab to amend", "ctrl+e to explain"),
        ("esc to cancel", "TAB TO AMEND"),
        ("ENTER TO CONFIRM", "esc to cancel"),
        ("enter to select", "Esc To Cancel"),
    ] {
        let lines = ["問題", above, tail];
        assert!(is_footer_continuation(&lines, 2), "{above:?} 之後的 {tail:?} 要算頁尾折行");
    }
    assert!(!is_footer_continuation(&["問題", "一般的字", "tab to amend"], 2), "上一行不是頁尾");
    assert!(!is_footer_continuation(&["問題", "esc to cancel", "完全不相干的一句"], 2), "這一行沒有頁尾的字");
    assert!(!is_footer_continuation(&["esc to cancel", "tab to amend"], 0), "第一行沒有上一行");
    assert!(!is_footer_continuation(&["問題", "esc to cancel", "❯ tab to amend"], 2), "游標列不算折行");
}

mod input_footer {
    use super::super::input::empty_prompt;

    const RULE: &str = "────────────────────────────────────────";
    const FOOTER: &str = "  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← 1 agent";

    fn screen(extra: &str) -> String {
        let footer = if extra.is_empty() { FOOTER.to_string() } else { format!("{FOOTER}\r\n{extra}") };
        ["● 假的回覆\r\n", RULE, "❯\u{a0}", RULE, footer.as_str(), ""].join("\r\n")
    }

    fn empty(screen: &str) -> bool {
        let row = screen.lines().position(|l| l.contains('❯')).unwrap() as i64;
        empty_prompt(screen, 2, row)
    }

    #[test]
    fn 輸入框底下有選單頁尾_大小寫不同都不當成輸入框_沒有頁尾才是空框() {
        assert!(empty(&screen("")));
        assert!(empty(&screen("esc to quit")), "不是頁尾的字不擋");
        for footer in ["Esc to cancel", "esc to cancel", "ENTER TO CONFIRM", "enter to select"] {
            assert!(!empty(&screen(footer)), "{footer}：底下是選單頁尾，不是輸入框");
        }
    }
}
