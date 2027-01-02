//! 請夥伴去寫交接的那封信（#1908、#2705）。
//!
//! 本機所有叫夥伴交接的路（換班接手、本人在工作管理員按「交接」、壓縮自動交接）都走 `ask_handoff_text` 這一個函式，
//! 句型完全一樣，差別只在填進去的值：誰通知、目前上下文用量、已壓縮幾次。沒有資料就寫「未知」，不整句略掉。
//! 信的內容是放在信裡才有人照做，所以文字都放在這裡，由測試用全文比對鎖住。
use std::path::Path;

/// 誰通知夥伴去交接：壓縮自動交接是系統；本人按「交接」或換班是使用者
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Notifier {
    System,
    #[default]
    User,
}

/// 信裡要說的現況。兩個數字沒有資料就是 None，信裡寫「未知」；後台送來的換班沒有這兩個數字，用預設（使用者、都未知）
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct AskFacts {
    pub who: Notifier,
    /// 觸發當下讀到的上下文用量（%）
    pub ctx_pct: Option<u8>,
    /// 已經壓縮過幾次（不是輪數；輪數＝已壓縮次數＋1）
    pub compactions: Option<u32>,
}

const UNKNOWN: &str = "未知";

pub(crate) const HANDOFF_DETAIL_RULES: &str = "交接要寫到接手的人不用回頭問你就能做：一、還沒做完的事，每一件寫清楚做到哪、卡在哪、下一步要做什麼、相關的檔案與指令、為什麼這樣做、已經試過不行的路；二、已經拍板的決定與原因；三、只存在這個視窗裡的排程（CronCreate 這類），寫明時間與內容，新視窗開好後第一件事就是把它們排回去。只列事項標題不夠。";

pub(crate) const HANDOFF_WAIT_NEXT: &str = "若寫完發現你的壓縮次數增加了，那就等下次：已經壓縮了，再交接只會掉更多細節。";

fn ask_head(who: Notifier, ctx_pct: Option<u8>, compactions: Option<u32>) -> String {
    let who = match who {
        Notifier::System => "系統",
        Notifier::User => "使用者",
    };
    let pct = ctx_pct.map_or_else(|| UNKNOWN.to_string(), |p| format!("{p}%"));
    let n = compactions.map_or_else(|| UNKNOWN.to_string(), |n| n.to_string());
    crate::i18n::text("zh-Hant", "handoff.time_to_switch", &[("who", who), ("pct", &pct), ("times", &n)])
}

pub(crate) fn ask_handoff_text(who: Notifier, ctx_pct: Option<u8>, compactions: Option<u32>, path: &Path) -> String {
    format!("{}請把交接寫到 {}，寫完不用回信。\n{HANDOFF_DETAIL_RULES}\n{HANDOFF_WAIT_NEXT}", ask_head(who, ctx_pct, compactions), path.display())
}

pub(crate) fn ask_handoff_reply_text(who: Notifier, ctx_pct: Option<u8>, compactions: Option<u32>) -> String {
    format!("{}{}\n{HANDOFF_DETAIL_RULES}", ask_head(who, ctx_pct, compactions), crate::i18n::text("zh-Hant", "handoff.reply_here", &[]))
}

pub(crate) fn hold_notice_text(why: &crate::bridge::compact::Why, compactions: u32, path: Option<&Path>) -> String {
    use crate::bridge::compact::Why;
    let reason = match why {
        Why::Quota { which, pct, limit } => format!("{which}額度只剩 {pct}%，額度用到 {limit}% 以前才會自動換班"),
        Why::NoBalance => crate::i18n::text("zh-Hant", "handoff.no_balance", &[]),
        _ => "讀不到額度，不確定夠不夠".to_string(),
    };
    let at = path.map(|p| format!("，寫到 {}", p.display())).unwrap_or_default();
    format!("（收發室）你已壓縮 {compactions} 次，照設定該換手了，但這次不會自動換班：{reason}。請先把交接寫好{at}，寫完不用回信。不要自己換班，等使用者按「換班接手」。\n{HANDOFF_DETAIL_RULES}")
}
