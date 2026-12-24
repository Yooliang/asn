//! worker 輸出解析出來的事件與解析結果（WorkerEvent、Parsed）和額度、登入失效的判斷。

#[derive(Debug, PartialEq, Clone)]
pub enum WorkerEvent {
    Sent(String),
    Fail(String, String),
    /// 收發室的 SendMessage 被轉交閘門擋下（#2146 ③）：只帶原因分類，不帶理由文字
    GateDenied(super::forward_gate::DenyKind),
    Reply { from: String, text: String },
    /// 核對轉交對象：worker 帶著這封的編號呼叫 SendMessage 並且成功，但收件人不是橋指定的（expected）。
    /// 對方的收件匣已經收到那封信（可能已被讀取）；不算轉交成功
    Misrouted { id: String, expected: String, actual: String },
    /// Claude 額度用完（收發室 worker 自己的額度）。resets_at＝重置時間（秒，已驗過範圍；不明為 None），kind＝額度種類（只給 log）
    Quota { resets_at: Option<u64>, kind: String },
    /// 收發室 worker 自己的 Claude 登入失效（result 是錯誤、文字是認證失敗）。這一輪沒有交出任何信：交辦中的信馬上回報失敗，並說明是登入失效
    AuthFailed,
    /// SendMessage 回成功，但信沒進去（CLI 串流的 system／informational）：kind 是 held（等確認）、denied（按了拒絕）、refused（對方不收）。只有收件人名字，沒有信件編號
    DeliveryProblem { kind: &'static str, recipient: String },
}

/// CLI 回報跨視窗訊息狀況的那一行：回（種類, 收件人）；開頭是 `Cross-session message ` 但不認得的，種類是 None（CLI 改字時留紀錄）
pub(super) fn cross_session_notice(content: &str) -> Option<(Option<&'static str>, Option<String>)> {
    let rest = content.strip_prefix("Cross-session message ")?;
    let kind = [("held by the receiving session", "held"), ("released after approval", "released"), ("denied", "denied"), ("refused", "refused")]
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
    /// worker 沿用了訊息內文裡的假編號：要重啟 worker（fail-closed）
    pub restart: bool,
    pub logs: Vec<String>,
    /// 這一輪有輸出文字（重啟退避歸零用）
    pub got_text: bool,
    /// 收到 worker 一輪的結果（`result` 事件）＝這一輪結束了（自動回信模式的忙碌／閒置判斷用）
    pub turn_done: bool,
    pub unsent: Vec<String>,
}
