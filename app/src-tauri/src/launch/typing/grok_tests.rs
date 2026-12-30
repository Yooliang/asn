use super::grok::Grok;
use super::*;

fn screen(sample: &str) -> String {
    std::fs::read_to_string(format!("{}/tests/fixtures/term-screens/grok-{sample}.txt", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

fn read(sample: &str) -> Screen {
    Grok.read(&screen(sample))
}

fn filled(sample: &str) -> (bool, String) {
    match read(sample) {
        Screen::Filled { busy, text } => (busy, text),
        other => panic!("{sample}：{other:?}"),
    }
}

#[test]
fn _8956_空的輸入框與灰字建議_都是可以打() {
    for sample in ["idle", "idle-suggestion", "after-reject", "lookalike-numbered-reply"] {
        assert_eq!(read(sample), Screen::Ready, "{sample}");
    }
    assert!(!Grok.types_while_busy());
}

#[test]
fn _8956_忙碌與排隊中_不可打() {
    for sample in ["busy", "queued", "queued-tool"] {
        assert_eq!(read(sample), Screen::Busy, "{sample}");
    }
    let only_footer = screen("queued").replace("[stop]", "").replace("Queued · Enter to send now", "");
    assert_eq!(Grok.read(&only_footer), Screen::Busy);
    let only_row = screen("busy").replace("Ctrl+c:cancel", "");
    assert_eq!(Grok.read(&only_row), Screen::Busy);
}

#[test]
fn _8956_輸入框裡的字讀得回來() {
    assert_eq!(filled("typed"), (false, "x".into()));
    let (busy, text) = filled("pasted");
    assert!(!busy);
    assert_eq!(text, "k捲動時貼的信\n第二行");
    assert!(Grok.holds(&text, "k捲動時貼的信\n第二行"));
    assert!(!Grok.holds(&text, "第二行"));
    assert_eq!(filled("busy-pasted"), (true, "忙碌中貼的第一行\n第二行".into()));
}

#[test]
fn _8956_收起來的長文_行數要剛好才算自己的() {
    let (_, text) = filled("pasted-long");
    assert!(Grok.holds(&text, &["字"; 200].join("\n")));
    assert!(!Grok.holds(&text, &["字"; 199].join("\n")));
    assert!(!Grok.holds(&format!("本人打的{text}"), &["字"; 200].join("\n")));
}

#[test]
fn _8956_權限框_選項框_信任框_選檔清單_都不可打() {
    for sample in ["approve-command", "approve-command-second", "approve-edit"] {
        assert_eq!(read(sample), Screen::Permission, "{sample}");
    }
    for sample in ["ask-options", "ask-first-of-two", "ask-wrapped", "ask-multi", "trust", "pick-file"] {
        assert_eq!(read(sample), Screen::Menu, "{sample}");
    }
}

#[test]
fn _8956_沒有輸入框或框下面還有別的字_認不出() {
    assert_eq!(Grok.read(""), Screen::Unknown);
    assert_eq!(Grok.read("$ grok\n再見\n"), Screen::Unknown);
    assert_eq!(Grok.read(&format!("{}\n再見\n$ ", screen("idle"))), Screen::Unknown);
}

#[test]
fn _8956_看不全或會跳清單的信_不直接貼() {
    assert!(Grok.pastes("第一行\n最後一行"));
    assert!(Grok.pastes("請問 @小明 在嗎"));
    assert!(Grok.pastes(&["字"; 20].join("\n")));
    assert!(Grok.pastes(&"字".repeat(200)));
    assert!(!Grok.pastes(&"字".repeat(201)), "輸入框捲動後看不到前半段");
    assert!(Grok.pastes(&format!("{}\n乙\n丙\n丁", "字".repeat(300))), "四行起會收成一句，不必看全文");
    assert!(!Grok.pastes("第一行\n最後看 @a"));
    assert!(!Grok.pastes("/exit"));
    assert!(!Grok.pastes(&["字"; 21].join("\n")));
}
