use super::grok::Grok;
use super::samples::grok;
use super::*;

fn read(sample: &str) -> Screen {
    Grok.read(&grok(sample))
}

fn filled(sample: &str) -> (bool, String) {
    match read(sample) {
        Screen::Filled { busy, text } => (busy, text),
        other => panic!("{sample}：{other:?}"),
    }
}

#[test]
fn _8956_asn終端服務回的畫面帶顏色碼_一樣認得() {
    for sample in ["asn-home", "asn-suggestion"] {
        assert_eq!(read(sample), Screen::Ready, "{sample}");
    }
    assert_eq!(read("asn-queued"), Screen::Busy);
    assert_eq!(read("asn-approve"), Screen::Permission);
    assert_eq!(read("asn-pick-command"), Screen::Menu);
    assert_eq!(filled("asn-pasted-folded"), (false, "[Pasted: 4 lines]".into()));
    assert_eq!(filled("asn-busy-folded"), (true, "[Pasted: 4 lines]".into()));
}

#[test]
fn _8956_空的輸入框與灰字建議_都可以打() {
    for sample in ["idle", "home-narrow", "idle-suggestion", "narrow-suggestion", "after-reject", "lookalike-numbered-reply"] {
        assert_eq!(read(sample), Screen::Ready, "{sample}");
    }
    assert!(!Grok.types_while_busy());
}

#[test]
fn _8956_窄視窗沒有頁尾提示_本人打的字不當成建議() {
    assert_eq!(filled("narrow-typed"), (false, "x打字".into()));
    let mixed = grok("narrow-suggestion").replace("收到第4則", "收到\u{1b}[23m我打的");
    assert!(matches!(Grok.read(&mixed), Screen::Filled { .. }));
}

#[test]
fn _8956_忙碌與排隊中_不可打() {
    for sample in ["busy", "queued", "queued-tool"] {
        assert_eq!(read(sample), Screen::Busy, "{sample}");
    }
    assert!(filled("busy-pasted").0);
    assert!(filled("busy-folded").0);
    assert!(filled("busy-narrow").0);
    let no_row = |sample: &str| grok(sample).replace("[stop]", "");
    assert_eq!(Grok.read(&no_row("busy")), Screen::Busy, "Ctrl+c:cancel");
    assert_eq!(Grok.read(&no_row("queued").replace("Ctrl+c:cancel", "")), Screen::Busy, "Enter:send now");
    assert!(matches!(Grok.read(&no_row("busy-folded").replace("Ctrl+c:cancel", "")), Screen::Filled { busy: true, .. }), "Enter:queue");
}

#[test]
fn _8956_回覆裡提到停止鈕_不算忙() {
    let told = grok("after-reject").replace("Turn cancelled because", "按 [stop] 就會停，因為");
    assert_eq!(Grok.read(&told), Screen::Ready);
}

#[test]
fn _8956_三行以內看得到全文_四行起收成一句_行數要剛好() {
    assert_eq!(filled("typed"), (false, "x".into()));
    let (busy, text) = filled("pasted");
    assert!(!busy);
    assert_eq!(text, "甲\n乙\n丙");
    assert!(Grok.box_holds(&text, "甲\n乙\n丙"));
    assert!(!Grok.box_holds(&text, "乙\n丙"));
    let (busy, text) = filled("pasted-folded");
    assert!(!busy);
    assert!(Grok.box_holds(&text, "甲\n乙\n丙\n丁"));
    assert!(!Grok.box_holds(&text, "甲\n乙\n丙\n丁\n戊"));
    assert!(!Grok.box_holds(&format!("本人打的{text}"), "甲\n乙\n丙\n丁"));
}

#[test]
fn _8956_權限框_選項框_信任框_清單_都不可打() {
    for sample in ["approve-command", "approve-command-second", "approve-edit"] {
        assert_eq!(read(sample), Screen::Permission, "{sample}");
    }
    for sample in ["ask-options", "ask-first-of-two", "ask-wrapped", "ask-multi", "ask-typed", "trust", "pick-file", "pick-command"] {
        assert_eq!(read(sample), Screen::Menu, "{sample}");
    }
}

#[test]
fn _8956_信任提問下面還有輸入框_也不可打() {
    let old_look = format!("Do you trust the contents of this directory? C:/work\n{}", box_of(&grok("idle")));
    assert_eq!(Grok.read(&old_look), Screen::Menu);
}

fn box_of(screen: &str) -> String {
    let lines: Vec<&str> = screen.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len() - 4..].join("\n")
}

#[test]
fn _8956_沒有輸入框或頁尾沒見過_認不出() {
    assert_eq!(Grok.read(""), Screen::Unknown);
    assert_eq!(Grok.read("$ grok\n再見\n"), Screen::Unknown);
    assert_eq!(Grok.read(&format!("{}\n再見\n$ ", grok("idle"))), Screen::Unknown);
    let ended = grok("busy").lines().take_while(|l| !l.contains("Shift+Tab")).filter(|l| !l.contains("[stop]")).collect::<Vec<_>>().join("\n");
    assert_eq!(Grok.read(&ended), Screen::Unknown);
    assert_eq!(Grok.read(&format!("{ended}\nuser@h:~$ ")), Screen::Unknown);
}

#[test]
fn _8956_看不全或會跳清單的信_不直接貼() {
    assert!(Grok.pastes_directly("第一行\n最後一行"));
    assert!(Grok.pastes_directly("請問 @小明 在嗎"));
    assert!(Grok.pastes_directly(&["字"; 20].join("\n")));
    assert!(Grok.pastes_directly(&"字".repeat(100)));
    assert!(!Grok.pastes_directly(&"字".repeat(101)), "輸入框捲動後看不到前半段");
    assert!(Grok.pastes_directly(&format!("{}\n乙\n丙\n丁", "字".repeat(300))), "四行起會收成一句，不必看全文");
    assert!(!Grok.pastes_directly("第一行\n最後看 @a"));
    assert!(!Grok.pastes_directly("前面\n/exit"));
    assert!(!Grok.pastes_directly("請打 /exit"));
    assert!(!Grok.pastes_directly("/exit"));
    assert!(!Grok.pastes_directly(&["字"; 21].join("\n")));
}
