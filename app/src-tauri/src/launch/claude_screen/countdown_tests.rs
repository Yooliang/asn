use super::*;
use crate::launch::stuck_prompt::{StuckWatch, STUCK_AFTER_MS};
use crate::partner::id::DisplayName;

const ONE_ROW: &str = " Claude Code will automatically block this request in 1:46, to avoid holding up an unattended session";
const ASK: &str = " Do you want to proceed?";

fn boxed(command: &str, countdown: &str) -> String {
    format!("{}\n Bash command\n   {command}\n\n{countdown}\n{ASK}\n ❯ 1. Yes\n   2. No\n\n Esc to cancel\n", "─".repeat(60))
}

#[test]
fn 倒數那一行整行拿掉_其他行一字不動() {
    let text = format!(" mkdir d1  \n{ONE_ROW}\n{ASK}");
    assert_eq!(without_countdown(&text), format!(" mkdir d1  \n{ASK}"));
    let spaced = format!(" mkdir d1\n{ONE_ROW}\n\n{ASK}");
    assert_eq!(without_countdown(&spaced), format!(" mkdir d1\n\n{ASK}"));
}

#[test]
fn 窄畫面折成多行也認得() {
    for rows in [
        " Claude Code will automatically block this request in 1:46, to\n avoid holding up an unattended session",
        " Claude Code will automatically block this request in\n 0:09, to avoid holding up an unattended\n session",
        " Claude Code will automatically\n block this request in 12:00,\n to avoid holding up an\n unattended session",
    ] {
        assert_eq!(without_countdown(&format!("上\n{rows}\n{ASK}")), format!("上\n{ASK}"), "{rows}");
    }
}

#[test]
fn 長得像但不是固定句型的行不拿掉() {
    for line in [
        " Claude Code will automatically block this request in 1:46",
        " Claude Code will automatically block this request in 146, to avoid holding up an unattended session",
        " Claude Code will automatically block this request in 1:4, to avoid holding up an unattended session",
        " Claude Code will automatically block this request in 1:46, to avoid holding up an unattended session && rm -rf d1",
        " echo Claude Code will automatically block this request in 1:46, to avoid holding up an unattended session",
        " Claude Code will automatically block this request in 1:46 rm d1, to avoid holding up an unattended session",
        " Claude Code will automatically approve this request in 1:46, to avoid holding up an unattended session",
    ] {
        let text = format!("上\n{line}\n{ASK}");
        assert_eq!(without_countdown(&text), text);
    }
}

#[test]
fn 不在問句正上方_或沒有問句_都不拿掉() {
    for text in [
        format!(" rm d1\n{ONE_ROW}\n rm d2\n{ASK}"),
        format!("{ASK}\n{ONE_ROW}\n ❯ 1. Yes"),
        format!(" rm d1\n{ONE_ROW}\n Would you like to proceed?"),
        format!(" rm d1\n{ONE_ROW}"),
    ] {
        assert_eq!(without_countdown(&text), text);
    }
}

#[test]
fn 只拿掉問句上方那一個() {
    let other = ONE_ROW.replace("1:46", "9:00");
    let text = format!("{other}\n{ONE_ROW}\n{ASK}");
    assert_eq!(without_countdown(&text), format!("{other}\n{ASK}"));
}

#[test]
fn 權限框以外的框不排除() {
    let text = format!("{ONE_ROW}\n{ASK}");
    let other = PromptText { text: text.clone(), complete: true, only_too_long: false, bind: String::new(), countdown_allowed: false };
    assert_eq!(other.steady(), text);
}

#[test]
fn 顯示的文字照舊含倒數() {
    let shown = permission_text(&boxed("mkdir d1", ONE_ROW)).unwrap();
    assert!(shown.text.contains("in 1:46, to avoid"), "{}", shown.text);
    assert!(!shown.steady().contains("unattended"), "{}", shown.steady());
}

#[test]
fn 卡住計時_只有倒數在變照樣滿五分鐘就通知() {
    let shown = DisplayName::new("小乙");
    let mut watch = StuckWatch::default();
    assert!(watch.observe(&shown, Some(&boxed("mkdir d1", ONE_ROW)), 0).is_none());
    let later = boxed("mkdir d1", &ONE_ROW.replace("1:46", "0:07"));
    assert!(watch.observe(&shown, Some(&later), STUCK_AFTER_MS).is_some());
}

#[test]
fn _3317_倒數句算進四十行上限_完整與否看原文不看排除後() {
    let command = (1..=33).map(|i| format!("echo {i}")).collect::<Vec<_>>().join("\n   ");
    let with = permission_text(&boxed(&command, ONE_ROW)).unwrap();
    assert_eq!(with.text.split('\n').count(), 41, "{}", with.text);
    assert_eq!(with.steady().split('\n').count(), 40);
    assert!(!with.complete, "倒數句讓框超過四十行，寧可當不完整");
    assert!(with.only_too_long);
    let without = permission_text(&boxed(&command, ONE_ROW).replace(&format!("{ONE_ROW}\n"), "")).unwrap();
    assert_eq!(without.text.split('\n').count(), 40);
    assert!(without.complete, "{}", without.text);
}

#[test]
fn 警告符號後面接別的字_或符號不只一個_都不拿掉() {
    for line in [
        " ⚠ rm -rf d1",
        " ⚠ ⚠ Claude Code will automatically block this request in 1:46, to avoid holding up an unattended session",
        " ⚠ echo Claude Code will automatically block this request in 1:46, to avoid holding up an unattended session",
    ] {
        let text = format!("上\n{line}\n{ASK}");
        assert_eq!(without_countdown(&text), text);
    }
}

