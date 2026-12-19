//! 視窗開不起來、喚醒或交接逾時的時候，依「讀畫面」讀到的結果把原因講清楚（#1632）。
//!
//! 原則：安全上的同意（信任資料夾、略過權限模式的同意）一律由本人在 Claude 自己的畫面上按。
//! ASN 不代按、不寫設定鍵、不送任何按鍵；只負責告訴本人「它卡在哪、要到 ASN 打開這個夥伴的終端自己選」。
//!
//! 畫面代號來自背景讀畫面（term.rs 的 `partner_notices`，代號定義在 claude_screen.rs 的 `status_code`），
//! 這裡只認 `trust` 與 `bypass_warning`；讀不到畫面、或是別的代號，呼叫端照原本的說法。

use super::claude_screen::{classify, status_code, strip_unsafe, ClaudeScreenKind as K};
use super::screen_catalog::{code_of, terminal_timeout, BLANK, UNKNOWN};
use crate::partner::id::{DisplayName, PartnerId};

pub(crate) fn trust_message(shown: &DisplayName) -> String {
    message_for(shown, Some(code_of(K::TrustFolder))).expect("信任資料夾在清單裡有終端步驟")
}

pub(crate) fn bypass_message(shown: &DisplayName) -> String {
    message_for(shown, Some(code_of(K::BypassWarning))).expect("略過權限警告在清單裡有終端步驟")
}

/// 依畫面代號回對應的說明；不是這兩種代號（或沒讀到）回 None
pub(crate) fn message_for(shown: &DisplayName, code: Option<&str>) -> Option<String> {
    terminal_timeout(code?, shown)
}

/// 逾時訊息：讀到卡在這兩種畫面就換成對應的說明，其餘維持 `fallback`
pub(crate) fn with_screen(shown: &DisplayName, code: Option<&str>, fallback: &str) -> String {
    message_for(shown, code).unwrap_or_else(|| fallback.to_string())
}

/// 讀畫面目前對這一位的判斷（只取這兩種代號），照提醒上記的夥伴代號找，同名的別位不會混進來；
/// 提醒上沒有代號（還沒認到是哪一位）的不算。視窗版電腦端才有背景讀畫面；其他版本或沒讀到一律 None。
/// 只讀背景工作已經判斷好的結果（記憶體裡的固定代號），不在這裡讀畫面
pub(crate) fn current_code(who: &PartnerId) -> Option<&'static str> {
    #[cfg(all(desktop, feature = "gui"))]
    {
        super::term::partner_notices().into_iter().find(|n| n.partner_id.as_ref().is_some_and(|p| p == who) && super::screen_catalog::has_terminal_step(n.code)).map(|n| n.code)
    }
    #[cfg(not(all(desktop, feature = "gui")))]
    {
        let _ = who;
        None
    }
}

/// 同 [`current_code`]，照視窗標題上的名字找：只給「剛要開、名單與目錄還沒有這一位」的開窗流程用
/// （遠端開新夥伴時只有請求裡打的名字）。已經認得的夥伴一律用 [`current_code`]
pub(crate) fn current_code_by_title(shown: &DisplayName) -> Option<&'static str> {
    #[cfg(all(desktop, feature = "gui"))]
    {
        let wanted = shown.to_string();
        super::term::partner_notices().into_iter().find(|n| n.name == wanted && super::screen_catalog::has_terminal_step(n.code)).map(|n| n.code)
    }
    #[cfg(not(all(desktop, feature = "gui")))]
    {
        let _ = shown;
        None
    }
}

pub(crate) const EXCERPT_LINES: usize = 24;
pub(crate) const EXCERPT_CHARS: usize = 300;
pub(crate) fn excerpt_omitted() -> &'static str {
    "省略"
}

const LOGIN_WORDS: [&str; 12] = ["login", "log in", "sign in", "oauth", "authorize", "paste code", "auth code", "authorization", "token", "授權", "登入", "驗證碼"];

pub(crate) fn login_related<S: AsRef<str>>(lines: &[S]) -> bool {
    lines.iter().any(|l| {
        let l = l.as_ref();
        let lower = l.to_lowercase();
        l.contains("://") || LOGIN_WORDS.iter().any(|w| lower.contains(w))
    })
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct WhereStuck {
    pub code: &'static str,
    pub excerpt: String,
    pub why: String,
}

impl WhereStuck {
    pub(crate) fn failed(code: &'static str, why: &str) -> WhereStuck {
        WhereStuck { code, excerpt: String::new(), why: safe_excerpt(why, 1) }
    }
}

fn safe_excerpt(text: &str, max_lines: usize) -> String {
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    let end = lines.iter().rposition(|l| !l.trim().is_empty()).map_or(0, |i| i + 1);
    let tail = &lines[end.saturating_sub(max_lines)..end];
    if login_related(tail) {
        return excerpt_omitted().to_string();
    }
    let cleaned: Vec<String> = tail.iter().map(|l| strip_unsafe(&l.replace(char::is_whitespace, " ")).split_whitespace().collect::<Vec<_>>().join(" ")).collect();
    let flat = crate::relay::mask_group_keep_lines(&cleaned).join(" ");
    let masked = crate::agent_tools::models::mask_text(&flat);
    let keep = masked.chars().count().saturating_sub(EXCERPT_CHARS);
    masked.chars().skip(keep).collect()
}

pub(crate) fn where_stuck(text: &str) -> WhereStuck {
    let code = match classify(text) {
        Some(screen) => status_code(screen.kind),
        None if text.trim().is_empty() => BLANK,
        None => UNKNOWN,
    };
    let excerpt = if code == UNKNOWN { safe_excerpt(text, EXCERPT_LINES) } else { String::new() };
    WhereStuck { code, excerpt, why: String::new() }
}

#[cfg(test)]
#[path = "stuck_where_tests.rs"]
mod where_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn shown(text: &str) -> DisplayName {
        DisplayName::new(text)
    }

    #[test]
    fn 信任資料夾與略過權限各回對應的句子() {
        let t = message_for(&shown("小乙"), Some("trust")).unwrap();
        assert_eq!(t, "「小乙」卡在 Claude 第一次問「是否信任這個資料夾」。請到 ASN 打開這個夥伴的終端，選「Yes, I trust this folder」。");
        let b = message_for(&shown("小乙"), Some("bypass_warning")).unwrap();
        assert_eq!(b, "「小乙」卡在 Claude 第一次問是否同意略過權限模式。請到 ASN 打開這個夥伴的終端，看清楚警告後自己選「Yes, I accept」；不同意就選「No, exit」。");
    }

    #[test]
    fn 讀不到畫面或別的代號維持原本的說法() {
        for code in [None, Some("permission"), Some("login"), Some("")] {
            assert_eq!(message_for(&shown("小乙"), code), None);
            assert_eq!(with_screen(&shown("小乙"), code, "原句"), "原句");
        }
        assert_ne!(with_screen(&shown("小乙"), Some("trust"), "原句"), "原句");
    }

    #[test]
    fn 句子不叫人按_enter_也不說代按() {
        for s in [trust_message(&shown("a")), bypass_message(&shown("a"))] {
            assert!(!s.contains("Enter"), "{s}");
            assert!(s.contains("自己") || s.contains("選「"), "{s}");
        }
    }

    #[test]
    fn 畫面代號跟_claude_screen_的固定代號一致() {
        use crate::launch::claude_screen::{status_code, ClaudeScreenKind as K};
        assert_eq!(status_code(K::TrustFolder), "trust");
        assert_eq!(status_code(K::BypassWarning), "bypass_warning");
    }
}
