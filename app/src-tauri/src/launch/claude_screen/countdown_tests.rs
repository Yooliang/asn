use super::*;
use crate::launch::stuck_prompt::{StuckWatch, STUCK_AFTER_MS};
use crate::partner::id::DisplayName;

const ONE_ROW: &str = " Claude Code will automatically block this request in 1:46, to avoid holding up an unattended session";

fn boxed(command: &str, countdown: &str) -> String {
    format!("{}\n Bash command\n   {command}\n\n{countdown}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel\n", "─".repeat(60))
}

#[test]
fn 倒數那一行整行拿掉_其他行一字不動() {
    let text = format!(" mkdir d1  \n{ONE_ROW}\n Do you want to proceed?");
    assert_eq!(without_countdown(&text), " mkdir d1  \n Do you want to proceed?");
}

#[test]
fn 窄畫面折成多行也認得() {
    for rows in [
        " Claude Code will automatically block this request in 1:46, to\n avoid holding up an unattended session",
        " Claude Code will automatically block this request in\n 0:09, to avoid holding up an unattended\n session",
        " Claude Code will automatically\n block this request in 12:00,\n to avoid holding up an\n unattended session",
    ] {
        assert_eq!(without_countdown(&format!("上\n{rows}\n下")), "上\n下", "{rows}");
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
        let text = format!("上\n{line}\n下");
        assert_eq!(without_countdown(&text), text);
    }
}

#[test]
fn 折行的倒數不吃掉前後的內容() {
    let text = " rm d1\n Claude Code will automatically block this request in 1:46, to\n avoid holding up an unattended session\n rm d2";
    assert_eq!(without_countdown(text), " rm d1\n rm d2");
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
