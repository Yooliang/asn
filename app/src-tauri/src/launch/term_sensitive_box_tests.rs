// #2439 ③：信任資料夾、略過權限警告、換帳號在選項框裡能按——本人看得到什麼、按了實際送哪些鍵。
// 這支檔案由 term/tests.rs 用 include! 放進 mux_mode::sensitive_box（所以不能有 //! 內層註解）

use super::*;

const UP: &str = "\u{1b}[A";
const DOWN: &str = "\u{1b}[B";
const ENTER: &str = "\r";
const AFTER: &str = "● 接著做\n\n──────\n❯ \n──────\n";

fn trust() -> String {
    include_str!("../../tests/fixtures/term-screens/claude-trust-folder.txt").replace("\r\n", "\n")
}
fn trust_on_yes() -> String {
    trust().replace(" ❯ No, exit", "   No, exit").replace("   Yes, I trust this folder", " ❯ Yes, I trust this folder")
}
fn bypass() -> String {
    include_str!("../../tests/fixtures/term-screens/claude-bypass-warning.synthetic.txt").replace("\r\n", "\n")
}
fn bypass_on_yes() -> String {
    bypass().replace(" ❯ 1. No, exit", "   1. No, exit").replace("   2. Yes, I accept", " ❯ 2. Yes, I accept")
}
fn account() -> String {
    include_str!("../../tests/fixtures/other-account/claude-other-account-menu.synthetic.txt").replace("\r\n", "\n")
}
/// 換帳號第一層游標在第 n 項（0 起算）
fn account_at(n: usize) -> String {
    let rows = ["Exit Claude Code", "Change login", "Copy to <email>", "Continue, and don't ask"];
    account().replace("❯ Exit", "  Exit").replace(&format!("    {}", rows[n]), &format!("  ❯ {}", rows[n]))
}
fn confirm() -> String {
    include_str!("../../tests/fixtures/other-account/claude-other-account-confirm.synthetic.txt").replace("\r\n", "\n")
}

fn rig_with(screen: String) -> Rig {
    let rig = permission_rig();
    *rig.runner.inner.screen.borrow_mut() = screen;
    rig
}
fn offer(rig: &Rig) -> PhoneOffer {
    rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap()
}
fn answer(rig: &Rig, hash: &str, n: u32) -> Result<(), String> {
    rig.svc.phone_answer_with(&code_of("小乙"), hash, n, Some(SESSION_PID))
}
/// 接下來每讀一次畫面依序拿到的內容
fn then(rig: &Rig, screens: Vec<String>) {
    *rig.runner.inner.screens.borrow_mut() = screens;
}
fn labels(o: &PhoneOffer) -> Vec<(u32, &str)> {
    o.options_full.iter().map(|x| (x.n, x.label.as_str())).collect()
}

#[test]
fn 信任資料夾_本人看得到完整路徑與原文() {
    let o = offer(&rig_with(trust()));
    for raw in ["Accessing workspace:", r"C:\Users\<user>\AppData\Local\Temp\<scratch>\trustdir", "Quick safety check", "Claude Code'll be able to read, edit, and execute files here.", "No, exit", "Yes, I trust this folder"] {
        assert!(o.text.contains(raw), "{raw}：{}", o.text);
    }
    assert!(o.complete && !o.text.contains('❯'), "{}", o.text);
    assert!(o.options.is_empty());
    assert_eq!(labels(&o), vec![(1, "No, exit"), (2, "Yes, I trust this folder")]);
}

#[test]
fn 信任資料夾按同意_走方向鍵_游標到位才按_enter() {
    let rig = rig_with(trust());
    let o = offer(&rig);
    then(&rig, vec![trust(), trust_on_yes(), AFTER.into()]);
    assert_eq!(answer(&rig, &o.hash, 2), Ok(()));
    assert_eq!(sent(&rig), [DOWN, ENTER]);
}

#[test]
fn 選離開_claude_跟著結束也算送到() {
    let rig = rig_with(trust());
    let o = offer(&rig);
    then(&rig, vec![trust(), DEAD_SCREEN.into()]);
    assert_eq!(answer(&rig, &o.hash, 1), Ok(()));
    assert_eq!(sent(&rig), [ENTER]);
}

#[test]
fn 框換了就什麼都不送_游標沒到位不按_enter() {
    let rig = rig_with(trust());
    let o = offer(&rig);
    for other in [trust().replace("trustdir", "otherdir"), bypass()] {
        *rig.runner.inner.screen.borrow_mut() = other;
        assert!(answer(&rig, &o.hash, 2).unwrap_err().contains("變了"));
    }
    *rig.runner.inner.screen.borrow_mut() = AFTER.into();
    assert!(answer(&rig, &o.hash, 2).is_err());
    assert!(sent(&rig).is_empty());
    // 假畫面的游標不動：只送了向下
    *rig.runner.inner.screen.borrow_mut() = trust();
    assert!(answer(&rig, &o.hash, 2).unwrap_err().contains("沒有按 Enter"));
    assert_eq!(sent(&rig), [DOWN]);
}

#[test]
fn 略過權限警告_全文照給_按同意不送數字鍵() {
    let rig = rig_with(bypass());
    let o = offer(&rig);
    assert!(o.text.contains("WARNING: Claude Code running in Bypass Permissions mode") && o.text.contains("you accept all responsibility"), "{}", o.text);
    assert!(!o.text.contains("synthetic"), "框以外的字不送");
    assert_eq!(labels(&o), vec![(1, "No, exit"), (2, "Yes, I accept")]);
    then(&rig, vec![bypass(), bypass_on_yes(), AFTER.into()]);
    assert_eq!(answer(&rig, &o.hash, 2), Ok(()));
    assert_eq!(sent(&rig), [DOWN, ENTER]);
}

#[test]
fn 換帳號兩層都由本人按() {
    let rig = rig_with(account());
    let first = offer(&rig);
    assert!(first.text.contains("Started as") && first.text.contains("Logged in as"), "{}", first.text);
    assert_eq!(first.options_full.len(), 4);
    then(&rig, vec![account(), account_at(1), account_at(2), account_at(3), confirm()]);
    assert_eq!(answer(&rig, &first.hash, 4), Ok(()));
    assert_eq!(sent(&rig), [DOWN, DOWN, DOWN, ENTER]);

    // 第二層是另一個框：舊的雜湊按不下去，要看過這一層再按
    let rig = rig_with(confirm());
    assert!(answer(&rig, &first.hash, 1).unwrap_err().contains("變了"));
    let second = offer(&rig);
    assert!(second.text.contains("shares its history"), "{}", second.text);
    assert_eq!(labels(&second), vec![(1, "Continue"), (2, "Go Back")]);
    let on_continue = confirm().replace("    Continue\n", "  ❯ Continue\n").replace("❯ Go Back", "  Go Back");
    then(&rig, vec![confirm(), on_continue, AFTER.into()]);
    assert_eq!(answer(&rig, &second.hash, 1), Ok(()));
    assert_eq!(sent(&rig), [UP, ENTER]);
}
