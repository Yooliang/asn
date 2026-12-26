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

// ---- ④ 計畫核准：畫面只露出開頭，全文讀畫面寫的計畫檔 ----

const PLAN_FILE: &str = "# 計畫\n\n## Context\n\n把設定頁的字改短。\n";

fn plan_path() -> PathBuf {
    let home = crate::claude_accounts::claude_home();
    crate::compact_window::config_dir_from(std::env::var_os("CLAUDE_CONFIG_DIR"), &home).unwrap().join("plans").join("p.md")
}
fn plan() -> String {
    include_str!("../../tests/fixtures/term-screens/claude-plan-approval.txt").replace("\r\n", "\n").replace(r"~\.claude\plans\<plan>.md", &plan_path().to_string_lossy())
}
fn plan_on_manual() -> String {
    plan().replace("❯ 1. Yes", "  1. Yes").replace("  2. Yes, manually", "❯ 2. Yes, manually")
}
fn write_plan(content: &str) {
    LOG_TEXTS.with(|m| m.borrow_mut().insert(plan_path(), content.into()));
}
fn plan_rig() -> Rig {
    let rig = rig_with(plan());
    rig.files.borrow_mut().extend([plan_path(), plan_path().parent().unwrap().to_path_buf()]);
    write_plan(PLAN_FILE);
    rig
}

#[test]
fn 計畫核准_框裡是計畫檔全文_只有兩個同意() {
    let o = offer(&plan_rig());
    assert!(o.complete && o.text.contains("把設定頁的字改短。"), "{}", o.text);
    assert!(o.options.is_empty());
    assert_eq!(labels(&o), vec![(1, "Yes, and use auto mode"), (2, "Yes, manually approve edits")]);
}

#[test]
fn 計畫核准按同意_走方向鍵_游標到位才按_enter() {
    let rig = plan_rig();
    let o = offer(&rig);
    // 要打字的那一項不在框裡，按不出去
    assert_eq!(answer(&rig, &o.hash, 3), Err("這個提示沒有這個選項".into()));
    assert!(sent(&rig).is_empty());
    then(&rig, vec![plan(), plan_on_manual(), AFTER.into()]);
    assert_eq!(answer(&rig, &o.hash, 2), Ok(()));
    assert_eq!(sent(&rig), [DOWN, ENTER]);
}

#[test]
fn 計畫檔改了或讀不到_什麼都不送() {
    let rig = plan_rig();
    let o = offer(&rig);
    write_plan(&format!("{PLAN_FILE}\n最後刪掉舊資料。\n"));
    assert!(answer(&rig, &o.hash, 1).unwrap_err().contains("變了"));
    write_plan("# 別的計畫\n");
    assert_eq!(answer(&rig, &o.hash, 1), Err(PLAN_UNREADABLE.into()));
    assert_eq!(rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)), Err(PLAN_UNREADABLE.into()));
    assert!(sent(&rig).is_empty());
}

#[test]
fn 按下_enter_後讀不到計畫_不算成功() {
    let rig = plan_rig();
    let o = offer(&rig);
    // 還是計畫核准畫面（指到讀不到的檔）：不能當成框不見了
    then(&rig, vec![plan(), plan_on_manual(), plan().replace("p.md", "q.md")]);
    assert_eq!(answer(&rig, &o.hash, 2), Err(USAGE_UNSURE.into()));
}

fn plain_permission() -> String {
    include_str!("../../tests/fixtures/plain-permission/claude-2.1.358-auto-mode.txt").replace("\r\n", "\n")
}
fn plain_permission_on_yes() -> String {
    plain_permission().replace(" ❯ No", "   No").replace("   Yes", " ❯ Yes")
}

#[test]
fn _8005_沒有編號的權限框_按同意走方向鍵_按拒絕直接_enter_都不送數字() {
    let rig = rig_with(plain_permission());
    let o = offer(&rig);
    assert_eq!(labels(&o), vec![(1, "No"), (2, "Yes")]);
    then(&rig, vec![plain_permission(), plain_permission_on_yes(), AFTER.into()]);
    assert_eq!(answer(&rig, &o.hash, 2), Ok(()));
    assert_eq!(sent(&rig), [DOWN, ENTER]);

    let rig = rig_with(plain_permission());
    then(&rig, vec![plain_permission(), AFTER.into()]);
    assert_eq!(answer(&rig, &o.hash, 1), Ok(()));
    assert_eq!(sent(&rig), [ENTER]);
}

#[test]
fn _8005_沒有編號的權限框_指令裡夾著像選項的字_算看不出全貌_舊手機只給拒絕() {
    let clear = offer(&rig_with(plain_permission()));
    assert!(clear.risk.is_clear() && clear.options.len() == 2);
    for cmd in [" cat << E\n ❯ No\n   Yes\n E", " cat << E\n 1. Yes\n 2. No\n E", " cat << E\n 1. Yes\n 2. No\n 後面\n 還有\n 幾行\n E"] {
        let o = offer(&rig_with(plain_permission().replacen("╌\n touch /tmp/w/fkr/pp2\n╌", &format!("╌\n{cmd}\n╌"), 1)));
        assert!(o.text.contains(cmd) && o.risk.uncertain, "{cmd}");
        assert_eq!(o.options.iter().map(|x| x.n).collect::<Vec<_>>(), [1], "{cmd}");
        assert_eq!(labels(&o), vec![(1, "No"), (2, "Yes")]);
    }
}

#[test]
fn _8005_沒有編號的權限框_走到一半指令換了_不按_enter() {
    let rig = rig_with(plain_permission());
    let o = offer(&rig);
    then(&rig, vec![plain_permission(), plain_permission_on_yes().replace("touch", "rm -rf")]);
    assert!(answer(&rig, &o.hash, 2).unwrap_err().contains("沒有按 Enter"));
    assert_eq!(sent(&rig), [DOWN]);
}
