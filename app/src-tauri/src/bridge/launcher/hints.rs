//! 遠端開視窗被擋下或失敗時回給對方的固定說明句與已關閉原因句（前端有同一份對照表，要一起改）。

use std::sync::LazyLock;

use crate::launch::claude_screen::TRUST_NO;

/// 開了視窗、多久沒出現在名單上就先回 unconfirmed（下面視窗類說明句裡的秒數要一致）
pub const WINDOW_CONFIRM_MS: u64 = 60_000;

/// 背景夥伴多久沒開出來就先回 unconfirmed（BG_HINT 裡的秒數要一致）
pub const BG_CONFIRM_MS: u64 = 30_000;

pub static TRUST_HINT: LazyLock<String> = LazyLock::new(|| format!("視窗已開，但 60 秒內沒出現在名單上：可能卡在 Claude 第一次的確認畫面（例如「是否信任這個資料夾」）。請到 ASN 打開這個夥伴的終端，看清楚後自己選（直接按 Enter 會選到預設的「{TRUST_NO}」）"));

pub const NO_CONFIG: &str = "這台電腦還沒有可用的啟動設定";

pub const PI_HINT: &str = "pi 視窗已開，但 60 秒內沒出現在名單上：pi 可能在問要不要信任這個資料夾，或要登入、選模型，請打開它的終端選一次；也可能是 pi 的 ASN 擴充沒載入";

pub const CODEX_HINT: &str = "Codex 視窗已開，但 60 秒內沒出現在名單上：Codex 可能在等登入、問要不要更新，或這個資料夾的設定要你確認，請打開它的終端看一下、選一次";

pub(super) fn window_hint(engine: &str) -> &'static str {
    match engine {
        "pi" => PI_HINT,
        crate::bridge::engines::codex::ENGINE_ID => CODEX_HINT,
        _ => TRUST_HINT.as_str(),
    }
}

pub const BG_HINT: &str = "背景夥伴已排入，但 30 秒內還沒開出來：請確認這台電腦的 ASN 還在執行；稍後會自動補上結果";

pub const TERM_EXTRA: &str = "asn終端只收名稱與資料夾，不支援指定模型或第一句話";

pub const MODEL_TERM: &str = "asn終端不能指定型號，請不要選型號再開一次";

pub const MODEL_WITH_PI: &str = "經 pi 開的夥伴請用 pi 的提供者與模型，不能另外指定型號";

pub const MODEL_BG_UNSUPPORTED: &str = "這個背景夥伴開新夥伴時還不能指定型號，請不要選型號再開一次";

pub const MODEL_BG_FORMAT: &str = "這個型號代號背景夥伴還不能用（只能用英數與 . _ -），請換一個";

pub fn bg_list_unreadable() -> &'static str {
    crate::i18n::fixed("zh-Hant", "model.list_unreadable")
}

pub const TERM_NO_CONSENT: &str = "這台電腦沒有開啟「允許我的其他設備替你的電腦開新夥伴」";

pub const TERM_NO_SERVICE: &str = "這台電腦的 asn終端服務目前沒有在使用";

pub const NO_REMOTE_PROFILE: &str = "沒有可以從遠端開啟的設定（目前支援 Claude、pi、Grok、Gemini）";

pub const NO_CWD: &str = "工作資料夾白名單是空的";

pub const CLOSED_NO_CONSENT: &str = "到那台的 設定 → 安全性，勾「允許我的其他設備替你的電腦開新夥伴」";

pub const CLOSED_NO_PROFILE: &str = "那台還找不到 Claude，裝好後約一分鐘會自動更新";

pub const CLOSED_NO_CWD: &str = "到那台的 設定 → 安全性，在「可以開新夥伴的資料夾」加上資料夾";

pub const HEADLESS_CLOSED_NO_CONSENT: &str = headless_on_hint!();

pub const HEADLESS_CLOSED_NO_CWD: &str = "到那台進要用的資料夾執行一次 claude 並按信任，約一分鐘後會自動更新";

pub const CLOSED_RESPOND_MODE: &str = "自動回信模式不提供遠端管理，請改用 asn-bridge run";

pub const CLOSED_INBOX_MODE: &str = "收件匣模式不提供遠端管理，請改用 asn-bridge run";

pub const HEADLESS_NO_TERM: &str = "這台是沒有視窗的版本，不能開 asn終端；請改選其他項目";

/// 沒有視窗版的原因句換法；沒有對應的原樣
pub fn headless_closed_reason(r: &'static str) -> &'static str {
    match r {
        CLOSED_NO_CONSENT => HEADLESS_CLOSED_NO_CONSENT,
        CLOSED_NO_CWD => HEADLESS_CLOSED_NO_CWD,
        other => other,
    }
}


pub const HEADLESS_NO_CONFIG: &str = concat!("這台還沒有開啟遠端管理，請", headless_on_hint!(), "後再試");

pub static HEADLESS_TRUST_HINT: LazyLock<String> = LazyLock::new(|| format!("視窗已開，但 60 秒內沒出現在名單上：可能卡在 Claude 第一次的確認畫面（例如「是否信任這個資料夾」）。請從手機或另一台電腦的 ASN 看這個夥伴的終端畫面，看清楚後自己選（直接按 Enter 會選到預設的「{TRUST_NO}」）"));

pub const HEADLESS_TRUST_HINT_NO_VIEW: &str = "視窗已開，但 60 秒內沒出現在名單上：可能卡在 Claude 第一次的確認畫面（例如「是否信任這個資料夾」）。這台現在不能從遠端看畫面，請到那台進這個資料夾執行一次 claude 並按信任，再開一次";

pub const HEADLESS_PI_HINT: &str = "pi 視窗已開，但 60 秒內沒出現在名單上：pi 可能在問要不要信任這個資料夾，或要登入、選模型，請從手機或另一台電腦的 ASN 看它的終端畫面選一次；也可能是 pi 的 ASN 擴充沒載入";

pub const HEADLESS_PI_HINT_NO_VIEW: &str = "pi 視窗已開，但 60 秒內沒出現在名單上：pi 可能在問要不要信任這個資料夾，或要登入、選模型。這台現在不能從遠端看畫面，請到那台進這個資料夾執行一次 pi 選好，再開一次；也可能是 pi 的 ASN 擴充沒載入";

pub const HEADLESS_CODEX_HINT: &str = "Codex 視窗已開，但 60 秒內沒出現在名單上：Codex 可能在等登入、問要不要更新，或這個資料夾的設定要你確認，請從手機或另一台電腦的 ASN 看它的終端畫面選一次";

pub const HEADLESS_CODEX_HINT_NO_VIEW: &str = "Codex 視窗已開，但 60 秒內沒出現在名單上：Codex 可能在等登入、問要不要更新，或這個資料夾的設定要你確認。這台現在不能從遠端看畫面，請到那台進這個資料夾執行一次 codex 選好，再開一次";

pub const HEADLESS_WAKE_UNCONFIRMED: &str = "視窗已送出，但一直沒看到同名的視窗出現（可能卡在「是否信任此資料夾」，請從手機或另一台電腦的 ASN 看它的終端畫面）";

pub const HEADLESS_WAKE_UNCONFIRMED_NO_VIEW: &str = "視窗已送出，但一直沒看到同名的視窗出現（可能卡在「是否信任此資料夾」；這台現在不能從遠端看畫面，請到那台進這個資料夾執行一次 claude 並按信任，再試一次）";

/// 沒有視窗版的說明句換法。`viewable`＝這台現在能不能被看畫面；沒有對應的原樣
pub fn headless_hint(text: &'static str, viewable: bool) -> &'static str {
    let pick = |yes, no| if viewable { yes } else { no };
    match text {
        t if t == TRUST_HINT.as_str() => pick(HEADLESS_TRUST_HINT.as_str(), HEADLESS_TRUST_HINT_NO_VIEW),
        PI_HINT => pick(HEADLESS_PI_HINT, HEADLESS_PI_HINT_NO_VIEW),
        CODEX_HINT => pick(HEADLESS_CODEX_HINT, HEADLESS_CODEX_HINT_NO_VIEW),
        crate::bridge::partner_ops::WAKE_UNCONFIRMED => pick(HEADLESS_WAKE_UNCONFIRMED, HEADLESS_WAKE_UNCONFIRMED_NO_VIEW),
        other => other,
    }
}

/// 啟動設定讀不出來時回給對方的話。`headless`＝沒有視窗版
pub fn setup_error(headless: bool, e: &str) -> String {
    match e {
        "" | NO_CONFIG if headless => HEADLESS_NO_CONFIG.into(),
        "" => NO_CONFIG.into(),
        other => other.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::partner_ops::WAKE_UNCONFIRMED;

    #[test]
    fn _2863_4_沒有視窗版的說明句_不叫人打開那台的視窗_不能看畫面就不叫人看() {
        for desktop in [TRUST_HINT.as_str(), PI_HINT, CODEX_HINT, WAKE_UNCONFIRMED] {
            let (yes, no) = (headless_hint(desktop, true), headless_hint(desktop, false));
            assert!(yes != desktop && no != desktop && yes != no, "{desktop}");
            assert!(yes.contains("從手機或另一台電腦的 ASN 看"), "{yes}");
            assert!(no.contains("不能從遠端看畫面") && no.contains("到那台"), "{no}");
            for t in [yes, no] {
                assert!(!t.contains("到 ASN 打開") && !t.contains("到電腦前") && !t.contains("到那台電腦選"), "{t}");
            }
        }
        assert_eq!(headless_hint(BG_HINT, true), BG_HINT, "沒有對應的原樣");
        // 視窗版的原句不變
        assert!(TRUST_HINT.contains("請到 ASN 打開這個夥伴的終端") && WAKE_UNCONFIRMED.contains("請到電腦前看一下") && PI_HINT.contains("請打開它的終端選一次"));
    }

    #[test]
    fn _3113_視窗等_60_秒_背景維持_30_秒_說明句的秒數跟著() {
        assert_eq!((WINDOW_CONFIRM_MS, BG_CONFIRM_MS), (60_000, 30_000));
        for t in [TRUST_HINT.as_str(), PI_HINT, HEADLESS_TRUST_HINT.as_str(), HEADLESS_TRUST_HINT_NO_VIEW, HEADLESS_PI_HINT, HEADLESS_PI_HINT_NO_VIEW, CODEX_HINT, HEADLESS_CODEX_HINT, HEADLESS_CODEX_HINT_NO_VIEW] {
            assert!(t.contains("60 秒內") && !t.contains("30 秒"), "{t}");
        }
        assert!(BG_HINT.contains("30 秒內"));
        let launcher = include_str!("../launcher.rs");
        assert!(launcher.contains("(WINDOW_CONFIRM_MS, 180_000, 2_000)") && launcher.contains("self.confirm_ms.min(BG_CONFIRM_MS)"));
    }

    #[test]
    fn _2863_4_啟動設定讀不出來_沒有視窗版講怎麼辦() {
        for e in ["", NO_CONFIG] {
            assert_eq!(setup_error(true, e), HEADLESS_NO_CONFIG);
            assert!(setup_error(true, e).contains("「設定 → 安全性」") && !setup_error(true, e).contains("remote on"));
            assert_eq!(setup_error(false, e), NO_CONFIG, "視窗版不變");
        }
        assert_eq!(setup_error(true, NO_CWD), NO_CWD, "別的原因原樣");
    }
}
