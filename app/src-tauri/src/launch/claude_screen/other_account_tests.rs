//! 「對話屬於另一個帳號」兩層選單：辨識（#2725）。
use super::{OtherAccountScreen, other_account_screen};

fn menu() -> String {
    include_str!("../../../tests/fixtures/other-account/claude-other-account-menu.synthetic.txt").replace("\r\n", "\n")
}

/// 第二層：選第四項（記住）
fn confirm() -> String {
    include_str!("../../../tests/fixtures/other-account/claude-other-account-confirm.synthetic.txt").replace("\r\n", "\n")
}

/// 第二層：選第三項（複製）
fn copy_confirm() -> String {
    include_str!("../../../tests/fixtures/other-account/claude-other-account-copy-confirm.synthetic.txt").replace("\r\n", "\n")
}

fn assert_open(label: &str, text: &str) {
    assert_eq!(other_account_screen(text), Some(OtherAccountScreen::Exact), "{label}：應該認得\n{text}");
}

fn assert_closed(label: &str, text: &str) {
    assert_ne!(other_account_screen(text), Some(OtherAccountScreen::Exact), "{label}：不該認得\n{text}");
}

#[test]
fn 兩層畫面認得() {
    assert_open("第一層", &menu());
    assert_open("第二層（記住）", &confirm());
    assert_open("第二層（複製）", &copy_confirm());
}

/// 自動選（#2725 ②）要的內容：哪一層、游標在哪、兩層寫的帳號
#[test]
fn 兩層畫面解出游標與帳號() {
    use super::{OtherAccountMenu as M, other_account_menu};
    let named = |text: String| text.replacen("<email>", "<from>", 1);
    assert_eq!(other_account_menu(&menu()), Some(M::First { cursor: 0, started: "<email>".into(), current: "<email>".into() }));
    let moved = menu().replace("❯ Exit", "  Exit").replace("    Change login", "  ❯ Change login");
    assert!(matches!(other_account_menu(&moved), Some(M::First { cursor: 1, .. })));
    // 第二層：先出現的帳號是現在登入的，「sessions started as」後面那個是原本的
    let second = confirm().replace("sessions started as <email>", "sessions started as <from>");
    assert_eq!(other_account_menu(&second), Some(M::Continue { cursor: 1, started: "<from>".into(), current: "<email>".into() }));
    assert_eq!(other_account_menu(&copy_confirm()), Some(M::Copy));
    // 第一層兩個帳號和選項裡寫的對不上＝認不得
    assert_eq!(other_account_menu(&named(menu())), None);
}

#[test]
fn 游標移到哪一項都認得() {
    let first = menu().replace("❯ Exit", "  Exit").replace("    Continue, and", "  ❯ Continue, and");
    assert_open("第一層游標在第四項", &first);
    let second = confirm().replace("    Continue\n", "  ❯ Continue\n").replace("❯ Go Back", "  Go Back");
    assert_open("第二層游標在 Continue", &second);
}

#[test]
fn 折行_空行_視窗名分隔線_帶組織名的帳號都認得() {
    let wrapped = menu()
        .replace("Copy to <email> and continue", "Copy to <email> and\n      continue")
        .replace("don't ask again for <email> → <email>", "don't ask again for <email> →\n      <email>");
    assert_open("第一層折行", &wrapped);
    assert_open("第二層折行", &confirm().replace("Continue this session as <email>?", "Continue this session as\n  <email>?").replace("in a new account", "in a\n  new account"));
    for (label, text) in [("第一層", menu()), ("第二層", confirm())] {
        assert_open(&format!("{label}沒有空行"), &text.lines().filter(|l| !l.trim().is_empty()).collect::<Vec<_>>().join("\n"));
        assert_open(&format!("{label}底下有視窗名分隔線"), &format!("{text}\n──────────────────────────────── 夥伴甲 ─\n"));
        assert_open(&format!("{label}帳號帶組織名"), &text.replace("<email>", "<email> (Acme Inc)"));
    }
    let admins = confirm().replace("with that\n  account.", "with that\n  account. Its organization's admins may be able to read it.");
    assert_open("第二層多一句管理員看得到", &admins);
}

#[test]
fn 第一層認不準就不認() {
    let m = menu();
    assert_closed("標題換成組織", &m.replace("another account", "another organization"));
    assert_closed("少一項", &m.replace("    Change login\n", ""));
    assert_closed("第一項改字", &m.replace("Exit Claude Code", "Delete this session"));
    assert_closed("第二項改字", &m.replace("Change login", "Upgrade your plan"));
    assert_closed("中間多一項",&m.replace("    Change login\n", "    Change login\n    Delete this session\n"));
    assert_closed("最後多一項", &m.replace("→ <email>\n", "→ <email>\n    Upgrade your plan\n"));
    assert_closed("最上面多一項", &m.replace("  ❯ Exit", "    Delete this session\n  ❯ Exit"));
    assert_closed("第三第四項之間插一項", &m.replace("    Continue, and", "    Upgrade to Max and continue\n    Continue, and"));
    assert_closed("兩個游標", &m.replace("    Change login", "  ❯ Change login"));
    assert_closed("沒有游標", &m.replace("❯ Exit", "  Exit"));
    assert_closed("第三項改字", &m.replace("and continue", "and delete"));
    assert_closed("選項的帳號和上面寫的不一樣", &m.replace("Copy to <email> and", "Copy to <other> and"));
}

#[test]
fn 第二層認不準就不認() {
    let c = confirm();
    assert_closed("說明換掉", &c.replace("shares its history", "deletes its history"));
    assert_closed("說明後面多一句", &c.replace("    Continue\n", "  You will be charged.\n    Continue\n"));
    assert_closed("少一項", &c.replace("    Continue\n", ""));
    assert_closed("中間多一項", &c.replace("    Continue\n", "    Continue\n    Continue and pay\n"));
    assert_closed("兩個游標", &c.replace("    Continue\n", "  ❯ Continue\n"));
    assert_closed("複製那種多一句", &copy_confirm().replace("    Continue\n", "  Pay now.\n    Continue\n"));
    assert_closed("別的複製確認框", &copy_confirm().replace("Copy this session to <email>?", "Copy this session to Claude Desktop?").replace("Continuing this conversation in a new account shares", "A copy shares"));
}

#[test]
fn 對話內容引用同樣的字_底下有輸入框_不套用() {
    let input_box = "\n\n────────────────────────────────────────\n❯ \n────────────────────────────────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\n";
    for text in [menu(), confirm()] {
        let quoted = format!("● 剛才畫面上是這樣：\n\n{text}{input_box}");
        assert_eq!(other_account_screen(&quoted), None, "底下有輸入框就不是在等人選");
    }
}

#[test]
fn 操作提示後面有提醒行_照樣認得() {
    for (label, text) in [("第一層", menu()), ("第二層（記住）", confirm()), ("第二層（複製）", copy_confirm())] {
        let with_note = format!("{}\n  Teammate @verify-0316 failed: This session belongs to another account, so nothing was sent.\n", text.trim_end());
        assert_open(label, &with_note);
        let three = format!("{}\n  a\n  b\n  c\n", text.trim_end());
        assert_open(label, &three);
        let four = format!("{}\n  a\n  b\n  c\n  d\n", text.trim_end());
        assert_closed(label, &four);
    }
}

#[test]
fn 操作提示後面有輸入框_不認得() {
    let rule = "────────────────────────────────";
    for text in [menu(), confirm()] {
        let quoted_with_note = format!("● 剛才畫面上是這樣：\n\n{}\n  提醒一行\n{rule}\n❯ \n{rule}\n", text.trim_end());
        assert_closed("引用加輸入框", &quoted_with_note);
        let prompt_only = format!("{}\n❯ 你好\n", text.trim_end());
        assert_closed("提示列", &prompt_only);
        let gt = format!("{}\n> 你好\n", text.trim_end());
        assert_closed("大於符號", &gt);
    }
}

#[test]
fn 認不得的換帳號畫面_留最後_15_行_帳號遮成字母() {
    use super::other_account_unseen;
    let changed = menu().replace("Exit Claude Code", "Leave Claude Code");
    let a = "user.a@example.com";
    let b = "user.b@example.org";
    let text = format!("{}\n", changed.replace("<email>", "X")).replacen("X", a, 1).replacen("X", b, 1).replace("X", a);
    let lines = other_account_unseen(&text).expect("認不得但像換帳號畫面");
    let joined = lines.join("\n");
    assert!(!joined.contains("@example") && !joined.contains("user."), "帳號要遮掉：{joined}");
    assert!(joined.contains("Started as    A") && joined.contains("Logged in as  B"), "{joined}");
    assert!(lines.len() <= 15);
    assert_eq!(other_account_unseen(&menu()), None, "逐字認得的不算認不得");
}

#[test]
fn 認不得的換帳號畫面_對話裡提到或底下有輸入框_不算() {
    use super::other_account_unseen;
    let rule = "────────────────────────────────";
    let chat = format!("● 我們在查 This session belongs to another account 那個選單\n\n{rule}\n❯ \n{rule}\n");
    assert_eq!(other_account_unseen(&chat), None);
    assert_eq!(other_account_unseen("● 好\n❯ \n"), None, "沒有標題也沒有 Started as");
}

#[test]
fn 認不得的第二層確認畫面_也留畫面() {
    use super::other_account_unseen;
    for text in [confirm(), copy_confirm()] {
        let changed = text.replace("Enter to confirm", "Press Enter to confirm");
        assert!(other_account_unseen(&changed).is_some(), "第二層認不得也要留：\n{changed}");
        assert_eq!(other_account_unseen(&text), None, "逐字認得的不算");
    }
}

#[test]
fn 記號只認行首_對話裡提到不算() {
    use super::other_account_unseen;
    let says = |line: &str| format!("● {line}\n\n  下一行\n");
    for line in ["我看到 This session belongs to another account 這個選單", "裡面寫 Started as A", "它說 Continue this session as B", "也看到 Copy this session to C"] {
        assert_eq!(other_account_unseen(&says(line)), None, "{line}");
    }
    let at_start = "  Started as    A\n  Logged in as  B\n";
    assert!(other_account_unseen(at_start).is_some(), "行首開頭才算");
}

#[test]
fn 操作提示字母大小寫不同_照樣認得() {
    use super::{OtherAccountMenu as M, other_account_menu, other_account_unseen};
    let low = |text: String| text.replace("Enter to confirm", "enter to confirm").replace("Esc to exit", "esc to exit").replace("Esc to cancel", "esc to cancel");
    let rule = "──────────────────────────────── 夥伴甲 ─";
    for (label, text) in [("第一層", menu()), ("第二層（記住）", confirm()), ("第二層（複製）", copy_confirm())] {
        let screen = format!("∷ Running scheduled task (Dec 21 6:46am)\n{}\n{rule}\n", low(text).trim_end());
        assert_open(label, &screen);
    }
    assert!(matches!(other_account_menu(&low(menu())), Some(M::First { cursor: 0, .. })));
    assert!(matches!(other_account_menu(&low(confirm())), Some(M::Continue { cursor: 1, .. })));
    assert_eq!(other_account_menu(&low(copy_confirm())), Some(M::Copy));
    let changed = low(menu()).replace("Exit Claude Code", "Leave Claude Code");
    assert!(other_account_unseen(&changed).is_some(), "小寫頁尾、內容認不得也要留");
    assert_closed("頁尾換字不認", &low(menu()).replace("esc to exit", "esc to quit"));
}
