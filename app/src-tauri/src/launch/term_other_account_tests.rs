// #2725 ②：換帳號畫面替本人選「繼續，之後不再問」時實際送了哪些鍵。
// 這支檔案由 term/tests.rs 用 include! 放進 mux_mode::other_account（所以不能有 //! 內層註解）

use super::*;

const UP: &str = "\u{1b}[A";
const DOWN: &str = "\u{1b}[B";
const ENTER: &str = "\r";
static QUEUE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn queue_guard() -> std::sync::MutexGuard<'static, ()> {
    use crate::launch::auto_continue as auto;
    let guard = QUEUE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    auto::take_asks();
    auto::take_notices();
    auto::take_answers();
    auto::take_refresh();
    guard
}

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

#[test]
fn 無頭版讀到換帳號畫面_帳號設定開著才替本人按完_認不得的變體只通知() {
    let _queue = queue_guard();
    use super::super::super::screen_loop::ScreenLoop;
    use crate::launch::auto_continue as auto;
    let rig = permission_rig();
    *rig.runner.inner.screen.borrow_mut() = menu();
    let quiet = |_: u64, _: &str| {};
    let mut watch = ScreenLoop::new(true, None, None);

    watch.tick(&rig.svc, 1_000_000, false, None, &quiet);
    assert!(auto::take_refresh(), "要請收發室問一次帳號設定");
    assert!(auto::take_asks().is_empty() && sent(&rig).is_empty(), "提示與自動選都關：不問、不按");
    assert_eq!(auto::take_notices().len(), 1, "提示與自動選都關：照樣讀畫面，認得的換帳號畫面通知本人");

    watch.tick(&rig.svc, 1_060_000, true, None, &quiet);
    let asks = auto::take_asks();
    assert_eq!(asks.len(), 1);
    assert!(sent(&rig).is_empty(), "收發室還沒回「開」不按");

    auto::push_answer(asks[0].clone(), auto::Answer::Yes);
    let mut screens = vec![menu()];
    screens.extend(first_layer());
    screens.extend([confirm(), confirm(), confirm_on_continue()]);
    *rig.runner.inner.screens.borrow_mut() = screens;
    *rig.runner.inner.screen.borrow_mut() = SESSION_SCREEN.into();
    watch.tick(&rig.svc, 1_120_000, true, None, &quiet);
    assert_eq!(sent(&rig), [DOWN, DOWN, DOWN, ENTER, UP, ENTER]);
    let done = auto::take_notices();
    assert_eq!(done.len(), 1);
    assert!(done[0].continued);

    rig.runner.inner.screens.borrow_mut().clear();
    *rig.runner.inner.screen.borrow_mut() = menu().replace("Exit Claude Code", "Leave Claude Code");
    watch.tick(&rig.svc, 1_180_000, true, None, &quiet);
    assert_eq!(sent(&rig).len(), 6, "認不得的變體一個鍵都不送");
    let stuck = auto::take_notices();
    assert_eq!(stuck.len(), 1);
    assert!(!stuck[0].continued);
    watch.tick(&rig.svc, 1_240_000, true, None, &quiet);
    assert!(auto::take_notices().is_empty(), "同一段停著只通知一次");
    *rig.runner.inner.screen.borrow_mut() = SESSION_SCREEN.into();
    watch.tick(&rig.svc, 1_300_000, true, None, &quiet);
    *rig.runner.inner.screen.borrow_mut() = menu().replace("Exit Claude Code", "Leave Claude Code");
    watch.tick(&rig.svc, 1_360_000, true, None, &quiet);
    assert_eq!(auto::take_notices().len(), 1, "畫面消失後又出現要再通知");
}

#[test]
fn 無頭版啟動就掛上讀換帳號畫面_收發室那一端拿得到佇列() {
    let start = crate::settings::src_scan::prod_source(include_str!("term/headless.rs"));
    assert!(start.contains("start_screen_watch(terms.clone(), work_dir)"));
    let mail = crate::settings::src_scan::prod_source(include_str!("../bridge/core/auto_continue_notice.rs"));
    assert!(mail.contains("cfg(all(term_host, not(test)))"));
}

fn 按失敗的組裝(rig: &Rig) {
    *rig.runner.inner.screen.borrow_mut() = menu();
    *rig.runner.inner.fail_substr.borrow_mut() = Some("send-text".into());
}

#[test]
fn 無頭版按換帳號畫面時送鍵失敗_通知寫沒有繼續_紀錄寫沒有按完() {
    let _queue = queue_guard();
    use super::super::super::screen_loop::ScreenLoop;
    use crate::launch::auto_continue as auto;
    let rig = permission_rig();
    *rig.runner.inner.screen.borrow_mut() = menu();
    let lines = std::cell::RefCell::new(Vec::<String>::new());
    let note = |_: u64, line: &str| lines.borrow_mut().push(line.to_string());
    let mut watch = ScreenLoop::new(true, None, None);
    watch.tick(&rig.svc, 1_060_000, true, None, &note);
    let asks = auto::take_asks();
    assert_eq!(asks.len(), 1);
    auto::push_answer(asks[0].clone(), auto::Answer::Yes);
    按失敗的組裝(&rig);
    lines.borrow_mut().clear();
    watch.tick(&rig.svc, 1_120_000, true, None, &note);
    let notices = auto::take_notices();
    assert_eq!(notices.len(), 1);
    assert!(!notices[0].continued, "按失敗不能告訴本人已經繼續");
    assert!(lines.borrow().iter().any(|l| l.contains("沒有按完")), "{:?}", lines.borrow());
    assert!(!lines.borrow().iter().any(|l| l.contains("已替本人選繼續")));
    watch.tick(&rig.svc, 1_180_000, true, None, &note);
    assert!(auto::take_notices().is_empty(), "按失敗通知過了，不再補一則");
}

#[test]
fn _2725_無頭版帳號設定沒開_認得的換帳號畫面不按但通知本人一次() {
    let _queue = queue_guard();
    use super::super::super::screen_loop::ScreenLoop;
    use crate::launch::auto_continue as auto;
    let rig = permission_rig();
    *rig.runner.inner.screen.borrow_mut() = menu();
    let quiet = |_: u64, _: &str| {};
    let mut watch = ScreenLoop::new(true, None, None);
    let mut now = 1_000_000;
    for round in ["第一次停住", "畫面消失後又停住"] {
        watch.tick(&rig.svc, now, true, None, &quiet);
        let asks = auto::take_asks();
        assert_eq!(asks.len(), 1, "{round}");
        assert!(auto::take_notices().is_empty(), "{round}：還在等回話，先不通知");
        auto::push_answer(asks[0].clone(), auto::Answer::No);
        watch.tick(&rig.svc, now + 60_000, true, None, &quiet);
        let held = auto::take_notices();
        assert_eq!(held.len(), 1, "{round}");
        assert!(!held[0].continued, "{round}");
        watch.tick(&rig.svc, now + 120_000, true, None, &quiet);
        assert!(auto::take_notices().is_empty(), "{round}：同一段停著只通知一次");
        *rig.runner.inner.screen.borrow_mut() = SESSION_SCREEN.into();
        watch.tick(&rig.svc, now + 180_000, true, None, &quiet);
        *rig.runner.inner.screen.borrow_mut() = menu();
        now += 240_000;
    }
    assert!(sent(&rig).is_empty(), "設定沒開一個鍵都不送");
}

#[test]
fn _2725_無頭版提示與帳號設定都關_照樣讀畫面_換帳號畫面通知本人一次_不問不按() {
    let _queue = queue_guard();
    use super::super::super::screen_loop::ScreenLoop;
    use crate::launch::auto_continue as auto;
    let rig = permission_rig();
    let quiet = |_: u64, _: &str| {};
    let mut watch = ScreenLoop::new(true, None, None);
    let mut now = 1_000_000;
    let variant = menu().replace("Exit Claude Code", "Leave Claude Code");
    for (round, screen) in [("認得的選單", menu()), ("認不得的變體", variant)] {
        *rig.runner.inner.screen.borrow_mut() = screen.clone();
        watch.tick(&rig.svc, now, false, None, &quiet);
        let told = auto::take_notices();
        assert_eq!(told.len(), 1, "{round}：通知本人一次");
        assert!(!told[0].continued, "{round}：沒有替本人按");
        watch.tick(&rig.svc, now + 60_000, false, None, &quiet);
        assert!(auto::take_notices().is_empty(), "{round}：同一段停著只通知一次");
        *rig.runner.inner.screen.borrow_mut() = SESSION_SCREEN.into();
        watch.tick(&rig.svc, now + 120_000, false, None, &quiet);
        *rig.runner.inner.screen.borrow_mut() = screen;
        watch.tick(&rig.svc, now + 180_000, false, None, &quiet);
        assert_eq!(auto::take_notices().len(), 1, "{round}：消失後又出現要再通知");
        *rig.runner.inner.screen.borrow_mut() = SESSION_SCREEN.into();
        watch.tick(&rig.svc, now + 240_000, false, None, &quiet);
        now += 300_000;
    }
    assert!(auto::take_asks().is_empty(), "提示與自動選都關：不問後台");
    assert!(sent(&rig).is_empty(), "一個鍵都不送");
}

#[test]
fn _2725_認不得的變體停著_讀與不讀來回切_只通知一次_都關時也留最後幾行() {
    let _queue = queue_guard();
    use super::super::super::screen_loop::ScreenLoop;
    use crate::launch::auto_continue as auto;
    let rig = permission_rig();
    let lines = std::cell::RefCell::new(Vec::<String>::new());
    let note = |_: u64, line: &str| lines.borrow_mut().push(line.to_string());
    let mut watch = ScreenLoop::new(true, None, None);
    *rig.runner.inner.screen.borrow_mut() = menu().replace("Exit Claude Code", "Leave Claude Code");
    watch.tick(&rig.svc, 1_000_000, false, None, &note);
    let first = auto::take_notices();
    assert_eq!(first.len(), 1, "都關：變體通知本人");
    assert!(!first[0].continued);
    assert!(lines.borrow().iter().any(|l| l.contains("認不得") && l.contains("最後")), "都關也留最後幾行：{:?}", lines.borrow());
    assert!(lines.borrow().iter().any(|l| l.starts_with("  ")), "最後幾行逐行寫進紀錄");
    watch.tick(&rig.svc, 1_060_000, true, None, &note);
    watch.tick(&rig.svc, 1_120_000, false, None, &note);
    watch.tick(&rig.svc, 1_180_000, true, None, &note);
    watch.tick(&rig.svc, 1_240_000, false, None, &note);
    assert!(auto::take_notices().is_empty(), "關、開、關來回切，同一段變體只通知一次");
    assert!(sent(&rig).is_empty(), "一個鍵都不送");
    auto::take_asks();
}

#[test]
fn _2725_無頭版問不到帳號設定_等過一輪才通知本人() {
    let _queue = queue_guard();
    use super::super::super::screen_loop::ScreenLoop;
    use crate::launch::auto_continue as auto;
    let rig = permission_rig();
    *rig.runner.inner.screen.borrow_mut() = menu();
    let quiet = |_: u64, _: &str| {};
    let mut watch = ScreenLoop::new(true, None, None);
    watch.tick(&rig.svc, 1_000_000, true, None, &quiet);
    let asks = auto::take_asks();
    assert_eq!(asks.len(), 1);
    auto::push_answer(asks[0].clone(), auto::Answer::Unknown);
    watch.tick(&rig.svc, 1_030_000, true, None, &quiet);
    assert!(auto::take_notices().is_empty(), "第一輪還在問，先不通知");
    watch.tick(&rig.svc, 1_090_000, true, None, &quiet);
    let held = auto::take_notices();
    assert_eq!(held.len(), 1);
    assert!(!held[0].continued);
    assert!(sent(&rig).is_empty(), "問不到一個鍵都不送");
    auto::take_asks();
}

#[test]
fn 視窗版共用的判斷按失敗_通知寫沒有繼續_紀錄寫沒有按完_回傳沒按成() {
    let _queue = queue_guard();
    use super::super::super::account_watch::AccountWatch;
    use crate::launch::auto_continue as auto;
    let rig = permission_rig();
    let id = rig.svc.watched_partners()[0].0.clone();
    let lines = std::cell::RefCell::new(Vec::<String>::new());
    let note = |_: u64, line: &str| lines.borrow_mut().push(line.to_string());
    let mut watch = AccountWatch::default();
    let text = menu();
    watch.see(&rig.svc, (&id, "小乙"), &[], &text, 1_000_000, &note);
    let asks = auto::take_asks();
    assert_eq!(asks.len(), 1);
    auto::push_answer(asks[0].clone(), auto::Answer::Yes);
    watch.take_answers(1_060_000);
    按失敗的組裝(&rig);
    lines.borrow_mut().clear();
    let pressed = watch.see(&rig.svc, (&id, "小乙"), &[], &text, 1_120_000, &note);
    assert!(!pressed, "按失敗不能算按過");
    let notices = auto::take_notices();
    assert_eq!(notices.len(), 1);
    assert!(!notices[0].continued);
    assert!(lines.borrow().iter().any(|l| l.contains("沒有按完")), "{:?}", lines.borrow());
}

#[test]
fn 無頭版讀到權限框_提示表有它_手機要傳的請求本文與選項都有() {
    let _queue = queue_guard();
    use super::super::super::screen_loop::ScreenLoop;
    let rig = permission_rig();
    let quiet = |_: u64, _: &str| {};
    let mut watch = ScreenLoop::new(true, None, None);
    watch.tick(&rig.svc, 1_000_000, false, None, &quiet);
    let shown = crate::launch::term::partner_notices();
    assert_eq!(shown.iter().filter(|n| n.code == "permission").count(), 1, "{shown:?}");
    let offer = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
    let body = crate::perm_remote::offer_body(&offer);
    assert!(body["prompt_text"].as_str().unwrap().contains("mkdir c1dir"), "{body}");
    assert!(body["options"].as_array().is_some_and(|o| o.len() >= 2), "{body}");

    crate::launch::screen_watch::set_user_off(true);
    watch.tick(&rig.svc, 1_060_000, false, None, &quiet);
    crate::launch::screen_watch::set_user_off(false);
    assert!(crate::launch::term::partner_notices().is_empty(), "畫面監看的開關關著就清空，已發的請求會被撤回");

    watch.tick(&rig.svc, 1_120_000, false, None, &quiet);
    *rig.runner.inner.screen.borrow_mut() = SESSION_SCREEN.into();
    watch.tick(&rig.svc, 1_180_000, false, None, &quiet);
    assert!(crate::launch::term::partner_notices().is_empty(), "畫面回到正常，提示表跟著清掉");
}

#[test]
fn _8607_無頭版也計時_停在確認框滿五分鐘就排通知() {
    let _queue = queue_guard();
    use crate::launch::stuck_prompt::{take_pending, StuckWatch, QUEUE_TEST_LOCK, STUCK_AFTER_MS};
    let _pending = QUEUE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    take_pending();
    let rig = permission_rig();
    let d = tempfile::tempdir().unwrap();
    let mut watch = super::super::super::screen_loop::ScreenLoop::new(true, None, Some(StuckWatch::load(&d.path().join("stuck.json"), 1)));
    let quiet = |_: u64, _: &str| {};
    watch.tick(&rig.svc, 1_000_000, false, None, &quiet);
    assert!(take_pending().is_empty(), "剛停下來還不通知");
    watch.tick(&rig.svc, 1_000_000 + STUCK_AFTER_MS, false, None, &quiet);
    let got = take_pending();
    assert_eq!(got.iter().map(|p| p.partner.clone()).collect::<Vec<_>>(), [Some(code_of("小乙"))]);
}

#[test]
fn _8607_登入逾時和停在選單_兩版讀同一份監看結果() {
    for src in [include_str!("../bridge/core/login_notice.rs"), include_str!("../bridge/core/stuck_prompt_notice.rs")] {
        assert!(src.contains("cfg(all(term_host, not(test)))") && !src.contains("feature = \"gui\""));
    }
}

#[test]
fn _8607_同一輪監看_有人看畫面的那一版_沒對話的視窗過了前期就不讀_提示開著不問帳號設定() {
    let _queue = queue_guard();
    use crate::launch::auto_continue as auto;
    let rig = permission_rig();
    *rig.runner.inner.screen.borrow_mut() = SESSION_SCREEN.into();
    let reads = || rig.runner.args().iter().filter(|a| a.iter().any(|x| x == "get-text")).count();
    let quiet = |_: u64, _: &str| {};
    for (unattended, later) in [(false, 0), (true, 1)] {
        let mut watch = super::super::super::screen_loop::ScreenLoop::new(unattended, None, None);
        let before = reads();
        watch.tick(&rig.svc, 1_000_000, true, None, &quiet);
        assert!(reads() > before, "剛開的都讀");
        assert_eq!(auto::take_refresh(), unattended);
        let first = reads();
        watch.tick(&rig.svc, 1_000_000 + 60 * 60_000, true, None, &quiet);
        assert_eq!(usize::from(reads() > first), later);
    }
}

include!("term_screen_loop_tests.rs");

#[test]
fn _8930_別家的視窗出現一樣的字_不進換帳號那條自動按鍵的路() {
    let _queue = queue_guard();
    use crate::launch::auto_continue as auto;
    let rig = permission_rig();
    rig.svc.inner.lock().unwrap().sessions.iter_mut().for_each(|s| s.kind = "window".into());
    *rig.runner.inner.screen.borrow_mut() = menu();
    let mut watch = super::super::super::screen_loop::ScreenLoop::new(true, None, None);
    [false, true].into_iter().zip([1_000_000, 1_060_000]).for_each(|(prompts, now)| drop(watch.tick(&rig.svc, now, prompts, None, &|_, _| {})));
    assert!(auto::take_asks().is_empty() && auto::take_notices().is_empty() && sent(&rig).is_empty());
}
