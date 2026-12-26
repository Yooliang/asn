use super::input::{empty_prompt_under_login, login_released, login_typed};
use super::*;

macro_rules! shot {
    ($name:literal) => {
        include_str!(concat!("../../../tests/fixtures/claude-2.1.358/", $name, ".txt"))
    };
}

const EXPIRED: &str = shot!("login-expired");
const EXPIRED_401: &str = shot!("login-401");
const REVOKED: &str = shot!("login-revoked");
const NOT_LOGGED_IN: &str = shot!("not-logged-in");
const CANCELLED: &str = shot!("login-cancelled");
const REJECTED: &str = shot!("login-code-rejected");
const REJECTED_FIRST_RUN: &str = shot!("first-run-code-rejected");
const WEZ_REJECTED: &str = shot!("wez-login-code-rejected");
const IDLE: &str = shot!("idle");
const FINISHING: &str = shot!("login-finishing");
const EXPIRED_BOX: &str = shot!("login-expired-box.ansi");
const TYPED: &str = shot!("login-typed.ansi");
const WEZ_BOX: &str = shot!("wez-login-expired-box.ansi");
const WEZ_TYPED: &str = shot!("wez-login-typed.ansi");

fn kind(text: &str) -> Option<ClaudeScreenKind> {
    classify(text).map(|s| s.kind)
}

fn prompt_row(escaped: &str) -> i64 {
    escaped.lines().position(|l| l.contains("\u{1b}[0;2mnce")).unwrap() as i64
}

#[test]
fn _7806_真畫面的四種登入失效都認得_給一顆登入_標明要送指令() {
    for (name, text) in [("過期", EXPIRED), ("401", EXPIRED_401), ("作廢", REVOKED), ("沒登入", NOT_LOGGED_IN), ("按掉登入之後", CANCELLED), ("內建終端", shot!("wez-login-expired"))] {
        let s = classify(text).unwrap_or_else(|| panic!("{name} 認不出來"));
        assert_eq!(s.kind, ClaudeScreenKind::Login, "{name}");
        assert!(login_needs_command(&s), "{name}");
        assert_eq!(phone_options(&s, true).len(), 1, "{name}");
    }
}

#[test]
fn _7806_登入好了或接著聊下去_就不再算登入失效() {
    let after = |tail: &str| EXPIRED.replacen("\n\n──", &format!("\n\n{tail}\n\n──"), 1);
    let far = "  再多幾行\n  再多幾行\n  再多幾行\n  再多幾行";
    assert_eq!(kind(&after(&format!("❯ /login\n  ⎿  Login interrupted\n\n{far}"))), Some(ClaudeScreenKind::Login), "只是按掉登入：還是失效");
    for tail in [format!("❯ /login\n  ⎿  Login successful\n{far}"), format!("● 接著做\n{far}"), format!("❯ 再試一次\n{far}")] {
        assert_eq!(kind(&after(&tail)), None, "{tail}");
    }
}

#[test]
fn _7806_回覆和工具輸出裡的同一句話不算() {
    for line in [
        "  ∷ Login expired · Please run /login",
        "● ∷ Login expired · Please run /login",
        "❯ ∷ Login expired · Please run /login",
        "Login expired · Please run /login",
        "  Please run /login · API Error: 401 OAuth token has expired.",
        "∷ Usage limit reached · set to continue automatically at 12:53am",
        "∷ Please run /login · API Error: 500 Internal server error",
    ] {
        let text = EXPIRED.lines().map(|l| if l.starts_with('∷') { line } else { l }).collect::<Vec<_>>().join("\n");
        assert_eq!(kind(&text), None, "{line}");
    }
    let done = IDLE.lines().position(|l| l.starts_with('✻')).unwrap();
    let reply = IDLE.lines().position(|l| l.starts_with('●')).unwrap();
    let with = |middle: &str| IDLE.lines().take(reply).chain(middle.lines()).chain(IDLE.lines().skip(done + 1)).collect::<Vec<_>>().join("\n");
    for said in ["Not logged in · Please run /login", "Please run /login · API Error: 401 OAuth token has expired.", "Login reached its time limit · Please run /login"] {
        let ran = format!("● Bash(claude -p 你好)\n  ⎿ \u{a0}{said}");
        for tail in ["", "\n\n✢ Cogitating… (3s)", "\n  ⎿ \u{a0}Interrupted · What should Claude do instead?", "\n\n● 這台還沒登入"] {
            assert_eq!(kind(&with(&format!("{ran}{tail}"))), None, "{said}{tail}");
        }
        assert_eq!(kind(&with(&format!("  ⎿ \u{a0}{said}"))), Some(ClaudeScreenKind::Login), "接在提問底下的是真的：{said}");
    }
}

#[test]
fn _7806_輸入框的淡色提示不算有字_真的打了字才算() {
    assert!(empty_prompt_under_login(WEZ_BOX, 2, prompt_row(WEZ_BOX)));
    let row = prompt_row(EXPIRED_BOX);
    assert!(empty_prompt_under_login(EXPIRED_BOX, 2, row));
    assert!(!empty_prompt_under_login(EXPIRED_BOX, 3, row), "游標不在開頭");
    let typed = EXPIRED_BOX.replace("\u{1b}[0;2mnce fixed, send a message", "\u{1b}[0mnce fixed, send a message");
    assert_ne!(typed, EXPIRED_BOX);
    assert!(!empty_prompt_under_login(&typed, 2, row), "整句都是一般的字：是本人打的");
    let one = EXPIRED_BOX.replace("nce fixed, send a message", "");
    assert!(!empty_prompt_under_login(&one, 2, one.lines().position(|l| l.contains("7mO")).unwrap() as i64), "只有一個字、後面沒有淡色的：是本人打的");
}

#[test]
fn _7806_打了登入指令_下面跳出指令清單也認得() {
    for typed in [TYPED, WEZ_TYPED] {
        assert!(login_typed(typed) && !login_released(typed));
    }
    let wrapped = WEZ_TYPED.lines().position(|l| l.contains("plugin-authoring")).unwrap() + 1;
    let answer = WEZ_TYPED.lines().enumerate().map(|(i, l)| if i == wrapped { "    1. Yes" } else { l }).collect::<Vec<_>>().join("\n");
    assert!(!login_typed(&answer), "縮排不夠深的不是說明折下來的字");
    let other = TYPED.replace("/\u{1b}[1mlogin\u{1b}[0m", "/\u{1b}[1mlogin\u{1b}[0m-other");
    assert_ne!(other, TYPED);
    assert!(!login_typed(&other), "清單選到別的指令，按 Enter 會送出別的");
    let menu = TYPED.replace("/plugin-authoring", "這一行不是指令");
    assert_ne!(menu, TYPED);
    assert!(!login_typed(&menu), "下面不是指令清單");
}

#[test]
fn _7806_授權碼沒被接受的那一頁_給一顆登入_不當成要打指令() {
    let menu = phone_text(include_str!("../../../tests/fixtures/term-screens/claude-login-method.txt")).unwrap();
    for text in [REJECTED, REJECTED_FIRST_RUN, WEZ_REJECTED] {
        let s = classify(text).unwrap();
        assert_eq!(s.kind, ClaudeScreenKind::Login);
        assert!(login_rejected(&s) && !login_needs_command(&s));
        assert_eq!(phone_options(&s, true).iter().map(|o| (o.n, o.label.as_str())).collect::<Vec<_>>(), [(1, "登入")]);
        let shown = phone_text(text).unwrap();
        assert_eq!(shown.text, "需要登入");
        assert_ne!(shown.bind, menu.bind, "按下去會變成選登入方式：兩頁要分得開");
    }
    assert_eq!(kind(&REJECTED.replace("✘ OAuth error: ", "")), None);
    assert_eq!(kind(&REJECTED.replace("✘ OAuth error: ", "✘ ")), None);
    assert_eq!(kind(&REJECTED.replace("Press Enter to retry", "Press Enter to continue")), None);
}

#[test]
fn _7806_正在完成登入的那一下認得() {
    assert!(finishing_login(FINISHING));
    for text in [REJECTED, EXPIRED, NOT_LOGGED_IN] {
        assert!(!finishing_login(text));
    }
}

#[test]
fn _7806_額度用完的新畫面照舊認得() {
    assert_eq!(kind(shot!("usage-auto-continue")), Some(ClaudeScreenKind::UsageLimit));
    assert_eq!(classify(shot!("usage-menu")).map(|s| (s.kind, s.options.len())), Some((ClaudeScreenKind::UsageMenu, 3)));
    assert_eq!(kind(shot!("idle")), None);
}
