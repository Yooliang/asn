//! 「對話屬於另一個帳號」兩層選單：辨識、遠端打字守門、哪些按鍵交得出去（#2725）。
use super::{OtherAccountScreen, other_account_screen};
use crate::launch::term::{RemoteGuard, guard_batch, remote_guard_of};
use crate::launch::win_term::KIND_CLAUDE;

const UP: &str = "\x1b[A";
const DOWN: &str = "\x1b[B";
const ENTER: &str = "\r";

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

/// 認得：守門只交選單鍵
fn assert_open(label: &str, text: &str) {
    assert_eq!(other_account_screen(text), Some(OtherAccountScreen::Exact), "{label}：應該認得\n{text}");
    assert_eq!(remote_guard_of(KIND_CLAUDE, text), RemoteGuard::MenuKeys, "{label}");
}

/// 像但對不上：照舊只交文字
fn assert_closed(label: &str, text: &str) {
    assert_ne!(other_account_screen(text), Some(OtherAccountScreen::Exact), "{label}：不該認得\n{text}");
    assert_eq!(remote_guard_of(KIND_CLAUDE, text), RemoteGuard::TextOnly, "{label}：認不準要照舊只交文字");
}

/// 一批按鍵在換帳號選單上交得出去的那幾顆
fn passed(keys: &[(&str, bool)], after_text: bool) -> (Vec<String>, bool) {
    let g = guard_batch(RemoteGuard::MenuKeys, keys, after_text);
    (g.send.into_iter().flatten().collect(), g.after_text)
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
fn 第一層認不準照舊只交文字() {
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
fn 第二層認不準照舊只交文字() {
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
        assert_eq!(remote_guard_of(KIND_CLAUDE, &quoted), RemoteGuard::Normal, "照原本行為");
    }
}

#[test]
fn 別的守門不受影響() {
    let held = include_str!("../../../tests/fixtures/held-message/claude-held-message.txt").replace("\r\n", "\n");
    assert_eq!(remote_guard_of(KIND_CLAUDE, &held), RemoteGuard::HeldPrompt);
    assert_eq!(remote_guard_of("grok", &menu()), RemoteGuard::Normal, "非 Claude 本來就照常交");
}

#[test]
fn 選單上只交上下鍵與單獨按的_enter() {
    assert_eq!(passed(&[(DOWN, false), (DOWN, false), (UP, false)], false).0, [DOWN, DOWN, UP]);
    assert_eq!(passed(&[(ENTER, false)], false).0, [ENTER]);
    let others = [("\x1b", false), ("\x1b[C", false), ("\x1b[D", false), ("\t", false), ("1", false), ("\x03", false), ("hello", false), (DOWN, true)];
    assert!(passed(&others, false).0.is_empty(), "Esc、左右鍵、Tab、數字、Ctrl-C、文字、貼上都不交");
    assert!(guard_batch(RemoteGuard::MenuKeys, &others, false).stripped);
    assert!(!guard_batch(RemoteGuard::MenuKeys, &[(DOWN, false)], false).stripped);
}

#[test]
fn 手機打一句話再送出_不會按到離開() {
    // 輸入框送一句＝「字、Enter」，可能同一批，也可能分兩批到
    assert!(passed(&[("好的", false), (ENTER, false)], false).0.is_empty());
    let (first, after_text) = passed(&[("好的", false)], false);
    assert!(first.is_empty() && after_text);
    assert!(passed(&[(ENTER, false)], after_text).0.is_empty(), "分兩批到也不交");
    assert!(passed(&[("多行\n貼上", true), (ENTER, false)], false).0.is_empty());
    // 之後本人再按一次 Enter、或先按方向鍵再按 Enter，是自己的選擇
    assert_eq!(passed(&[("好", false), (ENTER, false), (ENTER, false)], false).0, [ENTER]);
    assert_eq!(passed(&[("好", false), (DOWN, false), (ENTER, false)], false).0, [DOWN, ENTER]);
    // 選單跳出來之前剛打的字（那批照常交），緊接著的 Enter 落在選單上也不交
    let before = guard_batch(RemoteGuard::Normal, &[("好的", false)], false);
    assert!(passed(&[(ENTER, false)], before.after_text).0.is_empty());
}

#[test]
fn 交出一個_enter_之後_同一批剩下的不交() {
    assert_eq!(passed(&[(DOWN, false), (ENTER, false), (ENTER, false), (DOWN, false)], false).0, [DOWN, ENTER]);
}

#[test]
fn 其他守門結果照舊() {
    let keys = [("a1", false), (ENTER, false)];
    let normal = guard_batch(RemoteGuard::Normal, &keys, false);
    assert_eq!(normal.send, [Some("a1".to_string()), Some(ENTER.to_string())]);
    assert!(!normal.stripped);
    let text = guard_batch(RemoteGuard::TextOnly, &keys, false);
    assert_eq!(text.send, [Some("a".to_string()), None]);
    assert!(text.stripped);
}
