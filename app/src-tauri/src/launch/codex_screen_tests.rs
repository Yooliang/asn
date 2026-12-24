use super::*;
use crate::launch::claude_screen;

fn sample(file: &str) -> String {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/term-screens/");
    std::fs::read_to_string(format!("{dir}{file}.synthetic.txt")).unwrap().replace("\r\n", "\n")
}

const TELL: &str = "No, and tell Codex what to do differently (esc)";

fn shown(file: &str) -> (String, Vec<String>, u32, Vec<u32>) {
    let a = approval(&sample(file)).unwrap_or_else(|| panic!("{file} 要認得"));
    assert!(a.options.iter().zip(1..).all(|(o, n)| o.n == n), "{file}");
    let typed = a.options.iter().filter(|o| o.needs_text).map(|o| o.n).collect();
    (a.question, a.options.into_iter().map(|o| o.label).collect(), a.cursor, typed)
}

#[test]
fn _6434_五種核准畫面都認得_選項數與文字逐字相同_要打字的那一項標出來() {
    let cases: [(&str, &str, &[&str], &[u32]); 5] = [
        ("codex-approval-exec", "Would you like to run the following command?", &["Yes, proceed (y)", "Yes, and don't ask again for commands that start with `echo hello world` (p)", TELL], &[3]),
        ("codex-approval-edit", "Would you like to make the following edits?", &["Yes, proceed (y)", "Yes, and don't ask again for these files (a)", TELL], &[3]),
        ("codex-approval-network", "Do you want to approve network access to \"example.com\"?", &["Yes, just this once (y)", "Yes, and allow this host for this conversation (a)", "Yes, and allow this host in the future (p)", TELL], &[4]),
        ("codex-approval-permissions", "Would you like to grant these permissions?", &["Yes, grant these permissions for this turn (y)", "Yes, grant for this turn with strict auto review (r)", "Yes, grant these permissions for this session (a)", "No, continue without permissions (d)"], &[]),
        ("codex-approval-send-input", "Would you like to send input to terminal 42?", &["Yes, proceed (y)", TELL], &[2]),
    ];
    for (file, question, labels, typed) in cases {
        let got = shown(file);
        assert_eq!((got.0.as_str(), got.2), (question, 1), "{file}");
        assert_eq!(got.1, labels, "{file}");
        assert_eq!(got.3, typed, "{file}");
    }
}

#[test]
fn _6434_別條對話的核准_頁尾多一段也認得_窄視窗折行的選項接回一行() {
    assert_eq!(shown("codex-approval-other-thread").1, ["Yes, proceed (y)", TELL]);
    let narrow = shown("codex-approval-narrow");
    assert_eq!(narrow.0, "Would you like to run the following command?");
    assert_eq!((narrow.1, narrow.3), (vec!["Yes, proceed (y)".to_string(), TELL.to_string()], vec![2]));
}

#[test]
fn _6434_游標移到別項照樣認得_游標不見或有兩個就不認() {
    let text = sample("codex-approval-exec");
    let moved = text.replace("› 1. ", "  1. ").replace("  3. ", "› 3. ");
    assert_eq!(approval(&moved).map(|a| a.cursor), Some(3));
    assert_eq!(approval(&text.replace("› 1. ", "  1. ")), None);
    assert_eq!(approval(&text.replace("  3. ", "› 3. ")), None);
}

#[test]
fn _6434_少了提問_頁尾或中間的選項都不認_頁尾下面還有輸出也不認() {
    let text = sample("codex-approval-exec");
    let without = |part: &str| text.lines().filter(|l| !l.contains(part)).collect::<Vec<_>>().join("\n");
    for part in ["Would you like", "Press enter", "  2. "] {
        assert_eq!(approval(&without(part)), None, "少了 {part}");
    }
    for after in ["✔ You approved codex to run echo hello world this time", "› Summarize recent commits\n\n  GPT-5.6-Sol default · /tmp/project"] {
        assert_eq!(approval(&format!("{text}\n{after}\n")), None, "{after}");
    }
    assert!(approval(&format!("{text}\n\n   \n")).is_some(), "底下只有空白行照樣認得");
}

#[test]
fn _6434_一般輸出與別家的畫面一個都不認_核准畫面別家也不認() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/term-screens");
    let (mut others, mut approvals) = (0, 0);
    for file in std::fs::read_dir(dir).unwrap().filter_map(Result::ok) {
        let file = file.file_name().to_string_lossy().into_owned();
        if !file.ends_with(".txt") {
            continue;
        }
        let text = std::fs::read_to_string(format!("{dir}/{file}")).unwrap().replace("\r\n", "\n");
        if file.starts_with("codex-approval-") {
            approvals += 1;
            assert_eq!(claude_screen::classify(&text).map(|s| s.kind), None, "{file}");
        } else {
            others += 1;
            assert_eq!(approval(&text), None, "{file}");
        }
    }
    assert!(approvals >= 7 && others >= 40, "{approvals}／{others}");
}
