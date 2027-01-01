use super::agy::Agy;
use super::samples::*;
use super::{AgentScreen, Screen};

fn read(screen: &str) -> Screen {
    Agy.read(screen)
}

#[test]
fn _8955_閒著輸入框空_是唯一可打的畫面_帶顏色碼也認得() {
    assert_eq!(read(&idle()), Screen::Ready);
    let colored = idle().replace("? for", "\u{1b}[2m? for\u{1b}[0m").replace("\n>", "\n\u{1b}[38;5;12m>\u{1b}[0m");
    assert_eq!(read(&colored), Screen::Ready);
    assert!(!Agy.types_while_busy());
}

#[test]
fn _8955_框裡有字_三行與長貼上佔位都讀得出內容() {
    assert_eq!(read(&pasted_three()), Screen::Filled { busy: false, text: "這是探針第一行，只回「收到一」，不要用任何工具。\n  第二行：中文與符號 !@#$ /help ?\n  第三行結束。".into() });
    assert_eq!(read(&pasted_long()), Screen::Filled { busy: false, text: "[Pasted text #1 +201 lines]".into() });
}

#[test]
fn _8955_產生中_排隊中_工具執行中_都是忙() {
    assert_eq!(read(&generating()), Screen::Busy);
    assert_eq!(read(&queued()), Screen::Busy);
    assert_eq!(read(&running_tool()), Screen::Busy);
    let spinner_only = generating().replace("esc to cancel", "");
    assert_eq!(read(&spinner_only), Screen::Busy);
    let typed_while_running = running_tool().replace("\n>\n", "\n> 打到一半\n").replace("esc to cancel", "");
    assert_eq!(read(&typed_while_running), Screen::Filled { busy: true, text: "打到一半".into() });
}

#[test]
fn _8955_權限框與其他選單_不可打() {
    assert_eq!(read(PERMISSION), Screen::Permission);
    let over_history = format!("{}{PERMISSION}", idle());
    assert_eq!(read(&over_history), Screen::Permission);
    let flagged = idle().replace("? for shortcuts", "? for shortcuts · ⚑ 1 needs you");
    assert_eq!(read(&flagged), Screen::Permission);
    assert_eq!(read("Select model\n> 甲\n  乙\n  ↑/↓ Navigate · enter Select\n"), Screen::Menu);
}

#[test]
fn _8955_程序已結束那一屏_認不出() {
    assert_eq!(read(&ended()), Screen::Unknown);
    let marked = format!("{}[asn-exit n0nce 0]\n", idle());
    assert_eq!(read(&marked), Screen::Unknown);
    assert_eq!(read(""), Screen::Unknown);
    assert_eq!(read("PS C:\\w> \n"), Screen::Unknown);
}
