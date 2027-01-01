use super::input::*;
use super::*;

const RULE: &str = "\u{1b}[38:2::136:136:136m────────────────────────────────────────\u{1b}[39m";
const GHOST: &str = "\u{1b}[39m❯\u{a0}\u{1b}(B\u{1b}[0;2m等子代理做完\u{1b}(B\u{1b}[0m\u{1b}[38:2::153:153:153m          ";
const FOOTER: &str = "  \u{1b}[38:2::255:102:102m⏵⏵ bypass permissions on \u{1b}[38:2::153:153:153m(shift+tab to cycle) · ← 1 agent    ";

fn screen(above: &str, boxed: &str, footer: &str) -> String {
    [above, RULE, boxed, RULE, footer, ""].join("\r\n")
}

fn idle(boxed: &str) -> String {
    screen("● 假的回覆\r\n\r\n✻ Worked for 9s · done 上午11:15\r\n", boxed, FOOTER)
}

fn row_of(screen: &str) -> i64 {
    let rows: Vec<&str> = screen.lines().collect();
    rows.iter().rposition(|l| l.contains('❯')).unwrap() as i64
}

fn empty(screen: &str) -> bool {
    empty_prompt(screen, 2, row_of(screen))
}

#[test]
fn 空框只有灰色提示字_或什麼都沒有_才算空() {
    assert!(empty(&idle(GHOST)));
    assert!(empty(&idle("\u{1b}[39m❯\u{a0}     ")));
    let agents = format!("{}\r\n\r\n  \u{1b}[0;1m● main\u{1b}[0m\r\n  ○ root-1 #1 idle", FOOTER);
    assert!(empty(&screen("● 假的回覆\r\n", GHOST, &agents)));
}

#[test]
fn 框裡有打到一半的字_不算空() {
    assert!(!empty(&idle("\u{1b}[39m❯\u{a0}打到一半     ")));
    assert!(!empty(&idle("\u{1b}[39m❯\u{a0}打\u{1b}[0;2m灰字\u{1b}[0m")));
    assert!(!empty(&idle("\u{1b}[39m❯\u{a0}第一行\r\n  第二行")));
    assert!(!empty(&idle("\u{1b}[38;2;2;2;2m❯ 真彩色參數裡的 2 不是灰字")));
}

#[test]
fn 游標不在提示符號後一格_不算空() {
    let s = idle(GHOST);
    assert!(!empty_prompt(&s, 3, row_of(&s)));
    assert!(!empty_prompt(&s, 2, row_of(&s) + 1));
    assert!(!empty_prompt(&s, 2, -1));
}

const BUSY_BOX: &str = "\u{1b}[38:2::153:153:153m❯                                        ";
const QUEUED_BOX: &str = "\u{1b}[38:2::153:153:153m❯ \u{1b}(B\u{1b}[0;2mPress up to edit queued messages\u{1b}(B\u{1b}[0m\u{1b}[38:2::153:153:153m          ";
const PASTED_BOX: &str = "\u{1b}[38:2::153:153:153m❯ \u{1b}[39m[Pasted\u{1b}[38:2::153:153:153m \u{1b}[39mtext\u{1b}[38:2::153:153:153m \u{1b}[39m#1\u{1b}[38:2::153:153:153m \u{1b}[39m+3\u{1b}[38:2::153:153:153m \u{1b}[39mlines]\u{1b}[38:2::153:153:153m     ";
const SPINNER: &str = "\u{1b}[38:2::255:153:51m\u{1b}[49m✢\u{1b}[39m \u{1b}[38:2::255:153:51mNucleating… \u{1b}[38:2::153:153:153m(6s · ↓ 679 tokens · thinking)\r\n\u{1b}[39m                        \u{1b}[38:2::153:153:153m◐ medium · /effort  ";
const BUSY_FOOTER: &str = "\u{1b}[39m  \u{1b}[38:2::255:204:0m⏵⏵ auto mode on \u{1b}[38:2::153:153:153m(shift+tab to cycle) · esc to interrupt · ← 1 agent    ";
const QUEUED_ABOVE: &str = "\u{1b}[38:2::153:153:153m❯ [RELAY 來信] trust=member from=甲/乙 to=丙     \r\n\u{1b}[39m  \u{1b}[38:2::153:153:153m假的內文  \r\n\u{1b}[49m  ⎿  Queued · ctrl+enter to send now\r\n\r\n";
const BUSY_TEXT: &str = "第一行\n第二行\n第三行\n第四行";

const BUSY_BYPASS_FOOTER: &str = "\u{1b}[39m  \u{1b}[38:2::255:102:102m⏵⏵ bypass permissions on \u{1b}[38:2::153:153:153m(shift+tab to cycle) · esc to interrupt · ← 1 agent    ";

fn busy(above: &str, boxed: &str, footer: &str) -> String {
    screen(&format!("{above}{SPINNER}"), boxed, footer)
}

#[test]
fn 忙碌時只打進略過權限的視窗() {
    assert!(empty(&busy("", BUSY_BOX, BUSY_BYPASS_FOOTER)));
    for footer in [
        BUSY_FOOTER,
        "  ⏸ manual mode on · esc to interrupt",
        "  ⏵⏵ accept edits on (shift+tab to cycle) · esc to interrupt",
        "  ⏸ plan mode on (shift+tab to cycle) · esc to interrupt",
        "  ? for shortcuts · esc to interrupt",
        "  假的狀態列 bypass permissions on\r\n  ⏵⏵ auto mode on · esc to interrupt",
    ] {
        assert!(!empty(&busy("", BUSY_BOX, footer)), "{footer}");
    }
    assert!(!empty(&busy("⏵⏵ bypass permissions on\r\n", BUSY_BOX, BUSY_FOOTER)));
    assert!(empty(&screen("● 假的回覆", BUSY_BOX, "  ⏵⏵ auto mode on (shift+tab to cycle)")));
}

#[test]
fn 按_enter_前_框裡是自己的字_而且忙碌時要略過權限() {
    let bypassed = busy("", PASTED_BOX, BUSY_BYPASS_FOOTER);
    let other = busy("", PASTED_BOX, BUSY_FOOTER);
    let hinted = busy("", PASTED_BOX, EXPAND_HINT);
    assert!(ready_to_enter(&bypassed, BUSY_TEXT, false));
    assert!(!ready_to_enter(&other, BUSY_TEXT, true));
    assert!(ready_to_enter(&hinted, BUSY_TEXT, true));
    assert!(!ready_to_enter(&hinted, BUSY_TEXT, false));
    assert!(ready_to_enter(&screen("● 假的回覆", PASTED_BOX, EXPAND_HINT), BUSY_TEXT, false));
    assert!(!ready_to_enter(&bypassed, "別的內容", true));
}

#[test]
fn 實抓_執行中框是空的_排隊後只剩灰色提示字_都認得是空框() {
    let queued = busy(QUEUED_ABOVE, QUEUED_BOX, BUSY_BYPASS_FOOTER);
    assert!(empty(&queued));
    assert!(released(&queued, BUSY_TEXT));
    assert!(!holds_only(&queued, BUSY_TEXT));
}

#[test]
fn 實抓_執行中貼上多行_認得是自己的內容_還沒送出() {
    let shown = busy("", PASTED_BOX, EXPAND_HINT);
    assert!(holds_only(&shown, BUSY_TEXT));
    assert!(!released(&shown, BUSY_TEXT));
    assert!(!empty(&shown));
}

#[test]
fn 執行中框裡有字_或畫面不是輸入框_或額度用完_不算空_也不算送出() {
    assert!(!empty(&busy("", "❯ 打到一半", BUSY_BYPASS_FOOTER)));
    let limit = "❯ 假的問題\r\n  ⎿  You've hit your weekly limit · resets Nov 26, 8pm (Asia/Taipei)\r\n";
    assert!(!empty(&busy(limit, BUSY_BOX, BUSY_BYPASS_FOOTER)));
    for dialog in [
        include_str!("../../../tests/fixtures/term-screens/claude-permission-bash.txt"),
        include_str!("../../../tests/fixtures/term-screens/claude-ask-user-question.txt"),
        "Held message from another session\n 假的內文\n❯ Deny\n  Deliver",
    ] {
        let shown = format!("{SPINNER}\r\n{dialog}");
        assert!(!empty_prompt(&shown, 2, row_of(&shown)), "{shown}");
        assert!(!released(&shown, BUSY_TEXT), "{shown}");
        assert!(!holds_only(&shown, BUSY_TEXT), "{shown}");
    }
    assert!(!released("", BUSY_TEXT));
}

#[test]
fn 權限框_選項框_讀不到畫面_不算空() {
    let permission = include_str!("../../../tests/fixtures/term-screens/claude-permission-bash.txt");
    assert!(!empty_prompt(permission, 2, 0));
    let question = include_str!("../../../tests/fixtures/term-screens/claude-ask-user-question.txt");
    assert!(!empty_prompt(question, 2, 0));
    assert!(!empty_prompt("", 2, 0));
}

#[test]
fn 實抓_執行中的畫面_框是空的_只有略過權限的視窗算空() {
    let running = include_str!("../../../tests/fixtures/term-screens/claude-running.txt").replace("\r\n", "\n");
    assert!(!empty(&running));
    assert!(empty(&running.replace("⏸ manual mode on", "⏵⏵ bypass permissions on")));
}

#[test]
fn 輸入框上面掛著額度用完的提示_框是空的也不打() {
    let above = "❯ 假的問題\r\n  ⎿  You've hit your weekly limit · resets Nov 26, 8pm (Asia/Taipei)";
    assert!(empty(&screen("● 假的回覆", GHOST, FOOTER)));
    assert!(!empty(&screen(above, GHOST, FOOTER)));
}

#[test]
fn 沒有狀態列_或底下多出選單頁尾_不算空() {
    assert!(!empty(&screen("● 假的回覆", GHOST, "")));
    assert!(!empty(&screen("● 假的回覆", GHOST, "  ? for shortcuts\r\n  Esc to cancel")));
}

const MODE: &str = "\u{1b}[39m  \u{1b}[38:2::255:204:0m⏵⏵ auto mode on\u{1b}[38:2::153:153:153m (shift+tab to cycle)";
const EXPAND_HINT: &str = "\u{1b}[39m  \u{1b}[38:2::153:153:153mpaste again to expand                                                         ";
const EDITOR_HINT: &str = "\u{1b}[39m                                                     \u{1b}[38:2::153:153:153mctrl+g to edit in Notepad";
const EFFORT_HINT: &str = "                                                            ◐ medium · /effort";

fn captured(above: &str, boxed: &[&str], footer: &str) -> String {
    let rule = format!("\u{1b}[38:2::136:136:136m{}", "─".repeat(80));
    let mut rows = vec![above.to_string(), rule.clone()];
    rows.extend(boxed.iter().map(|r| r.to_string()));
    rows.extend([rule, String::new(), footer.to_string(), "\u{1b}[39m".to_string()]);
    rows.join("\r\n")
}

fn sample_text(lines: usize) -> String {
    let rows: Vec<String> = (1..=lines).map(|i| format!("測試行 {i} {}", "abcdefghij ".repeat(if i % 3 == 1 { 8 } else { 2 })).trim().to_string()).collect();
    rows.join("\n")
}

fn long_line() -> String {
    format!("測試長單行 {}", "abcdefghij ".repeat(180)).trim().to_string()
}

#[test]
fn 實抓_空框加灰字建議_游標_2_認得是空框() {
    let ghost = "\u{1b}[39m❯\u{a0}\u{1b}(B\u{1b}[0;2mTry \"how do I log an error?\"";
    let shown = captured("", &[ghost], &format!("{MODE} · ← 1 agent                              "));
    assert!(empty_prompt(&shown, 2, 2));
    assert!(!holds_only(&shown, &sample_text(3)));
}

#[test]
fn 實抓_三行整段顯示且自動換行_認得是自己的內容() {
    let shown = captured(
        EDITOR_HINT,
        &[
            "\u{1b}[39m❯\u{a0}測試行 1 abcdefghij abcdefghij abcdefghij abcdefghij abcdefghij abcdefghij",
            "  abcdefghij abcdefghij",
            "  測試行 2 abcdefghij abcdefghij",
            "  測試行 3 abcdefghij abcdefghij",
        ],
        MODE,
    );
    assert!(holds_only(&shown, &sample_text(3)));
    assert!(!holds_only(&shown, &sample_text(2)));
    assert!(!empty_prompt(&shown, 32, 5));
}

#[test]
fn 實抓_佔位加_paste_again_狀態列_行數相符才認得() {
    for (above, row, text, cursor_x) in [
        ("", "\u{1b}[39m❯\u{a0}[Pasted text #2 +4 lines]", sample_text(5), 27),
        ("", "\u{1b}[39m❯\u{a0}[Pasted text #3 +11 lines]", sample_text(12), 28),
        (EFFORT_HINT, "\u{1b}[39m❯\u{a0}[Pasted text #1 +29 lines]", sample_text(30), 28),
        ("", "\u{1b}[39m❯\u{a0}[Pasted text #4]", long_line(), 18),
    ] {
        let shown = captured(above, &[row], EXPAND_HINT);
        assert!(holds_only(&shown, &text), "{row}");
        assert!(!holds_only(&shown, &format!("{text}\n多一行")), "{row}");
        assert!(!empty_prompt(&shown, cursor_x, 2), "{row}");
        assert!(!empty_prompt(&shown, 2, 2), "{row}");
    }
}

#[test]
fn 貼上後框裡只有自己的內容_才認得() {
    let text = "[RELAY 來信] trust=owner from=u:000000000000\n寄件人：甲\n內文很長很長會換行";
    let shown = idle("❯ [RELAY 來信] trust=owner\r\n  from=u:000000000000\r\n  寄件人：甲\r\n  內文很長很長\r\n  會換行");
    assert!(holds_only(&shown, text));
    assert!(holds_only(&idle("❯ [Pasted text #1 +2 lines]"), text));
    assert!(holds_only(&idle("❯ [Pasted text #12]"), "一行"));
}

#[test]
fn 貼上後多了別的字_行數不合_或出現框_都認不得() {
    let text = "甲\n乙\n丙";
    assert!(!holds_only(&idle("❯ 甲\r\n  乙\r\n  丙\r\n  丁"), text));
    assert!(!holds_only(&idle("❯ 半句[Pasted text #1 +2 lines]"), text));
    assert!(!holds_only(&idle("❯ [Pasted text #1 +5 lines]"), text));
    assert!(!holds_only(&idle("❯ [Pasted text #1 +2 lines][Pasted text #2 +2 lines]"), text));
    assert!(!holds_only(&idle(GHOST), text));
    assert!(!holds_only(include_str!("../../../tests/fixtures/term-screens/claude-permission-bash.txt"), text));
}
