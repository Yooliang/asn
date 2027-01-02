use super::input::{empty_prompt, empty_prompt_under_login, login_released, login_typed};
use super::*;

const METHOD: &str = include_str!("../../../tests/fixtures/term-screens/claude-login-method.txt");
const REAL: &str = include_str!("../../../tests/fixtures/term-screens/claude-login-method-2.1.346.txt");
const EXPIRED: &str = include_str!("../../../tests/fixtures/term-screens/claude-login-expired.synthetic.txt");
const TRUST: &str = include_str!("../../../tests/fixtures/term-screens/claude-trust-folder.txt");
const RULE: &str = "────────────────────────────────────────";

fn boxed(inside: &str) -> String {
    format!("{EXPIRED}\n{RULE}\n❯ {inside}\n{RULE}\n  ? for shortcuts\n")
}

fn row_of(screen: &str) -> i64 {
    screen.lines().position(|l| l.starts_with('❯')).unwrap() as i64
}

fn labels(s: &ClaudeScreen) -> Vec<(u32, String, OptionKind)> {
    phone_options_full(s).into_iter().map(|o| (o.n, o.label, o.kind)).collect()
}

#[test]
fn 登入畫面算要傳到手機的種類() {
    assert!(LOGIN_ASKABLE);
    assert!(goes_to_phone("login"), "登入進傳到手機的種類；能不能建請求由後台的能力閘門決定");
    assert!(goes_to_window_ask("login") && goes_to_window_ask("trust") && goes_to_window_ask("bypass_warning") && goes_to_window_ask("login_code"));
    for other in ["permission", "usage_menu", "plan_approval", "question", "held_message", "other_account", "attention"] {
        assert!(!goes_to_window_ask(other), "{other} 不放進沒有夥伴代號的框");
    }
}

#[test]
fn 全新視窗的登入方式選單_只給一顆登入_不是三個選項() {
    let s = classify(METHOD).unwrap();
    assert_eq!(s.kind, ClaudeScreenKind::Login);
    assert_eq!(labels(&s), vec![(1, "登入".to_string(), OptionKind::Other)]);
    assert_eq!(phone_options(&s, true).iter().map(|o| (o.n, o.label.as_str())).collect::<Vec<_>>(), vec![(1, "登入")]);
    let p = phone_text(METHOD).unwrap();
    assert_eq!(p.text, "需要登入");
    assert!(p.complete && !p.text.contains("Console") && !p.text.contains("Bedrock"));
    assert!(!login_needs_command(&s));
}

#[test]
fn 登入方式第一項不是訂閱帳號_不給按鈕() {
    let changed = METHOD.replace("1. Claude account with subscription", "1. Something else entirely");
    let s = classify(&changed).unwrap();
    assert_eq!(s.kind, ClaudeScreenKind::Login);
    assert!(labels(&s).is_empty() && phone_options(&s, true).is_empty());
    let moved = METHOD.replace("1. Claude account with subscription", "9. Claude account with subscription");
    assert!(labels(&classify(&moved).unwrap()).is_empty());
}

#[test]
fn 登入失效的一行_也只給一顆登入_並標明要送指令() {
    let page = boxed("");
    let s = classify(&page).unwrap();
    assert_eq!(s.kind, ClaudeScreenKind::Login);
    assert!(login_needs_command(&s));
    assert_eq!(labels(&s), vec![(1, "登入".to_string(), OptionKind::Other)]);
    let menu = phone_text(METHOD).unwrap();
    let expired = phone_text(&page).unwrap();
    assert_eq!(menu.text, expired.text);
    assert_ne!(menu.bind, expired.bind, "兩種登入畫面的雜湊要分得開");
}

#[test]
fn 登入畫面不放開成別的種類() {
    for text in [TRUST, METHOD, &boxed("")] {
        let s = classify(text).unwrap();
        let kinds: Vec<OptionKind> = phone_options_full(&s).iter().map(|o| o.kind).collect();
        assert!(!kinds.contains(&OptionKind::AllowOnce) && !kinds.contains(&OptionKind::Deny));
    }
    assert_eq!(classify(TRUST).unwrap().kind, ClaudeScreenKind::TrustFolder);
}

#[test]
fn 輸入框空的才算_登入失效的提示下面照樣認得() {
    let empty = boxed("");
    assert!(empty_prompt_under_login(&empty, 2, row_of(&empty)));
    assert!(!empty_prompt(&empty, 2, row_of(&empty)), "一般的空框判斷不因為登入失效而放寬");
    let half = boxed("寫到一半的字");
    assert!(!empty_prompt_under_login(&half, 2, row_of(&half)));
    let typed = boxed("/login");
    assert!(!empty_prompt_under_login(&typed, 2, row_of(&typed)));
    assert!(!empty_prompt_under_login(&empty, 3, row_of(&empty)), "游標不在提示符號後一格不算空");
}

#[test]
fn 只有登入失效時才認得框裡的登入指令() {
    let typed = boxed("/login");
    assert!(login_typed(&typed) && !login_released(&typed));
    let half = boxed("/login 然後再說");
    assert!(!login_typed(&half));
    assert!(login_released(&boxed("")));
    let usage = format!("  ⎿  You've hit your limit · resets 9pm\n{RULE}\n❯ /login\n{RULE}\n  ? for shortcuts\n");
    assert!(!login_typed(&usage), "不是登入失效的畫面不算");
}

#[test]
fn 實機_2_1_346_的登入方式畫面_橫幅不影響_三項都在_第一項認得() {
    let s = classify(REAL).expect("真畫面要認得");
    assert_eq!(s.kind, ClaudeScreenKind::Login);
    assert_eq!(s.cursor, 0);
    assert_eq!(s.options.iter().map(|o| o.n).collect::<Vec<_>>(), vec![1, 2, 3]);
    assert!(s.options[0].label.starts_with("Claude account with subscription"), "{:?}", s.options[0]);
    assert!(s.options[1].label.starts_with("Anthropic Console") && s.options[2].label.starts_with("3rd-party"));
    assert!(!login_needs_command(&s));
    assert_eq!(labels(&s), vec![(1, "登入".to_string(), OptionKind::Other)]);
    assert_eq!(phone_text(REAL).unwrap().text, "需要登入");
}

#[test]
fn 實機畫面的第一項不是訂閱帳號_不給按鈕() {
    let changed = REAL.replace("1. Claude account with subscription", "1. Something else entirely");
    assert!(labels(&classify(&changed).unwrap()).is_empty());
}
