use super::claude::Claude;
use super::samples::claude;
use super::*;

const MAIL: &str = "[ASN_HEAD]\n寄件人：小美（家用機）\n編號：m1\n[ASN_HEAD_END]\n[ASN_BODY]\n甲\n乙\n[ASN_BODY_END]";

fn read(sample: &str) -> Screen {
    Claude.read(&claude(sample))
}

fn filled(sample: &str) -> (bool, String) {
    match read(sample) {
        Screen::Filled { busy, text } => (busy, text),
        other => panic!("{sample}：{other:?}"),
    }
}

fn bypassed(sample: &str) -> String {
    let screen = claude(sample);
    let changed = screen.replace("auto mode on", "bypass permissions on");
    assert_ne!(screen, changed, "{sample}");
    changed
}

fn term_screen(fixture: &str) -> String {
    std::fs::read_to_string(format!("{}/tests/fixtures/{fixture}.txt", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

#[test]
fn _9015_空的輸入框可以打_哪一種權限模式都一樣() {
    assert_eq!(read("idle"), Screen::Ready);
    assert_eq!(read("idle-manual"), Screen::Ready);
    assert_eq!(Claude.read(&bypassed("idle")), Screen::Ready);
}

#[test]
fn _9015_輸入框下面看不到權限模式_不打() {
    let leaving = claude("idle").replace("auto mode on", "ctrl+c again to exit");
    assert_eq!(Claude.read(&leaving), Screen::Unknown);
}

#[test]
fn _9015_灰色的提示字不算有字_折成兩行也一樣_本人打的字算() {
    let hint = |inside: &str| claude("idle").replacen("❯\u{a0}", inside, 9);
    let with = |inside: &str| {
        let screen = hint(inside);
        assert_ne!(screen, claude("idle"));
        Claude.read(&screen)
    };
    assert_eq!(with("❯\u{a0}\u{1b}[2m接著跑測試\u{1b}[0m"), Screen::Ready);
    assert_eq!(with("❯\u{a0}\u{1b}[2m接著跑測試\n  再送出去\u{1b}[0m"), Screen::Ready);
    assert!(matches!(with("❯\u{a0}接著跑測試"), Screen::Filled { busy: false, .. }));
    assert!(matches!(with("❯\u{a0}\u{1b}[2m接著跑測試\u{1b}[0m\n  我打的"), Screen::Filled { busy: false, .. }));
}

#[test]
fn _9015_忙的時候只打進略過權限的視窗() {
    assert!(Claude.types_while_busy());
    for sample in ["busy", "queued"] {
        assert_eq!(read(sample), Screen::Guarded, "{sample}");
        assert_eq!(Claude.read(&bypassed(sample)), Screen::Busy, "{sample}");
    }
}

#[test]
fn _9015_三行以內看得到全文_四行起或很長會收成一句() {
    let (busy, text) = filled("pasted");
    assert!(!busy);
    assert!(Claude.box_holds(&text, "甲\n乙\n丙"));
    assert!(!Claude.box_holds(&text, "乙\n丙"));
    for (sample, running) in [("pasted-folded", false), ("busy-folded", true)] {
        let (busy, text) = filled(sample);
        assert_eq!(busy, running, "{sample}");
        assert!(Claude.box_holds(&text, MAIL), "{sample}");
        assert!(!Claude.box_holds(&text, &format!("{MAIL}\n多一行")), "{sample}");
        assert!(!Claude.box_holds(&format!("本人打的{text}"), MAIL), "{sample}");
    }
    assert!(Claude.box_holds(&filled("pasted-one-line").1, &"字".repeat(801)));
}

#[test]
fn _9015_輸入框捲動後看不到前半段_認不出() {
    assert_eq!(read("scrolled"), Screen::Unknown);
}

#[test]
fn _9015_權限框_選單_別種模式_登入過期_都不可打() {
    assert_eq!(read("permission"), Screen::Permission);
    assert_eq!(Claude.read(&term_screen("term-screens/claude-permission-bash")), Screen::Permission);
    for name in ["term-screens/claude-ask-user-question", "term-screens/claude-plan-approval", "term-screens/claude-trust-folder", "claude-2.1.358/trust-folder"] {
        assert_eq!(Claude.read(&term_screen(name)), Screen::Menu, "{name}");
    }
    for name in ["claude-2.1.358/wez-login-expired-box.ansi", "term-screens/claude-usage-limit.synthetic"] {
        assert_eq!(Claude.read(&term_screen(name)), Screen::Unknown, "{name}");
    }
    assert_eq!(read("shell"), Screen::Unknown, "執行指令的模式");
    assert_eq!(Claude.read(""), Screen::Unknown);
    assert_eq!(Claude.read("user@h:~$ "), Screen::Unknown);
}

#[test]
fn _9015_自己的字壓住權限框時_認得出是自己的字() {
    let (_, text) = filled("permission-draft");
    assert!(Claude.box_holds(&text, MAIL));
}

#[test]
fn _9015_看不全或按_enter_送不出去的信_不直接貼() {
    assert!(Claude.pastes_directly("請問進度"));
    assert!(Claude.pastes_directly(&"字".repeat(100)));
    assert!(!Claude.pastes_directly(&"字".repeat(101)), "會捲動，看不到前半段");
    assert!(Claude.pastes_directly(&"字".repeat(801)), "收成一句");
    assert!(Claude.pastes_directly(MAIL));
    assert!(Claude.pastes_directly(&["字"; 300].join("\n")));
    assert!(!Claude.pastes_directly(&"字\n".repeat(5_001)));
    assert!(!Claude.pastes_directly("路徑是 C:\\"), "結尾的反斜線加 Enter 是換行");
    assert!(Claude.pastes_directly("甲\n乙\n丙\nC:\\"));
    assert!(!Claude.pastes_directly("/clear"));
    assert!(!Claude.pastes_directly("!ls"));
}
