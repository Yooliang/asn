// #2725 ②：換帳號畫面替本人選「繼續，之後不再問」時實際送了哪些鍵。
// 這支檔案由 term/tests.rs 用 include! 放進 mux_mode::other_account（所以不能有 //! 內層註解）

use super::*;

const UP: &str = "\u{1b}[A";
const DOWN: &str = "\u{1b}[B";
const ENTER: &str = "\r";
const SESSION_SCREEN: &str = "● 接著做\n\n──────\n❯ \n──────\n";

fn menu() -> String {
    include_str!("../../tests/fixtures/other-account/claude-other-account-menu.synthetic.txt").replace("\r\n", "\n")
}
fn confirm() -> String {
    include_str!("../../tests/fixtures/other-account/claude-other-account-confirm.synthetic.txt").replace("\r\n", "\n")
}
fn copy_confirm() -> String {
    include_str!("../../tests/fixtures/other-account/claude-other-account-copy-confirm.synthetic.txt").replace("\r\n", "\n")
}

/// 第一層游標在第 n 項（0 起算）
fn menu_at(n: usize) -> String {
    let rows = ["Exit Claude Code", "Change login", "Copy to <email>", "Continue, and don't ask"];
    menu().replace("❯ Exit", "  Exit").replace(&format!("    {}", rows[n]), &format!("  ❯ {}", rows[n]))
}
/// 第二層游標在 Continue
fn confirm_on_continue() -> String {
    confirm().replace("    Continue\n", "  ❯ Continue\n").replace("❯ Go Back", "  Go Back")
}

/// 依序回這些畫面，用完停在最後一張
fn run(screens: Vec<String>) -> (Result<(), String>, Vec<String>) {
    let rig = permission_rig();
    let id = rig.svc.watched_partners()[0].0.clone();
    let snap = rig.svc.snapshot_p(&id, true).unwrap();
    let mut at = 0;
    let mut read = move || -> Result<Option<String>, String> {
        let text = screens[at.min(screens.len() - 1)].clone();
        at += 1;
        Ok(Some(text))
    };
    let result = rig.svc.other_account_continue_with(&snap, &mut read, std::time::Duration::ZERO);
    (result, sent(&rig))
}

/// 第一層從動手前到按完 Enter 之前的每一次讀到的畫面
fn first_layer() -> Vec<String> {
    vec![menu(), menu_at(1), menu_at(2), menu_at(3)]
}

#[test]
fn 兩層都按完_走到第四項才按_enter_第二層走到_continue_才按() {
    let mut screens = first_layer();
    screens.extend([confirm(), confirm(), confirm_on_continue(), SESSION_SCREEN.into()]);
    let (result, keys) = run(screens);
    assert_eq!(result, Ok(()));
    assert_eq!(keys, [DOWN, DOWN, DOWN, ENTER, UP, ENTER]);
}

#[test]
fn 沒有第二層_直接繼續了_算按完_不多送鍵() {
    let mut screens = first_layer();
    screens.push(SESSION_SCREEN.into());
    let (result, keys) = run(screens);
    assert_eq!(result, Ok(()));
    assert_eq!(keys, [DOWN, DOWN, DOWN, ENTER]);
}

#[test]
fn 第二層對不上就停_不按() {
    let other_accounts = confirm().replace("sessions started as <email>", "sessions started as <other>");
    for (label, second) in [("複製那一種", copy_confirm()), ("帳號和第一層不同", other_accounts), ("游標不在預設的 Go Back", confirm_on_continue())] {
        let mut screens = first_layer();
        screens.extend([second.clone(), second]);
        let (result, keys) = run(screens);
        assert!(result.is_err(), "{label}");
        assert_eq!(keys, [DOWN, DOWN, DOWN, ENTER], "{label}：第二層不送任何鍵");
    }
}

#[test]
fn 第一層游標不在預設那一項_本人在操作_不動() {
    for at in [1, 3] {
        let (result, keys) = run(vec![menu_at(at)]);
        assert!(result.is_err());
        assert!(keys.is_empty(), "游標在第 {at} 項：{keys:?}");
    }
}

#[test]
fn 走到一半畫面變了_不按_enter() {
    let (result, keys) = run(vec![menu(), menu_at(1), SESSION_SCREEN.into()]);
    assert!(result.is_err());
    assert_eq!(keys, [DOWN, DOWN]);
}

#[test]
fn 第一層移游標途中帳號換了_不按_enter() {
    let changed = |n| menu_at(n).replace("<email>", "<other>");
    let (result, keys) = run(vec![menu(), menu_at(1), changed(2), changed(3), SESSION_SCREEN.into()]);
    assert!(result.is_err());
    assert_eq!(keys, [DOWN, DOWN]);
}

/// 按完第一層後，第二層最多等 25 次重讀（每次約 400 毫秒）
#[test]
fn 等第二層_第_25_次才畫出來還按得到_再晚就不等了() {
    let screens = |blank: usize| {
        let mut s = first_layer();
        s.push(SESSION_SCREEN.into()); // 第一層按完 Enter 後的那次核對
        s.extend(std::iter::repeat(SESSION_SCREEN.to_string()).take(blank));
        s.extend([confirm(), confirm_on_continue(), SESSION_SCREEN.into()]);
        s
    };
    let (result, keys) = run(screens(24));
    assert_eq!(result, Ok(()));
    assert_eq!(keys, [DOWN, DOWN, DOWN, ENTER, UP, ENTER]);

    let (result, keys) = run(screens(25));
    assert_eq!(result, Ok(()));
    assert_eq!(keys, [DOWN, DOWN, DOWN, ENTER]);
}

/// 第二層剛出現、確認鈕還沒啟用：兩個選項都沒有游標
fn confirm_not_armed() -> String {
    confirm().replace("❯ Go Back", "  Go Back")
}

#[test]
fn 第二層剛出現還沒有游標_等游標出來再按() {
    let mut screens = first_layer();
    screens.extend([confirm_not_armed(), confirm_not_armed(), confirm_not_armed(), confirm(), confirm_on_continue(), SESSION_SCREEN.into()]);
    let (result, keys) = run(screens);
    assert_eq!(result, Ok(()));
    assert_eq!(keys, [DOWN, DOWN, DOWN, ENTER, UP, ENTER]);
}

#[test]
fn 第一層按完畫面晚一拍才換_照樣按完() {
    let mut screens = first_layer();
    screens.extend([menu_at(3), menu_at(3), confirm(), confirm_on_continue(), SESSION_SCREEN.into()]);
    let (result, keys) = run(screens);
    assert_eq!(result, Ok(()));
    assert_eq!(keys, [DOWN, DOWN, DOWN, ENTER, UP, ENTER]);
}

#[test]
fn 第二層按完畫面晚一拍才換_算按完_不多送鍵() {
    let mut screens = first_layer();
    screens.extend([confirm(), confirm(), confirm_on_continue(), confirm_on_continue(), confirm_on_continue(), SESSION_SCREEN.into()]);
    let (result, keys) = run(screens);
    assert_eq!(result, Ok(()));
    assert_eq!(keys, [DOWN, DOWN, DOWN, ENTER, UP, ENTER]);
}

/// 只是等：等不到認得的第二層、或本人插手了，都不多送任何鍵，也不能回報按完
#[test]
fn 等第二層時對不上就停_不多送鍵() {
    for (label, after) in [
        ("一直沒有游標", vec![confirm_not_armed()]),
        ("第一層一直沒換掉", vec![menu_at(3)]),
        ("本人把第一層的游標移走", vec![menu_at(3), menu_at(1)]),
        ("本人按返回回到第一層", vec![confirm_not_armed(), confirm_not_armed(), menu_at(3), confirm(), confirm_on_continue()]),
    ] {
        let mut screens = first_layer();
        screens.extend(after);
        let (result, keys) = run(screens);
        assert!(result.is_err(), "{label}");
        assert_eq!(keys, [DOWN, DOWN, DOWN, ENTER], "{label}");
    }
}

#[test]
fn 沒有結束暗號的視窗不按() {
    let rig = permission_rig();
    let id = rig.svc.watched_partners()[0].0.clone();
    *rig.runner.inner.screen.borrow_mut() = menu();
    rig.svc.inner.lock().unwrap().sessions.iter_mut().for_each(|s| s.exit_nonce = None);
    assert!(rig.svc.other_account_continue(&id).is_err());
    assert!(sent(&rig).is_empty());
}
