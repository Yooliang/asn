//! 夥伴卡住的畫面種類清單：全程式只有這一份（#1813）。
//!
//! 以前「畫面種類 → 固定代號」（`claude_screen::status_code`）、名單上的說明（`bridge::roster`）、
//! 電腦版的提醒文字（`ui/lib/partner/partner-notice.mjs`）各寫一份，新增一種畫面要補三處，漏一處就是「卡著沒人知道」（#1792）。
//! 現在三處都從這裡查：
//! - 代號：`code_of(kind)`（`status_code` 直接呼叫它）
//! - 名單上的說明：`label_of(code)`
//! - 提醒與終端畫面上的一行提示：產出 `ui/lib/launch/stuck-screens.mjs`（前端不能呼叫 Rust 的同步函式，
//!   而且網頁與手機版也要能用，所以由本檔的測試產出一份進版控的檔案；內容不一致測試就紅）
//!
//! 新增一種畫面：在 `ClaudeScreenKind` 加變體，再在 `SCREEN_CATALOG` 加一列，然後執行
//! `ASN_REGEN_SCREENS=1 cargo test --lib screen_catalog` 重產前端檔案。其他地方不用、也不准再寫清單。

#![cfg_attr(not(test), allow(dead_code))]

use super::claude_screen::{ClaudeScreenKind as K, BYPASS_QUESTION, BYPASS_YES, TRUST_NO, TRUST_QUESTION, TRUST_YES};
use crate::partner::id::DisplayName;

/// 一種畫面的完整說明
pub(crate) struct ScreenEntry {
    pub kind: K,
    /// 寫進狀態檔、傳給前端的固定代號（不含畫面文字）
    pub code: &'static str,
    /// 名單上顯示的說明。名單別人也可能看到，所以只能是固定的白話
    pub label: &'static str,
    /// 電腦版的提醒（標題、內文；內文的 `{name}` 換成夥伴名）；沒有就不跳提醒（只寫 ui.log）
    pub notice: Option<(&'static str, &'static str)>,
    /// 終端畫面開著時的一行提示；沒有就不顯示
    pub hint: Option<&'static str>,
    pub terminal: Option<TerminalStep>,
}

pub(crate) struct TerminalStep {
    pub question: &'static str,
    pub choices: &'static [&'static str],
    pub note: &'static str,
    pub timeout: &'static str,
}

pub(crate) const SCREEN_CATALOG: [ScreenEntry; 17] = [
    ScreenEntry {
        kind: K::Permission,
        code: "permission",
        label: "等你回答：權限",
        notice: Some(("夥伴在等你回答", "「{name}」在等你同意一項操作，請打開它的終端確認。")),
        hint: Some("它在等你同意一項操作：直接在下面的畫面按數字鍵回答。"),
        terminal: None,
    },
    ScreenEntry {
        kind: K::TrustFolder,
        code: "trust",
        label: "等你回答：信任資料夾",
        notice: Some(("夥伴在等你回答", "「{name}」在問要不要信任這個資料夾，請打開它的終端確認。")),
        hint: Some("它在問要不要信任這個資料夾：直接在下面的畫面回答。"),
        terminal: Some(TerminalStep {
            question: TRUST_QUESTION,
            choices: &[TRUST_YES],
            note: "卡在「是否信任這個資料夾」，打開終端選「{0}」",
            timeout: "「{name}」卡在 Claude 第一次問「是否信任這個資料夾」。請到 ASN 打開這個夥伴的終端，選「{0}」。",
        }),
    },
    ScreenEntry {
        kind: K::ExternalImports,
        code: "external_imports",
        label: "等你回答：匯入資料夾外的檔",
        notice: Some(("夥伴在等你回答", "「{name}」在問要不要允許匯入資料夾外的檔，請打開它的終端確認。")),
        hint: Some("它在問要不要允許匯入資料夾外的檔：請自己看清楚是哪些檔，直接在下面的畫面回答。"),
        terminal: None,
    },
    ScreenEntry {
        kind: K::BypassWarning,
        code: "bypass_warning",
        label: "卡在略過權限警告",
        notice: Some(("夥伴在等你確認", "「{name}」第一次開啟，要你同意它的權限設定，請打開它的終端確認。")),
        hint: Some("它在等你確認權限設定：直接在下面的畫面回答。"),
        terminal: Some(TerminalStep {
            question: BYPASS_QUESTION,
            choices: &[BYPASS_YES, TRUST_NO],
            note: "卡在「是否同意略過權限模式」，打開終端看清楚警告後自己選「{0}」（不同意選「{1}」）",
            timeout: "「{name}」卡在 Claude 第一次問是否同意略過權限模式。請到 ASN 打開這個夥伴的終端，看清楚警告後自己選「{0}」；不同意就選「{1}」。",
        }),
    },
    ScreenEntry {
        kind: K::FirstRun,
        code: "first_run",
        label: "等你回答：第一次用 Claude",
        notice: Some(("夥伴在等你確認", "「{name}」那台第一次用 Claude，要你看過它的說明才會開始，請打開它的終端確認。")),
        hint: Some("這台第一次用 Claude：看完下面的畫面，照著按就會開始。"),
        terminal: Some(TerminalStep {
            question: "",
            choices: &[],
            note: "停在 Claude 第一次開啟的說明，打開終端看完，照畫面按下去就會開始",
            timeout: "「{name}」停在 Claude 第一次開啟的說明（選顏色、安全說明）。請到 ASN 打開這個夥伴的終端，看完照畫面按下去就會開始。",
        }),
    },
    ScreenEntry {
        kind: K::StartupAsk,
        code: "startup_ask",
        label: "等你回答：開始前的問題",
        notice: Some(("夥伴在等你回答", "「{name}」開始前 Claude 有事要你決定，請打開它的終端確認。")),
        hint: Some("它開始前有事要你決定：看清楚內容，直接在下面的畫面選。"),
        terminal: Some(TerminalStep {
            question: "",
            choices: &[],
            note: "停在 Claude 開始前要你決定的問題，打開終端看清楚後自己選",
            timeout: "「{name}」停在 Claude 開始前要你決定的問題。請到 ASN 打開這個夥伴的終端，看清楚後自己選。",
        }),
    },
    ScreenEntry {
        kind: K::Login,
        code: "login",
        label: "需要登入",
        notice: Some(("夥伴需要登入", "「{name}」需要登入才能繼續，請打開它的終端登入。")),
        hint: None,
        terminal: None,
    },
    ScreenEntry { kind: K::LoginCode, code: "login_code", label: "等你貼授權碼", notice: None, hint: None, terminal: None },
    ScreenEntry {
        kind: K::UsageLimit,
        code: "usage_limit",
        label: "額度用完",
        notice: Some(("夥伴的額度用完了", "「{name}」的額度用完了，要等額度恢復才能繼續。")),
        hint: None,
        terminal: None,
    },
    ScreenEntry {
        kind: K::UsageMenu,
        code: "usage_menu",
        label: "額度用完：等你選",
        notice: Some(("夥伴的額度用完了", "「{name}」的額度用完了，在問接下來要怎麼做，請到它的對話或終端選。")),
        hint: Some("它的額度用完了，在問接下來要怎麼做：直接在下面的畫面選。"),
        terminal: None,
    },
    ScreenEntry {
        kind: K::OtherAccount,
        code: "other_account",
        label: "等你回答：換帳號",
        notice: Some(("夥伴在等你回答", "「{name}」在問換了帳號之後要不要接著這段對話，請到它的對話或終端選。")),
        hint: Some("它在問換了帳號之後要不要接著這段對話：直接在下面的畫面選。"),
        terminal: None,
    },
    ScreenEntry {
        kind: K::PlanApproval,
        code: "plan_approval",
        label: "等你回答：計畫",
        notice: Some(("夥伴在等你回答", "「{name}」寫好計畫，在問要不要開始做，請到它的對話或終端選。")),
        hint: Some("它寫好計畫，在問要不要開始做：直接在下面的畫面選。"),
        terminal: None,
    },
    ScreenEntry {
        kind: K::Question,
        code: "question",
        label: "等你回答：問題",
        notice: Some(("夥伴在問你問題", "「{name}」在等你選一個答案，請打開它的終端回答。")),
        hint: None,
        terminal: None,
    },
    ScreenEntry {
        kind: K::QuestionView,
        code: "question_view",
        label: "等你回答：問題",
        notice: Some(("夥伴在問你問題", "「{name}」在等你選答案，請打開它的終端回答。")),
        hint: None,
        terminal: None,
    },
    ScreenEntry { kind: K::Attention, code: "attention", label: "需要人工確認", notice: None, hint: None, terminal: None },
    ScreenEntry {
        kind: K::SwitchModel,
        code: "switch_model",
        label: "等你回答：切換模型",
        notice: Some(("夥伴在等你回答", "「{name}」在問要不要切換模型，請到它的對話或終端選。")),
        hint: Some("它在問要不要切換模型：直接在下面的畫面選。"),
        terminal: None,
    },
    ScreenEntry {
        kind: K::HeldMessage,
        code: "held_message",
        label: "等你確認：外來訊息",
        notice: Some(("夥伴收到外來訊息", "「{name}」收到一則外來訊息，等你決定要不要放行。")),
        hint: Some("它收到一則外來訊息，在等你決定要不要放行：請用跳出的提示框，或到它自己的終端處理；這裡打的字不會送出。"),
        terminal: None,
    },
];

pub(crate) const UNKNOWN: &str = "unknown";
pub(crate) const BLANK: &str = "blank";
pub(crate) const NO_WINDOW: &str = "no_window";
pub(crate) const READ_FAILED: &str = "read_failed";

pub(crate) const PEEK_ONLY: [(&str, &str); 4] = [
    (UNKNOWN, "停在一個認不得的畫面，要打開來看才知道。"),
    (BLANK, "終端還沒出現畫面，可能還在啟動。"),
    (NO_WINDOW, "那台的終端服務裡找不到這位夥伴的終端，可能已經結束了。"),
    (READ_FAILED, "那台暫時讀不到這位夥伴終端的畫面。"),
];

pub(crate) fn code_of(kind: K) -> &'static str {
    SCREEN_CATALOG.iter().find(|e| e.kind == kind).map_or(UNKNOWN, |e| e.code)
}

/// 代號 → 名單顯示的說明；不認得的代號回 None（檔案裡的其他內容一律不顯示）
pub(crate) fn label_of(code: &str) -> Option<&'static str> {
    SCREEN_CATALOG.iter().find(|e| e.code == code).map(|e| e.label)
}

fn fill(template: &str, choices: &[&str]) -> String {
    choices.iter().enumerate().fold(template.to_string(), |s, (i, c)| s.replace(&format!("{{{i}}}"), c))
}

pub(crate) fn has_terminal_step(code: &str) -> bool {
    SCREEN_CATALOG.iter().any(|e| e.code == code && e.terminal.is_some())
}

pub(crate) fn status_of(kind: K) -> Option<&'static str> {
    match kind {
        K::Permission | K::TrustFolder | K::ExternalImports | K::Question | K::QuestionView | K::PlanApproval | K::OtherAccount | K::SwitchModel | K::FirstRun | K::StartupAsk => Some("waiting"),
        K::Login | K::LoginCode => Some("login-required"),
        K::UsageLimit | K::UsageMenu => Some("quota"),
        K::BypassWarning | K::Attention | K::HeldMessage => None,
    }
}

pub(crate) fn terminal_timeout(code: &str, shown: &DisplayName) -> Option<String> {
    let step = SCREEN_CATALOG.iter().find(|e| e.code == code)?.terminal.as_ref()?;
    Some(fill(step.timeout, step.choices).replace("{name}", &shown.to_string()))
}

/// 前端檔案 `ui/lib/launch/stuck-screens.mjs` 應有的內容（由清單產出）
pub(crate) fn render_frontend_module() -> String {
    let q = |s: &str| serde_json::to_string(s).expect("字串可轉 JSON");
    let opt = |s: Option<&str>| s.map_or("null".to_string(), q);
    let mut out = String::from("export const STUCK_SCREENS = [\n");
    for e in &SCREEN_CATALOG {
        let notice = e.notice.map_or("null".to_string(), |(t, b)| format!("{{ title: {}, body: {} }}", q(t), q(b)));
        let terminal = e.terminal.as_ref().map(|t| fill(t.note, t.choices));
        let confirm = e.terminal.as_ref().filter(|t| !t.choices.is_empty()).map_or("null".to_string(), |t| format!("{{ question: {}, yes: {}, no: {} }}", q(t.question), q(t.choices[0]), q(TRUST_NO)));
        out.push_str(&format!("  {{ code: {}, label: {}, notice: {}, hint: {}, terminal: {}, confirm: {}, status: {} }},\n", q(e.code), q(e.label), notice, opt(e.hint), opt(terminal.as_deref()), confirm, opt(status_of(e.kind))));
    }
    for (code, label) in PEEK_ONLY {
        out.push_str(&format!("  {{ code: {}, label: {}, notice: null, hint: null, terminal: null, confirm: null, status: null }},\n", q(code), q(label)));
    }
    out.push_str("]\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const FRONTEND_FILE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../ui/lib/launch/stuck-screens.mjs");

    #[test]
    fn 每個畫面種類都在清單裡_代號不重複() {
        let all = [K::Permission, K::TrustFolder, K::ExternalImports, K::BypassWarning, K::Login, K::UsageLimit, K::UsageMenu, K::OtherAccount, K::PlanApproval, K::Question, K::QuestionView, K::Attention, K::HeldMessage, K::SwitchModel, K::LoginCode, K::FirstRun, K::StartupAsk];
        for k in all {
            match k {
                K::Permission | K::TrustFolder | K::ExternalImports | K::BypassWarning | K::Login | K::UsageLimit | K::UsageMenu | K::OtherAccount | K::PlanApproval | K::Question | K::QuestionView | K::Attention | K::HeldMessage | K::SwitchModel | K::LoginCode | K::FirstRun | K::StartupAsk => {}
            }
            assert_eq!(SCREEN_CATALOG.iter().filter(|e| e.kind == k).count(), 1, "{k:?} 要剛好一列");
        }
        assert_eq!(all.len(), SCREEN_CATALOG.len());
        let mut codes: Vec<_> = SCREEN_CATALOG.iter().map(|e| e.code).collect();
        codes.sort_unstable();
        codes.dedup();
        assert_eq!(codes.len(), SCREEN_CATALOG.len(), "代號不能重複");
    }

    #[test]
    fn 給人看的字是白話_不秀內部代號與英文代稱() {
        for e in &SCREEN_CATALOG {
            let mut texts = vec![e.label];
            texts.extend(e.notice.iter().flat_map(|(t, b)| [*t, *b]));
            texts.extend(e.hint);
            for t in texts {
                assert!(t.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)), "{t}");
                assert!(!t.contains('_') && !t.contains("HTTP"), "不能秀內部代號：{t}");
            }
            if let Some((_, body)) = e.notice {
                assert!(body.contains("{name}"), "提醒要說是哪位夥伴：{}", e.code);
            }
        }
    }

    #[test]
    fn _2277_到終端怎麼選的說明只在清單裡_選項字樣用畫面辨認的那一份() {
        let with: Vec<K> = SCREEN_CATALOG.iter().filter(|e| e.terminal.is_some()).map(|e| e.kind).collect();
        assert_eq!(with, [K::TrustFolder, K::BypassWarning, K::FirstRun, K::StartupAsk]);
        for e in SCREEN_CATALOG.iter() {
            let Some(t) = e.terminal.as_ref() else { continue };
            let timeout = terminal_timeout(e.code, &DisplayName::new("小乙")).expect("有終端步驟就有逾時說明");
            assert!(timeout.starts_with("「小乙」"), "{timeout}");
            for s in [fill(t.note, t.choices), timeout] {
                assert!(!s.contains('{') && !s.contains('}'), "還有沒換掉的位置：{s}");
                assert!(s.contains("終端") && !s.contains("Enter"), "{s}");
                for c in t.choices {
                    assert!(s.contains(&format!("「{c}」")), "{s} 少了「{c}」");
                }
            }
        }
        assert_eq!(SCREEN_CATALOG.iter().find(|e| e.kind == K::TrustFolder).and_then(|e| e.terminal.as_ref()).map(|t| t.choices), Some(&[TRUST_YES][..]));
        assert_eq!(SCREEN_CATALOG.iter().find(|e| e.kind == K::BypassWarning).and_then(|e| e.terminal.as_ref()).map(|t| t.choices), Some(&[BYPASS_YES, TRUST_NO][..]));
        for code in ["permission", "login", "", "unknown"] {
            assert_eq!(terminal_timeout(code, &DisplayName::new("小乙")), None, "{code}");
            assert!(!has_terminal_step(code), "{code}");
        }
    }

    #[test]
    fn _4487_畫面代號給共用契約的名單狀態_等你回答類_登入_額度以外不硬對() {
        for e in &SCREEN_CATALOG {
            let want = match e.kind {
                K::Login | K::LoginCode => Some("login-required"),
                K::UsageLimit | K::UsageMenu => Some("quota"),
                K::BypassWarning | K::Attention | K::HeldMessage => None,
                _ => Some("waiting"),
            };
            assert_eq!(status_of(e.kind), want, "{}", e.code);
            assert_eq!(e.label.starts_with("等你回答："), status_of(e.kind) == Some("waiting"), "{}", e.code);
        }
        assert!(render_frontend_module().lines().filter(|l| l.contains("code:")).all(|l| l.contains(", status: ")));
    }

    #[test]
    fn 前端清單檔和_rust_清單一致() {
        let want = render_frontend_module();
        if std::env::var("ASN_REGEN_SCREENS").is_ok() {
            std::fs::write(FRONTEND_FILE, &want).expect("寫得出前端清單檔");
        }
        let got = std::fs::read_to_string(FRONTEND_FILE).expect("前端清單檔存在").replace("\r\n", "\n");
        assert_eq!(got, want, "ui/lib/launch/stuck-screens.mjs 和 Rust 清單不一致：執行 ASN_REGEN_SCREENS=1 cargo test --lib screen_catalog 重產");
    }
}
