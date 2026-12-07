//! 「對話屬於另一個帳號」兩層選單：辨識與遠端打字守門（#2725）。
use super::is_other_account_menu;
use crate::launch::term::{RemoteGuard, remote_guard_of};
use crate::launch::win_term::KIND_CLAUDE;

fn menu() -> String {
    include_str!("../../../tests/fixtures/other-account/claude-other-account-menu.synthetic.txt").replace("\r\n", "\n")
}

fn confirm() -> String {
    include_str!("../../../tests/fixtures/other-account/claude-other-account-confirm.synthetic.txt").replace("\r\n", "\n")
}

/// 認得：辨識回 true，守門照常交（方向鍵、Enter 不拿掉）
fn assert_open(name: &str, text: &str) {
    assert!(is_other_account_menu(text), "{name}：應該認得\n{text}");
    assert_eq!(remote_guard_of(KIND_CLAUDE, text), RemoteGuard::Normal, "{name}：遠端按鍵要照常交");
}

/// 認不準：辨識回 false，守門照舊只交文字
fn assert_closed(name: &str, text: &str) {
    assert!(!is_other_account_menu(text), "{name}：不該認得\n{text}");
    assert_eq!(remote_guard_of(KIND_CLAUDE, text), RemoteGuard::TextOnly, "{name}：認不出的選單要照舊只交文字");
}

#[test]
fn 兩層畫面照常交按鍵() {
    assert_open("第一層", &menu());
    assert_open("第二層", &confirm());
}

#[test]
fn 游標移到哪一項都認得() {
    let first = menu().replace("❯ Exit", "  Exit").replace("    Continue, and", "  ❯ Continue, and");
    assert_open("第一層游標在第四項", &first);
    let second = confirm().replace("    Continue\n", "  ❯ Continue\n").replace("❯ Go Back", "  Go Back");
    assert_open("第二層游標在 Continue", &second);
}

#[test]
fn 視窗窄時選項折行也認得() {
    let text = menu()
        .replace("Copy to <email> and continue", "Copy to <email> and\n      continue")
        .replace("don't ask again for <email> → <email>", "don't ask again for <email> →\n      <email>");
    assert_open("第一層折行", &text);
    let second = confirm()
        .replace("Continue this session as <email>?", "Continue this session as\n  <email>?")
        .replace("Continuing this conversation in a new account", "Continuing this conversation in a\n  new account");
    assert_open("第二層折行", &second);
}

#[test]
fn 空行有沒有都認得() {
    let squeeze = |t: String| t.lines().filter(|l| !l.trim().is_empty()).collect::<Vec<_>>().join("\n");
    assert_open("第一層沒有空行", &squeeze(menu()));
    assert_open("第二層沒有空行", &squeeze(confirm()));
}

#[test]
fn 第一層認不準照舊只交文字() {
    let m = menu();
    assert_closed("標題不同", &m.replace("belongs to another account", "belongs to another team"));
    assert_closed("少一項", &m.replace("    Change login\n", ""));
    assert_closed("多一項", &m.replace("    Change login\n", "    Change login\n    Delete this session\n"));
    assert_closed("多一項在最後", &m.replace("→ <email>\n", "→ <email>\n    Upgrade your plan\n"));
    assert_closed("多三項在最後", &m.replace("→ <email>\n", "→ <email>\n    Pay for more usage\n    Upgrade your plan\n    Buy credits\n"));
    assert_closed("多一項在最上面", &m.replace("  ❯ Exit", "    Delete this session\n  ❯ Exit"));
    assert_closed("兩個游標", &m.replace("    Change login", "  ❯ Change login"));
    assert_closed("沒有游標", &m.replace("❯ Exit", "  Exit"));
    assert_closed("第三項改字", &m.replace("and continue", "and delete"));
}

#[test]
fn 第二層認不準照舊只交文字() {
    let c = confirm();
    assert_closed("標題不同", &c.replace("Continue this session as", "Delete this session as"));
    assert_closed("說明不同", &c.replace("shares its history", "x").replace("Continuing this conversation in a new account", "Buying usage credits"));
    assert_closed("少一項", &c.replace("    Continue\n", ""));
    assert_closed("多一項", &c.replace("    Continue\n", "    Continue\n    Continue and pay\n"));
    assert_closed("多一項在最上面", &c.replace("    Continue\n", "    Delete this session\n    Continue\n"));
    assert_closed("兩個游標", &c.replace("    Continue\n", "  ❯ Continue\n"));
}

#[test]
fn 對話內容引用同樣的字_底下有輸入框_不套用() {
    let input_box = "\n\n────────────────────────────────────────\n❯ \n────────────────────────────────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\n";
    for (name, text) in [("第一層", menu()), ("第二層", confirm())] {
        let quoted = format!("● 剛才畫面上是這樣：\n\n{text}{input_box}");
        assert!(!is_other_account_menu(&quoted), "{name}：底下有輸入框就不是在等人選");
    }
}

#[test]
fn 外來訊息確認框仍然優先擋下() {
    let held = include_str!("../../../tests/fixtures/held-message/claude-held-message.txt").replace("\r\n", "\n");
    let both = format!("{}\n{held}", menu());
    assert_eq!(remote_guard_of(KIND_CLAUDE, &both), RemoteGuard::HeldPrompt);
}

#[test]
fn 不是_claude_的視窗不受影響() {
    assert_eq!(remote_guard_of("grok", &menu()), RemoteGuard::Normal, "非 Claude 本來就照常交");
}
