use super::super::claude_screen::{classify, shows_usage_notice, strip_unsafe, without_countdown, ClaudeScreen, ClaudeScreenKind as K};
use super::super::screen_catalog::{code_of, label_of};
use super::{is_secret_line, shorten, EXCERPT_MAX_CHARS, REDACTED};

pub(super) struct Found {
    pub excerpt: String,
    pub basis: String,
    pub code: &'static str,
}

pub(super) fn detect(text: &str) -> Option<Found> {
    let s = classify(text).filter(|s| covered(s, text))?;
    let code = code_of(s.kind);
    let mut lines: Vec<String> = Vec::new();
    lines.push(label_of(code).unwrap_or(code).to_string());
    if shows_question(s.kind) && !s.question.trim().is_empty() {
        lines.push(s.question.trim().to_string());
    }
    for (i, o) in s.options.iter().enumerate() {
        let mark = if i == s.cursor { '❯' } else { ' ' };
        lines.push(format!("{mark} {}. {}", o.n, o.label));
    }
    let kept: Vec<String> = lines.iter().map(|l| safe(l)).collect();
    let excerpt: String = kept.join("\n").chars().take(EXCERPT_MAX_CHARS).collect();
    let mut basis: Vec<String> = lines.iter().map(|l| strip_unsafe(l)).collect();
    if matches!(s.kind, K::PlanApproval | K::TrustFolder) {
        basis.extend(text.lines().map(|l| strip_unsafe(l).trim().to_string()).filter(|l| !l.is_empty()));
    }
    let basis = without_countdown(&format!("{code}\n{}", basis.join("\n")));
    Some(Found { excerpt, basis, code })
}

fn notified(kind: K) -> bool {
    matches!(kind, K::TrustFolder | K::ExternalImports | K::Question | K::QuestionView | K::PlanApproval | K::Attention)
}

fn covered(s: &ClaudeScreen, text: &str) -> bool {
    notified(s.kind) && (s.kind != K::Attention || (s.pickable && line_above_options_asks(&s.question) && !shows_usage_notice(text)))
}

fn shows_question(kind: K) -> bool {
    matches!(kind, K::Question | K::QuestionView | K::Attention)
}

fn line_above_options_asks(question: &str) -> bool {
    let t = question.trim_end();
    t.ends_with('?') || t.ends_with('？')
}

fn safe(line: &str) -> String {
    let clean = strip_unsafe(line);
    let clean = clean.trim_end();
    if is_secret_line(clean) || has_email(clean) {
        REDACTED.to_string()
    } else {
        shorten(clean)
    }
}

fn has_email(line: &str) -> bool {
    line.split(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '(' | ')' | '"' | '\'' | ',' | ';' | '?' | '？')).any(|w| {
        w.split_once('@').is_some_and(|(user, host)| !user.is_empty() && host.trim_end_matches('.').contains('.'))
    })
}

#[cfg(test)]
mod tests {
    use super::super::super::screen_catalog::SCREEN_CATALOG;
    use super::super::{StuckPrompt, StuckWatch, COOLDOWN_MS, REDACTED, STUCK_AFTER_MS};
    use crate::partner::id::DisplayName;

    const T: u64 = 1_800_000_000_000;

    macro_rules! fx {
        ($n:literal) => {
            (include_str!(concat!("../../tests/fixtures/term-screens/", $n, ".txt")).replace("\r\n", "\n"), $n)
        };
    }

    fn watch(w: &mut StuckWatch, screen: &str, now: u64) -> Option<StuckPrompt> {
        w.observe(&DisplayName::new("甲"), Some(screen), now)
    }

    fn stuck_after(screen: &str, wait: u64) -> Option<StuckPrompt> {
        let mut w = StuckWatch::default();
        assert_eq!(watch(&mut w, screen, T), None, "剛出現");
        watch(&mut w, screen, T + wait)
    }

    #[test]
    fn 真畫面_信任資料夾_提問_計畫_停滿五分鐘各通知一次() {
        for ((text, name), code, label, option) in [
            (fx!("claude-trust-folder"), "trust", "等你回答：信任資料夾", "Yes, I trust this folder"),
            (fx!("../claude-2.1.358/trust-folder"), "trust", "等你回答：信任資料夾", "Yes, I trust this folder"),
            (fx!("claude-trust-folder-yes-selected"), "trust", "等你回答：信任資料夾", "No, exit"),
            (fx!("claude-ask-user-question"), "question", "等你回答：問題", "藍色"),
            (fx!("claude-plan-approval"), "plan_approval", "等你回答：計畫", "Yes, manually approve edits"),
        ] {
            let mut w = StuckWatch::default();
            assert_eq!(watch(&mut w, &text, T), None, "{name} 剛出現");
            assert_eq!(watch(&mut w, &text, T + STUCK_AFTER_MS - 1), None, "{name} 差一毫秒");
            let p = watch(&mut w, &text, T + STUCK_AFTER_MS).unwrap_or_else(|| panic!("{name} 停滿五分鐘要通知"));
            assert_eq!((p.screen_code, p.switch_model), (Some(code), false), "{name}");
            assert!(p.excerpt.starts_with(label) && p.excerpt.contains(option), "{name}：{}", p.excerpt);
            assert_eq!(watch(&mut w, &text, T + 3 * STUCK_AFTER_MS), None, "{name} 同一個畫面只通知一次");
        }
    }

    #[test]
    fn 真畫面_匯入資料夾外的檔_停滿五分鐘通知一次_擷取不帶檔案路徑() {
        let (text, name) = fx!("claude-external-imports");
        let mut w = StuckWatch::default();
        assert_eq!(watch(&mut w, &text, T), None, "剛出現");
        assert_eq!(watch(&mut w, &text, T + STUCK_AFTER_MS - 1), None, "差一毫秒");
        let p = watch(&mut w, &text, T + STUCK_AFTER_MS).unwrap_or_else(|| panic!("{name} 停滿五分鐘要通知"));
        assert_eq!((p.screen_code, p.switch_model), (Some("external_imports"), false));
        assert_eq!(p.excerpt, "等你回答：匯入資料夾外的檔\n❯ 1. No, disable external imports\n  2. Yes, allow external imports");
        assert!(!p.excerpt.contains("/tmp") && !p.excerpt.contains("notes.md"), "{}", p.excerpt);
        assert_eq!(watch(&mut w, &text, T + 3 * STUCK_AFTER_MS), None, "同一個畫面只通知一次");
        let other = text.replace("notes.md", "other.md");
        watch(&mut w, &other, T + 3 * STUCK_AFTER_MS + 1);
        assert_eq!(watch(&mut w, &other, T + 4 * STUCK_AFTER_MS + 1), None, "路徑不同不算新畫面，也就不會把路徑帶進通知");
    }

    #[test]
    fn 後台認得每一種會通知的畫面代號_標題照它寫() {
        let edge = include_str!("../../../../supabase/functions/_shared/waiting_notice.ts");
        let screens = edge.lines().find(|l| l.starts_with("const STUCK_SCREENS = ")).expect("後台收畫面代號的清單");
        let sql = include_str!("../../../../supabase/migrations/20261219040000_waiting_notice_external_imports_title.sql");
        let head = "when 'stuck_prompt' then case p_tool";
        let titles = &sql[sql.find(head).expect("依畫面代號換標題") + head.len()..];
        let titles = &titles[..titles.find(" end").unwrap()];
        let codes: Vec<&str> = SCREEN_CATALOG.iter().filter(|e| super::notified(e.kind)).map(|e| e.code).collect();
        assert_eq!(codes.len(), 6, "{codes:?}");
        for code in &codes {
            assert!(screens.contains(&format!("\"{code}\"")), "後台的清單少了 {code}：{screens}");
            assert!(titles.contains(&format!("when '{code}' then")), "標題少了 {code}");
        }
        assert_eq!(screens.matches('"').count(), codes.len() * 2, "後台的清單不多收：{screens}");
        assert_eq!(titles.matches("when '").count(), codes.len(), "標題不多寫");
    }

    #[test]
    fn 提問的擷取帶問題與選項_游標所在標出來() {
        let (text, _) = fx!("claude-ask-user-question");
        let p = stuck_after(&text, STUCK_AFTER_MS).expect("提問");
        assert_eq!(p.excerpt, "等你回答：問題\n你比較喜歡哪一個顏色？\n❯ 1. 紅色\n  2. 藍色");
    }

    #[test]
    fn 同一個畫面沿用冷卻_消失又出現冷卻內不重寄_冷卻過了再寄() {
        let (text, _) = fx!("claude-plan-approval");
        let (idle, _) = fx!("claude-idle-auto-mode");
        let mut w = StuckWatch::default();
        watch(&mut w, &text, T);
        assert!(watch(&mut w, &text, T + STUCK_AFTER_MS).is_some());
        watch(&mut w, &idle, T + STUCK_AFTER_MS + 1);
        let back = T + 2 * STUCK_AFTER_MS;
        watch(&mut w, &text, back);
        assert_eq!(watch(&mut w, &text, back + STUCK_AFTER_MS), None, "冷卻內同一個畫面不重寄");
        watch(&mut w, &idle, back + STUCK_AFTER_MS + 1);
        let later = T + COOLDOWN_MS + STUCK_AFTER_MS;
        watch(&mut w, &text, later);
        assert!(watch(&mut w, &text, later + STUCK_AFTER_MS).is_some(), "冷卻過了再寄");
    }

    #[test]
    fn 自己打開的選擇清單_閒置與執行中_不通知() {
        for (text, name) in [
            fx!("../claude-2.1.358/theme-command"),
            fx!("claude-model-picker"),
            fx!("claude-resume-picker"),
            fx!("claude-idle-auto-mode"),
            fx!("claude-idle-after-reply"),
            fx!("claude-running"),
            fx!("claude-auto-mode-teach"),
            fx!("claude-lookalike-model-text"),
            fx!("claude-lookalike-tool-output"),
            fx!("claude-1799-echo-numbered-no-input.synthetic"),
        ] {
            assert_eq!(stuck_after(&text, 10 * STUCK_AFTER_MS), None, "{name}");
        }
    }

    #[test]
    fn 已有專屬通知的畫面不走這裡() {
        for (text, name) in [
            fx!("claude-login-method"),
            fx!("claude-login-method-2.1.346"),
            fx!("claude-limit-menu.real"),
            fx!("claude-limit-weekly.real"),
            fx!("claude-bypass-warning.synthetic"),
            fx!("../claude-2.1.358/bypass-warning"),
            fx!("claude-firstrun-theme"),
            fx!("../claude-2.1.358/first-run-theme"),
            fx!("../claude-2.1.358/first-run-notes"),
            fx!("../claude-2.1.358/mcp-one"),
            fx!("../claude-2.1.358/mcp-many"),
            fx!("../claude-2.1.358/api-key"),
            fx!("../claude-2.1.358/settings-error"),
            fx!("claude-limit-menu-auto-armed.synthetic"),
            fx!("claude-limit-menu-paid-first.synthetic"),
        ] {
            assert_eq!(stuck_after(&text, 10 * STUCK_AFTER_MS), None, "{name}");
        }
        for (text, name) in [
            (include_str!("../../tests/fixtures/other-account/claude-other-account-confirm.synthetic.txt"), "other-account-confirm"),
            (include_str!("../../tests/fixtures/other-account/claude-other-account-copy-confirm.synthetic.txt"), "other-account-copy-confirm"),
            (include_str!("../../tests/fixtures/other-account/claude-other-account-menu.synthetic.txt"), "other-account-menu"),
        ] {
            assert_eq!(stuck_after(&text.replace("\r\n", "\n"), 10 * STUCK_AFTER_MS), None, "{name}");
        }
    }

    #[test]
    fn 這台已替這位建了詢問卡_不再補通知_沒建成的照補_權限框照舊() {
        let asked = crate::bridge::alert_key::test_partner("已建詢問卡的乙");
        let other = crate::bridge::alert_key::test_partner("沒建詢問卡的丙");
        let _lock = crate::perm_remote::ASKED_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                crate::perm_remote::publish_asked(Vec::new());
            }
        }
        let _reset = Reset;
        crate::perm_remote::publish_asked(vec![asked.to_string()]);
        let run = |who: &crate::partner::id::PartnerId, text: &str| {
            let mut w = StuckWatch::default();
            let shown = DisplayName::new("乙");
            assert_eq!(w.observe_session(&shown, Some(who), None, Some(text), T), None, "剛出現");
            w.observe_session(&shown, Some(who), None, Some(text), T + STUCK_AFTER_MS)
        };
        for (text, name) in [fx!("claude-trust-folder"), fx!("claude-ask-user-question"), fx!("claude-plan-approval"), (QUESTION_MENU.to_string(), "問句選單")] {
            assert_eq!(run(&asked, &text), None, "{name}：詢問卡已推過");
            assert!(run(&other, &text).is_some(), "{name}：沒建成詢問卡的要補");
        }
        let (bash, _) = fx!("claude-permission-bash");
        assert!(run(&asked, &bash).is_some(), "權限框的 5 分鐘保底照舊疊在詢問卡上");
        let (plan, _) = fx!("claude-plan-approval");
        let mut w = StuckWatch::default();
        let shown = DisplayName::new("乙");
        w.observe_session(&shown, Some(&asked), None, Some(&plan), T);
        assert_eq!(w.observe_session(&shown, Some(&asked), None, Some(&plan), T + STUCK_AFTER_MS), None, "詢問卡還在");
        crate::perm_remote::publish_asked(Vec::new());
        assert!(w.observe_session(&shown, Some(&asked), None, Some(&plan), T + STUCK_AFTER_MS + 3000).is_some(), "詢問卡撤掉了框還在，就補");
    }

    #[test]
    fn 權限框照舊只認提示字樣_認得的別種權限框不多寄() {
        let (bash, _) = fx!("claude-permission-bash");
        let p = stuck_after(&bash, STUCK_AFTER_MS).expect("Do you want to proceed?");
        assert_eq!(p.screen_code, None, "照舊的保底，帶原本的擷取");
        for (text, name) in [fx!("claude-permission-write"), fx!("claude-permission-webfetch")] {
            assert_eq!(stuck_after(&text, 10 * STUCK_AFTER_MS), None, "{name}");
        }
    }

    const QUESTION_MENU: &str = "────────────────────────────────────────\n Which branch should I push to?\n\n ❯ 1. main\n   2. dev\n\n Enter to confirm · Esc to exit\n";

    #[test]
    fn 認不出的選單_選項正上方那一行是問句才通知() {
        let p = stuck_after(QUESTION_MENU, STUCK_AFTER_MS).expect("問句選單");
        assert_eq!(p.screen_code, Some("attention"));
        assert_eq!(p.excerpt, "需要人工確認\nWhich branch should I push to?\n❯ 1. main\n  2. dev");
        let two_cursors = QUESTION_MENU.replace("   2. dev", " ❯ 2. dev");
        assert_eq!(stuck_after(&two_cursors, 10 * STUCK_AFTER_MS), None, "游標不只一個，認不出能按哪個");
        let quoted = format!("● 剛才的錯誤是：\n      ⎿  You've hit your limit · resets 3pm\n{QUESTION_MENU}");
        assert!(stuck_after(&quoted, STUCK_AFTER_MS).is_some(), "回覆裡引用的額度字樣不算額度選單");
        let statement = "────────────────────────────────────────\n Pick a color\n\n ❯ 1. Red\n   2. Blue\n\n Enter to confirm · Esc to exit\n";
        assert_eq!(stuck_after(statement, 10 * STUCK_AFTER_MS), None, "不是問句的選擇清單");
        let question = statement.replace("Pick a color", "Which color should I use？");
        assert_eq!(stuck_after(&question, STUCK_AFTER_MS).map(|p| p.screen_code), Some(Some("attention")), "全形問號也算");
    }

    #[test]
    fn 擷取的機密行省略_控制字元去掉() {
        let screen = "────────────────────────────────────────\n Use token=abc123 for the deploy?\n\n ❯ 1. Yes\n   2. \u{1b}[31mNo\n\n Enter to confirm · Esc to exit\n";
        let p = stuck_after(screen, STUCK_AFTER_MS).expect("問句選單");
        assert_eq!(p.excerpt.lines().nth(1), Some(REDACTED), "{}", p.excerpt);
        assert!(!p.excerpt.contains("abc123") && !p.excerpt.contains('\u{1b}'), "{}", p.excerpt);
        let account = QUESTION_MENU.replace("Which branch should I push to?", "Continue this session as someone@example.com?");
        let p = stuck_after(&account, STUCK_AFTER_MS).expect("問句選單");
        assert!(!p.excerpt.contains('@') && p.excerpt.lines().nth(1) == Some(REDACTED), "帳號不進後台：{}", p.excerpt);
    }

    #[test]
    fn 換了一份計畫或另一個資料夾_算新的畫面() {
        for ((text, name), from, to) in [(fx!("claude-plan-approval"), "   Context", "   Another plan"), (fx!("claude-trust-folder"), "trustdir", "otherdir")] {
            let other = text.replacen(from, to, 1);
            assert_ne!(other, text, "{name}");
            let mut w = StuckWatch::default();
            watch(&mut w, &text, T);
            assert!(watch(&mut w, &text, T + STUCK_AFTER_MS).is_some(), "{name}");
            watch(&mut w, &other, T + STUCK_AFTER_MS + 1);
            assert!(watch(&mut w, &other, T + 2 * STUCK_AFTER_MS + 1).is_some(), "{name}：冷卻內換了內容也要通知");
        }
    }
}
