//! 遠端開視窗被擋下或失敗時回給對方的固定說明句與已關閉原因句（前端有同一份對照表，要一起改）。

pub const TRUST_HINT: &str = "視窗已開，但 30 秒內沒出現在名單上：可能卡在 Claude 第一次的確認畫面（例如「是否信任這個資料夾」）。請到 ASN 打開這個夥伴的終端，看清楚後自己選（直接按 Enter 會選到預設的「No, exit」）";

pub const NO_CONFIG: &str = "這台電腦還沒有可用的啟動設定";

pub const PI_HINT: &str = "pi 視窗已開，但 30 秒內沒出現在名單上：pi 可能在問要不要信任這個資料夾，或要登入、選模型，請到那台電腦選一次；也可能是 pi 的 ASN 擴充沒載入";

pub const BG_HINT: &str = "背景夥伴已排入，但 30 秒內還沒開出來：請確認這台電腦的 ASN 還在執行；稍後會自動補上結果";

pub const TERM_EXTRA: &str = "asn終端只收名稱與資料夾，不支援指定模型或第一句話";

pub const MODEL_TERM: &str = "asn終端不能指定型號，請不要選型號再開一次";

pub const MODEL_WITH_PI: &str = "經 pi 開的夥伴請用 pi 的提供者與模型，不能另外指定型號";

pub const MODEL_BG_UNSUPPORTED: &str = "這個背景夥伴開新夥伴時還不能指定型號，請不要選型號再開一次";

pub const MODEL_BG_FORMAT: &str = "這個型號代號背景夥伴還不能用（只能用英數與 . _ -），請換一個";

pub const AGY_LIST_UNREADABLE: &str = "這台電腦現在讀不到 agy 的型號清單，請稍後再試";

pub const TERM_NO_CONSENT: &str = "這台電腦沒有開啟「允許我的其他設備替這台開新視窗」";

pub const TERM_NO_SERVICE: &str = "這台電腦的 asn終端服務目前沒有在使用";

pub const NO_REMOTE_PROFILE: &str = "沒有可以從遠端開啟的設定（目前支援 Claude、pi、Grok、Gemini）";

pub const NO_CWD: &str = "工作資料夾白名單是空的";

/// 「不開放遠端開新視窗」時給使用者看的原因句（經名單回報的 launch_closed_reason 到別台與手機）；前端 ui/lib/partner/partner-ops.mjs 的 CLOSED_REASONS 要逐字相同
pub const CLOSED_NO_CONSENT: &str = "到那台的 設定 → 視窗與系統匣，勾「允許我的其他設備替這台開新視窗」";

pub const CLOSED_NO_PROFILE: &str = "那台還找不到 Claude，裝好後約一分鐘會自動更新";

pub const CLOSED_NO_CWD: &str = "到那台的 設定 → 啟動設定，在「可以開新夥伴的資料夾」加上資料夾";

/// 沒有視窗版（asn-bridge）沒有設定頁：同一個原因換成在那台能做的事（#2863 3c）。前端 CLOSED_REASONS 要逐字相同
pub const HEADLESS_CLOSED_NO_CONSENT: &str = "到那台執行 asn-bridge remote on";

pub const HEADLESS_CLOSED_NO_CWD: &str = "到那台進要用的資料夾執行一次 claude 並按信任，約一分鐘後會自動更新";

pub const HEADLESS_NO_TERM: &str = "這台是沒有視窗的版本，不能開 asn終端；請改選其他項目";

/// 沒有視窗版的原因句換法；沒有對應的原樣
pub fn headless_closed_reason(r: &'static str) -> &'static str {
    match r {
        CLOSED_NO_CONSENT => HEADLESS_CLOSED_NO_CONSENT,
        CLOSED_NO_CWD => HEADLESS_CLOSED_NO_CWD,
        other => other,
    }
}
