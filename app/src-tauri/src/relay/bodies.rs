use super::*;
use super::builders::is_uuid_str;

pub fn build_send_body(payload: &Value, window: &str) -> Result<Value, String> {
    let o = payload.as_object().ok_or("寄信內容格式不對")?;
    let to_node = o.get("to_node").and_then(Value::as_str).unwrap_or("");
    if !crate::identity::valid_id(to_node) {
        return Err(format!("收件節點格式不對：{to_node}"));
    }
    // 震動：前端只說 nudge:true，內文由這裡用視窗名組成「（某某 傳送了一個震動）」（視窗名以本程式為準，前端不能自填）
    let nudge = o.get("nudge").and_then(Value::as_bool).unwrap_or(false);
    // 第二行請收到的 AI 回一個震動（與 ui/lib/chat/text.mjs 的 NUDGE_HINT 同一句）
    let nudge_body = format!("（{window} 傳送了一個震動）\n{NUDGE_HINT}");
    let body = if nudge { nudge_body.as_str() } else { o.get("body").and_then(Value::as_str).unwrap_or("").trim_end() };
    if body.is_empty() {
        return Err("內文是空的".into());
    }
    if body.chars().count() > MAX_BODY {
        return Err(format!("內文超過 {MAX_BODY} 字"));
    }
    let expects = o.get("expects_reply").and_then(Value::as_bool).ok_or("expects_reply 一定要明說（true 或 false）")?;
    let mut m = Map::new();
    if nudge && expects {
        return Err("震動不等回信（expects_reply 要是 false）".into());
    }
    m.insert("to_node".into(), json!(to_node));
    if let Some(a) = o.get("to_agent").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        m.insert("to_agent".into(), json!(a));
    }
    m.insert("body".into(), json!(body));
    if let Some(c) = o.get("client_id").and_then(Value::as_str).filter(|s| is_uuid_str(s)) {
        m.insert("client_id".into(), json!(c));
    }
    if let Some(r) = o.get("reply_to").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        m.insert("reply_to".into(), json!(r));
    }
    m.insert("from_agent".into(), json!(window));
    m.insert("expects_reply".into(), json!(expects));
    // 以「人」寄出（#108）：前端說 person:true 才送 as_person。真正生效要有登入憑證（見 without_person）
    if o.get("person").and_then(Value::as_bool) == Some(true) {
        m.insert("as_person".into(), json!(true));
    }
    // 語音通話標記（選填布林，只有 true 才送；震動不帶）：收信端的收發室據此在抬頭說明行加固定提醒。舊後台不認得這個欄位會忽略
    if !nudge && o.get("voice").and_then(Value::as_bool) == Some(true) {
        m.insert("voice".into(), json!(true));
    }
    Ok(Value::Object(m))
}

/// 沒有登入憑證就不送 as_person（後台沒有簽章本來就不認，這裡先拿掉，AI 用的寄信路徑一個字都不會帶）
pub fn without_person(mut body: Value) -> Value {
    if let Some(o) = body.as_object_mut() {
        o.remove("as_person");
    }
    body
}

/// 取「我和某夥伴」往來記錄的請求內容：夥伴節點必須合格，視窗名可空（找總機），不送使用者或帳號（後台由簽章決定）
pub fn build_history_body(node: &str, agent: &str, limit: Option<u64>) -> Result<Value, String> {
    if !crate::identity::valid_id(node) {
        return Err(format!("夥伴節點格式不對：{node}"));
    }
    if agent.chars().count() > 100 || agent.chars().any(|c| c.is_control()) {
        return Err("夥伴視窗名格式不對".into());
    }
    let mut m = Map::new();
    m.insert("node".into(), json!(node));
    if !agent.is_empty() {
        m.insert("agent".into(), json!(agent));
    }
    if let Some(l) = limit {
        m.insert("limit".into(), json!(l.clamp(1, 200)));
    }
    Ok(Value::Object(m))
}

/// 夥伴 ID 的格式（與後台同）：p_ 加 20 個小寫十六進位字元
pub fn valid_partner_id(s: &str) -> bool {
    s.len() == 22 && s.starts_with("p_") && s[2..].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn is_person_alias(s: &str) -> bool {
    s.strip_prefix("u:").is_some_and(|h| h.len() == 12 && h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

fn with_optional(mut body: Value, key: &str, value: Option<&str>, valid: fn(&str) -> bool) -> Value {
    if let (Some(o), Some(v)) = (body.as_object_mut(), value.filter(|v| valid(v))) {
        o.insert(key.into(), json!(v));
    }
    body
}

/// 往來記錄請求加上夥伴 ID（#153，選填）：格式不對就不送，後台改用名字比對
pub fn with_partner_id(body: Value, partner_id: Option<&str>) -> Value {
    with_optional(body, "partner_id", partner_id, valid_partner_id)
}

/// 「早於」時間（往上捲載入更舊的信）：後台吃 ISO 8601（例如 2026-10-23T01:02:03.456Z）。格式明顯不對就不送（後台也會再驗一次）
pub fn valid_before(s: &str) -> bool {
    let b = s.as_bytes();
    s.len() >= 17 && s.len() <= 40 && b[0].is_ascii_digit() && s.contains('T') && b.iter().all(|c| c.is_ascii_digit() || matches!(c, b'T' | b':' | b'.' | b'-' | b'+' | b'Z'))
}

pub fn with_before(body: Value, before: Option<&str>) -> Value {
    with_optional(body, "before", before, valid_before)
}

pub fn with_held(mut body: Value, held: Option<&Value>) -> Value {
    let number = |k: &str| held.and_then(|h| h[k].as_u64()).filter(|n| *n > 0);
    let room = held.and_then(|h| h["room"].as_str()).filter(|r| r.len() <= 64 && r.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'));
    if let (Some(room), Some(from), Some(to)) = (room, number("from"), number("to")) {
        body["held"] = json!({ "room": room, "from": from, "to": to });
    }
    body
}

pub fn build_succeed_body(predecessor: &str, node: &str, name: &str) -> Result<Value, String> {
    if !valid_partner_id(predecessor) {
        return Err("前任夥伴格式不對".into());
    }
    if !crate::identity::valid_id(node) {
        return Err(format!("節點格式不對：{node}"));
    }
    if name.chars().count() < 1 || name.chars().count() > 60 || name.chars().any(|c| c.is_control()) {
        return Err("視窗名格式不對".into());
    }
    Ok(json!({ "predecessor": predecessor, "node": node, "name": name }))
}

/// 一串信件 id 的請求內容：最多 `max` 個、每個都是 UUID。超過上限回 `too_many`，格式不對回「信件 id 格式不對」
fn mail_ids_body(ids: &[String], max: usize, too_many: &str) -> Result<Value, String> {
    if ids.len() > max {
        return Err(too_many.into());
    }
    if !ids.iter().all(|i| is_uuid_str(i)) {
        return Err("信件 id 格式不對".into());
    }
    Ok(json!({ "ids": ids }))
}

pub fn build_sent_status_body(ids: &[String]) -> Result<Value, String> {
    mail_ids_body(ids, 50, "信件 id 格式不對")
}

pub fn build_ack_body(ids: &[String]) -> Result<Value, String> {
    mail_ids_body(ids, 100, "一次最多確認 100 封信")
}

/// set_name 的請求內容（驗證在後端與 names::validate_name 同規則；這裡只送視窗名）
pub fn build_set_name_body(name: &str) -> Value {
    json!({ "name": name })
}

/// window_rename 的請求內容（#229）：舊名→新名。後台把同節點在群組裡的成員記錄一併改名
pub fn build_window_rename_body(from: &str, to: &str) -> Value {
    json!({ "from": from, "to": to })
}

/// 該送出的改名：目前的名字之前用過、還沒過期的舊名，每個都「舊名→現用名」（冪等：後台舊鍵不在了就什麼都不改）。
/// A→B→C 連改時 A、B 都會對 C 各送一次，不會漏
pub fn pending_window_renames(active: &[String]) -> Vec<Value> {
    match active.split_first() {
        Some((cur, olds)) => olds.iter().filter(|o| *o != cur).map(|o| build_window_rename_body(o, cur)).collect(),
        None => vec![],
    }
}

/// 節點信箱的讀取動作。帶 exclude＝請後台別回寄給這些視窗名的信（逗號分隔、各自編碼；含逗號的名字略過，最多 20 個）。
/// 舊版後台不認得這個參數、照舊回最舊的一頁，所以舊後台也不會壞。
pub fn inbox_action(exclude: &[String]) -> String {
    let names: Vec<String> = exclude.iter().filter(|n| !n.is_empty() && !n.contains(',')).take(20).map(|n| encode_component(n)).collect();
    if names.is_empty() {
        "inbox".into()
    } else {
        format!("inbox&exclude={}", names.join(","))
    }
}

/// 後台還沒部署 set_name（404）或不認得（400）：靜默略過，不當錯誤
pub fn set_name_unsupported(err: &str) -> bool {
    err.contains("HTTP 404") || err.contains("HTTP 400")
}

/// 夥伴編號同步（partner_sync）：只有後台真的沒有這個動作（404）才停用。400 是這一批的內容被擋，
/// 不代表後台不支援（#2505：以前把 400 也當不支援，一個壞名字就讓整個工作階段永遠沒有夥伴編號），記 log、下一輪照常重試
pub fn partner_sync_unsupported(err: &str) -> bool {
    err.contains("HTTP 404")
}

pub const PRESENCE_PSM_MAX: usize = 80;

/// 回報的狀態只有這四個（offline＝關閉或使用者選「顯示為離線」，後端刪掉那一列）；不認得的當線上
/// FCM 權杖的格式：只看長度與字元集（和後台一致），不信任內容
pub fn push_token_ok(t: &str) -> bool {
    (32..=1024).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b':' | b'-'))
}

pub fn normalize_presence_status(s: &str) -> &'static str {
    match s {
        "busy" => "busy",
        "away" => "away",
        "offline" => "offline",
        _ => "online",
    }
}

/// 個人訊息：去控制字元與頭尾空白，最多 80 字（同後端）
pub fn clean_presence_psm(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(PRESENCE_PSM_MAX).collect()
}

/// asn_presence 的請求內容：視窗名、版本、狀態、個人訊息（沒有就不送）。節點由後端依金鑰決定，這裡不送。
/// 這台設備的平台（後台 relay.nodes.platform 只收這幾個值）：電腦版 windows／macos／linux，安卓版 android；認不出的不帶
pub fn platform_name() -> Option<&'static str> {
    match std::env::consts::OS {
        "windows" => Some("windows"),
        "macos" => Some("macos"),
        "linux" => Some("linux"),
        "android" => Some("android"),
        "ios" => Some("ios"),
        _ => None,
    }
}

/// 前景告知的有效時間（毫秒）：網頁在前景時每 30 秒續命一次，容許漏兩次；超過就當背景（#1281）
pub const FG_TTL_MS: u64 = 90_000;

pub fn merge_caps(parts: impl IntoIterator<Item = Option<Value>>) -> Option<Value> {
    let mut out = Map::new();
    for part in parts {
        if let Some(Value::Object(m)) = part {
            out.extend(m);
        }
    }
    (!out.is_empty()).then(|| Value::Object(out))
}

pub fn build_presence_body(window: &str, version: &str, status: &str, psm: &str) -> Value {
    build_presence_body_fg(window, version, status, psm, None)
}

/// 同上，多一個 foreground（手機版帶：true＝App 在前景、false＝在背景；#1281）；None＝不帶（電腦版、離線回報）
pub fn build_presence_body_fg(window: &str, version: &str, status: &str, psm: &str, foreground: Option<bool>) -> Value {
    let mut m = Map::new();
    if let Some(p) = platform_name() {
        m.insert("platform".into(), json!(p));
    }
    m.insert("window_name".into(), json!(window));
    m.insert("version".into(), json!(version));
    m.insert("status".into(), json!(normalize_presence_status(status)));
    let p = clean_presence_psm(psm);
    if !p.is_empty() {
        m.insert("psm".into(), json!(p));
    }
    if let Some(fg) = foreground {
        m.insert("foreground".into(), json!(fg));
    }
    Value::Object(m)
}
