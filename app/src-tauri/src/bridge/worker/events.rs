//! worker 輸出解析出來的事件與解析結果（WorkerEvent、Parsed）和額度、登入失效的判斷。

#[derive(Debug, PartialEq, Clone)]
pub enum WorkerEvent {
    Sent(String),
    Fail(String, String),
    GateDenied(super::forward_gate::DenyKind),
    Reply { from: String, text: String },
    Misrouted { id: String, expected: String, actual: String },
    Quota { resets_at: Option<u64>, kind: String },
    AuthFailed,
    DeliveryProblem { kind: &'static str, recipient: String },
    DeliveryProblems { kind: &'static str, recipients: Vec<String>, more: bool, count: usize },
}

const DELIVERY_KINDS: [(&str, &str); 5] = [("held by the receiving session", "held"), ("released after approval", "released"), ("denied", "denied"), ("refused", "refused"), ("expired without approval", "expired")];

pub(super) fn cross_session_batch(content: &str) -> Option<(&'static str, Vec<String>, bool, usize)> {
    let (count, rest) = content.strip_prefix("Cross-session messages (")?.split_once(") ")?;
    let (kind, rest) = DELIVERY_KINDS.into_iter().find_map(|(prefix, kind)| Some((kind, rest.strip_prefix(prefix)?)))?;
    let list = rest.strip_prefix(" (recipients: @").or_else(|| rest.strip_prefix(" (recipient: @"))?;
    let end = list.find(").").or_else(|| list.find(')'))?;
    let (list, more) = list[..end].strip_suffix(", …").map_or((&list[..end], false), |l| (l, true));
    let recipients: Vec<String> = list.split(", @").map(String::from).collect();
    let count = count.parse().ok()?;
    (recipients.len() + usize::from(more) <= count).then_some((kind, recipients, more, count))
}

pub(super) fn cross_session_notice(content: &str) -> Option<(Option<&'static str>, Option<String>)> {
    let Some(rest) = content.strip_prefix("Cross-session message ") else {
        return content.starts_with("Cross-session ").then_some((None, None));
    };
    let kind = DELIVERY_KINDS
        .into_iter()
        .find(|(prefix, _)| rest.strip_prefix(prefix).is_some_and(|r| r.starts_with(" (recipient: @")))
        .map(|(_, kind)| kind);
    let recipient = rest.split_once("(recipient: @").and_then(|(_, r)| r.find(").").or_else(|| r.find(')')).map(|end| r[..end].to_string()));
    Some((kind, recipient))
}

/// resetsAt（秒）只在「現在之後、8 天之內」才採信，其餘當作不明（假額度最壞只是一小時後再試）
pub fn valid_resets_at(secs: u64, now_ms: u64) -> Option<u64> {
    let now_s = now_ms / 1000;
    (secs > now_s && secs <= now_s + 8 * 86_400).then_some(secs)
}

/// result 文字是不是「hit your … limit」這類額度用完的說法（只在 is_error=true 時才呼叫）
pub(super) fn is_limit_text(t: &str) -> bool {
    let l = t.to_lowercase();
    l.find("hit your").is_some_and(|i| l[i..].contains("limit"))
}

/// result 文字是不是 Claude 登入失效的說法（只在 is_error=true 時才呼叫）：「Failed to authenticate」「OAuth session expired」「Please run /login」
pub fn is_auth_text(t: &str) -> bool {
    let l = t.to_lowercase();
    l.contains("failed to authenticate") || l.contains("oauth session expired") || l.contains("please run /login")
}

/// 從 rate_limit_info 物件取額度事件（status 必須是 rejected）
pub(super) fn quota_of_info(info: &serde_json::Value, now_ms: u64) -> Option<WorkerEvent> {
    if info.get("status").and_then(|v| v.as_str()) != Some("rejected") {
        return None;
    }
    let resets_at = info.get("resetsAt").and_then(|v| v.as_u64().or_else(|| v.as_f64().filter(|f| *f >= 0.0).map(|f| f as u64))).and_then(|s| valid_resets_at(s, now_ms));
    let kind = info.get("rateLimitType").and_then(|v| v.as_str()).unwrap_or("").chars().take(40).collect();
    Some(WorkerEvent::Quota { resets_at, kind })
}

#[derive(Debug, Default)]
pub struct Parsed {
    pub events: Vec<WorkerEvent>,
    pub restart: bool,
    pub logs: Vec<String>,
    pub got_text: bool,
    pub turn_done: bool,
    pub unsent: Vec<String>,
    pub turn_error: bool,
    pub working: bool,
}
