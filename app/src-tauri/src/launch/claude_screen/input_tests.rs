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

#[test]
fn 執行中_不算空() {
    let spinner = screen("✻ Mustering…\r\n  ⎿  Tip: 假的提示\r\n", GHOST, FOOTER);
    assert!(!empty(&spinner));
    let interrupt = screen("● 假的回覆", GHOST, "  ⏵⏵ bypass permissions on · esc to interrupt");
    assert!(!empty(&interrupt));
}

#[test]
fn 權限框_選項框_讀不到畫面_不算空() {
    let permission = include_str!("../../../tests/fixtures/term-screens/claude-permission-bash.txt");
    assert!(!empty_prompt(permission, 2, 0));
    let question = include_str!("../../../tests/fixtures/term-screens/claude-ask-user-question.txt");
    assert!(!empty_prompt(question, 2, 0));
    assert!(!empty_prompt("", 2, 0));
    let running = include_str!("../../../tests/fixtures/term-screens/claude-running.txt");
    assert!(!empty(&running.replace("\r\n", "\n")));
}

#[test]
fn 沒有狀態列_或底下多出選單頁尾_不算空() {
    assert!(!empty(&screen("● 假的回覆", GHOST, "")));
    assert!(!empty(&screen("● 假的回覆", GHOST, "  ? for shortcuts\r\n  Esc to cancel")));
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
