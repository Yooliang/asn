//! 收發室 HTTP 客戶端。節點金鑰只存在這個結構裡（x-relay-key 標頭），不進 log、不傳前端。
//! 協定與寄信欄位照 supabase/functions/relay/index.ts。
use serde_json::{json, Map, Value};
use crate::names::{partner_name_max, prune, OldName, PARTNER_NAME_MAX};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use std::path::PathBuf;

/// 手機要這台做的安裝或登入（presence 回應帶來）。只收字串並截長度，內容由本機檢查（agent_setup::remote、device_relay）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupAsk {
    /// 送出者的使用者代號
    pub by: String,
    /// claude（沒帶）、codex、agy、grok
    pub kind: String,
    /// 裝置碼型（codex、grok）才有
    pub device: Option<DeviceAsk>,
    /// install（沒帶＝舊行為：安裝並登入）、relogin（只重新登入，#1592）。其他字串由本機拒絕
    pub mode: String,
}

/// 裝置碼型的請求內容：手機簽的本文與簽章、發起的手機、後台這次給的手機公鑰（只用來判斷有沒有變，驗章用本機記住的）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceAsk {
    pub rid: String,
    pub payload: String,
    pub sig: String,
    pub p_node: String,
    pub p_sign_pub: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum CodePutErr {
    /// 這筆已經不在了：當成結束，不重試
    Gone,
    Other(String),
}

/// presence 回應裡的請求。沒有請求回 None；裝置碼型的欄位缺一個就整組不帶（之後由本機檢查拒絕）
pub fn setup_ask_of(v: &Value) -> Option<SetupAsk> {
    if v.get("setup_requested").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let s = |k: &str, max: usize| v.get(k).and_then(Value::as_str).filter(|x| x.len() <= max).map(str::to_string);
    let by = v.get("setup_requested_by").and_then(Value::as_str).unwrap_or("").chars().take(64).collect::<String>();
    let kind = match v.get("setup_kind") {
        None | Some(Value::Null) => "claude".to_string(),
        Some(k) => k.as_str().unwrap_or("").chars().take(16).collect(),
    };
    let device = match (s("setup_rid", 64), s("setup_payload", 1024), s("setup_sig", 128), s("setup_p_node", 64)) {
        (Some(rid), Some(payload), Some(sig), Some(p_node)) => Some(DeviceAsk { rid, payload, sig, p_node, p_sign_pub: s("setup_p_sign_pub", 64) }),
        _ => None,
    };
    let mode = match v.get("setup_mode") {
        None | Some(Value::Null) => "install".to_string(),
        Some(m) => m.as_str().unwrap_or("").chars().take(16).collect(),
    };
    Some(SetupAsk { by, kind, device, mode })
}

pub struct Relay {
    client: reqwest::Client,
    base: String,
    /// 節點金鑰。手機換新金鑰後（node_rotate.rs）用 set_key 換掉，之後的請求就帶新的；請求前先複製出來，不跨 await 持鎖
    key: std::sync::RwLock<String>,
    pub node: String,
    pub window: Mutex<String>,
    old: Mutex<Vec<OldName>>,
    /// 最近一次收信時「信件 id → 是從哪個名字的信箱拿到的」，ack 要對同一個名字送
    ack_agent: Mutex<HashMap<String, String>>,
    /// 沒指定收件視窗、橋決定「交給本人」的信（原始內容）。ASN 視窗收信時一併交給畫面，由本人決定轉給誰或自己回；畫面確認收下（ack）才移除
    unaddressed: Mutex<Vec<Value>>,
    /// 剛 ack 掉的未指定收件人信件 id（橋晚一步才處理到同一封舊回應時，不能再把它收回來）
    unaddressed_acked: Mutex<Vec<String>>,
    /// 這個程式的內建橋正在跑（橋自己負責把沒指定收件人的信交給本人，這裡不再另外去節點信箱撈）
    bridge_on: AtomicBool,
    /// 連線階段失敗時的退避（毫秒，見 CONNECT_RETRY_MS）。單元測試預設空的＝不重試：
    /// 不少測試故意把 relay 指到連不上的埠，不能每次呼叫都多等將近 2 秒；要測重試的用 with_connect_retry 打開
    connect_retry_ms: &'static [u64],
    /// 閘道暫時回 502／503／504 時，唯讀動作的退避基準（毫秒，見 GATEWAY_RETRY_MS）。測試預設空的＝不重試，原因同上；要測的用 with_gateway_retry
    gateway_retry_ms: &'static [u64],
    /// 5xx 記錄的去處（電腦版接到 ui.log；沒設就只印 stderr。ui_log 只有電腦版有，所以用注入的，relay.rs 才能編進無頭／手機）
    log_sink: Mutex<Option<std::sync::Arc<dyn Fn(&str) + Send + Sync>>>,
    /// 存「誰負責撈節點信箱裡沒指定收件人的信」記號檔的資料夾（橋的工作資料夾）；None＝不做互斥（測試）
    owner_dir: Mutex<Option<PathBuf>>,
    /// 在線狀態回報：目前的狀態與個人訊息（前端改了就更新並叫醒回報迴圈）
    presence: Mutex<(String, String)>,
    /// 後台還沒部署 asn_presence（404／400）：靜默停止回報，直到下次啟動
    presence_off: AtomicBool,
    /// 這次啟動以來，至少有一次在線回報成功（推播權杖要等到這個才註冊：後台要先從在線回報知道這台是手機）
    presence_ok: AtomicBool,
    /// 已經送過離線回報（關閉流程可能走兩次，只送一次，之後迴圈也不再回報）
    presence_closed: AtomicBool,
    /// 後台在回報回應裡說「本人要這台更新」：記下來等迴圈取走（只取一次，後台也只回一次）
    update_requested: AtomicBool,
    /// 手機要這台安裝並登入：後台說的送出者、種類與裝置碼型的請求內容（取走一次就清掉）
    setup_requested: Mutex<Option<SetupAsk>>,
    pub presence_wake: tokio::sync::Notify,
    /// App 目前在不在前景（只有手機版回報；#1281）。預設 false：推播把 App 在背景喚醒時，這一筆不能算前景；
    /// 畫面真的在前景時，外殼與網頁會立刻告知（set_foreground），前景時網頁每 30 秒再告知一次（續命）。電腦版不看這個值。
    /// 存「最後一次收到前景告知的時間（毫秒）」，0＝沒有（背景）；超過 [FG_TTL_MS] 沒續命就當背景（背景時網頁被凍住不會續命，
    /// 所以就算進背景的告知遺失、程序還活著，也不會永遠報前景）
    foreground_ms: AtomicU64,
    /// 這個 Relay 要不要在在線回報裡帶 foreground：手機版帶，電腦版不帶（維持舊行為）
    reports_foreground: bool,
    /// 正在聽的歌（預設關；開了才有值，回報時蓋過個人訊息）
    pub now_playing: std::sync::Arc<crate::nowplaying::NowPlaying>,
    /// 畫面端最近一次呼叫收信（relay_inbox）的時間（毫秒）；0＝這次啟動以來畫面從沒收過
    ui_inbox_ms: AtomicU64,
    /// 這個 Relay 建立的時間（毫秒），畫面從沒收過信時拿來算「已經多久沒人收」
    started_ms: u64,
    /// 畫面沒在收信時由 Rust 代收的信（已向後台 ack）。畫面下次收信時原樣交給畫面，畫面確認收下才移除；存檔 window-spool.json，重開程式不遺失
    spool: Mutex<Vec<Value>>,
}

/// 畫面端超過這麼久沒收信，Rust 就代收寄給 ASN 視窗的信（畫面自己每 120 秒收一次，留足餘裕）
pub const UI_STALE_MS: u64 = 300_000;
/// 代收存放最多留幾封（超過丟最舊的）
const SPOOL_MAX: usize = 500;
const SPOOL_FILE: &str = "window-spool.json";

/// 要不要代收：畫面最後一次收信（或從沒收過就從程式啟動算起）已經超過門檻
pub fn fallback_due(now: u64, last_ui_ms: u64, started_ms: u64, stale_ms: u64) -> bool {
    now.saturating_sub(last_ui_ms.max(started_ms)) >= stale_ms
}
/// 診斷文字：畫面端多久前收過信（給橋的 log 用）
pub fn ui_seen_text(now: u64, last_ui_ms: u64) -> String {
    if last_ui_ms == 0 { "畫面端本次啟動以來從未收過信".into() } else { format!("畫面端 {} 秒前收過信", now.saturating_sub(last_ui_ms) / 1000) }
}

/// 與 JS encodeURIComponent 相同：只留 A-Za-z0-9 -_.!~*'()
pub fn encode_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// 設備改名的錯誤代號：錯誤字串開頭固定帶 `[rename:代號]`，前端（`ui/lib/device-rename.mjs`）靠代號分類、不比對中文
/// （invoke 出口 `ui/lib/tauri.mjs` 把代號拆到 `err.code`，畫面只看到後面的白話）。比照 `report`、`settings` 的寫法
pub const CODE_RENAME_UNSIGNED: &str = "[rename:unsigned]";
pub const CODE_RENAME_INVALID_NAME: &str = "[rename:invalid_name]";
pub const CODE_RENAME_LOGIN_EXPIRED: &str = "[rename:login_expired]";
pub const CODE_RENAME_UNSUPPORTED: &str = "[rename:unsupported]";
pub const CODE_RENAME_RATE_LIMITED: &str = "[rename:rate_limited]";
pub const CODE_RENAME_FAILED: &str = "[rename:failed]";
/// 設備改名沒登入（沒有本人簽章）時的話：連後台都不打
pub const DEVICE_RENAME_LOGIN: &str = "[rename:unsigned] 要先登入 ASN 帳號才能改設備名稱";
/// 設備改名的錯誤（後台的狀態碼）換成「代號＋給人看的話」；不含金鑰、不含名字
pub fn device_rename_error(e: &str) -> String {
    let has = |c: &str| e.contains(&format!("HTTP {c}"));
    let (code, text) = if has("400") {
        (CODE_RENAME_INVALID_NAME, "名字不合規則：1～40 字，不能含「指紋」兩個字，也不能像指紋（8 個英數字連在一起，或 4 碼＋空白＋4 碼），也不能是系統保留的名字")
    } else if has("401") {
        (CODE_RENAME_LOGIN_EXPIRED, "登入過期了，請重新登入後再改")
    } else if has("404") {
        (CODE_RENAME_UNSUPPORTED, "目前不能改名，請稍後再試，或把各台 ASN 更新到最新版")
    } else if has("429") {
        (CODE_RENAME_RATE_LIMITED, "改名太頻繁，請過一分鐘再試")
    } else {
        (CODE_RENAME_FAILED, "改名沒成功，請稍後再試")
    };
    format!("{code} {text}")
}

/// 設備取代（#1860 H）沒登入時的話
pub const DEVICE_REPLACE_LOGIN: &str = "要先登入 ASN 帳號才能處理新設備";
/// 設備取代的錯誤（後台的狀態碼與代碼）換成給人看的話；白話與 supabase/functions/_shared/device_replace.ts 的 ERRORS 同一份，
/// 不含節點代號與名字。原文由呼叫端寫進 ui.log
pub fn device_replace_error(e: &str) -> String {
    let has = |c: &str| e.contains(c);
    if has("not_candidate") {
        "這台舊設備現在不能被取代（可能剛剛又上線了，或已經處理過）。".into()
    } else if has("answered") {
        "這台新設備已經處理過了。".into()
    } else if has("removed_full") {
        "「已移除的設備」已達上限，請先恢復幾台再取代。".into()
    } else if has("bad_request") {
        "請求內容不正確。".into()
    } else if has("HTTP 401") {
        "登入過期了，請重新登入後再試".into()
    } else if has("not_found") || has("HTTP 404") {
        "找不到這台設備，可能已經被移除。".into()
    } else if has("HTTP 429") {
        "操作太頻繁，請過一分鐘再試".into()
    } else {
        "沒有成功，請稍後再試".into()
    }
}

/// 本人簽章標頭（與 supabase/functions/_shared/owner_sign.ts 的 SIGN_HEADER 同一個）
pub const SIGN_HEADER: &str = "x-asn-user";
pub const MAX_BODY: usize = 20000;
/// 震動信第二行：請收到的 AI 回一個震動（與 ui/lib/text.mjs 的 NUDGE_HINT 同一句，test/logic.test.mjs 會比對）
pub const NUDGE_HINT: &str = "對方在呼叫你：先回一個震動（寄一封內文只有「（你的名字 傳送了一個震動）」的信）。再想一下有沒有需要向對方報告的事——目前進度、卡住的地方、等對方決定的事；有的話另外寄一封簡短的信，沒有就只回震動。";

/// 前端交來的寄信內容 → 要送給後端的 body。from_agent 一律換成本程式的視窗名（前端不能自填），
/// 只放行 to_node／to_agent／body／reply_to／from_agent／expects_reply（外加選填 as_person、voice）；expects_reply 一定要明說（布林）。
pub fn build_send_body(payload: &Value, window: &str) -> Result<Value, String> {
    let o = payload.as_object().ok_or("寄信內容格式不對")?;
    let to_node = o.get("to_node").and_then(Value::as_str).unwrap_or("");
    if !crate::identity::valid_id(to_node) {
        return Err(format!("收件節點格式不對：{to_node}"));
    }
    // 震動：前端只說 nudge:true，內文由這裡用視窗名組成「（某某 傳送了一個震動）」（視窗名以本程式為準，前端不能自填）
    let nudge = o.get("nudge").and_then(Value::as_bool).unwrap_or(false);
    // 第二行請收到的 AI 回一個震動（與 ui/lib/text.mjs 的 NUDGE_HINT 同一句）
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

/// 往來記錄請求加上夥伴 ID（#153，選填）：格式不對就不送，後台改用名字比對
pub fn with_partner_id(mut body: Value, partner_id: Option<&str>) -> Value {
    if let (Some(o), Some(id)) = (body.as_object_mut(), partner_id.filter(|i| valid_partner_id(i))) {
        o.insert("partner_id".into(), json!(id));
    }
    body
}

/// 「早於」時間（往上捲載入更舊的信）：後台吃 ISO 8601（例如 2026-10-23T01:02:03.456Z）。格式明顯不對就不送（後台也會再驗一次）
pub fn valid_before(s: &str) -> bool {
    let b = s.as_bytes();
    s.len() >= 17 && s.len() <= 40 && b[0].is_ascii_digit() && s.contains('T') && b.iter().all(|c| c.is_ascii_digit() || matches!(c, b'T' | b':' | b'.' | b'-' | b'+' | b'Z'))
}

/// 往來記錄請求加上「早於」時間（選填）：沒帶或格式不對就不送，後台回最近的那批（行為與從前相同）
pub fn with_before(mut body: Value, before: Option<&str>) -> Value {
    if let (Some(o), Some(t)) = (body.as_object_mut(), before.filter(|t| valid_before(t))) {
        o.insert("before".into(), json!(t));
    }
    body
}

/// 「這是某某的接班」請求內容（#153）：前任夥伴 ID、新視窗的節點與名字；格式不對就不送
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

pub fn build_sent_status_body(ids: &[String]) -> Result<Value, String> {
    let uuid = |s: &str| {
        let p: Vec<&str> = s.split('-').collect();
        p.len() == 5 && [8, 4, 4, 4, 12].iter().zip(&p).all(|(n, x)| x.len() == *n && x.chars().all(|c| c.is_ascii_hexdigit()))
    };
    if ids.len() > 50 || !ids.iter().all(|i| uuid(i)) {
        return Err("信件 id 格式不對".into());
    }
    Ok(json!({ "ids": ids }))
}

pub fn build_ack_body(ids: &[String]) -> Result<Value, String> {
    let uuid = |s: &str| {
        let p: Vec<&str> = s.split('-').collect();
        p.len() == 5 && [8, 4, 4, 4, 12].iter().zip(&p).all(|(n, x)| x.len() == *n && x.chars().all(|c| c.is_ascii_hexdigit()))
    };
    if ids.len() > 100 {
        return Err("一次最多確認 100 封信".into());
    }
    if !ids.iter().all(|i| uuid(i)) {
        return Err("信件 id 格式不對".into());
    }
    Ok(json!({ "ids": ids }))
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

/// 隨機 UUID（第 4 版）：寄信的 client_id 用
pub(crate) fn new_client_id() -> String {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).expect("系統亂數不可用");
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

/// 寄信（動作 send）的內文補上 client_id（沒帶才補；呼叫端自己帶了就沿用）。回（內文, 這次是不是帶 client_id 的寄信）。
/// 其他動作原樣不動
pub(crate) fn with_client_id(name: &str, body: Option<Value>) -> (Option<Value>, bool) {
    if name != "send" {
        return (body, false);
    }
    match body {
        Some(Value::Object(mut m)) => {
            if !m.get("client_id").is_some_and(|v| v.is_string()) {
                m.insert("client_id".into(), json!(new_client_id()));
            }
            (Some(Value::Object(m)), true)
        }
        other => (other, false),
    }
}

/// api 回的錯誤字串是不是「暫時性、換個時間用同一個 client_id 再寄是安全的」：連線失敗（連線被拒、逾時、讀回應斷掉）
/// 與 HTTP 408（請求逾時）、429（限流）、500（後台一時出錯）、502／503／504（閘道）。這些重寄有機會成功，而且帶同一個 client_id 不會重複。
/// 其他 4xx 後台是明確拒絕了，重寄也一樣（#1135 回信寄件匣用；目前只有寄件匣呼叫它）。
/// 錯誤字串格式見 api_inner：`<動作> 連線失敗：…` 與 `<動作> HTTP <碼> <錯誤碼>`
pub(crate) fn is_transient_api_err(e: &str) -> bool {
    if e.contains(" 連線失敗：") {
        return true;
    }
    matches!(e.split(" HTTP ").nth(1).and_then(|r| r.split_whitespace().next()), Some("408" | "429" | "500" | "502" | "503" | "504"))
}

/// 連線失敗的說明：錯誤種類＋完整的原因鏈（reqwest 的 source() 一路往下）。只有「error sending request」分不出
/// 是連線被拒、被重設、逾時還是回應讀到一半斷掉；要分得出才知道能不能安全重試（請求有沒有送到後台，#994）。
/// 不含網址與金鑰：最上層用 without_url，底下的原因只是作業系統與 HTTP 程式庫的說明
/// 連線階段失敗時的退避（毫秒）：最多再試這麼多次，全部加起來不到 2 秒
static CONNECT_RETRY_MS: [u64; 3] = [200, 500, 1000];

/// 閘道暫時回 502／503／504 時，唯讀動作的退避基準（毫秒）：最多再試 3 次，每次實際等待在基準的 75%～125% 之間（抖動），
/// 全部加起來最多約 6.3 秒。很多台同時遇到同一個閘道狀況時，抖動讓大家不會同一瞬間一起重打（#1778）
static GATEWAY_RETRY_MS: [u64; 3] = [500, 1500, 3000];

/// 唯讀、重送沒有副作用的動作：閘道暫時失敗時可以安全地退避重試。寫入類（ack、設定、遠端指令…）一律不在這裡，
/// 因為不知道第一次請求有沒有已經生效；寄信是另一條路（帶 client_id、後台去重）。
/// inbox／inbox_peek 只讀信箱（確認收到是另一個動作 ack）；read_sync 寫的是「已讀位置」，同一批重送結果相同
pub(crate) fn is_safe_read(name: &str) -> bool {
    matches!(name, "whoami" | "list" | "inbox" | "inbox_peek" | "sent_status" | "chat_history" | "launchers" | "read_sync")
}

/// 退避加抖動：基準的 75%～125%。r 是亂數（呼叫端給，測試才固定得住）
pub(crate) fn jittered_ms(base_ms: u64, r: u32) -> u64 {
    base_ms * (75 + (r % 51) as u64) / 100
}

fn jitter_rand() -> u32 {
    let mut b = [0u8; 4];
    // 取不到系統亂數就不抖動（取中間值）：退避照樣有上限，只是少了分散效果
    if getrandom::fill(&mut b).is_err() {
        return 25;
    }
    u32::from_le_bytes(b)
}

/// 5xx 的回應內容（寫進 ui.log 用）：先遮掉長得像權杖的長字串（見 ui_log::redact），再取前 200 個字元（按字元算，不會切壞中文）。
/// 後台錯誤回應是 Supabase／Deno 的錯誤 JSON 或閘道的純文字（WORKER_LIMIT、BOOT_ERROR 之類），不含請求的標頭、金鑰、信件內容；
/// 就算夾帶，32 字以上的英數長字串也已被遮掉
pub(crate) fn body_excerpt(text: &str) -> String {
    let capped: String = text.chars().take(4000).collect();
    mask_long_tokens(&capped).chars().take(BODY_LOG_CHARS).collect()
}

/// 回應內容寫進 log 的字數上限（字元）
pub(crate) const BODY_LOG_CHARS: usize = 200;

/// 連續 32 個以上的英數與 `-_.+/=` 當成可能是權杖，換成「…略…」。
/// 這是全專案唯一的一份遮罩規則：ui_log::redact（panic 訊息，另外限 200 字）與 launch::term 的一開就結束畫面尾段都呼叫它，不准各自再寫一份。
/// 放在這裡是因為本檔所有版本（含沒有 ui_log 的無頭、手機）都有編進去
pub(crate) fn mask_long_tokens(msg: &str) -> String {
    let chars: Vec<char> = msg.chars().collect();
    let mut out = String::new();
    let mut pos = 0;
    for (a, b) in long_token_ranges(msg) {
        out.extend(&chars[pos..a]);
        out.push_str("…略…");
        pos = b;
    }
    out.extend(&chars[pos..]);
    out
}

/// 掃描規則本身：回「被當成權杖」的字元範圍 `[起, 止)`（以字元為單位、由前到後、互不重疊），即連續 32 個以上的英數與 `-_.+/=`。
/// [`mask_long_tokens`] 用它換成記號；一開就結束畫面尾段（launch::term）折行的權杖要照原分行各自遮，也用它找範圍，不另寫一份規則
pub(crate) fn long_token_ranges(msg: &str) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    let mut start: Option<usize> = None;
    let mut n = 0;
    for (i, c) in msg.chars().enumerate() {
        n = i + 1;
        if c.is_ascii_alphanumeric() || "-_.+/=".contains(c) {
            start.get_or_insert(i);
        } else if let Some(s) = start.take() {
            if i - s >= 32 {
                ranges.push((s, i));
            }
        }
    }
    if let Some(s) = start {
        if n - s >= 32 {
            ranges.push((s, n));
        }
    }
    ranges
}

/// 5xx 那一行 log：動作名、狀態碼、第幾次嘗試、回應內容前 200 字。不含網址、標頭、金鑰
pub(crate) fn server_error_line(name: &str, status: u16, attempt: usize, body: &str) -> String {
    format!("[ASN] relay {name} HTTP {status}（第 {attempt} 次）回應內容：{}", body_excerpt(body))
}

pub(crate) fn net_err(e: reqwest::Error) -> String {
    let kind = if e.is_timeout() {
        "逾時"
    } else if e.is_connect() {
        "連線階段"
    } else if e.is_body() || e.is_decode() {
        "讀回應"
    } else if e.is_request() {
        "送出請求"
    } else {
        "其他"
    };
    let e = e.without_url();
    let mut chain = Vec::new();
    let mut cur = std::error::Error::source(&e);
    while let Some(c) = cur {
        chain.push(c.to_string());
        cur = c.source();
    }
    if chain.is_empty() {
        format!("{e}（{kind}）")
    } else {
        format!("{e}（{kind}：{}）", chain.join("；"))
    }
}

impl Relay {
    pub fn new(base: String, key: String, node: String, window: String) -> Relay {
        Relay {
            client: reqwest::Client::new(), base, key: std::sync::RwLock::new(key), node, window: Mutex::new(window), old: Mutex::new(vec![]), ack_agent: Mutex::new(HashMap::new()), unaddressed: Mutex::new(vec![]), unaddressed_acked: Mutex::new(vec![]), bridge_on: AtomicBool::new(false), connect_retry_ms: if cfg!(test) { &[][..] } else { &CONNECT_RETRY_MS[..] }, gateway_retry_ms: if cfg!(test) { &[][..] } else { &GATEWAY_RETRY_MS[..] }, log_sink: Mutex::new(None), owner_dir: Mutex::new(None),
            presence: Mutex::new(("online".into(), String::new())), presence_off: AtomicBool::new(false), presence_ok: AtomicBool::new(false), presence_closed: AtomicBool::new(false), update_requested: AtomicBool::new(false), setup_requested: Mutex::new(None),
            presence_wake: tokio::sync::Notify::new(), foreground_ms: AtomicU64::new(0), reports_foreground: cfg!(target_os = "android"), now_playing: Default::default(),
            ui_inbox_ms: AtomicU64::new(0), started_ms: crate::heartbeat::now_ms(), spool: Mutex::new(vec![]),
        }
    }
    /// 測試用：打開唯讀動作遇到閘道暫時失敗的重試（單元測試預設不重試）
    #[cfg(test)]
    pub(crate) fn with_gateway_retry(mut self, ms: &'static [u64]) -> Relay {
        self.gateway_retry_ms = ms;
        self
    }
    /// 5xx 時把動作名、狀態碼與回應內容前 200 字寫進 ui.log（工作資料夾還沒設就只印 stderr）
    fn log_server_error(&self, name: &str, status: u16, attempt: usize, body: &str) {
        let line = server_error_line(name, status, attempt, body);
        elog!("{line}");
        let sink = self.log_sink.lock().unwrap_or_else(|p| p.into_inner()).clone();
        if let Some(f) = sink {
            f(&line);
        }
    }
    /// 接上 5xx 記錄的去處（電腦版：寫進 ui.log）
    pub fn set_log_sink(&self, f: std::sync::Arc<dyn Fn(&str) + Send + Sync>) {
        *self.log_sink.lock().unwrap_or_else(|p| p.into_inner()) = Some(f);
    }
    /// 測試用：打開連線階段的重試（單元測試預設不重試）
    #[cfg(test)]
    pub(crate) fn with_connect_retry(mut self, ms: &'static [u64]) -> Relay {
        self.connect_retry_ms = ms;
        self
    }
    /// 前端改了狀態或個人訊息：記下來並叫醒回報迴圈立刻回報
    pub fn set_presence(&self, status: &str, psm: &str) {
        *self.presence.lock().unwrap() = (normalize_presence_status(status).to_string(), clean_presence_psm(psm));
        self.presence_wake.notify_one();
    }
    /// 手機版：App 進前景／進背景。狀態有變就叫醒回報迴圈，立刻回報一次（不等下一輪 60 秒）；沒變就不動作
    pub fn set_foreground(&self, fg: bool) {
        self.set_foreground_at(fg, crate::heartbeat::now_ms());
    }
    /// 同上，時間由呼叫端給（測試用）。true＝記下時間（續命也走這裡，狀態沒變不叫醒）；false＝立刻清掉
    fn set_foreground_at(&self, fg: bool, now_ms: u64) {
        let was = self.foreground_at(now_ms);
        // 時間至少記 1，避免剛好 0 被當成沒有
        self.foreground_ms.store(if fg { now_ms.max(1) } else { 0 }, Ordering::SeqCst);
        if was != fg {
            self.presence_wake.notify_one();
        }
    }
    /// 現在算不算前景：最後一次前景告知在 [FG_TTL_MS] 之內
    fn foreground_at(&self, now_ms: u64) -> bool {
        let t = self.foreground_ms.load(Ordering::SeqCst);
        t != 0 && now_ms.saturating_sub(t) <= FG_TTL_MS
    }
    /// 這一次在線回報要帶的 foreground：手機版帶目前狀態，電腦版不帶
    fn presence_foreground(&self) -> Option<bool> {
        self.presence_foreground_at(crate::heartbeat::now_ms())
    }
    fn presence_foreground_at(&self, now_ms: u64) -> Option<bool> {
        if self.reports_foreground { Some(self.foreground_at(now_ms)) } else { None }
    }
    /// 測試用：讓電腦上的測試也走手機版的 foreground 回報
    #[cfg(test)]
    pub(crate) fn with_foreground_report(mut self) -> Relay {
        self.reports_foreground = true;
        self
    }
    /// 回報一次在線狀態；回傳 false＝不用再回報了（後台不支援或已送過離線）。其他失敗只記 log，下一輪再試。
    pub async fn report_presence(&self, version: &str, timeout: Duration) -> bool {
        if self.presence_off.load(Ordering::Relaxed) || self.presence_closed.load(Ordering::Relaxed) {
            return false;
        }
        let (status, psm) = self.presence.lock().unwrap().clone();
        let psm = crate::nowplaying::compose_psm(&psm, &self.now_playing.current());
        let body = build_presence_body_fg(&self.window_name(), version, &status, &psm, self.presence_foreground());
        match self.api_with("asn_presence", Some(body), timeout).await {
            Ok(v) => {
                self.presence_ok.store(true, Ordering::Relaxed);
                if v.get("update_requested").and_then(Value::as_bool) == Some(true) {
                    self.update_requested.store(true, Ordering::SeqCst);
                }
                if let Some(ask) = setup_ask_of(&v) {
                    *self.setup_requested.lock().unwrap() = Some(ask);
                }
                true
            }
            Err(e) if set_name_unsupported(&e) => {
                self.presence_off.store(true, Ordering::Relaxed);
                false
            }
            Err(e) => {
                elog!("asn_presence failed: {e}");
                true
            }
        }
    }
    /// 這次啟動以來有沒有成功回報過在線（推播註冊的前提）
    pub fn presence_reported(&self) -> bool {
        self.presence_ok.load(Ordering::Relaxed)
    }
    /// 手機把 FCM 權杖交給後台（#797）。**要先有一次在線回報成功**（後台靠它知道這台是手機，沒有就會被拒），還沒有回 not_ready，畫面稍後再試。
    /// 權杖只在這裡經過：不寫 log，錯誤一律換成固定字串（不帶後台回應，也不帶權杖）。
    pub async fn push_register(&self, token: &str) -> Result<(), String> {
        if !push_token_ok(token) {
            return Err("bad_token".into());
        }
        if !self.presence_reported() {
            return Err("not_ready".into());
        }
        self.api("push_register", Some(json!({ "token": token }))).await.map(|_| ()).map_err(|_| "push_register_failed".to_string())
    }
    /// 登出、換帳號、移除裝置時先取消（連不上也沒關係，後台清除規則會補）
    pub async fn push_unregister(&self) -> Result<(), String> {
        // 逾時短一點（5 秒）：登出、關掉通知時按鈕不能卡 20 秒；沒取消成功也照樣刪 Firebase 權杖，後台靠失效回報或每天的清除收
        self.api_with("push_unregister", Some(json!({})), Duration::from_secs(5)).await.map(|_| ()).map_err(|_| "push_unregister_failed".to_string())
    }
    /// 取走「要求更新」的旗標（有就回 true，並清掉，不會重複觸發）
    pub fn take_update_request(&self) -> bool {
        self.update_requested.swap(false, Ordering::SeqCst)
    }
    /// 取走「手機要這台安裝並登入」的請求（有就回請求內容，並清掉，不會重複觸發）
    pub fn take_setup_request(&self) -> Option<SetupAsk> {
        self.setup_requested.lock().unwrap().take()
    }
    /// #933：裝置碼型登入，把加密後的網址＋代碼與這台的設備簽章放回後台（只能放自己節點那一筆、放一次）。
    /// 404＝這筆已經不在（過期、已放過、被新的請求蓋掉）：當成結束，不重試
    pub async fn setup_code_put(&self, rid: &str, s: &crate::device_relay::Sealed) -> Result<(), CodePutErr> {
        let body = json!({ "rid": rid, "t_eph_pub": s.t_eph_pub, "cipher": s.cipher, "t_sig": s.t_sig });
        match self.api_with("asn_setup_code_put", Some(body), Duration::from_secs(15)).await {
            Ok(_) => Ok(()),
            // api_inner 的錯誤固定是「動作名 HTTP 狀態碼 錯誤代碼」
            Err(e) if e == "asn_setup_code_put HTTP 404" || e.starts_with("asn_setup_code_put HTTP 404 ") => Err(CodePutErr::Gone),
            Err(e) => Err(CodePutErr::Other(e)),
        }
    }
    /// 安裝並登入的結果回報到手機：ok、固定句子的原因、重裝說明（後台各留前 200 字）。失敗只記 log
    pub async fn report_setup_result(&self, ok: bool, detail: &str, replaced: Option<&str>) {
        let _ = self.try_report_setup_result(ok, detail, replaced).await;
    }
    /// 同上，回報有沒有送到（#1592：重新登入要把「回報失敗」也寫進 ui.log）。失敗照樣記 log
    pub async fn try_report_setup_result(&self, ok: bool, detail: &str, replaced: Option<&str>) -> bool {
        let clean = |s: &str| s.chars().filter(|c| !c.is_control()).take(200).collect::<String>();
        let body = json!({ "ok": ok, "detail": clean(detail), "replaced": replaced.map(clean) });
        if let Err(e) = self.api_with("asn_setup_result", Some(body), Duration::from_secs(10)).await {
            elog!("asn_setup_result failed: {e}");
            return false;
        }
        true
    }
    /// 遠端更新的結果：ok＝不用更新（已是最新版）；失敗帶原因（後台只留前 200 字）。失敗只記 log
    pub async fn report_update_result(&self, ok: bool, detail: &str) {
        let body = json!({ "ok": ok, "detail": detail.chars().filter(|c| !c.is_control()).take(200).collect::<String>() });
        if let Err(e) = self.api_with("asn_update_result", Some(body), Duration::from_secs(10)).await {
            elog!("asn_update_result failed: {e}");
        }
    }
    /// 關閉時盡力回報一次離線（失敗、逾時都不擋關閉）；只送一次。在獨立執行緒裡跑，不論從哪個執行緒呼叫都安全。
    pub fn report_offline_blocking(self: &std::sync::Arc<Self>, version: &str) {
        if self.presence_off.load(Ordering::Relaxed) || self.presence_closed.swap(true, Ordering::Relaxed) {
            return;
        }
        let me = self.clone();
        let body = build_presence_body(&self.window_name(), version, "offline", "");
        let h = std::thread::spawn(move || {
            crate::rt::block_on(async move {
                let _ = me.api_with("asn_presence", Some(body), Duration::from_secs(3)).await;
            });
        });
        let _ = h.join();
    }
    pub fn window_name(&self) -> String {
        self.window.lock().unwrap().clone()
    }
    pub fn old_names(&self) -> Vec<OldName> {
        self.old.lock().unwrap().clone()
    }
    pub fn set_old_names(&self, v: Vec<OldName>) {
        *self.old.lock().unwrap() = v;
    }
    /// 現在要收信（也要寫心跳）的名字：現用名在前，後面是還沒過期的舊名
    pub fn active_names_at(&self, now: u64) -> Vec<String> {
        let cur = self.window_name();
        let mut v = vec![cur.clone()];
        v.extend(prune(&self.old_names(), &cur, now).into_iter().map(|o| o.name));
        v
    }
    pub fn active_names(&self) -> Vec<String> {
        self.active_names_at(crate::heartbeat::now_ms())
    }
    pub fn base(&self) -> &str {
        &self.base
    }

    /// `action` 可以帶 `&agent=…`（已編碼）。錯誤訊息只含動作名與 HTTP 狀態，不含金鑰。
    pub async fn api(&self, action: &str, body: Option<Value>) -> Result<Value, String> {
        self.api_with(action, body, Duration::from_secs(20)).await
    }
    pub async fn api_with(&self, action: &str, body: Option<Value>, timeout: Duration) -> Result<Value, String> {
        self.api_inner(action, body, timeout, None).await
    }
    /// 本人簽章版：另外帶登入憑證（標頭 x-asn-user，值是 Bearer 憑證）。**只有 ASN 視窗的寄信指令會用**；
    /// 橋、asn-cli 一律走 api／api_with（不帶憑證）。憑證不進 log、不進錯誤訊息。
    pub async fn api_signed(&self, action: &str, body: Option<Value>, token: Option<&str>) -> Result<Value, String> {
        self.api_inner(action, body, Duration::from_secs(20), token).await
    }
    /// 不把非 2xx 當錯誤：回（HTTP 狀態碼, 回應 JSON）。給需要後台中文說明（detail、field）的指令用（asn-cli site）。
    /// 只有連線失敗才回 Err；錯誤訊息只含動作名，不含金鑰。
    pub async fn api_status(&self, action: &str, body: Value) -> Result<(u16, Value), String> {
        self.call_with_key(&self.key(), action, Some(body)).await
    }
    /// 目前使用的節點金鑰（複製一份；不要記進 log）
    fn key(&self) -> String {
        self.key.read().unwrap_or_else(|p| p.into_inner()).clone()
    }
    /// 換上新的節點金鑰：之後的請求都帶新的（手機換鑰完成時呼叫，不必重啟）
    pub fn set_key(&self, new_key: String) {
        *self.key.write().unwrap_or_else(|p| p.into_inner()) = new_key;
    }
    /// 用指定的金鑰呼叫一個動作（有 body＝POST、沒有＝GET），不把非 2xx 當錯誤：回（HTTP 狀態碼, 回應 JSON）。
    /// 手機換鑰要分別用舊金鑰、新金鑰各打一次，所以金鑰由呼叫端給。只有連線失敗才回 Err；錯誤訊息只含動作名，不含金鑰
    pub async fn call_with_key(&self, key: &str, action: &str, body: Option<Value>) -> Result<(u16, Value), String> {
        let url = format!("{}?action={}", self.base, action);
        let name = action.split('&').next().unwrap_or(action);
        let req = match &body {
            Some(b) => self.client.post(&url).json(b),
            None => self.client.get(&url),
        };
        let res = req.header("x-relay-key", key).timeout(Duration::from_secs(20)).send().await.map_err(|e| format!("{name} 連線失敗：{}", net_err(e)))?;
        let status = res.status().as_u16();
        let text = res.text().await.unwrap_or_default();
        if status >= 500 {
            self.log_server_error(name, status, 1, &text);
        }
        Ok((status, serde_json::from_str(&text).unwrap_or(Value::Null)))
    }
    async fn api_inner(&self, action: &str, body: Option<Value>, timeout: Duration, user_token: Option<&str>) -> Result<Value, String> {
        let url = format!("{}?action={}", self.base, action);
        let name = action.split('&').next().unwrap_or(action);
        // 寄信（#1135）：這一次寄信帶一個 client_id，重試之間沿用同一個（呼叫端已經帶了就用它的）；後台據此去重，所以「請求可能已送達」也能安全重試
        let (body, idem) = with_client_id(name, body);
        let mut attempt = 0;
        // 唯讀動作遇到閘道暫時失敗時已經重試的次數（和上面連線階段的 attempt 分開算）
        let mut gw_attempt = 0;
        let (status, text) = loop {
            let mut req = if let Some(b) = &body { self.client.post(&url).json(b) } else { self.client.get(&url) };
            if let Some(t) = user_token.filter(|t| !t.is_empty()) {
                req = req.header(SIGN_HEADER, format!("Bearer {t}"));
            }
            let wait = self.connect_retry_ms.get(attempt).copied();
            match req.header("x-relay-key", self.key()).timeout(timeout).send().await {
                Ok(r) => {
                    let status = r.status();
                    // 5xx：先讀回應內容寫進 ui.log（#1778：看是 WORKER_LIMIT、BOOT_ERROR 還是別的）。內容讀不到就當空字串；
                    // 其餘（非 5xx、500）的後續處理與以前相同
                    let mut pre_text: Option<Result<String, reqwest::Error>> = None;
                    let mut r = Some(r);
                    if status.is_server_error() {
                        let t = r.take().expect("剛放進去").text().await;
                        self.log_server_error(name, status.as_u16(), attempt + gw_attempt + 1, t.as_deref().unwrap_or(""));
                        pre_text = Some(t);
                    }
                    // 閘道暫時回 502／503／504：寄信帶了 client_id 才重試（後台去重，不會寄兩封）
                    if idem && matches!(status.as_u16(), 502..=504) && wait.is_some() {
                        tokio::time::sleep(Duration::from_millis(wait.unwrap_or(0))).await;
                        attempt += 1;
                        continue;
                    }
                    // 唯讀動作：退避加抖動後重試，最多 gateway_retry_ms 的長度（#1778）；用完就照原本方式回報錯誤
                    if is_safe_read(name) && matches!(status.as_u16(), 502..=504) {
                        if let Some(base) = self.gateway_retry_ms.get(gw_attempt).copied() {
                            tokio::time::sleep(Duration::from_millis(jittered_ms(base, jitter_rand()))).await;
                            gw_attempt += 1;
                            continue;
                        }
                    }
                    let text_res = match pre_text {
                        Some(t) => t,
                        None => r.take().expect("沒讀過內容").text().await,
                    };
                    match text_res {
                        Ok(t) => break (status, t),
                        // 回應讀到一半斷了：後台可能已經寄出。有 client_id 就重送同一個，後台回第一次那封的 id
                        Err(_) if idem && wait.is_some() => {
                            tokio::time::sleep(Duration::from_millis(wait.unwrap_or(0))).await;
                            attempt += 1;
                        }
                        // 重試用盡仍讀不到回應：帶 client_id 的寄信不能當成功（後台有沒有收下不知道），回暫時性錯誤，
                        // 由呼叫端用同一個 client_id 再寄（後台去重）。其餘動作維持原行為
                        Err(_) if idem => return Err(format!("{name} 連線失敗：讀回應中斷")),
                        Err(_) => break (status, String::new()),
                    }
                }
                // 連線還沒建起來就失敗＝請求根本沒送出去（例如 Windows 本機臨時埠被占滿，os error 10048）：
                // 退避後再送一次是安全的，不會重複寄信、重複 ack（#1135）。
                // 送出之後才失敗的（逾時、讀回應）：只有帶 client_id 的寄信才重試，其餘照舊不重試
                Err(e) if (e.is_connect() || idem) && wait.is_some() => {
                    tokio::time::sleep(Duration::from_millis(wait.unwrap_or(0))).await;
                    attempt += 1;
                }
                Err(e) => return Err(format!("{name} 連線失敗：{}", net_err(e))),
            }
        };
        let data: Option<Value> = serde_json::from_str(&text).ok();
        if !status.is_success() {
            let err = data.as_ref().and_then(|d| d.get("error")).and_then(Value::as_str).unwrap_or("");
            // 後台有分範圍的錯誤（例如附件額度的 scope）：接在代碼後面「代碼:範圍」，其餘錯誤照舊
            let scope = data.as_ref().and_then(|d| d.get("scope")).and_then(Value::as_str).filter(|s| !s.is_empty() && !err.is_empty());
            let err = match scope {
                Some(s) => format!("{err}:{s}"),
                None => err.to_string(),
            };
            return Err(format!("{name} HTTP {} {err}", status.as_u16()).trim().to_string());
        }
        Ok(data.unwrap_or(Value::Null))
    }

    /// 回傳二進位內容的動作（念出訊息的音檔）：成功回（位元組，content-type）。超過 `max` 位元組算失敗。
    /// 錯誤訊息只含動作名、狀態碼與後端的錯誤代碼，不含金鑰與內文。
    pub async fn api_bytes(&self, action: &str, body: Value, max: usize, timeout: Duration) -> Result<(Vec<u8>, String), String> {
        let url = format!("{}?action={}", self.base, action);
        let name = action.split('&').next().unwrap_or(action);
        let res = self.client.post(&url).json(&body).header("x-relay-key", self.key()).timeout(timeout).send().await.map_err(|e| format!("{name} 連線失敗：{}", net_err(e)))?;
        let status = res.status();
        let mime = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        let bytes = res.bytes().await.map_err(|e| format!("{name} 讀取失敗：{}", net_err(e)))?;
        if status.is_server_error() {
            self.log_server_error(name, status.as_u16(), 1, &String::from_utf8_lossy(&bytes));
        }
        if !status.is_success() {
            let err = serde_json::from_slice::<Value>(&bytes).ok().and_then(|d| d.get("error").and_then(Value::as_str).map(String::from)).unwrap_or_default();
            return Err(format!("{name} HTTP {} {err}", status.as_u16()).trim().to_string());
        }
        if bytes.len() > max {
            return Err(format!("{name} 回應太大"));
        }
        Ok((bytes.to_vec(), mime))
    }

    pub async fn list(&self) -> Result<Value, String> {
        self.api("list", None).await
    }
    /// 橋把一封沒指定收件視窗的信交給本人：留在信箱（不 ack），等 ASN 畫面收下。回傳 true＝新收到（同一封重複交來回 false）
    pub fn hold_unaddressed(&self, raw: Value) -> bool {
        let Some(id) = raw.get("id").and_then(Value::as_str).map(String::from) else { return false };
        if self.unaddressed_acked.lock().unwrap().contains(&id) {
            return false;
        }
        let mut held = self.unaddressed.lock().unwrap();
        if held.iter().any(|m| m.get("id").and_then(Value::as_str) == Some(id.as_str())) {
            return false;
        }
        held.push(raw);
        true
    }
    pub fn set_bridge_running(&self, on: bool) {
        self.bridge_on.store(on, Ordering::Relaxed);
    }
    pub fn set_owner_dir(&self, dir: PathBuf) {
        // 讀回上次代收還沒交給畫面的信（壞檔當沒有）
        if let Some(v) = std::fs::read_to_string(dir.join(SPOOL_FILE)).ok().and_then(|t| serde_json::from_str::<Vec<Value>>(&t).ok()) {
            *self.spool.lock().unwrap() = v;
        }
        *self.owner_dir.lock().unwrap() = Some(dir);
    }
    /// 畫面端最近一次收信的時間（0＝從沒收過）
    pub fn ui_inbox_at(&self) -> u64 {
        self.ui_inbox_ms.load(Ordering::Relaxed)
    }
    /// 目前代收、還沒交給畫面的信件數
    pub fn spool_len(&self) -> usize {
        self.spool.lock().unwrap().len()
    }
    fn save_spool(&self) {
        let Some(dir) = self.owner_dir.lock().unwrap().clone() else { return };
        let t = serde_json::to_string(&*self.spool.lock().unwrap()).unwrap_or_else(|_| "[]".into());
        if let Err(e) = std::fs::write(dir.join(SPOOL_FILE), t) {
            elog!("spool save failed: {e}");
        }
    }
    /// 畫面沒在收信時代收寄給本機 ASN 視窗的信：存進代收區、存檔、再向後台 ack（delivered_at 才會有值）。
    /// 畫面一開始收信（inbox）就把代收區交給它，所以兩邊不會各處理一次。回傳這次新代收的封數
    pub async fn fallback_tick(&self, now: u64, stale_ms: u64) -> Result<usize, String> {
        if !fallback_due(now, self.ui_inbox_at(), self.started_ms, stale_ms) {
            return Ok(0);
        }
        let mut added = 0usize;
        for w in self.active_names() {
            let v = self.api(&format!("inbox&agent={}", encode_component(&w)), None).await?;
            let mine: Vec<Value> = v.get("messages").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().filter(|m| m.get("to_agent").and_then(Value::as_str) == Some(w.as_str())).collect();
            let ids: Vec<String> = mine.iter().filter_map(|m| m.get("id").and_then(Value::as_str).map(String::from)).collect();
            if ids.is_empty() {
                continue;
            }
            {
                let mut sp = self.spool.lock().unwrap();
                for m in mine {
                    let id = m.get("id").and_then(Value::as_str).unwrap_or("");
                    if !sp.iter().any(|x| x.get("id").and_then(Value::as_str) == Some(id)) {
                        sp.push(m);
                        added += 1;
                    }
                }
                let n = sp.len();
                if n > SPOOL_MAX {
                    sp.drain(..n - SPOOL_MAX);
                }
            }
            self.save_spool();
            // 先存好再 ack：ack 失敗下一輪重抓，代收區以信件 id 去重
            self.api(&format!("ack&agent={}", encode_component(&w)), Some(build_ack_body(&ids)?)).await?;
        }
        Ok(added)
    }
    /// 同一個節點上只讓一個 ASN 程式去撈沒指定收件人的信（免得兩個視窗各顯示一次）：記號檔 owner-inbox.pid 放負責的 pid。
    /// 內建橋在跑的程式一律拿走記號；沒跑橋的程式只在記號檔沒人（或那個 pid 已死）時才拿
    fn owns_unaddressed(&self) -> bool {
        let Some(dir) = self.owner_dir.lock().unwrap().clone() else { return true };
        let (f, me) = (dir.join("owner-inbox.pid"), std::process::id());
        if !self.bridge_on.load(Ordering::Relaxed) {
            let other = std::fs::read_to_string(&f).ok().and_then(|s| s.trim().parse::<u32>().ok());
            if other.map(|p| p != me && crate::heartbeat::pid_alive(p)).unwrap_or(false) {
                return false;
            }
        }
        let _ = std::fs::write(&f, me.to_string());
        true
    }
    /// 沒有內建橋的 ASN（舊版收發室橋在跑，或沒有橋）自己去節點信箱撈沒指定收件人的信，一樣交給本人。
    /// 讀法是既有的節點信箱讀取（不新增後台動作、舊後端照用），只取 to_agent 為空的；舊橋不會 ack 這類信
    async fn pull_unaddressed(&self) {
        if self.bridge_on.load(Ordering::Relaxed) || !self.owns_unaddressed() {
            return;
        }
        // ASN 自己視窗的信由畫面另外收，不要讓它們占滿這一頁
        let Ok(v) = self.api(&inbox_action(&self.active_names()), None).await else { return };
        for m in v.get("messages").and_then(Value::as_array).cloned().unwrap_or_default() {
            let none = m.get("to_agent").and_then(Value::as_str).map(str::is_empty).unwrap_or(true);
            let from = m.get("from_agent").and_then(Value::as_str).unwrap_or("");
            if none && !crate::notice_name::is_system_notice(from, m.get("kind").and_then(Value::as_str), None, m.get("from_owner").and_then(Value::as_bool)) {
                self.hold_unaddressed(m);
            }
        }
    }
    /// 目前等著交給本人的信件 id
    pub fn unaddressed_ids(&self) -> Vec<String> {
        self.unaddressed.lock().unwrap().iter().filter_map(|m| m.get("id").and_then(Value::as_str).map(String::from)).collect()
    }
    pub async fn inbox(&self) -> Result<Value, String> {
        self.ui_inbox_ms.store(crate::heartbeat::now_ms(), Ordering::Relaxed);
        let names = self.active_names();
        self.pull_unaddressed().await;
        let mut all: Vec<Value> = vec![];
        let mut map = HashMap::new();
        for (i, w) in names.iter().enumerate() {
            let mut v = match self.api(&format!("inbox&agent={}", encode_component(w)), None).await {
                Ok(v) => v,
                Err(e) if i == 0 => return Err(e),
                Err(_) => continue,   // 舊名那邊失敗不影響現用名
            };
            // 後端已過濾；這裡再擋一次：不是寄給這個名字的信絕不交給前端、也不會被 ack
            if let Some(arr) = v.get_mut("messages").and_then(Value::as_array_mut) {
                for m in arr.drain(..) {
                    if m.get("to_agent").and_then(Value::as_str) == Some(w.as_str()) {
                        if let Some(id) = m.get("id").and_then(Value::as_str) {
                            map.insert(id.to_string(), w.clone());
                        }
                        all.push(m);
                    }
                }
            }
        }
        // 沒指定收件視窗的信：以本視窗名義交給畫面（標記 unaddressed）；ack 走節點信箱（對應名字留空）
        for raw in self.unaddressed.lock().unwrap().iter() {
            let Some(id) = raw.get("id").and_then(Value::as_str) else { continue };
            let mut m = raw.clone();
            m["to_agent"] = json!(names[0]);
            m["unaddressed"] = json!(true);
            map.insert(id.to_string(), String::new());
            all.push(m);
        }
        // Rust 代收的信（已 ack 過後台）：交給畫面；畫面確認收下才從代收區移除。
        // 標 spooled：畫面一次收到很多封時不逐封跳提示（#339：0.1.92 裝上時代收了 437 封）
        for m in self.spool.lock().unwrap().iter() {
            if !m.get("id").and_then(Value::as_str).map(|i| all.iter().any(|a| a.get("id").and_then(Value::as_str) == Some(i))).unwrap_or(true) {
                let mut m = m.clone();
                m["spooled"] = json!(true);
                all.push(m);
            }
        }
        *self.ack_agent.lock().unwrap() = map;
        Ok(json!({ "messages": all }))
    }
    pub async fn ack(&self, ids: &[String]) -> Result<Value, String> {
        build_ack_body(ids)?;
        // 代收區的信後台早已 ack：只從代收區移除，不再送後台
        let spooled: Vec<String> = {
            let mut sp = self.spool.lock().unwrap();
            let had: Vec<String> = ids.iter().filter(|i| sp.iter().any(|m| m.get("id").and_then(Value::as_str) == Some(i.as_str()))).cloned().collect();
            sp.retain(|m| !m.get("id").and_then(Value::as_str).map(|i| had.iter().any(|h| h == i)).unwrap_or(false));
            had
        };
        if !spooled.is_empty() {
            self.save_spool();
        }
        let ids: Vec<String> = ids.iter().filter(|i| !spooled.contains(i)).cloned().collect();
        let ids = &ids[..];
        if ids.is_empty() {
            return Ok(json!({ "acked": spooled.len() }));
        }
        let cur = self.window_name();
        let mut by: Vec<(String, Vec<String>)> = vec![];
        {
            let map = self.ack_agent.lock().unwrap();
            for id in ids {
                let a = map.get(id).cloned().unwrap_or_else(|| cur.clone());
                match by.iter_mut().find(|(n, _)| *n == a) {
                    Some((_, v)) => v.push(id.clone()),
                    None => by.push((a, vec![id.clone()])),
                }
            }
        }
        let mut acked = 0u64;
        for (agent, group) in by {
            let action = if agent.is_empty() { "ack".to_string() } else { format!("ack&agent={}", encode_component(&agent)) };
            let r = self.api(&action, Some(build_ack_body(&group)?)).await?;
            acked += r.get("acked").and_then(Value::as_u64).unwrap_or(0);
            if agent.is_empty() {
                self.unaddressed.lock().unwrap().retain(|m| !m.get("id").and_then(Value::as_str).map(|i| group.iter().any(|g| g == i)).unwrap_or(false));
                let mut done = self.unaddressed_acked.lock().unwrap();
                done.extend(group.iter().cloned());
                let n = done.len();
                if n > 200 {
                    done.drain(..n - 200);
                }
            }
        }
        Ok(json!({ "acked": acked + spooled.len() as u64 }))
    }
    /// 把這台設備的顯示名（nodes.name）設成目前的視窗名，名單才會讓別台設備的前台顯示這台的 ASN 視窗名。
    /// 只改自己這個節點的 name。後台還沒部署（404／400）當作不支援、靜默略過；其他失敗只記 log 並稍後再試，不打擾使用者。
    pub async fn sync_device_name(&self) {
        for wait in [0u64, 30, 120] {
            if wait > 0 {
                tokio::time::sleep(Duration::from_secs(wait)).await;
            }
            match self.api("set_name", Some(build_set_name_body(&self.window_name()))).await {
                Ok(_) => break,
                Err(e) if set_name_unsupported(&e) => break,
                Err(e) => elog!("set_name failed: {e}"),
            }
        }
        self.sync_window_renames().await;
    }
    /// 視窗改名後，請後台把群組成員記錄一併改名（#229）。啟動與改名時各送一次；後台沒有這個動作（404／400）就靜默略過，失敗只記 log
    pub async fn sync_window_renames(&self) {
        for body in pending_window_renames(&self.active_names()) {
            match self.api("window_rename", Some(body)).await {
                Ok(_) => {}
                Err(e) if set_name_unsupported(&e) => return,
                Err(e) => elog!("window_rename failed: {e}"),
            }
        }
    }

    pub async fn send(&self, payload: &Value) -> Result<Value, String> {
        let b = build_send_body(payload, &self.window_name())?;
        // 後端不擋同節點寄信；與本機視窗聊天是這個程式的主要用途，所以放行（asn-cli 也放行同節點，只擋寄給自己這個視窗）
        self.api("send", Some(without_person(b))).await
    }
    /// ASN 視窗裡人打的字：帶登入憑證（有的話）讓後台標成本人（trust=owner）。沒有憑證＝和 send 完全一樣
    pub async fn send_signed(&self, payload: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_send_body(payload, &self.window_name())?;
        let b = if token.map_or(false, |t| !t.is_empty()) { b } else { without_person(b) };
        self.api_signed("send", Some(b), token).await
    }
    /// 往來記錄（#108）：一定要登入憑證（後台用簽章認人；節點金鑰 AI 也拿得到，不夠）。沒憑證直接回錯，不打後台
    /// before＝只要早於這個時間的（往上捲載入更舊的信）、limit＝筆數（後台上限 200）；都沒給就和從前一樣取最近的一批
    pub async fn chat_history(&self, node: &str, agent: &str, partner_id: Option<&str>, before: Option<&str>, limit: Option<u64>, token: Option<&str>) -> Result<Value, String> {
        let body = with_before(with_partner_id(build_history_body(node, agent, limit)?, partner_id), before);
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法取得雲端的往來記錄")?;
        self.api_signed("chat_history", Some(body), Some(t)).await
    }
    /// 指定接班（#153）：一定要登入憑證（後台用簽章認人）。沒憑證直接回錯，不打後台
    pub async fn partner_succeed(&self, predecessor: &str, node: &str, name: &str, token: Option<&str>) -> Result<Value, String> {
        let body = build_succeed_body(predecessor, node, name)?;
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法指定接班")?;
        self.api_signed("partner_succeed", Some(body), Some(t)).await
    }
    /// 設備改名（#1388）：本人替自己的任一台設備改名，一定要本人簽章（後台核對送請求的這台和要改的那台都是本人的）。
    /// 沒憑證直接回錯，不打後台。成功回 { ok, name, changed }；失敗回給人看的話
    pub async fn device_rename(&self, node: &str, name: &str, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or(DEVICE_RENAME_LOGIN)?;
        self.api_signed("device_rename", Some(json!({ "node": node, "name": name })), Some(t)).await.map_err(|e| device_rename_error(&e))
    }
    /// 新設備第一次連上時「是不是取代舊的」要問的卡片（#1860 H）：要本人簽章。回 { cards: [{ node, name, platform, created_at, candidates: [{ node, name, last_seen }] }] }
    pub async fn device_replace_candidates(&self, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or(DEVICE_REPLACE_LOGIN)?;
        self.api_signed("device_replace_candidates", Some(json!({})), Some(t)).await.map_err(|e| device_replace_error(&e))
    }
    /// 取代：舊設備移到「已移除的設備」，新設備沿用舊名字（#1860 H）。回 { ok, already, renamed }
    pub async fn device_replace(&self, new: &str, old: &str, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or(DEVICE_REPLACE_LOGIN)?;
        self.api_signed("device_replace", Some(json!({ "new": new, "old": old })), Some(t)).await.map_err(|e| device_replace_error(&e))
    }
    /// 不取代、兩台都留（之後不再問這台新設備）（#1860 H）。回 { ok }
    pub async fn device_replace_dismiss(&self, new: &str, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or(DEVICE_REPLACE_LOGIN)?;
        self.api_signed("device_replace_dismiss", Some(json!({ "new": new })), Some(t)).await.map_err(|e| device_replace_error(&e))
    }
    /// 可被接班的夥伴清單（#153）：同樣要登入憑證
    pub async fn partner_list(&self, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法取得夥伴清單")?;
        self.api_signed("partner_list", Some(json!({})), Some(t)).await
    }
    /// 遠端開新夥伴（手機用，#158）：一定要本人簽章（後台用簽章證明這個節點是本人的才准下令）。沒憑證直接回錯，不打後台
    pub async fn launch_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_launch_body(body)?;
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法替電腦開新夥伴")?;
        self.api_signed("launch", Some(b), Some(t)).await
    }
    /// 各電腦的啟動設定（模型、資料夾、在線）與最近開視窗的進度（手機用）：同樣要本人簽章
    pub async fn launchers_signed(&self, ids: Option<&[String]>, token: Option<&str>) -> Result<Value, String> {
        let b = build_launchers_body(ids)?;
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法查詢電腦的啟動設定")?;
        self.api_signed("launchers", Some(b), Some(t)).await
    }
    /// 遠端管理夥伴視窗（手機用，設計見 docs/design/PARTNER-OPS.md）：下令。一定要本人簽章；沒憑證在打後台之前就回錯。回 { id }
    pub async fn partner_op_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_partner_op_body(body)?;
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法管理夥伴視窗")?;
        self.api_signed("partner_op", Some(b), Some(t)).await
    }
    /// 封存／取消封存夥伴（電腦與手機共用，記在帳號層）：要本人簽章；沒憑證在打後台之前就回錯。回 { ok, archived }
    pub async fn partner_archive_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_partner_archive_body(body)?;
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法封存夥伴")?;
        self.api_signed("partner_archive", Some(b), Some(t)).await
    }
    /// 已讀多端同步（電腦與手機共用）：要本人簽章；沒憑證在打後台之前就回錯。送出 marks（可空，只取回），回 { ok, marks }
    pub async fn read_sync_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_read_sync_body(body)?;
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法同步已讀")?;
        self.api_signed("read_sync", Some(b), Some(t)).await
    }
    /// 遠端切換 Claude 帳號（手機用，#227；設計見 acct_remote.rs，後台同一組動作）：看某台電腦回報的帳號清單。要本人簽章；沒憑證在打後台之前就回錯
    pub async fn acct_list_signed(&self, node: &str, token: Option<&str>) -> Result<Value, String> {
        let b = build_acct_list_body(node)?;
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法查看電腦的帳號")?;
        self.api_signed("acct_list", Some(b), Some(t)).await
    }
    /// 帳號列表（#374，電腦與手機共用）：本人所有設備回報的帳號與額度。一定要本人簽章（後台沒簽章回 forbidden）；沒憑證在打後台之前就回錯
    pub async fn acct_roster_signed(&self, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法查看帳號列表")?;
        self.api_signed("acct_roster", Some(json!({})), Some(t)).await
    }
    /// 額度查詢代碼（todo-next-193）：開或撤。要本人簽章；開的時候回 { code }，只有這一次拿得到
    pub async fn quota_share_signed(&self, create: bool, vendor: &str, account: &str, token: Option<&str>) -> Result<Value, String> {
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法變更查詢代碼")?;
        let action = if create { "acct_share_create" } else { "acct_share_revoke" };
        self.api_signed(action, Some(json!({ "vendor": vendor, "account": account })), Some(t)).await
    }
    /// 送出「切換帳號」指令（只帶目標 email）。要本人簽章；回 { id }
    pub async fn acct_switch_signed(&self, node: &str, email: &str, token: Option<&str>) -> Result<Value, String> {
        let b = build_acct_switch_body(node, email)?;
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法切換電腦的帳號")?;
        self.api_signed("acct_switch", Some(b), Some(t)).await
    }
    /// 查切換指令的結果。後台只看得到「自己送出的」指令，所以用節點金鑰即可（不需要簽章）。回 { switches: [...] }
    pub async fn acct_switch_status(&self, ids: &[String]) -> Result<Value, String> {
        self.api("acct_switch_status", Some(build_acct_status_body(ids)?)).await
    }
    /// 查管理操作的進度（手機用）：同樣要本人簽章。回 { ops: [...] }
    pub async fn partner_ops_signed(&self, ids: &[String], token: Option<&str>) -> Result<Value, String> {
        let b = build_partner_ops_body(ids)?;
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法查詢管理操作的進度")?;
        self.api_signed("partner_ops", Some(b), Some(t)).await
    }
    /// 讀群組訊息（手機用）：和電腦版同一條路（節點金鑰，限成員）。回 { messages, last_seq }
    pub async fn room_read(&self, room: &str, agent: Option<&str>, since: u64, limit: Option<u64>, mark: bool) -> Result<Value, String> {
        self.api(&build_room_read_action(room, agent, since, limit, mark)?, None).await
    }
    /// 讀群組訊息（電腦與手機）：有登入憑證就帶上（本人在跨租戶群組用 ~u:<帳號> 的身分才讀得到）；沒憑證＝照舊用節點金鑰
    pub async fn room_read_as(&self, room: &str, agent: Option<&str>, since: u64, limit: Option<u64>, mark: bool, token: Option<&str>) -> Result<Value, String> {
        let a = build_room_read_action(room, agent, since, limit, mark)?;
        match token.filter(|t| !t.is_empty()) {
            Some(t) => self.api_signed(&a, None, Some(t)).await,
            None => self.api(&a, None).await,
        }
    }
    /// 群組列表（電腦與手機）：有登入憑證就帶上，後台才會把「本人是成員」的跨租戶群組一起列出（含 external、is_host）
    pub async fn rooms_as(&self, token: Option<&str>) -> Result<Value, String> {
        match token.filter(|t| !t.is_empty()) {
            Some(t) => self.api_signed("room_list", None, Some(t)).await,
            None => self.api("room_list", None).await,
        }
    }
    /// 真人的群組動作（建群組、邀請、接受邀請、退出、帶自己的 AI、主持人確認…）：一定要本人簽章；沒憑證在打後台之前就回錯。動作與內容先整理、格式擋在前面
    pub async fn group_signed(&self, action: &str, raw: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_group_body(action, raw)?;
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法使用群組")?;
        self.api_signed(action, Some(b), Some(t)).await
    }    /// 群組發言（手機用）：一定要本人簽章（後台才會標成本人發言）。沒憑證在打後台之前就回錯
    pub async fn room_post_signed(&self, body: &Value, token: Option<&str>) -> Result<Value, String> {
        let b = build_room_post_body(body)?;
        let t = token.filter(|t| !t.is_empty()).ok_or("尚未登入，無法在群組發言")?;
        self.api_signed("room_post", Some(b), Some(t)).await
    }
    pub async fn sent_status(&self, ids: &[String]) -> Result<Value, String> {
        let b = build_sent_status_body(ids)?;
        let v = self.api("sent_status", Some(b)).await?;
        Ok(v.get("status").cloned().unwrap_or(json!([])))
    }
}

/// 視窗名：英數、連字號、中文，1～`PARTNER_NAME_MAX` 字，不能以連字號開頭（與後台、機器橋同一條規則）
pub fn valid_launch_name(s: &str) -> bool {
    let ok = |c: char, first: bool| c.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(&c) || (!first && c == '-');
    let n = s.chars().count();
    (1..=PARTNER_NAME_MAX).contains(&n) && s.chars().enumerate().all(|(i, c)| ok(c, i == 0))
}

/// 開夥伴、改名的名字不合規則時給人看的話
const LAUNCH_NAME_HINT: &str = concat!("名字只能用英數、連字號、中文，1～", partner_name_max!(), " 字，不能以連字號開頭");

/// 前端交來的開視窗請求 → 送給後台的 body。只放行 node／profile／name／cwd／first_message 五個欄位，加上經 pi 時的 pi_provider／pi_model、指定型號 model（指令內容一律不帶），格式先在這裡擋
pub fn build_launch_body(raw: &Value) -> Result<Value, String> {
    let o = raw.as_object().ok_or("開視窗的內容格式不對")?;
    let s = |k: &str| o.get(k).and_then(Value::as_str).unwrap_or("");
    let node = s("node");
    if !crate::identity::valid_id(node) {
        return Err(format!("電腦代號格式不對：{node}"));
    }
    let (profile, name, cwd) = (s("profile"), s("name"), s("cwd"));
    if profile.is_empty() || profile.chars().count() > 40 || profile.chars().any(|c| c.is_control()) {
        return Err("模型選項不對".into());
    }
    if !valid_launch_name(name) {
        return Err(LAUNCH_NAME_HINT.into());
    }
    if cwd.is_empty() || cwd.chars().count() > 260 || cwd.chars().any(|c| c.is_control()) {
        return Err("工作資料夾不對".into());
    }
    let first = match o.get("first_message") {
        None | Some(Value::Null) => None,
        Some(Value::String(t)) => Some(t.trim().to_string()).filter(|t| !t.is_empty()),
        Some(_) => return Err("第一句話格式不對".into()),
    };
    if first.as_ref().is_some_and(|t| t.chars().count() > 4000) {
        return Err("第一句話最多 4000 字".into());
    }
    let mut body = json!({ "node": node, "profile": profile, "name": name, "cwd": cwd, "first_message": first });
    let pi = launch_pi_fields(o)?;
    if let Some((provider, model)) = pi {
        body["pi_provider"] = json!(provider);
        body["pi_model"] = json!(model);
    }
    if let Some(model) = launch_model_field(o)? {
        if pi.is_some() {
            return Err("指定型號和 pi 的提供者、模型不能一起送".into());
        }
        body["model"] = json!(model);
    }
    Ok(body)
}

/// 經 pi 開夥伴時的提供者與模型：兩欄一起給或一起不給（null 當成沒帶）；給了就一定要是字串且符合統一型號規則，不合格回錯、不能丟掉
fn launch_pi_fields(o: &serde_json::Map<String, Value>) -> Result<Option<(&str, &str)>, String> {
    const BAD: &str = "pi 的型號格式不對";
    let get = |k: &str| match o.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if crate::model_id::valid_model_id(s) => Ok(Some(s.as_str())),
        Some(_) => Err(BAD.to_string()),
    };
    match (get("pi_provider")?, get("pi_model")?) {
        (None, None) => Ok(None),
        (Some(p), Some(m)) => Ok(Some((p, m))),
        _ => Err(BAD.to_string()),
    }
}

/// 指定型號（#2353 第③階段）：null 或沒帶當成沒指定；給了就一定要是字串且符合統一型號規則，不合格回錯、不能丟掉
fn launch_model_field(o: &serde_json::Map<String, Value>) -> Result<Option<&str>, String> {
    match o.get("model") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if crate::model_id::valid_model_id(s) => Ok(Some(s.as_str())),
        Some(_) => Err("型號格式不對".into()),
    }
}

fn is_uuid_str(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36 && b.iter().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { *c == b'-' } else { c.is_ascii_hexdigit() })
}
pub fn build_launchers_body(ids: Option<&[String]>) -> Result<Value, String> {
    match ids {
        None => Ok(json!({})),
        Some(l) if l.len() <= 20 && l.iter().all(|i| is_uuid_str(i)) => Ok(json!({ "ids": l })),
        Some(_) => Err("查詢的編號格式不對".into()),
    }
}

/// 夥伴視窗管理的動作：詳情、改名、切換模型、關閉、轉交下一任、喚醒、重開、移除。
/// 要與畫面 ui/lib/partner-ops.mjs 的 OPS、後台 supabase/functions/_shared/partner_ops.ts 的 PARTNER_OPS、
/// 執行端 bridge/partner_ops.rs 的 KNOWN_OPS 同一份清單（測試會對）；電腦版與手機版送出都經過這裡。
/// 重開（restart）、移除（remove）跟詳情一樣只帶 node／name／op（後台 parsePartnerOp 也不收額外欄位）。
pub const PARTNER_OPS: [&str; 8] = ["info", "rename", "model", "close", "handover", "resume", "restart", "remove"];
/// 模型字串：1～60 字，只允許英數與 . _ [ ] -（與後台同一條規則）
pub fn valid_model_str(s: &str) -> bool {
    let n = s.chars().count();
    (1..=60).contains(&n) && s.chars().all(|c| c.is_ascii_alphanumeric() || "._[]-".contains(c))
}
/// 下令的內容：只留 node／name／op 與該動作用得到的欄位（new_name／model／note），其餘一律丟掉；格式不對在打後台之前就回錯
pub fn build_partner_op_body(raw: &Value) -> Result<Value, String> {
    let o = raw.as_object().ok_or("管理視窗的內容格式不對")?;
    let s = |k: &str| o.get(k).and_then(Value::as_str);
    let node = s("node").unwrap_or("");
    if !crate::identity::valid_id(node) {
        return Err(format!("電腦代號格式不對：{node}"));
    }
    let name = s("name").unwrap_or("");
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(|c| c.is_control()) {
        return Err("視窗名字不對".into());
    }
    let op = s("op").unwrap_or("");
    if !PARTNER_OPS.contains(&op) {
        return Err("不認得這個操作".into());
    }
    let mut b = json!({ "node": node, "name": name, "op": op });
    match op {
        "rename" => {
            let n = s("new_name").unwrap_or("");
            if !valid_launch_name(n) {
                return Err(LAUNCH_NAME_HINT.into());
            }
            b["new_name"] = json!(n);
        }
        "model" => {
            let m = s("model").unwrap_or("");
            if !valid_model_str(m) {
                return Err("模型名稱不對".into());
            }
            b["model"] = json!(m);
        }
        "handover" => match o.get("note") {
            None | Some(Value::Null) => {}
            Some(Value::String(t)) => {
                let t = t.trim();
                if t.chars().count() > 1000 {
                    return Err("補充的話最多 1000 字".into());
                }
                if !t.is_empty() {
                    b["note"] = json!(t);
                }
            }
            Some(_) => return Err("補充的話格式不對".into()),
        },
        _ => {}
    }
    Ok(b)
}
/// 已讀同步的內容：只留 marks（最多 100 筆，每筆 key 3～140 字且無控制字元、at 為正整數毫秒）。
/// #2511：壞的那一筆只丟那一筆、其餘照送（以前壞一筆整份 Err，同一批每輪重送都失敗，已讀同步會一直卡住）。
/// 名單本身不是陣列、超過 100 筆才整份回錯（在打後台之前）。回「留下的 marks」與「被丟掉那幾筆的原因代碼」（依原順序；不含鍵的原文）：
/// not_object（不是物件）、bad_key（鍵缺少、不是字串、長度不對、含控制字元）、bad_at（位置缺少、不是正整數或超出範圍）；與後台同一組。
pub fn split_read_sync_marks(raw: &Value) -> Result<(Vec<Value>, Vec<&'static str>), String> {
    let list = match raw.get("marks") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(a)) => a.clone(),
        Some(_) => return Err("已讀記錄的格式不對".into()),
    };
    if list.len() > 100 {
        return Err("一次最多同步 100 筆已讀".into());
    }
    let mut out = Vec::new();
    let mut dropped = Vec::new();
    for m in &list {
        if !m.is_object() {
            dropped.push("not_object");
            continue;
        }
        let key = m.get("key").and_then(Value::as_str).unwrap_or("");
        let n = key.chars().count();
        if !(3..=140).contains(&n) || key.chars().any(|c| c.is_control()) {
            dropped.push("bad_key");
            continue;
        }
        let Some(at) = m.get("at").and_then(Value::as_u64).filter(|a| *a > 0 && *a <= 4_102_444_800_000) else {
            dropped.push("bad_at");
            continue;
        };
        out.push(json!({ "key": key, "at": at }));
    }
    Ok((out, dropped))
}
/// 已讀同步要送的內容（壞的那幾筆已丟掉）；有丟就寫一行記錄：丟了幾筆與各原因的筆數，不寫鍵的原文
pub fn build_read_sync_body(raw: &Value) -> Result<Value, String> {
    let (out, dropped) = split_read_sync_marks(raw)?;
    if !dropped.is_empty() {
        let mut counts: std::collections::BTreeMap<&str, usize> = std::collections::BTreeMap::new();
        for r in &dropped {
            *counts.entry(r).or_insert(0) += 1;
        }
        let detail = counts.iter().map(|(r, n)| format!("{r}={n}")).collect::<Vec<_>>().join(",");
        elog!("read_sync dropped {} bad marks ({detail}), sending the other {}", dropped.len(), out.len());
    }
    Ok(json!({ "marks": out }))
}
/// 封存的內容：node、archived（布林）、夥伴 ID（有就帶，格式要對）、名字（沒有夥伴 ID 時必填）；其餘一律丟掉。格式不對在打後台之前就回錯
pub fn build_partner_archive_body(raw: &Value) -> Result<Value, String> {
    let o = raw.as_object().ok_or("封存的內容格式不對")?;
    let node = o.get("node").and_then(Value::as_str).unwrap_or("");
    if !crate::identity::valid_id(node) {
        return Err(format!("電腦代號格式不對：{node}"));
    }
    let archived = o.get("archived").and_then(Value::as_bool).ok_or("要說明是封存還是取消封存")?;
    let pid = match o.get("partner_id") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(Value::String(s)) if valid_partner_id(s) => Some(s.clone()),
        Some(_) => return Err("夥伴編號格式不對".into()),
    };
    let name = o.get("name").and_then(Value::as_str).filter(|n| !n.is_empty() && n.chars().count() <= 80 && !n.chars().any(|c| c.is_control()));
    if pid.is_none() && name.is_none() {
        return Err("視窗名字不對".into());
    }
    let mut b = json!({ "node": node, "archived": archived });
    if let Some(p) = pid {
        b["partner_id"] = json!(p);
    }
    if let Some(n) = name {
        b["name"] = json!(n);
    }
    Ok(b)
}
/// 切換帳號用的設備代號與 email 檢查（與 acct_remote.rs、後台同一條規則；acct_remote 只有電腦版編進去，手機這邊自己留一份）
fn acct_node_ok(s: &str) -> bool {
    (1..=32).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}
fn acct_email(s: &str) -> Option<String> {
    let t = s.trim().to_lowercase();
    let (user, host) = t.split_once('@')?;
    let ok = (3..=120).contains(&t.chars().count())
        && !user.is_empty()
        && !host.is_empty()
        && !host.contains('@')
        && !t.chars().any(|c| c.is_control() || c.is_whitespace() || "/\\:*?\"<>|".contains(c));
    ok.then_some(t)
}
pub fn build_acct_list_body(node: &str) -> Result<Value, String> {
    if acct_node_ok(node) { Ok(json!({ "node": node })) } else { Err("設備代號不對".into()) }
}
pub fn build_acct_switch_body(node: &str, email: &str) -> Result<Value, String> {
    if !acct_node_ok(node) {
        return Err("設備代號不對".into());
    }
    let email = acct_email(email).ok_or("email 格式不對")?;
    Ok(json!({ "node": node, "vendor": "claude", "email": email }))
}
pub fn build_acct_status_body(ids: &[String]) -> Result<Value, String> {
    if (1..=20).contains(&ids.len()) && ids.iter().all(|i| is_uuid_str(i)) {
        Ok(json!({ "ids": ids }))
    } else {
        Err("指令編號不對".into())
    }
}
/// 手機決定終端請求（term_req_decide）的請求體：編號是 UUID、決定只有 approve／deny、雜湊是 64 位小寫十六進位（原樣帶回，後台比對）、選項 0..=99（拒絕時不帶）
/// 手機回答權限框的內容（#853）：只有編號、選項數字、雜湊
pub fn build_perm_decide_body(id: &str, choice_n: i64, hash: &str) -> Result<Value, String> {
    if !is_uuid_str(id) {
        return Err("請求編號不對".into());
    }
    if !(1..=9).contains(&choice_n) {
        return Err("選項編號不對".into());
    }
    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err("內容雜湊格式不對".into());
    }
    Ok(json!({ "id": id, "choice_n": choice_n, "hash": hash }))
}

pub fn build_term_decide_body(id: &str, decision: &str, choice_n: Option<i64>, hash: &str) -> Result<Value, String> {
    if !is_uuid_str(id) {
        return Err("請求編號不對".into());
    }
    if decision != "approve" && decision != "deny" {
        return Err("決定只能是確認或拒絕".into());
    }
    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err("內容雜湊格式不對".into());
    }
    if let Some(n) = choice_n {
        if !(0..=99).contains(&n) {
            return Err("選項編號不對".into());
        }
    }
    let mut v = json!({ "id": id, "decision": decision, "hash": hash });
    if let Some(n) = choice_n.filter(|_| decision == "approve") {
        v["choice_n"] = json!(n);
    }
    Ok(v)
}
pub fn build_partner_ops_body(ids: &[String]) -> Result<Value, String> {
    if (1..=20).contains(&ids.len()) && ids.iter().all(|i| is_uuid_str(i)) {
        Ok(json!({ "ids": ids }))
    } else {
        Err("查詢的編號格式不對".into())
    }
}

/// 群組代號：英數、底線、連字號，1～32 字（與後台同一條規則）
pub fn valid_room_id(s: &str) -> bool {
    (1..=32).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
/// 視窗代發的視窗名：不含「~」、不含控制字元、最多 60 字
fn valid_room_agent(s: &str) -> bool {
    s.chars().count() <= 60 && !s.contains('~') && !s.chars().any(|c| c.is_control())
}
/// 讀群組訊息的動作字串（手機用）：一定帶 since（沒帶後台會把已讀推進），mark＝讀完要不要標已讀
pub fn build_room_read_action(room: &str, agent: Option<&str>, since: u64, limit: Option<u64>, mark: bool) -> Result<String, String> {
    if !valid_room_id(room) {
        return Err("群組代號格式不對".into());
    }
    let mut a = format!("room_read&room={}&since={}&limit={}", encode_component(room), since.min(999_999_999), limit.unwrap_or(50).clamp(1, 200));
    if let Some(g) = agent.filter(|g| !g.is_empty()) {
        if !valid_room_agent(g) {
            return Err("視窗名格式不對".into());
        }
        a.push_str(&format!("&as_agent={}", encode_component(g)));
    }
    if mark {
        a.push_str("&mark=1");
    }
    Ok(a)
}
/// 群組發言的內容（手機用）：只放行 room／body／from_agent／reply_to 四個欄位
pub fn build_room_post_body(raw: &Value) -> Result<Value, String> {
    let o = raw.as_object().ok_or("發言的內容格式不對")?;
    let room = o.get("room").and_then(Value::as_str).unwrap_or("");
    if !valid_room_id(room) {
        return Err("群組代號格式不對".into());
    }
    let body = o.get("body").and_then(Value::as_str).unwrap_or("");
    if body.trim().is_empty() || body.chars().count() > 20_000 {
        return Err("訊息要 1 到 20000 字".into());
    }
    let mut b = json!({ "room": room, "body": body });
    match o.get("from_agent") {
        None | Some(Value::Null) => {}
        Some(Value::String(g)) if g.is_empty() => {}
        Some(Value::String(g)) if valid_room_agent(g) => b["from_agent"] = json!(g),
        Some(_) => return Err("視窗名格式不對".into()),
    }
    // 回覆某則訊息（群組內序號，正整數）；不合格的當沒有引用，訊息照送
    if let Some(n) = o.get("reply_to").and_then(Value::as_u64).filter(|n| (1..1_000_000_000_000_000).contains(n)) {
        b["reply_to"] = json!(n);
    }
    Ok(b)
}

/// 系統告警（#2440）的請求內容：只放行 room、code、signal、program、detail 五個欄位（後台也只看這五個）。
/// 沒有的欄位送 null；不收時間（時間由後台寫入時決定），也不收告警檔的任何原文
pub fn system_alert_body(room: &str, code: &str, signal: Option<&str>, program: &str, detail: Option<&str>) -> Value {
    json!({ "room": room, "code": code, "signal": signal, "program": program, "detail": detail })
}

/// 真人群組動作的名稱（與後台 _shared/groups.ts 的 GROUP_ACTIONS 同一組）
pub const GROUP_ACTIONS: [&str; 12] = [
    "group_create", "group_invite_create", "group_invite_revoke", "group_invite_preview", "group_invite_accept",
    "group_upgrade", "group_leave", "group_ai_add", "group_ai_remove", "group_allow_others", "group_confirm_decide", "group_confirm_list",
];
/// 邀請碼：英數、底線、連字號，16～64 字
pub fn valid_invite_code(s: &str) -> bool {
    (16..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
/// 視窗成員鍵「節點~視窗名」：恰好一個 ~、不以 ~ 開頭或結尾、不含控制字元、最多 120 字
fn valid_window_key(k: &str) -> bool {
    let n = k.chars().count();
    (3..=120).contains(&n) && k.matches('~').count() == 1 && !k.starts_with('~') && !k.ends_with('~') && !k.chars().any(|c| c.is_control())
}
fn window_keys(v: Option<&Value>, min: usize, max: usize) -> Result<Vec<String>, String> {
    let arr = match v {
        None | Some(Value::Null) if min == 0 => return Ok(vec![]),
        Some(Value::Array(a)) => a,
        _ => return Err("夥伴清單格式不對".into()),
    };
    let mut out: Vec<String> = vec![];
    for x in arr {
        let k = x.as_str().filter(|k| valid_window_key(k)).ok_or("夥伴清單格式不對")?;
        if !out.iter().any(|o| o == k) {
            out.push(k.to_string());
        }
    }
    if out.len() < min || out.len() > max {
        return Err("夥伴清單的數量不對".into());
    }
    Ok(out)
}
fn group_room(o: &serde_json::Map<String, Value>) -> Result<&str, String> {
    o.get("room").and_then(Value::as_str).filter(|r| valid_room_id(r)).ok_or_else(|| "群組代號格式不對".to_string())
}
fn group_node_agent(o: &serde_json::Map<String, Value>, b: &mut Value) -> Result<(), String> {
    if let Some(n) = o.get("node").filter(|n| !n.is_null()) {
        let n = n.as_str().filter(|n| valid_room_id(n)).ok_or("節點格式不對")?;
        b["node"] = json!(n);
    }
    if let Some(a) = o.get("agent").filter(|a| !a.is_null()) {
        let a = a.as_str().ok_or("視窗名格式不對")?;
        if !a.is_empty() {
            if !valid_room_agent(a) {
                return Err("視窗名格式不對".into());
            }
            b["agent"] = json!(a);
        }
    }
    Ok(())
}
fn group_seed(o: &serde_json::Map<String, Value>, b: &mut Value) -> Result<(), String> {
    if let Some(s) = o.get("seed").filter(|s| !s.is_null()) {
        let n = s.as_u64().filter(|n| *n <= 50).ok_or("複製的訊息數要在 0 到 50 之間")?;
        b["seed"] = json!(n);
    }
    Ok(())
}
/// 前端交來的群組動作內容 → 送給後台的 body。只放行每個動作需要的欄位，格式先在這裡擋（金鑰與憑證都不在這裡）
pub fn build_group_body(action: &str, raw: &Value) -> Result<Value, String> {
    if !GROUP_ACTIONS.contains(&action) {
        return Err("不認得的群組動作".into());
    }
    let o = raw.as_object().ok_or("群組動作的內容格式不對")?;
    let uuid = |k: &str| o.get(k).and_then(Value::as_str).filter(|v| is_uuid_str(v)).map(String::from).ok_or_else(|| "編號格式不對".to_string());
    let mut b = json!({});
    match action {
        "group_create" => {
            let name = o.get("name").and_then(Value::as_str).map(str::trim).unwrap_or("");
            if name.is_empty() || name.chars().count() > 60 {
                return Err("群組名稱要 1 到 60 字".into());
            }
            b["name"] = json!(name);
            b["ai"] = json!(window_keys(o.get("ai"), 0, 20)?);
        }
        "group_invite_create" => {
            match o.get("kind").and_then(Value::as_str) {
                Some("room") => {
                    b["kind"] = json!("room");
                    b["room"] = json!(group_room(o)?);
                }
                Some("conversation") => {
                    b["kind"] = json!("conversation");
                    group_node_agent(o, &mut b)?;
                }
                _ => return Err("邀請的種類不對".into()),
            }
            group_seed(o, &mut b)?;
        }
        "group_invite_revoke" => b["id"] = json!(uuid("id")?),
        "group_invite_preview" | "group_invite_accept" => {
            let c = o.get("code").and_then(Value::as_str).filter(|c| valid_invite_code(c)).ok_or("邀請碼格式不對")?;
            b["code"] = json!(c);
        }
        "group_upgrade" => {
            group_node_agent(o, &mut b)?;
            group_seed(o, &mut b)?;
            b["extra"] = json!(window_keys(o.get("extra"), 1, 10)?);
            if let Some(n) = o.get("name").filter(|n| !n.is_null()) {
                let n = n.as_str().map(str::trim).filter(|n| !n.is_empty() && n.chars().count() <= 60).ok_or("群組名稱要 1 到 60 字")?;
                b["name"] = json!(n);
            }
        }
        "group_leave" | "group_confirm_list" => b["room"] = json!(group_room(o)?),
        "group_ai_add" => {
            b["room"] = json!(group_room(o)?);
            b["keys"] = json!(window_keys(o.get("keys"), 1, 10)?);
        }
        "group_ai_remove" | "group_allow_others" => {
            b["room"] = json!(group_room(o)?);
            let k = o.get("key").and_then(Value::as_str).filter(|k| valid_window_key(k)).ok_or("夥伴格式不對")?;
            b["key"] = json!(k);
            if action == "group_allow_others" {
                b["allow"] = json!(o.get("allow").and_then(Value::as_bool).ok_or("缺少開關的值")?);
            }
        }
        "group_confirm_decide" => {
            b["room"] = json!(group_room(o)?);
            b["id"] = json!(uuid("id")?);
            b["approve"] = json!(o.get("approve").and_then(Value::as_bool).ok_or("缺少同意或拒絕")?);
        }
        _ => return Err("不認得的群組動作".into()),
    }
    Ok(b)
}

#[cfg(test)]
mod tests {
    #[test]
    fn 設備改名的錯誤_換成給人看的話_不含名字與金鑰() {
        assert!(device_rename_error("device_rename HTTP 400 bad_request").contains("系統保留的名字"));
        assert!(device_rename_error("device_rename HTTP 401 unauthorized").contains("重新登入"));
        assert_eq!(device_rename_error("device_rename HTTP 404 not_found"), "[rename:unsupported] 目前不能改名，請稍後再試，或把各台 ASN 更新到最新版");
        assert!(device_rename_error("device_rename HTTP 429 rate_limited").contains("一分鐘"));
        assert_eq!(device_rename_error("device_rename 連線失敗：逾時"), "[rename:failed] 改名沒成功，請稍後再試");
        for e in ["HTTP 400", "HTTP 404", "HTTP 429", "x"] {
            let t = device_rename_error(e);
            let shown = t.split_once("] ").map(|(_, s)| s).unwrap_or(&t);
            assert!(!shown.contains("後台") && !shown.contains("HTTP"), "{t}");
        }
    }

    #[test]
    fn 設備改名的錯誤_每一類都帶固定代號_前端靠代號分類() {
        let cases: [(&str, &str); 6] = [
            ("device_rename HTTP 400 bad_request", "invalid_name"),
            ("device_rename HTTP 401 unauthorized", "login_expired"),
            ("device_rename HTTP 404 not_found", "unsupported"),
            ("device_rename HTTP 429 rate_limited", "rate_limited"),
            ("device_rename 連線失敗：逾時", "failed"),
            ("device_rename HTTP 500 internal", "failed"),
        ];
        for (raw, code) in cases {
            let t = device_rename_error(raw);
            assert!(t.starts_with(&format!("[rename:{code}] ")), "{raw} → {t}");
        }
        assert!(DEVICE_RENAME_LOGIN.starts_with("[rename:unsigned] "), "沒簽章（沒登入）要帶 unsigned");
        assert!(DEVICE_RENAME_LOGIN.starts_with(CODE_RENAME_UNSIGNED));
        let all = [CODE_RENAME_UNSIGNED, CODE_RENAME_INVALID_NAME, CODE_RENAME_LOGIN_EXPIRED, CODE_RENAME_UNSUPPORTED, CODE_RENAME_RATE_LIMITED, CODE_RENAME_FAILED];
        let mut seen = std::collections::HashSet::new();
        assert!(all.iter().all(|c| seen.insert(*c)), "代號不能重複");
    }

    #[test]
    fn 設備取代的錯誤_換成給人看的話_不含代號() {
        assert!(device_replace_error("device_replace HTTP 409 not_candidate").contains("不能被取代"));
        assert!(device_replace_error("device_replace HTTP 409 answered").contains("已經處理過"));
        assert!(device_replace_error("device_replace HTTP 409 removed_full").contains("已達上限"));
        assert!(device_replace_error("device_replace HTTP 401 unauthorized").contains("重新登入"));
        assert!(device_replace_error("device_replace HTTP 404 not_found").contains("找不到"));
        assert_eq!(device_replace_error("device_replace HTTP 400 bad_request"), "請求內容不正確。");
        assert_eq!(device_replace_error("device_replace 連線失敗：逾時"), "沒有成功，請稍後再試");
        for e in ["HTTP 409 not_candidate", "HTTP 404 not_found", "HTTP 400 bad_request","HTTP 500 internal", "x"] {
            let t = device_replace_error(e);
            assert!(!t.contains("HTTP") && !t.contains("not_") && !t.contains("後台"), "{t}");
        }
    }

    use super::*;

    /// 本機一個一次性的假後端：放掉的埠等 delay 毫秒後才綁起來，每個連線回 status，記下連線數
    fn late_server(port: u16, delay_ms: u64, status: u16) -> std::sync::Arc<std::sync::atomic::AtomicUsize> {
        let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let h2 = hits.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(delay_ms));
            let l = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
            for c in l.incoming() {
                let Ok(mut c) = c else { break };
                h2.fetch_add(1, Ordering::SeqCst);
                let mut buf = [0u8; 4096];
                let _ = std::io::Read::read(&mut c, &mut buf);
                let _ = std::io::Write::write_all(&mut c, format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{{}}").as_bytes());
            }
        });
        hits
    }

    #[tokio::test]
    async fn 連線階段失敗_退避後重試_後台起來了就送成功() {
        // 一開始沒有人在聽（連線被拒＝請求沒送出去），300 毫秒後才起來：第一次失敗、退避後重試成功（#1135）
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let hits = late_server(port, 300, 200);
        let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&CONNECT_RETRY_MS);
        assert_eq!(r.api("inbox", None).await, Ok(json!({})));
        assert_eq!(hits.load(Ordering::SeqCst), 1, "請求只真的送到一次");
    }

    #[tokio::test]
    async fn 送到後台才失敗的不在這裡重試_只送一次() {
        // HTTP 500＝請求已經到後台：重試可能重複寄，這一層不重試
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let hits = late_server(port, 0, 500);
        std::thread::sleep(Duration::from_millis(100));
        let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&CONNECT_RETRY_MS);
        let e = r.api("send", Some(json!({"to_node": "x", "body": "y"}))).await.unwrap_err();
        assert!(e.contains("HTTP 500"), "{e}");
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    /// 假後端：第一個連線收完請求就掐斷（請求已送達、回應讀失敗），之後的連線回 200 {"id":"m1"}；回傳每個連線收到的請求原文
    fn flaky_server(port: u16, first_status: Option<u16>) -> std::sync::Arc<Mutex<Vec<String>>> {
        let seen = std::sync::Arc::new(Mutex::new(Vec::<String>::new()));
        let s2 = seen.clone();
        let l = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
        std::thread::spawn(move || {
            for c in l.incoming() {
                let Ok(mut c) = c else { break };
                let mut buf = [0u8; 8192];
                let n = std::io::Read::read(&mut c, &mut buf).unwrap_or(0);
                let n_seen = { let mut g = s2.lock().unwrap(); g.push(String::from_utf8_lossy(&buf[..n]).to_string()); g.len() };
                if n_seen == 1 {
                    if let Some(st) = first_status {
                        let _ = std::io::Write::write_all(&mut c, format!("HTTP/1.1 {st} X\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").as_bytes());
                    }
                    continue; // 沒回應就掐斷
                }
                let _ = std::io::Write::write_all(&mut c, b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 11\r\nconnection: close\r\n\r\n{\"id\":\"m1\"}");
            }
        });
        seen
    }
    fn client_id_of(req: &str) -> Option<String> {
        let i = req.find("\"client_id\":\"")? + 13;
        Some(req[i..i + 36].to_string())
    }
    static FAST_RETRY: [u64; 3] = [10, 10, 10];

    #[tokio::test]
    async fn 寄信_回應讀失敗_沿用同一個client_id重試_收到第一次的結果() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let seen = flaky_server(port, None);
        let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
        assert_eq!(r.api("send", Some(json!({"to_node": "x", "body": "y"}))).await, Ok(json!({"id": "m1"})));
        let g = seen.lock().unwrap();
        assert_eq!(g.len(), 2, "第一次被掐斷、第二次重送");
        let (a, b) = (client_id_of(&g[0]).expect("第一次就帶 client_id"), client_id_of(&g[1]).expect("重試也帶"));
        assert_eq!(a, b, "同一次寄信的重試沿用同一個 client_id");
        assert_eq!(a.len(), 36);
        assert_eq!(a.as_bytes()[14], b'4', "第 4 版 UUID");
    }

    #[tokio::test]
    async fn 寄信_閘道503_沿用同一個client_id重試() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let seen = flaky_server(port, Some(503));
        let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
        assert_eq!(r.api("send", Some(json!({"to_node": "x", "body": "y"}))).await, Ok(json!({"id": "m1"})));
        let g = seen.lock().unwrap();
        assert_eq!(g.len(), 2);
        assert_eq!(client_id_of(&g[0]), client_id_of(&g[1]));
    }

    #[tokio::test]
    async fn 呼叫端自己帶了client_id就沿用_不同次寄信用不同的id() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let seen = flaky_server(port, None);
        let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
        let mine = "11111111-2222-4333-8444-555555555555";
        r.api("send", Some(json!({"to_node": "x", "body": "y", "client_id": mine}))).await.unwrap();
        assert!(seen.lock().unwrap().iter().all(|q| client_id_of(q).as_deref() == Some(mine)));
        let (b1, _) = with_client_id("send", Some(json!({"body": "y"})));
        let (b2, _) = with_client_id("send", Some(json!({"body": "y"})));
        assert_ne!(b1.unwrap()["client_id"], b2.unwrap()["client_id"]);
    }

    /// 假後端：每個連線都宣告 content-length 11 卻只送 4 個位元組就斷線（回應讀到一半斷了），記下連線數
    fn truncating_server(port: u16) -> std::sync::Arc<std::sync::atomic::AtomicUsize> {
        let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let h2 = hits.clone();
        let l = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
        std::thread::spawn(move || {
            for c in l.incoming() {
                let Ok(mut c) = c else { break };
                h2.fetch_add(1, Ordering::SeqCst);
                let mut buf = [0u8; 8192];
                let _ = std::io::Read::read(&mut c, &mut buf);
                let _ = std::io::Write::write_all(&mut c, b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 11\r\nconnection: close\r\n\r\n{\"id");
            }
        });
        hits
    }

    #[tokio::test]
    async fn 寄信_回應一直讀不完_重試用盡回暫時性錯誤_不當成功() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let hits = truncating_server(port);
        let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
        let e = r.api("send", Some(json!({"to_node": "x", "body": "y"}))).await.unwrap_err();
        assert!(is_transient_api_err(&e), "{e}");
        assert_eq!(hits.load(Ordering::SeqCst), 4, "第一次加三次重試");
    }

    #[tokio::test]
    async fn 其他動作_回應一直讀不完_維持原行為回_Ok_Null() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let hits = truncating_server(port);
        let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
        assert_eq!(r.api("ack", Some(json!({"ids": []}))).await, Ok(Value::Null));
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn 暫時性錯誤_含_408_429_500() {
        for e in ["send HTTP 408", "send HTTP 429 rate_limited", "send HTTP 500 internal", "send HTTP 502", "send 連線失敗：讀回應中斷"] {
            assert!(is_transient_api_err(e), "{e}");
        }
        for e in ["send HTTP 400 bad_attachment", "send HTTP 422 x", "send HTTP 501"] {
            assert!(!is_transient_api_err(e), "{e}");
        }
    }

    #[tokio::test]
    async fn 其他動作_回應讀失敗不重試_也不帶client_id() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let seen = flaky_server(port, None);
        let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
        assert!(r.api("ack", Some(json!({"ids": []}))).await.is_err());
        let g = seen.lock().unwrap();
        assert_eq!(g.len(), 1, "ack 不是寄信，維持原行為不重試");
        assert!(!g[0].contains("client_id"));
        assert_eq!(with_client_id("ack", Some(json!({"ids": []}))), (Some(json!({"ids": []})), false));
        assert_eq!(with_client_id("send", None), (None, false));
    }

    #[tokio::test]
    async fn 連線失敗的說明_帶種類與原因鏈_不帶網址() {
        // 先綁一個埠再放掉：之後連它一定被拒（連線階段就失敗，請求沒送出去）
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let e = reqwest::Client::new().get(format!("http://127.0.0.1:{port}/relay?action=inbox&key=SECRET")).send().await.unwrap_err();
        let t = net_err(e);
        assert!(t.contains("（連線階段："), "被拒是連線階段的錯，而且要帶底層原因：{t}");
        assert!(!t.contains("http://") && !t.contains("SECRET") && !t.contains("action=inbox"), "{t}");
    }

    #[test]
    fn 推播權杖_格式只看長度與字元集() {
        assert!(push_token_ok(&("f".repeat(40) + ":APA91b_tok-1")));
        for bad in ["", "短", &"x".repeat(31), &"x".repeat(1025), &("a".repeat(40) + " b"), &("a".repeat(40) + "
"), &("a".repeat(40) + "中")] {
            assert!(!push_token_ok(bad), "{bad:?}");
        }
    }

    #[tokio::test]
    async fn 推播註冊_要先有一次在線回報成功_格式不對不打後台() {
        let r = Relay::new("http://127.0.0.1:9".into(), "k".into(), "n".into(), "w".into());
        let tok = "f".repeat(40) + ":APA91b_tok-1";
        assert_eq!(r.push_register("短").await, Err("bad_token".into()));
        assert_eq!(r.push_register(&tok).await, Err("not_ready".into()), "還沒回報過在線：後台不知道這台是手機");
        assert!(!r.presence_reported());
        r.presence_ok.store(true, Ordering::Relaxed);
        // 回報過之後才會真的去打後台（這裡連不上，錯誤是固定字串，不帶權杖）
        let e = r.push_register(&tok).await.unwrap_err();
        assert_eq!(e, "push_register_failed");
        assert!(!e.contains(&tok));
    }

    #[test]
    fn 遠端開視窗_請求只留放行的欄位_沒帶_pi_欄位時跟以前一樣_格式擋在前面() {
        let ok = json!({ "node": "H", "profile": "claude", "name": "小幫手-2", "cwd": "D:\\Github\\asn", "first_message": "  開始吧 ", "command": "calc.exe", "args": ["x"] });
        let b = build_launch_body(&ok).unwrap();
        assert_eq!(b, json!({ "node": "H", "profile": "claude", "name": "小幫手-2", "cwd": "D:\\Github\\asn", "first_message": "開始吧" }));
        assert_eq!(build_launch_body(&json!({ "node": "H", "profile": "p", "name": "a", "cwd": "c" })).unwrap()["first_message"], Value::Null);
        for bad in [json!({ "node": "H;x", "profile": "p", "name": "a", "cwd": "c" }), json!({ "node": "H", "profile": "", "name": "a", "cwd": "c" }), json!({ "node": "H", "profile": "p", "name": "-rf", "cwd": "c" }), json!({ "node": "H", "profile": "p", "name": "a b", "cwd": "c" }), json!({ "node": "H", "profile": "p", "name": "a", "cwd": "" }), json!({ "node": "H", "profile": "p", "name": "a", "cwd": "c", "first_message": 5 }), json!({ "node": "H", "profile": "p", "name": "a", "cwd": "c", "first_message": "字".repeat(4001) }), json!([1])] {
            assert!(build_launch_body(&bad).is_err(), "{bad}");
        }
        assert!(valid_launch_name("英雄-2") && valid_launch_name(&"X".repeat(60)) && !valid_launch_name(&"X".repeat(61)) && !valid_launch_name("") && !valid_launch_name("a/b"));
        // #2479 T05：中文照字元數算（60 個中文字是 180 位元組）
        assert!(valid_launch_name(&"長".repeat(60)) && !valid_launch_name(&"長".repeat(61)));
    }

    fn pi_req(extra: Value) -> Value {
        let mut v = json!({ "node": "H", "profile": "pi", "name": "a", "cwd": "c" });
        for (k, x) in extra.as_object().unwrap() {
            v[k] = x.clone();
        }
        v
    }

    fn model_req(extra: Value) -> Value {
        let mut v = json!({ "node": "H", "profile": "claude", "name": "a", "cwd": "c" });
        for (k, x) in extra.as_object().unwrap() {
            v[k] = x.clone();
        }
        v
    }

    #[test]
    fn 遠端開視窗_合格的_pi_兩欄會帶進_body() {
        let b = build_launch_body(&pi_req(json!({ "pi_provider": "openai-codex", "pi_model": "anthropic/claude-sonnet-5-5" }))).unwrap();
        assert_eq!(b["pi_provider"], "openai-codex");
        assert_eq!(b["pi_model"], "anthropic/claude-sonnet-5-5");
        assert_eq!(b["profile"], "pi");
    }

    #[test]
    fn 遠端開視窗_pi_欄位是_null_當成沒帶_body_跟以前一樣() {
        let plain = build_launch_body(&json!({ "node": "H", "profile": "claude", "name": "a", "cwd": "c", "first_message": "hi" })).unwrap();
        let with_null = build_launch_body(&json!({ "node": "H", "profile": "claude", "name": "a", "cwd": "c", "first_message": "hi", "pi_provider": null, "pi_model": null })).unwrap();
        assert_eq!(plain, with_null);
        assert!(plain.get("pi_provider").is_none() && plain.get("pi_model").is_none());
        // 一欄 null、另一欄也沒帶，同樣算沒帶
        assert!(build_launch_body(&pi_req(json!({ "pi_provider": null }))).unwrap().get("pi_model").is_none());
    }

    #[test]
    fn 遠端開視窗_pi_欄位只給一欄_或不合格_或型別不對_都回錯不丟掉() {
        let msg = "pi 的型號格式不對";
        let only_provider = build_launch_body(&pi_req(json!({ "pi_provider": "anthropic" }))).unwrap_err();
        let only_model = build_launch_body(&pi_req(json!({ "pi_model": "m" }))).unwrap_err();
        let one_null = build_launch_body(&pi_req(json!({ "pi_provider": "anthropic", "pi_model": null }))).unwrap_err();
        assert_eq!((only_provider.as_str(), only_model.as_str(), one_null.as_str()), (msg, msg, msg));
        for bad in [json!(5), json!({ "a": 1 }), json!(["x"]), json!(true)] {
            assert_eq!(build_launch_body(&pi_req(json!({ "pi_provider": "p", "pi_model": bad.clone() }))).unwrap_err(), msg, "{bad}");
            assert_eq!(build_launch_body(&pi_req(json!({ "pi_provider": bad.clone(), "pi_model": "m" }))).unwrap_err(), msg, "{bad}");
        }
        // 統一型號規則的向量：invalid 一律擋（model 欄與 provider 欄都擋）
        let vectors: Value = serde_json::from_str(include_str!("../../../shared/test-vectors/model-id.json")).unwrap();
        let invalid = vectors["invalid"].as_array().unwrap();
        assert!(invalid.len() >= 10);
        for s in invalid {
            assert!(build_launch_body(&pi_req(json!({ "pi_provider": "p", "pi_model": s }))).is_err(), "model {s}");
            assert!(build_launch_body(&pi_req(json!({ "pi_provider": s, "pi_model": "m" }))).is_err(), "provider {s}");
        }
        for s in vectors["valid"].as_array().unwrap() {
            assert!(build_launch_body(&pi_req(json!({ "pi_provider": "p", "pi_model": s }))).is_ok(), "{s}");
        }
    }

    #[test]
    fn 遠端開視窗_指定型號會帶進_body_沒帶或_null_跟以前一樣() {
        let b = build_launch_body(&model_req(json!({ "model": "claude-opus-5-5" }))).unwrap();
        assert_eq!(b["model"], "claude-opus-5-5");
        assert!(b.get("pi_provider").is_none() && b.get("pi_model").is_none());
        let plain = build_launch_body(&model_req(json!({}))).unwrap();
        let with_null = build_launch_body(&model_req(json!({ "model": null }))).unwrap();
        assert_eq!(plain, with_null);
        assert!(plain.get("model").is_none(), "沒指定型號就不帶這個鍵");
        // 統一規則放行的寫法（含 / : [ ]）都帶得過去
        for ok in ["opus[1m]", "anthropic/claude-sonnet-5-5", "a:b"] {
            assert_eq!(build_launch_body(&model_req(json!({ "model": ok }))).unwrap()["model"], ok);
        }
    }

    #[test]
    fn 遠端開視窗_指定型號不合格或型別不對_都回錯不丟掉() {
        for bad in [json!(5), json!({ "a": 1 }), json!(["x"]), json!(true), json!("")] {
            assert_eq!(build_launch_body(&model_req(json!({ "model": bad.clone() }))).unwrap_err(), "型號格式不對", "{bad}");
        }
    }

    #[test]
    fn 遠端開視窗_指定型號照統一型號規則的向量放行或擋下() {
        let vectors: Value = serde_json::from_str(include_str!("../../../shared/test-vectors/model-id.json")).unwrap();
        let invalid = vectors["invalid"].as_array().unwrap();
        assert!(invalid.len() >= 10);
        for s in invalid {
            assert!(build_launch_body(&model_req(json!({ "model": s }))).is_err(), "{s}");
        }
        for s in vectors["valid"].as_array().unwrap() {
            assert!(build_launch_body(&model_req(json!({ "model": s }))).is_ok(), "{s}");
        }
    }

    #[test]
    fn 遠端開視窗_手機畫面送出的請求經過_build_launch_body_仍帶_pi_欄位() {
        // 與前端 test/mobile-launch-pi.test.mjs 讀同一份：前端的 buildLaunchRequest 輸出必須等於這份 request
        let sample: Value = serde_json::from_str(include_str!("../../../shared/test-vectors/mobile-launch-pi-request.json")).unwrap();
        let b = build_launch_body(&sample["request"]).unwrap();
        assert_eq!(b, sample["request"], "手機送出的每個欄位（含 pi_provider、pi_model）都要原樣到後台");
    }

    #[test]
    fn 遠端開視窗_指定型號與_pi_欄位不能一起送_pi_欄位也放行_斜線與冒號() {
        let both = build_launch_body(&model_req(json!({ "profile": "pi", "model": "m", "pi_provider": "openrouter", "pi_model": "meta/llama-3:free" }))).unwrap_err();
        assert!(both.contains("不能一起送"), "{both}");
        let pi = build_launch_body(&model_req(json!({ "profile": "pi", "pi_provider": "openrouter", "pi_model": "meta/llama-3:free" }))).unwrap();
        assert_eq!((pi["pi_provider"].as_str(), pi["pi_model"].as_str()), (Some("openrouter"), Some("meta/llama-3:free")));
        assert!(pi.get("model").is_none());
    }

    #[test]
    fn 查詢進度的編號要是_uuid_最多_20_個() {
        let id = "11111111-1111-1111-1111-111111111111".to_string();
        assert_eq!(build_launchers_body(None).unwrap(), json!({}));
        assert_eq!(build_launchers_body(Some(&[id.clone()])).unwrap(), json!({ "ids": [id.clone()] }));
        assert!(build_launchers_body(Some(&["x".to_string()])).is_err());
        assert!(build_launchers_body(Some(&vec![id; 21])).is_err());
    }

    /// 從 ui/lib/partner-ops.mjs 取出每一行 `export const XXX_OPS = [...]`（含 OPS）裡的操作名稱
    fn ui_partner_ops() -> Vec<(String, Vec<String>)> {
        let src = include_str!("../../ui/lib/partner-ops.mjs");
        let mut out = Vec::new();
        for line in src.lines() {
            let Some(rest) = line.trim_start().strip_prefix("export const ") else { continue };
            let Some((name, value)) = rest.split_once('=') else { continue };
            let name = name.trim();
            if !(name == "OPS" || name.ends_with("_OPS")) {
                continue;
            }
            let value = value.trim();
            let Some(inner) = value.strip_prefix('[').and_then(|v| v.split_once(']')).map(|(a, _)| a) else { continue };
            let ops: Vec<String> = inner.split(',').map(|s| s.trim().trim_matches('\'').trim_matches('"').to_string()).filter(|s| !s.is_empty()).collect();
            out.push((name.to_string(), ops));
        }
        out
    }

    #[test]
    fn 管理視窗_畫面上的每個操作送出前都認得() {
        let lists = ui_partner_ops();
        let all = lists.iter().find(|(n, _)| n == "OPS").map(|(_, o)| o.clone()).expect("partner-ops.mjs 要有 export const OPS");
        assert!(all.len() >= 8, "OPS 解析結果不對：{all:?}");
        let mut ui_set: Vec<&str> = all.iter().map(String::as_str).collect();
        ui_set.sort();
        let mut ours = PARTNER_OPS.to_vec();
        ours.sort();
        assert_eq!(ui_set, ours, "畫面 OPS 與 PARTNER_OPS 要同一份清單");
        for (list, ops) in &lists {
            for op in ops {
                assert!(PARTNER_OPS.contains(&op.as_str()), "{list} 的 {op} 不在 PARTNER_OPS");
                let r = build_partner_op_body(&json!({ "node": "H", "name": "小文", "op": op }));
                if let Err(e) = &r {
                    assert!(!e.contains("不認得這個操作"), "{list} 的 {op} 送出前被擋：{e}");
                }
            }
        }
    }

    #[test]
    fn 管理視窗_請求只留該動作的欄位_格式擋在前面() {
        let base = |op: &str| json!({ "node": "H", "name": "小文", "op": op, "new_name": "新名-2", "model": "opus[1m]", "note": " 接著做 ", "command": "calc.exe" });
        assert_eq!(build_partner_op_body(&base("close")).unwrap(), json!({ "node": "H", "name": "小文", "op": "close" }));
        assert_eq!(build_partner_op_body(&base("info")).unwrap(), json!({ "node": "H", "name": "小文", "op": "info" }));
        assert_eq!(build_partner_op_body(&base("rename")).unwrap(), json!({ "node": "H", "name": "小文", "op": "rename", "new_name": "新名-2" }));
        assert_eq!(build_partner_op_body(&base("model")).unwrap(), json!({ "node": "H", "name": "小文", "op": "model", "model": "opus[1m]" }));
        assert_eq!(build_partner_op_body(&base("handover")).unwrap(), json!({ "node": "H", "name": "小文", "op": "handover", "note": "接著做" }));
        assert_eq!(build_partner_op_body(&json!({ "node": "H", "name": "小文", "op": "resume", "session_id": "../x", "note": "n", "new_name": "x" })).unwrap(), json!({ "node": "H", "name": "小文", "op": "resume" }), "喚醒：session 由後台查，不收畫面傳的");
        assert_eq!(build_partner_op_body(&json!({ "node": "H", "name": "小文", "op": "handover", "note": "  " })).unwrap(), json!({ "node": "H", "name": "小文", "op": "handover" }));
        assert_eq!(build_partner_op_body(&base("restart")).unwrap(), json!({ "node": "H", "name": "小文", "op": "restart" }), "重開：只帶 node／name／op");
        assert_eq!(build_partner_op_body(&base("remove")).unwrap(), json!({ "node": "H", "name": "小文", "op": "remove" }), "移除：只帶 node／name／op");
        let bad = [
            json!({ "node": "H;x", "name": "a", "op": "close" }), json!({ "node": "H", "name": "", "op": "close" }), json!({ "node": "H", "name": "a
b", "op": "close" }),
            json!({ "node": "H", "name": "a", "op": "kill" }), json!({ "node": "H", "name": "a", "op": "rename", "new_name": "-rf" }), json!({ "node": "H", "name": "a", "op": "rename" }),
            json!({ "node": "H", "name": "a", "op": "model", "model": "a b" }), json!({ "node": "H", "name": "a", "op": "model", "model": "x;y" }), json!({ "node": "H", "name": "a", "op": "model" }),
            json!({ "node": "H", "name": "a", "op": "model", "model": "m".repeat(61) }), json!({ "node": "H", "name": "a", "op": "handover", "note": "字".repeat(1001) }),
            json!({ "node": "H", "name": "a", "op": "handover", "note": 5 }), json!([1]),
        ];
        for b in bad {
            assert!(build_partner_op_body(&b).is_err(), "{b}");
        }
        assert!(valid_model_str("claude-opus-4-1[1m]") && valid_model_str(&"m".repeat(60)) && !valid_model_str("") && !valid_model_str("a b"));
        let id = "11111111-1111-1111-1111-111111111111".to_string();
        assert_eq!(build_partner_ops_body(&[id.clone()]).unwrap(), json!({ "ids": [id.clone()] }));
        assert!(build_partner_ops_body(&[]).is_err() && build_partner_ops_body(&["x".to_string()]).is_err() && build_partner_ops_body(&vec![id; 21]).is_err());
    }

    #[test]
    fn 切換帳號_請求內容只有設備_廠商_email() {
        assert_eq!(build_acct_list_body("W-2_a").unwrap(), json!({ "node": "W-2_a" }));
        assert!(build_acct_list_body("").is_err() && build_acct_list_body("a b").is_err() && build_acct_list_body(&"x".repeat(33)).is_err());
        assert_eq!(build_acct_switch_body("W", " B@X.test ").unwrap(), json!({ "node": "W", "vendor": "claude", "email": "b@x.test" }));
        for bad in ["", "a", "a@", "@b", "a@b@c", "a b@c", "a/b@c", "../x@y", "a
@b"] {
            assert!(build_acct_switch_body("W", bad).is_err(), "{bad}");
        }
        assert!(build_acct_switch_body("W W", "a@b.c").is_err());
        let id = "11111111-1111-1111-1111-111111111111".to_string();
        assert_eq!(build_acct_status_body(&[id.clone()]).unwrap(), json!({ "ids": [id.clone()] }));
        assert!(build_acct_status_body(&[]).is_err() && build_acct_status_body(&["x".to_string()]).is_err() && build_acct_status_body(&vec![id; 21]).is_err());
    }

    #[test]
    fn 終端請求決定_欄位檢查_拒絕不帶選項_雜湊要六十四位小寫十六進位() {
        let id = "11111111-2222-3333-4444-555555555555";
        let h = "a".repeat(64);
        assert_eq!(build_term_decide_body(id, "approve", Some(2), &h).unwrap(), json!({ "id": id, "decision": "approve", "hash": h, "choice_n": 2 }));
        assert_eq!(build_term_decide_body(id, "approve", None, &h).unwrap(), json!({ "id": id, "decision": "approve", "hash": h }));
        assert_eq!(build_term_decide_body(id, "deny", Some(2), &h).unwrap(), json!({ "id": id, "decision": "deny", "hash": h }), "拒絕不帶選項");
        assert!(build_term_decide_body("x", "approve", None, &h).is_err());
        assert!(build_term_decide_body(id, "yes", None, &h).is_err());
        assert!(build_term_decide_body(id, "approve", None, &"A".repeat(64)).is_err(), "大寫不收");
        assert!(build_term_decide_body(id, "approve", None, &"a".repeat(63)).is_err());
        assert!(build_term_decide_body(id, "approve", Some(100), &h).is_err() && build_term_decide_body(id, "approve", Some(-1), &h).is_err());
    }

    #[tokio::test]
    async fn 切換帳號_沒有本人簽章不送出_有簽章帶標頭() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
        assert!(r.acct_list_signed("W", None).await.unwrap_err().contains("尚未登入"));
        assert!(r.acct_switch_signed("W", "b@x.test", Some("")).await.is_err(), "空憑證等於沒有");
        assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
        r.acct_list_signed("W", Some("usertoken-9")).await.unwrap();
        r.acct_switch_signed("W", "b@x.test", Some("usertoken-9")).await.unwrap();
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 2);
        assert!(s.iter().all(|x| x.to_lowercase().contains("x-asn-user: bearer usertoken-9")), "{s:?}");
        assert!(s[0].contains("action=acct_list") && s[1].contains("action=acct_switch"));
    }

    #[tokio::test]
    async fn 帳號列表_沒有本人簽章不送出_有簽章帶標頭() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
        assert!(r.acct_roster_signed(None).await.unwrap_err().contains("尚未登入"));
        assert!(r.acct_roster_signed(Some("")).await.is_err(), "空憑證等於沒有");
        assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
        r.acct_roster_signed(Some("usertoken-9")).await.unwrap();
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 1);
        assert!(s[0].contains("action=acct_roster") && s[0].to_lowercase().contains("x-asn-user: bearer usertoken-9"), "{s:?}");
    }

    #[cfg(desktop)]
    #[tokio::test]
    async fn 電腦版查啟動設定與帳號清單_有登入帶簽章_帳號清單沒登入不打後台() {
        // #380：成員角色的電腦不帶簽章，後台回 403；有登入就要帶。#500：帳號清單� 登入就不送（就地提示）；啟動設定沒登入照舊
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
        crate::launch::relay_launchers(&r, None, Some("usertoken-9")).await.unwrap();
        crate::acct_remote::remote_list(&r, "W", Ok("usertoken-9".into())).await.unwrap();
        crate::launch::relay_launchers(&r, None, None).await.unwrap();
        assert!(crate::acct_remote::remote_list(&r, "W", Err(crate::auth_notice::SigningFail::NotSignedIn)).await.is_err());
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 3, "沒登入的帳號清單不打後台");
        assert!(s[0].contains("action=launchers") && s[1].contains("action=acct_list"));
        assert!(s[..2].iter().all(|x| x.to_lowercase().contains("x-asn-user: bearer usertoken-9")), "{s:?}");
        assert!(!s[2].to_lowercase().contains("x-asn-user"), "啟動設定沒登入照舊不帶簽章標頭：{s:?}");
    }

    #[cfg(desktop)]
    #[tokio::test]
    async fn 電腦版送切換帳號_有登入帶簽章_沒登入不打後台() {
        // 成員角色的電腦（例如 40家用）不帶簽章，後台回 403 forbidden；有登入就要帶。#500：沒登入就不送，就地提示
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
        crate::acct_remote::remote_request(&r, "W", "b@x.test", "claude", Ok("usertoken-9".into())).await.unwrap();
        crate::acct_remote::remote_request(&r, "W", "b@x.test", "grok", Ok("usertoken-9".into())).await.unwrap();
        assert!(crate::acct_remote::remote_request(&r, "W", "b@x.test", "claude", Err(crate::auth_notice::SigningFail::NotSignedIn)).await.is_err());
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 2, "沒登入不打後台");
        assert!(s.iter().all(|x| x.contains("action=acct_switch")), "{s:?}");
        assert!(s.iter().all(|x| x.to_lowercase().contains("x-asn-user: bearer usertoken-9")), "{s:?}");
    }

    #[cfg(desktop)]
    #[tokio::test]
    async fn 電腦版開新夥伴_有登入帶簽章_沒登入照舊不帶_失敗是白話() {
        // 成員角色的電腦（例如工作機）不帶簽章，後台回 403 forbidden；有登入就要帶，擁有者角色的電腦沒登入照舊
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
        let req = json!({ "node": "H", "profile": "claude", "name": "夥伴-1", "cwd": "c" });
        crate::launch::relay_launch(&r, req.clone(), Some("usertoken-9"), &|_| {}).await.unwrap();
        crate::launch::relay_launch(&r, req.clone(), None, &|_| {}).await.unwrap();
        crate::launch::relay_launch(&r, req.clone(), Some(""), &|_| {}).await.unwrap();
        {
            let s = seen.lock().unwrap();
            assert_eq!(s.len(), 3);
            assert!(s.iter().all(|x| x.contains("action=launch")), "{s:?}");
            assert!(s[0].to_lowercase().contains("x-asn-user: bearer usertoken-9"), "{s:?}");
            assert!(s[1..].iter().all(|x| !x.to_lowercase().contains("x-asn-user")), "沒登入或空憑證不帶簽章標頭：{s:?}");
        }
        // 後台不收（fake_server 非 200 一律回 not_found）：畫面拿到的是白話，不是「launch HTTP 404 not_found」
        let (url, _) = fake_server(404);
        let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
        let logged = std::sync::Mutex::new(Vec::<String>::new());
        let e = crate::launch::relay_launch(&r, req, Some("usertoken-9"), &|l| logged.lock().unwrap().push(l)).await.unwrap_err();
        assert_eq!(e, "找不到那台電腦，它可能離線太久或已被移除");
        assert!(!e.contains("HTTP") && !e.contains("launch"), "{e}");
        // 原文留在 log：下次遇到不認得的錯誤還查得到；log 裡沒有金鑰與簽章
        let l = logged.lock().unwrap();
        assert_eq!(l.len(), 1);
        assert!(l[0].contains("launch HTTP 404 not_found") && l[0].contains("有帶本人簽章"), "{l:?}");
        assert!(!l[0].contains("secret-key") && !l[0].contains("usertoken-9"), "{l:?}");
    }

    #[tokio::test]
    async fn 遠端開視窗_沒有本人簽章不送出_有簽章帶標頭() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
        let req = json!({ "node": "H", "profile": "claude", "name": "夥伴-1", "cwd": "c" });
        assert!(r.launch_signed(&req, None).await.unwrap_err().contains("尚未登入"));
        assert!(r.launch_signed(&req, Some("")).await.is_err(), "空憑證等於沒有");
        assert!(r.launchers_signed(None, None).await.is_err());
        assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
        r.launch_signed(&req, Some("usertoken-9")).await.unwrap();
        r.launchers_signed(None, Some("usertoken-9")).await.unwrap();
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 2);
        assert!(s.iter().all(|q| q.to_lowercase().contains("x-asn-user: bearer usertoken-9") && q.to_lowercase().contains("x-relay-key: secret-key")));
        assert!(s[0].contains("action=launch ") || s[0].contains("action=launch\r") || s[0].contains("action=launch"), "{}", s[0]);
    }

    #[tokio::test]
    async fn 管理視窗_沒有本人簽章不送出_有簽章帶標頭() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
        let req = json!({ "node": "H", "name": "小文", "op": "close" });
        let id = vec!["11111111-1111-1111-1111-111111111111".to_string()];
        assert!(r.partner_op_signed(&req, None).await.unwrap_err().contains("尚未登入"));
        assert!(r.partner_op_signed(&req, Some("")).await.is_err(), "空憑證等於沒有");
        assert!(r.partner_ops_signed(&id, None).await.is_err());
        assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
        r.partner_op_signed(&req, Some("usertoken-9")).await.unwrap();
        r.partner_ops_signed(&id, Some("usertoken-9")).await.unwrap();
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 2);
        assert!(s.iter().all(|q| q.to_lowercase().contains("x-asn-user: bearer usertoken-9") && q.to_lowercase().contains("x-relay-key: secret-key")));
        assert!(s[0].contains("action=partner_op ") && s[1].contains("action=partner_ops "), "{} / {}", s[0], s[1]);
    }

    #[test]
    fn 封存夥伴_請求內容只留該有的欄位_格式擋在前面() {
        let pid = "p_0123456789abcdef0123";
        assert_eq!(build_partner_archive_body(&json!({ "node": "H", "partner_id": pid, "name": "小文", "archived": true, "op": "kill" })).unwrap(), json!({ "node": "H", "archived": true, "partner_id": pid, "name": "小文" }));
        assert_eq!(build_partner_archive_body(&json!({ "node": "H", "name": "小文", "archived": false })).unwrap(), json!({ "node": "H", "archived": false, "name": "小文" }));
        assert_eq!(build_partner_archive_body(&json!({ "node": "H", "partner_id": "", "name": "小文", "archived": true })).unwrap(), json!({ "node": "H", "archived": true, "name": "小文" }));
        let bad = [
            json!({ "node": "H;x", "name": "a", "archived": true }), json!({ "node": "H", "archived": true }), json!({ "node": "H", "name": "", "archived": true }),
            json!({ "node": "H", "name": "a" }), json!({ "node": "H", "name": "a", "archived": "true" }), json!({ "node": "H", "partner_id": "p_xyz", "archived": true }),
            json!({ "node": "H", "name": "a\nb", "archived": true }), json!({ "node": "H", "name": "字".repeat(81), "archived": true }), json!([1]),
        ];
        for b in bad {
            assert!(build_partner_archive_body(&b).is_err(), "{b}");
        }
    }

    #[test]
    fn 已讀同步_內容整理_壞格式在打後台前擋下() {
        assert_eq!(build_read_sync_body(&json!({})).unwrap(), json!({ "marks": [] }));
        assert_eq!(build_read_sync_body(&json!({ "marks": [{ "key": "p_0123456789abcdef0123", "at": 1700000000000u64, "x": 1 }] })).unwrap(), json!({ "marks": [{ "key": "p_0123456789abcdef0123", "at": 1700000000000u64 }] }));
        // 名單層級照舊整份回錯
        assert!(build_read_sync_body(&json!({ "marks": "x" })).is_err());
        let many: Vec<Value> = (0..101).map(|i| json!({ "key": format!("n:H/{i}"), "at": 5 })).collect();
        assert!(build_read_sync_body(&json!({ "marks": many })).is_err());
    }

    #[test]
    fn 已讀同步_壞的那一筆只丟那一筆_其餘照送_原因代碼逐一() {
        let good = json!({ "key": "n:H/a", "at": 5 });
        let cases = [
            (json!(null), "not_object"), (json!("x"), "not_object"), (json!([1]), "not_object"),
            (json!({ "key": "ab", "at": 5 }), "bad_key"), (json!({ "key": "a\nb", "at": 5 }), "bad_key"), (json!({ "key": "a\u{7f}b", "at": 5 }), "bad_key"),
            (json!({ "key": "x".repeat(141), "at": 5 }), "bad_key"), (json!({ "key": 5, "at": 5 }), "bad_key"), (json!({ "at": 5 }), "bad_key"),
            (json!({ "key": "abc", "at": 0 }), "bad_at"), (json!({ "key": "abc", "at": -1 }), "bad_at"), (json!({ "key": "abc", "at": 1.5 }), "bad_at"),
            (json!({ "key": "abc", "at": "5" }), "bad_at"), (json!({ "key": "abc", "at": 4_102_444_800_001u64 }), "bad_at"), (json!({ "key": "abc" }), "bad_at"),
        ];
        for (bad, reason) in cases {
            let raw = json!({ "marks": [good.clone(), bad.clone(), { "key": "n:H/b", "at": 6 }] });
            let (kept, dropped) = split_read_sync_marks(&raw).unwrap();
            assert_eq!(kept, vec![good.clone(), json!({ "key": "n:H/b", "at": 6 })], "{bad}");
            assert_eq!(dropped, vec![reason], "{bad}");
            assert_eq!(build_read_sync_body(&raw).unwrap(), json!({ "marks": [good.clone(), { "key": "n:H/b", "at": 6 }] }), "{bad}");
        }
        // 全壞：送空陣列（後台只取回），不是 Err
        assert_eq!(build_read_sync_body(&json!({ "marks": [{ "key": "ab", "at": 5 }, null] })).unwrap(), json!({ "marks": [] }));
        let (_, d) = split_read_sync_marks(&json!({ "marks": [{ "key": "ab", "at": 5 }, null] })).unwrap();
        assert_eq!(d, vec!["bad_key", "not_object"]);
    }

    #[tokio::test]
    async fn 已讀同步_沒有本人簽章不送出_有簽章帶標頭() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
        let req = json!({ "marks": [] });
        assert!(r.read_sync_signed(&req, None).await.unwrap_err().contains("尚未登入"));
        assert!(r.read_sync_signed(&req, Some("")).await.is_err(), "空憑證等於沒有");
        assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
        r.read_sync_signed(&req, Some("usertoken-9")).await.unwrap();
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 1);
        assert!(s[0].to_lowercase().contains("x-asn-user: bearer usertoken-9") && s[0].contains("action=read_sync"), "{}", s[0]);
    }

    #[test]
    fn 群組讀寫_動作與內容只留必要欄位_格式擋在前面() {
        assert_eq!(build_room_read_action("r-1", None, 0, None, false).unwrap(), "room_read&room=r-1&since=0&limit=50");
        assert_eq!(build_room_read_action("r_1", Some("手機"), 7, Some(999), true).unwrap(), "room_read&room=r_1&since=7&limit=200&as_agent=%E6%89%8B%E6%A9%9F&mark=1");
        assert!(build_room_read_action("a&action=x", None, 0, None, false).is_err() && build_room_read_action("", None, 0, None, false).is_err());
        assert!(build_room_read_action("r", Some("a~b"), 0, None, false).is_err());
        let b = build_room_post_body(&json!({ "room": "r1", "body": "嗨", "from_agent": "手機", "as_owner": true, "command": "x" })).unwrap();
        assert_eq!(b, json!({ "room": "r1", "body": "嗨", "from_agent": "手機" }));
        assert_eq!(build_room_post_body(&json!({ "room": "r1", "body": "嗨", "from_agent": "" })).unwrap(), json!({ "room": "r1", "body": "嗨" }));
        // 回覆：正整數才放行，其餘（0、負數、小數、字串）當沒有引用
        assert_eq!(build_room_post_body(&json!({ "room": "r1", "body": "嗨", "reply_to": 12 })).unwrap(), json!({ "room": "r1", "body": "嗨", "reply_to": 12 }));
        for bad in [json!(0), json!(-3), json!(1.5), json!("7"), json!(null)] {
            assert_eq!(build_room_post_body(&json!({ "room": "r1", "body": "嗨", "reply_to": bad })).unwrap(), json!({ "room": "r1", "body": "嗨" }), "{bad}");
        }
        for bad in [json!({ "room": "r 1", "body": "嗨" }), json!({ "room": "r1", "body": "  " }), json!({ "room": "r1", "body": "字".repeat(20_001) }), json!({ "room": "r1", "body": "a", "from_agent": "x~y" }), json!({ "room": "r1", "body": "a", "from_agent": 5 }), json!([1])] {
            assert!(build_room_post_body(&bad).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn 群組發言_沒有本人簽章不送出_有簽章帶標頭_讀取不帶簽章() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
        let req = json!({ "room": "r1", "body": "嗨" });
        assert!(r.room_post_signed(&req, None).await.unwrap_err().contains("尚未登入"));
        assert!(r.room_post_signed(&req, Some("")).await.is_err(), "空憑證等於沒有");
        assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
        r.room_post_signed(&req, Some("usertoken-9")).await.unwrap();
        r.room_read("r1", None, 3, Some(20), true).await.unwrap();
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 2);
        assert!(s[0].to_lowercase().contains("x-asn-user: bearer usertoken-9") && s[0].contains("action=room_post"), "{}", s[0]);
        assert!(s[1].contains("action=room_read") && s[1].contains("since=3") && !s[1].to_lowercase().contains("x-asn-user"), "{}", s[1]);
    }

    #[test]
    fn 群組動作_內容只留必要欄位_格式擋在前面() {
        let u = "0b9c8f3a-1111-4222-8333-444455556666";
        assert_eq!(build_group_body("group_create", &json!({ "name": " 財務群 ", "ai": ["T~財務", "T~財務", "T~報表"], "x": 1 })).unwrap(), json!({ "name": "財務群", "ai": ["T~財務", "T~報表"] }));
        assert_eq!(build_group_body("group_create", &json!({ "name": "空群" })).unwrap(), json!({ "name": "空群", "ai": [] }));
        assert_eq!(build_group_body("group_invite_create", &json!({ "kind": "conversation", "node": "T", "agent": "財務", "seed": 40, "z": 1 })).unwrap(), json!({ "kind": "conversation", "node": "T", "agent": "財務", "seed": 40 }));
        assert_eq!(build_group_body("group_invite_create", &json!({ "kind": "room", "room": "g-1", "seed": 0, "node": "T" })).unwrap(), json!({ "kind": "room", "room": "g-1", "seed": 0 }));
        assert_eq!(build_group_body("group_invite_preview", &json!({ "code": "abcdefgh12345678" })).unwrap(), json!({ "code": "abcdefgh12345678" }));
        assert_eq!(build_group_body("group_confirm_decide", &json!({ "room": "g1", "id": u, "approve": false })).unwrap(), json!({ "room": "g1", "id": u, "approve": false }));
        assert_eq!(build_group_body("group_allow_others", &json!({ "room": "g1", "key": "T~財務", "allow": true })).unwrap(), json!({ "room": "g1", "key": "T~財務", "allow": true }));
        assert_eq!(build_group_body("group_leave", &json!({ "room": "g1", "p_user": "偷塞" })).unwrap(), json!({ "room": "g1" }));
        for (a, bad) in [
            ("group_create", json!({ "name": "  " })), ("group_create", json!({ "name": "字".repeat(61) })), ("group_create", json!({ "name": "a", "ai": ["沒有波浪"] })), ("group_create", json!({ "name": "a", "ai": ["~開頭"] })), ("group_create", json!({ "name": "a", "ai": "x" })),
            ("group_invite_create", json!({ "kind": "friend" })), ("group_invite_create", json!({ "kind": "room" })), ("group_invite_create", json!({ "kind": "conversation", "seed": 51 })), ("group_invite_create", json!({ "kind": "conversation", "seed": -1 })), ("group_invite_create", json!({ "kind": "conversation", "agent": "a~b" })),
            ("group_invite_revoke", json!({ "id": "不是編號" })), ("group_invite_accept", json!({ "code": "短" })), ("group_invite_accept", json!({ "code": "abcdefgh1234567/" })),
            ("group_upgrade", json!({ "extra": [] })), ("group_ai_add", json!({ "room": "g1", "keys": [] })), ("group_ai_remove", json!({ "room": "g1" })), ("group_allow_others", json!({ "room": "g1", "key": "T~a" })),
            ("group_confirm_decide", json!({ "room": "g1", "id": u })), ("group_confirm_decide", json!({ "room": "a&b", "id": u, "approve": true })), ("group_leave", json!({})), ("group_不存在", json!({})), ("group_leave", json!([1])),
        ] {
            assert!(build_group_body(a, &bad).is_err(), "{a} {bad}");
        }
    }

    #[tokio::test]
    async fn 群組動作_沒有本人簽章不送出_有簽章帶標頭_列表與讀取有憑證才帶() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
        let req = json!({ "name": "財務群" });
        assert!(r.group_signed("group_create", &req, None).await.unwrap_err().contains("尚未登入"));
        assert!(r.group_signed("group_create", &req, Some("")).await.is_err(), "空憑證等於沒有");
        assert!(r.group_signed("group_create", &json!({ "name": "" }), Some("t")).await.is_err(), "格式錯在打後台前擋下");
        assert!(seen.lock().unwrap().is_empty(), "沒簽章或格式錯時完全沒有打後台");
        r.group_signed("group_create", &req, Some("usertoken-9")).await.unwrap();
        r.rooms_as(Some("usertoken-9")).await.unwrap();
        r.rooms_as(None).await.unwrap();
        r.room_read_as("r1", None, 3, Some(20), true, Some("usertoken-9")).await.unwrap();
        r.room_read_as("r1", None, 3, Some(20), true, None).await.unwrap();
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 5);
        let signed = |i: usize| s[i].to_lowercase().contains("x-asn-user: bearer usertoken-9");
        assert!(signed(0) && s[0].contains("action=group_create"), "{}", s[0]);
        assert!(signed(1) && s[1].contains("action=room_list"), "{}", s[1]);
        assert!(!signed(2), "沒憑證就不帶");
        assert!(signed(3) && s[3].contains("action=room_read"), "{}", s[3]);
        assert!(!signed(4));
    }

    #[tokio::test]
    async fn 封存夥伴_沒有本人簽章不送出_有簽章帶標頭() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
        let req = json!({ "node": "H", "name": "小文", "archived": true });
        assert!(r.partner_archive_signed(&req, None).await.unwrap_err().contains("尚未登入"));
        assert!(r.partner_archive_signed(&req, Some("")).await.is_err(), "空憑證等於沒有");
        assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
        r.partner_archive_signed(&req, Some("usertoken-9")).await.unwrap();
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 1);
        assert!(s[0].to_lowercase().contains("x-asn-user: bearer usertoken-9") && s[0].contains("action=partner_archive"), "{}", s[0]);
    }

    #[test]
    fn 視窗改名_舊名對現用名各送一次_沒有舊名就不送() {
        let v = |x: &[&str]| x.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(pending_window_renames(&v(&["n33ae0d87"])).is_empty());
        assert!(pending_window_renames(&[]).is_empty());
        assert_eq!(pending_window_renames(&v(&["asn-test-1", "n33ae0d87"])), vec![json!({ "from": "n33ae0d87", "to": "asn-test-1" })]);
        // A→B→C：A、B 都對 C
        assert_eq!(
            pending_window_renames(&v(&["C", "B", "A"])),
            vec![json!({ "from": "B", "to": "C" }), json!({ "from": "A", "to": "C" })]
        );
    }

    #[tokio::test]
    async fn 視窗改名_送到window_rename動作_後台未部署靜默() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "k".into(), "H".into(), "n33ae0d87".into());
        r.sync_window_renames().await;
        assert!(seen.lock().unwrap().is_empty(), "沒改過名＝完全不打後台（舊行為）");
        r.set_old_names(vec![crate::names::OldName { name: "n33ae0d87".into(), t: crate::heartbeat::now_ms() }]);
        *r.window.lock().unwrap() = "asn-test-1".into();
        r.sync_window_renames().await;
        {
            let s = seen.lock().unwrap();
            assert_eq!(s.len(), 1);
            assert!(s[0].starts_with("POST /relay?action=window_rename"), "{}", s[0]);
            assert!(s[0].contains(r#""from":"n33ae0d87""#) && s[0].contains(r#""to":"asn-test-1""#), "{}", s[0]);
        }
        let (url404, seen404) = fake_server(404);
        let r2 = Relay::new(url404, "k".into(), "H".into(), "新".into());
        let now = crate::heartbeat::now_ms();
        r2.set_old_names(vec![crate::names::OldName { name: "舊1".into(), t: now }, crate::names::OldName { name: "舊2".into(), t: now - 1 }]);
        r2.sync_window_renames().await;
        assert_eq!(seen404.lock().unwrap().len(), 1, "後台不認得就停，不再試下一個");
    }

    #[test]
    fn 設備名同步_內容只有視窗名_後台未部署靜默() {
        assert_eq!(build_set_name_body("小希"), json!({ "name": "小希" }));
        assert!(set_name_unsupported("set_name HTTP 404 not_found"));
        assert!(set_name_unsupported("set_name HTTP 400 bad_request"));
        assert!(!set_name_unsupported("set_name HTTP 500 internal"));
        assert!(!set_name_unsupported("set_name 連線失敗：timeout"));
    }

    #[test]
    fn 夥伴編號同步_只有_404_算後台不支援_400_不算() {
        assert!(partner_sync_unsupported("partner_sync HTTP 404 not_found"));
        assert!(!partner_sync_unsupported("partner_sync HTTP 400 bad_request"));
        assert!(!partner_sync_unsupported("partner_sync HTTP 500 internal"));
        assert!(!partner_sync_unsupported("partner_sync 連線失敗：timeout"));
    }

    #[test]
    fn 在線回報_內容欄位_狀態白名單_個人訊息清理() {
        let mut busy = json!({ "window_name": "H-ASN", "version": "0.1.13", "status": "busy" });
        let mut away = json!({ "window_name": "H-ASN", "version": "0.1.13", "status": "away", "psm": "聽歌中" });
        // 這台設備的平台（#652）：認得出就帶，其他欄位不變
        if let Some(p) = platform_name() {
            busy["platform"] = json!(p);
            away["platform"] = json!(p);
        }
        assert_eq!(build_presence_body("H-ASN", "0.1.13", "busy", ""), busy);
        assert_eq!(build_presence_body("H-ASN", "0.1.13", "away", "  聽歌\u{7}中  "), away);
        // 不認得的狀態當線上；offline 照送（後端刪列）
        assert_eq!(normalize_presence_status("hacked"), "online");
        assert_eq!(normalize_presence_status("offline"), "offline");
        // 個人訊息最多 80 字
        assert_eq!(clean_presence_psm(&"字".repeat(100)).chars().count(), PRESENCE_PSM_MAX);
        // 請求內容裡沒有節點欄位（節點由後端依金鑰決定）
        assert!(build_presence_body("w", "1.2.3", "online", "x").get("node").is_none());
    }

    /// #1281：手機版的在線回報帶 foreground（true／false）；電腦版不帶。狀態有變就叫醒回報迴圈，沒變不叫
    #[test]
    fn 在線回報帶前景旗標_只有手機版帶() {
        assert_eq!(build_presence_body_fg("w", "1.2.3", "online", "", Some(true)).get("foreground"), Some(&json!(true)));
        assert_eq!(build_presence_body_fg("w", "1.2.3", "online", "", Some(false)).get("foreground"), Some(&json!(false)));
        assert!(build_presence_body_fg("w", "1.2.3", "online", "", None).get("foreground").is_none());
        assert!(build_presence_body("w", "1.2.3", "online", "").get("foreground").is_none(), "舊寫法（電腦版、離線回報）不帶");
        let desktop = Relay::new("http://127.0.0.1:1/relay".into(), "k".into(), "n".into(), "w".into());
        let phone = Relay::new("http://127.0.0.1:1/relay".into(), "k".into(), "n".into(), "w".into()).with_foreground_report();
        if !cfg!(target_os = "android") {
            assert_eq!(desktop.presence_foreground(), None, "電腦版不帶");
        }
        assert_eq!(phone.presence_foreground_at(1_000_000), Some(false), "預設在背景：推播喚醒的那一筆不算前景");
        phone.set_foreground_at(true, 1_000_000);
        assert_eq!(phone.presence_foreground_at(1_000_000), Some(true));
        phone.set_foreground_at(false, 1_000_001);
        assert_eq!(phone.presence_foreground_at(1_000_001), Some(false));
    }

    /// 前景告知有有效期限：TTL 內報前景、超過報背景、false 立即背景、續命會延長
    #[test]
    fn 前景告知過期就當背景_續命延長_false立即清掉() {
        let r = Relay::new("http://127.0.0.1:1/relay".into(), "k".into(), "n".into(), "w".into()).with_foreground_report();
        let t0 = 5_000_000u64;
        r.set_foreground_at(true, t0);
        assert_eq!(r.presence_foreground_at(t0 + FG_TTL_MS), Some(true), "TTL 內（含邊界）報前景");
        assert_eq!(r.presence_foreground_at(t0 + FG_TTL_MS + 1), Some(false), "超過 TTL（false 的告知遺失）報背景");
        // 續命：在過期前再告知一次，期限從新時間起算
        r.set_foreground_at(true, t0 + 30_000);
        assert_eq!(r.presence_foreground_at(t0 + 30_000 + FG_TTL_MS), Some(true), "續命後延長");
        assert_eq!(r.presence_foreground_at(t0 + 30_000 + FG_TTL_MS + 1), Some(false));
        // false 立即清掉，不必等 TTL
        r.set_foreground_at(true, t0 + 100_000);
        r.set_foreground_at(false, t0 + 100_001);
        assert_eq!(r.presence_foreground_at(t0 + 100_002), Some(false));
        // 過期後再收到 true 又是前景
        r.set_foreground_at(true, t0 + 1_000_000);
        assert_eq!(r.presence_foreground_at(t0 + 1_000_000), Some(true));
        // 時鐘倒退（now 小於記下的時間）不會溢位、當作剛告知
        assert_eq!(r.presence_foreground_at(t0), Some(true));
    }

    #[tokio::test]
    async fn 前景狀態改變才叫醒在線回報迴圈() {
        let r = Relay::new("http://127.0.0.1:1/relay".into(), "k".into(), "n".into(), "w".into()).with_foreground_report();
        async fn woke(r: &Relay) -> bool {
            tokio::time::timeout(Duration::from_millis(50), r.presence_wake.notified()).await.is_ok()
        }
        r.set_foreground(false);
        assert!(!woke(&r).await, "沒變（預設就是背景）不叫醒");
        r.set_foreground(true);
        assert!(woke(&r).await, "進前景立刻叫醒");
        r.set_foreground(true);
        assert!(!woke(&r).await, "重複告知不叫醒");
        r.set_foreground(false);
        assert!(woke(&r).await, "進背景立刻叫醒");
    }

    /// 後台 relay.nodes.platform 只收固定幾個值；這台跑的作業系統要對得上（安卓版 target_os = android → "android"）
    #[test]
    fn 在線回報帶平台_只用後台認得的值() {
        let allowed = ["windows", "macos", "linux", "android", "ios"];
        let p = platform_name();
        assert!(p.map_or(true, |v| allowed.contains(&v)), "{p:?}");
        #[cfg(windows)]
        assert_eq!(p, Some("windows"));
        #[cfg(target_os = "android")]
        assert_eq!(p, Some("android"));
        let body = build_presence_body("w", "1.2.3", "online", "");
        assert_eq!(body.get("platform").and_then(Value::as_str), p);
    }

    /// 本機假後端：每個連線回一個固定狀態碼，並記下請求（只連 127.0.0.1）
    fn fake_server(code: u16) -> (String, std::sync::Arc<Mutex<Vec<String>>>) {
        fake_server_with(code, r#"{"ok":true}"#)
    }
    fn fake_server_with(code: u16, ok_body: &'static str) -> (String, std::sync::Arc<Mutex<Vec<String>>>) {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
        let seen = std::sync::Arc::new(Mutex::new(vec![]));
        let s2 = seen.clone();
        std::thread::spawn(move || {
            for c in l.incoming() {
                let Ok(mut c) = c else { break };
                let mut buf = vec![0u8; 8192];
                let n = c.read(&mut buf).unwrap_or(0);
                s2.lock().unwrap().push(String::from_utf8_lossy(&buf[..n]).to_string());
                let body = if code == 200 { ok_body } else { r#"{"error":"not_found"}"# };
                let _ = write!(c, "HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            }
        });
        (url, seen)
    }

    #[tokio::test]
    async fn 在線回報_正在聽的歌_關著送自己的個人訊息_開了只送歌名加歌手() {
        use crate::nowplaying::{MediaSource, Track};
        struct Fake;
        impl MediaSource for Fake {
            fn playing(&self) -> Option<Track> {
                Some(Track { title: "夜曲".into(), artist: "周杰倫".into() })
            }
        }
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
        r.set_presence("online", "寫程式");
        r.now_playing.tick(&Fake); // 開關預設關：不讀、沒值
        assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
        r.now_playing.set_enabled(true);
        r.now_playing.tick(&Fake);
        assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
        r.now_playing.set_enabled(false);
        assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
        let s = seen.lock().unwrap();
        assert!(s[0].contains(r#""psm":"寫程式""#) && !s[0].contains("正在聽") && !s[0].contains("夜曲"), "關著不送歌");
        assert!(s[1].contains(r#""psm":"♪ 正在聽：夜曲 - 周杰倫""#), "{}", s[1]);
        assert!(s[2].contains(r#""psm":"寫程式""#) && !s[2].contains("夜曲"), "關掉立刻恢復");
        drop(s);
        let v = build_presence_body("H-ASN", "0.1.13", "online", &crate::nowplaying::compose_psm("", "夜曲 - 周杰倫"));
        let mut keys: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        keys.retain(|k| k != "platform"); // 平台是這台設備自己的作業系統（#652），不是播放資訊
        assert_eq!(keys, ["psm", "status", "version", "window_name"], "沒有多餘欄位（無專輯圖、應用程式、進度）");
    }

    #[tokio::test]
    async fn 在線回報_後台未部署_404_就停止_不再送() {
        let (url, seen) = fake_server(404);
        let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
        assert!(!r.report_presence("0.1.13", Duration::from_secs(5)).await, "404＝後台還沒部署，停止回報");
        assert!(!r.report_presence("0.1.13", Duration::from_secs(5)).await);
        assert_eq!(seen.lock().unwrap().len(), 1, "停止後不再送出請求");
    }

    #[tokio::test]
    async fn 在線回報_成功會繼續_請求帶金鑰標頭與內容_關閉只送一次離線() {
        let (url, seen) = fake_server(200);
        let r = std::sync::Arc::new(Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into()));
        r.set_presence("busy", "寫程式");
        assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
        {
            let s = seen.lock().unwrap();
            assert!(s[0].starts_with("POST /relay?action=asn_presence"));
            assert!(s[0].to_lowercase().contains("x-relay-key: secret-key"));
            assert!(s[0].contains(r#""status":"busy""#) && s[0].contains(r#""version":"0.1.13""#) && s[0].contains(r#""psm":"寫程式""#));
        }
        let r2 = r.clone();
        tokio::task::spawn_blocking(move || {
            r2.report_offline_blocking("0.1.13");
            r2.report_offline_blocking("0.1.13");
        })
        .await
        .unwrap();
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 2, "離線只送一次");
        assert!(s[1].contains(r#""status":"offline""#));
        drop(s);
        assert!(!r.report_presence("0.1.13", Duration::from_secs(5)).await, "送過離線後迴圈不再回報");
    }

    #[tokio::test]
    async fn 遠端更新_回應帶旗標才記下_只取一次_結果帶金鑰標頭() {
        let (url, _seen) = fake_server(200);
        let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
        assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
        assert!(!r.take_update_request(), "回應沒旗標就不更新");
        let (url, _seen) = fake_server_with(200, r#"{"ok":true,"update_requested":true}"#);
        let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
        assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
        assert!(r.take_update_request());
        assert!(!r.take_update_request(), "旗標只取一次，不會重複啟動更新");
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
        r.report_update_result(false, "下載失敗\n請重試").await;
        let s = seen.lock().unwrap();
        assert!(s[0].starts_with("POST /relay?action=asn_update_result"));
        assert!(s[0].to_lowercase().contains("x-relay-key: secret-key"));
        assert!(s[0].contains(r#""ok":false"#) && s[0].contains("下載失敗") && !s[0].contains("\\n"));
    }

    #[test]
    fn 手機要求_種類與裝置碼型的內容_缺一個欄位就整組不帶_太長的不收() {
        let base = json!({ "setup_requested": true, "setup_requested_by": "u" });
        assert_eq!(setup_ask_of(&json!({ "ok": true })), None);
        assert_eq!(setup_ask_of(&base).unwrap().kind, "claude");
        assert_eq!(setup_ask_of(&base).unwrap().mode, "install", "沒帶模式＝install");
        let mut relogin = base.clone();
        relogin["setup_mode"] = json!("relogin");
        assert_eq!(setup_ask_of(&relogin).unwrap().mode, "relogin");
        relogin["setup_mode"] = json!("x".repeat(40));
        assert_eq!(setup_ask_of(&relogin).unwrap().mode.len(), 16, "太長的截斷，本機會拒絕不認得的模式");
        relogin["setup_mode"] = json!(5);
        assert_eq!(setup_ask_of(&relogin).unwrap().mode, "", "不是字串＝不認得，本機會拒絕");
        let full = json!({ "setup_requested": true, "setup_requested_by": "u", "setup_kind": "codex", "setup_rid": "R", "setup_payload": "{}", "setup_sig": "S", "setup_p_node": "PH", "setup_p_sign_pub": "K" });
        let a = setup_ask_of(&full).unwrap();
        assert_eq!(a.kind, "codex");
        assert_eq!(a.device, Some(DeviceAsk { rid: "R".into(), payload: "{}".into(), sig: "S".into(), p_node: "PH".into(), p_sign_pub: Some("K".into()) }));
        let mut miss = full.clone();
        miss.as_object_mut().unwrap().remove("setup_sig");
        assert_eq!(setup_ask_of(&miss).unwrap().device, None, "缺簽章就不帶，本機會拒絕");
        let mut long = full.clone();
        long["setup_payload"] = json!("x".repeat(1025));
        assert_eq!(setup_ask_of(&long).unwrap().device, None);
        let mut no_pub = full.clone();
        no_pub["setup_p_sign_pub"] = Value::Null;
        assert_eq!(setup_ask_of(&no_pub).unwrap().device.unwrap().p_sign_pub, None);
    }

    #[tokio::test]
    async fn 裝置碼密文放回_只用節點金鑰_404_當成結束() {
        let s = crate::device_relay::Sealed { t_eph_pub: "T".into(), cipher: "C".into(), t_sig: "G".into(), code_exp: 1 };
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
        assert_eq!(r.setup_code_put("RID", &s).await, Ok(()));
        let req = seen.lock().unwrap()[0].clone();
        assert!(req.starts_with("POST /relay?action=asn_setup_code_put") && req.to_lowercase().contains("x-relay-key: secret-key") && !req.to_lowercase().contains("x-asn-user"));
        assert!(req.contains(r#""rid":"RID""#) && req.contains(r#""cipher":"C""#) && req.contains(r#""t_sig":"G""#) && req.contains(r#""t_eph_pub":"T""#));
        let (url, _) = fake_server(404);
        let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
        assert_eq!(r.setup_code_put("RID", &s).await, Err(CodePutErr::Gone));
        let (url, _) = fake_server(500);
        let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
        assert!(matches!(r.setup_code_put("RID", &s).await, Err(CodePutErr::Other(_))));
    }

    #[tokio::test]
    async fn 手機要求安裝並登入_旗標只取一次_帶送出者_結果回報只用節點金鑰() {
        let (url, _seen) = fake_server(200);
        let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
        assert!(r.report_presence("0.2.2", Duration::from_secs(5)).await);
        assert_eq!(r.take_setup_request(), None, "回應沒旗標就沒有請求");
        let (url, _seen) = fake_server_with(200, r#"{"ok":true,"setup_requested":true,"setup_requested_by":"11111111-1111-1111-1111-111111111111"}"#);
        let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
        assert!(r.report_presence("0.2.2", Duration::from_secs(5)).await);
        assert_eq!(r.take_setup_request(), Some(SetupAsk { by: "11111111-1111-1111-1111-111111111111".into(), kind: "claude".into(), device: None, mode: "install".into() }), "舊後台沒帶種類＝claude、沒帶模式＝install");
        assert_eq!(r.take_setup_request(), None, "只取一次，不會重複啟動");
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
        r.report_setup_result(false, "原因\n兩行", Some("換過\n的")).await;
        let s = seen.lock().unwrap();
        assert!(s[0].starts_with("POST /relay?action=asn_setup_result"));
        assert!(s[0].to_lowercase().contains("x-relay-key: secret-key") && !s[0].to_lowercase().contains("x-asn-user"), "回報只用節點金鑰");
        assert!(s[0].contains(r#""ok":false"#) && s[0].contains("原因兩行") && s[0].contains("換過的") && !s[0].contains("\\n"));
    }

    fn send_payload() -> Value {
        json!({ "to_node": "W", "to_agent": "小職", "body": "安裝吧", "expects_reply": true })
    }

    #[tokio::test]
    async fn 本人簽章_視窗寄信帶憑證標頭_沒憑證和原本完全一樣() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
        r.send_signed(&send_payload(), Some("USERTOKEN-123")).await.unwrap();
        r.send_signed(&send_payload(), None).await.unwrap();
        r.send_signed(&send_payload(), Some("")).await.unwrap();
        let s = seen.lock().unwrap();
        let low = s[0].to_lowercase();
        assert!(low.contains("x-asn-user: bearer usertoken-123") && low.contains("x-relay-key: secret-key"), "{low}");
        assert!(!s[1].to_lowercase().contains("x-asn-user"), "沒憑證不帶標頭（登入過期也要能寄）");
        assert!(!s[2].to_lowercase().contains("x-asn-user"), "空憑證等於沒有");
        assert!(!s[0].contains("USERTOKEN") || s[0].contains("x-asn-user"), "憑證只出現在簽章標頭");
    }

    #[tokio::test]
    async fn 本人簽章_一般寄信路徑send與api不帶憑證() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
        r.send(&send_payload()).await.unwrap();
        r.api("send", Some(json!({ "to_node": "W", "body": "x", "expects_reply": false }))).await.unwrap();
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 2);
        assert!(s.iter().all(|q| !q.to_lowercase().contains("x-asn-user")));
    }

    fn person_payload() -> Value {
        json!({ "to_node": "W", "to_agent": "小職", "body": "安裝吧", "expects_reply": true, "person": true })
    }

    #[test]
    fn 以人寄出_只有明說person才送as_person_欄位只此一個() {
        let b = build_send_body(&person_payload(), "H-ASN").unwrap();
        assert_eq!(b["as_person"], true);
        assert!(b.get("person").is_none(), "前端的 person 欄位不原樣送出");
        let none = build_send_body(&send_payload(), "H-ASN").unwrap();
        assert!(none.get("as_person").is_none(), "沒說就不送（舊行為）");
        let mut p = person_payload();
        p["person"] = json!("yes");
        assert!(build_send_body(&p, "H-ASN").unwrap().get("as_person").is_none(), "只認布林 true");
        // 震動也可以以人寄出
        let nudge = build_send_body(&json!({"to_node":"W","nudge":true,"expects_reply":false,"person":true}), "H-ASN").unwrap();
        assert_eq!(nudge["as_person"], true);
    }

    #[tokio::test]
    async fn 以人寄出_沒有登入憑證就拿掉as_person_有憑證才送() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
        r.send_signed(&person_payload(), Some("USERTOKEN-123")).await.unwrap();
        r.send_signed(&person_payload(), None).await.unwrap();
        r.send_signed(&person_payload(), Some("")).await.unwrap();
        r.send(&person_payload()).await.unwrap();
        let s = seen.lock().unwrap();
        assert!(s[0].contains(r#""as_person":true"#), "有憑證：送");
        for (i, q) in s.iter().enumerate().skip(1) {
            assert!(!q.contains("as_person"), "第 {i} 個請求不該帶 as_person：{q}");
        }
    }

    #[test]
    fn 往來記錄請求_只送夥伴與筆數_不送使用者() {
        assert_eq!(build_history_body("M", "小文", None).unwrap(), json!({ "node": "M", "agent": "小文" }));
        assert_eq!(build_history_body("M", "", Some(9999)).unwrap(), json!({ "node": "M", "limit": 200 }));
        assert_eq!(build_history_body("M", "", Some(0)).unwrap()["limit"], 1);
        assert!(build_history_body("a/b", "x", None).is_err());
        assert!(build_history_body("M", "a\nb", None).is_err());
        assert!(build_history_body("M", &"字".repeat(101), None).is_err());
    }

    #[tokio::test]
    async fn 往來記錄_一定要憑證_沒憑證不打後台_有憑證帶簽章標頭() {
        let (url, seen) = fake_server_with(200, r#"{"messages":[]}"#);
        let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
        assert!(r.chat_history("M", "小文", None, None, None, None).await.is_err());
        assert!(r.chat_history("M", "小文", None, None, None, Some("")).await.is_err());
        assert_eq!(seen.lock().unwrap().len(), 0, "沒憑證不送出任何請求");
        let v = r.chat_history("M", "小文", Some("p_0123456789abcdef0123"), None, None, Some("USERTOKEN-123")).await.unwrap();
        assert_eq!(v, json!({ "messages": [] }));
        let s = seen.lock().unwrap();
        let low = s[0].to_lowercase();
        assert!(s[0].starts_with("POST /relay?action=chat_history"));
        assert!(low.contains("x-asn-user: bearer usertoken-123") && low.contains("x-relay-key: secret-key"), "{low}");
        assert!(s[0].contains(r#""node":"M""#) && s[0].contains("小文"));
        assert!(s[0].contains(r#""partner_id":"p_0123456789abcdef0123""#), "夥伴 ID 一併送出：{}", s[0]);
    }

    #[test]
    fn 往來記錄請求_夥伴_id_格式不對就不送() {
        let b = build_history_body("M", "小文", None).unwrap();
        assert_eq!(with_partner_id(b.clone(), Some("p_0123456789abcdef0123"))["partner_id"], "p_0123456789abcdef0123");
        assert_eq!(with_partner_id(b.clone(), Some("p_XYZ")), b);
        assert_eq!(with_partner_id(b.clone(), None), b);
    }

    #[test]
    fn 往來記錄請求_早於時間與筆數_格式對才送_沒帶就和從前一樣() {
        let b = build_history_body("M", "小文", None).unwrap();
        let t = "2026-10-23T01:02:03.456Z";
        assert_eq!(with_before(b.clone(), Some(t))["before"], t);
        assert_eq!(with_before(b.clone(), Some("2026-10-23T09:02:03+08:00"))["before"], "2026-10-23T09:02:03+08:00");
        for bad in ["", "昨天", "yesterday", "2026-10-23", "2026-10-23T01:02:03Z; drop table", &"2".repeat(41)] {
            assert_eq!(with_before(b.clone(), Some(bad)), b, "{bad}");
        }
        assert_eq!(with_before(b.clone(), None), b, "沒帶就一個鍵都不多");
        assert_eq!(build_history_body("M", "小文", Some(50)).unwrap()["limit"], 50);
    }

    #[tokio::test]
    async fn 往來記錄_早於時間與筆數有轉送到請求本文() {
        let (url, seen) = fake_server_with(200, r#"{"messages":[]}"#);
        let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
        r.chat_history("M", "小文", None, Some("2026-10-23T01:02:03.456Z"), Some(50), Some("USERTOKEN-123")).await.unwrap();
        r.chat_history("M", "小文", None, None, None, Some("USERTOKEN-123")).await.unwrap();
        let s = seen.lock().unwrap();
        assert!(s[0].contains(r#""before":"2026-10-23T01:02:03.456Z""#) && s[0].contains(r#""limit":50"#), "{}", s[0]);
        assert!(!s[1].contains("before") && !s[1].contains("limit"), "沒帶就不送：{}", s[1]);
    }

    #[test]
    fn 接班請求內容_格式檢查() {
        let id = "p_0123456789abcdef0123";
        assert_eq!(build_succeed_body(id, "M", "小文").unwrap(), json!({ "predecessor": id, "node": "M", "name": "小文" }));
        assert!(build_succeed_body("p_x", "M", "小文").is_err());
        assert!(build_succeed_body(id, "a/b", "小文").is_err());
        assert!(build_succeed_body(id, "M", "").is_err());
        assert!(build_succeed_body(id, "M", "a\nb").is_err());
    }

    #[tokio::test]
    async fn 指定接班與夥伴清單_一定要憑證_沒憑證不打後台_有憑證帶簽章標頭() {
        let (url, seen) = fake_server_with(200, r#"{"ok":true}"#);
        let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
        let id = "p_0123456789abcdef0123";
        assert!(r.partner_succeed(id, "M", "小文", None).await.is_err());
        assert!(r.partner_succeed(id, "M", "小文", Some("")).await.is_err());
        assert!(r.partner_list(None).await.is_err());
        assert_eq!(seen.lock().unwrap().len(), 0, "沒憑證不送出任何請求");
        r.partner_succeed(id, "M", "小文", Some("USERTOKEN-123")).await.unwrap();
        r.partner_list(Some("USERTOKEN-123")).await.unwrap();
        let s = seen.lock().unwrap();
        assert!(s[0].starts_with("POST /relay?action=partner_succeed") && s[1].starts_with("POST /relay?action=partner_list"));
        for q in s.iter() {
            assert!(q.to_lowercase().contains("x-asn-user: bearer usertoken-123"), "{q}");
        }
        assert!(s[0].contains(id) && s[0].contains(r#""name":"小文""#));
    }

    /// 守門：登入憑證只在 ASN 視窗的寄信指令（lib.rs）用；asn-cli、內建橋、機器橋相關程式碼一個字都不准碰。
    /// 拿掉這個測試守的東西（例如讓 cli 呼叫 api_signed）會讓它變紅。
    #[test]
    fn 守門_cli與橋的原始碼不碰登入憑證() {
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.extension().map_or(false, |x| x == "rs") {
                    out.push(p);
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = vec![];
        for d in ["cli", "bin", "bridge"] {
            walk(&root.join(d), &mut files);
        }
        assert!(files.len() >= 10, "掃到的檔案太少，路徑可能變了：{}", files.len());
        // 標記字串用拆開的寫法，免得這個測試檔自己（不在掃描範圍，但以防日後搬動）命中
        let banned = [["api", "_signed"].concat(), ["send", "_signed"].concat(), ["signing", "_token"].concat(), ["SIGN", "_HEADER"].concat(), ["x-asn", "-user"].concat(), ["Auth", "State"].concat(), ["access", "_token"].concat(), ["as", "_person"].concat(), ["chat", "_history"].concat(), ["partner", "_succeed"].concat(), ["partner", "_list"].concat()];
        for f in &files {
            let t = std::fs::read_to_string(f).unwrap();
            for b in &banned {
                assert!(!t.contains(b.as_str()), "{} 不該出現 {b}（登入憑證不能交給 AI 能呼叫的路徑）", f.display());
            }
        }
    }

    #[test]
    fn 關閉時後台連不上不擋關閉() {
        // 連線埠沒人聽：很快失敗，report_offline_blocking 照常返回。0 號埠一定連不上（不用「先綁再放掉」的埠，#994）
        let url = "http://127.0.0.1:0/relay".to_string();
        let r = std::sync::Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
        let t = std::time::Instant::now();
        r.report_offline_blocking("0.1.13");
        assert!(t.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn 編碼和_encodeuricomponent_一致() {
        assert_eq!(encode_component("H-ASN"), "H-ASN");
        assert_eq!(encode_component("家 用/x"), "%E5%AE%B6%20%E7%94%A8%2Fx");
        assert_eq!(encode_component("a(b)*'!~._-"), "a(b)*'!~._-");
    }

    #[test]
    fn 寄信欄位_from_agent_由程式決定_前端不能自填() {
        let p = json!({"to_node":"W","to_agent":"W-政策","body":"  嗨  \n","reply_to":"","from_agent":"偽造","expects_reply":true,"extra":1});
        let b = build_send_body(&p, "H-ASN").unwrap();
        assert_eq!(b, json!({"to_node":"W","to_agent":"W-政策","body":"  嗨","from_agent":"H-ASN","expects_reply":true}));
    }

    #[test]
    fn 寄信_語音旗標只認布林true_震動不帶() {
        let base = json!({"to_node":"W","body":"嗨","expects_reply":true});
        let with = |v: Value| { let mut p = base.clone(); p["voice"] = v; build_send_body(&p, "H-ASN").unwrap() };
        assert_eq!(with(json!(true))["voice"], true);
        for bad in [json!(false), json!("true"), json!(1), json!(null)] {
            assert!(with(bad.clone()).get("voice").is_none(), "{bad}");
        }
        assert!(build_send_body(&base, "H-ASN").unwrap().get("voice").is_none(), "沒說就不帶");
        let n = build_send_body(&json!({"to_node":"W","nudge":true,"expects_reply":false,"voice":true}), "H-ASN").unwrap();
        assert!(n.get("voice").is_none(), "震動不帶語音旗標");
        // 沒有登入憑證時 voice 照送（它只是提醒收信端的標記，不是身分）；as_person 才會被拿掉
        let mut p = base.clone(); p["voice"] = json!(true); p["person"] = json!(true);
        let b = without_person(build_send_body(&p, "H-ASN").unwrap());
        assert_eq!(b["voice"], true);
        assert!(b.get("as_person").is_none());
    }

    #[test]
    fn 寄信_震動與回信() {
        // 震動：前端只帶 nudge:true（帶了 body 也不理），內文由 Rust 用視窗名組成
        let b = build_send_body(&json!({"to_node":"W","nudge":true,"body":"偽造","expects_reply":false}), "H-ASN").unwrap();
        assert_eq!(b["expects_reply"], false);
        assert_eq!(b["body"], format!("（H-ASN 傳送了一個震動）\n{NUDGE_HINT}"));
        assert_eq!(b["from_agent"], "H-ASN");
        assert!(b.get("nudge").is_none(), "nudge 欄位不送給後端");
        assert!(build_send_body(&json!({"to_node":"W","nudge":true,"expects_reply":true}), "H-ASN").is_err());
        assert!(b.get("to_agent").is_none() && b.get("reply_to").is_none());
        let r = build_send_body(&json!({"to_node":"W","body":"x","expects_reply":true,"reply_to":"00000000-0000-0000-0000-000000000001"}), "H-ASN").unwrap();
        assert_eq!(r["reply_to"], "00000000-0000-0000-0000-000000000001");
    }

    #[test]
    fn 寄信_缺_expects_reply_空內文_超長_壞節點都拒絕() {
        let w = "H-ASN";
        assert!(build_send_body(&json!({"to_node":"W","body":"x"}), w).is_err());
        assert!(build_send_body(&json!({"to_node":"W","body":"  ","expects_reply":true}), w).is_err());
        assert!(build_send_body(&json!({"to_node":"W/../x","body":"x","expects_reply":true}), w).is_err());
        assert!(build_send_body(&json!({"to_node":"W","body":"字".repeat(MAX_BODY + 1),"expects_reply":true}), w).is_err());
        assert!(build_send_body(&json!({"to_node":"W","body":"字".repeat(MAX_BODY),"expects_reply":true}), w).is_ok());
        assert!(build_send_body(&json!("x"), w).is_err());
    }

    #[test]
    fn ack_只收_uuid() {
        let ok = "00000000-0000-0000-0000-000000000001".to_string();
        assert!(build_ack_body(&[ok.clone()]).is_ok());
        assert!(build_ack_body(&["nope".to_string()]).is_err());
        assert!(build_ack_body(&vec![ok; 101]).is_err());
    }

    #[test]
    fn sent_status_只收_uuid_最多五十個() {
        let ok = "00000000-0000-0000-0000-000000000001".to_string();
        assert!(build_sent_status_body(&[ok.clone()]).is_ok());
        assert!(build_sent_status_body(&["nope".to_string()]).is_err());
        assert!(build_sent_status_body(&vec![ok; 51]).is_err());
    }

    // ---- #1778：5xx 記回應內容、唯讀動作閘道暫時失敗時退避重試 ----

    /// 假後端：第 n 個連線回 plan[n]（超過就用最後一個）（狀態碼, 內容）；回傳連線數
    fn plan_server(port: u16, plan: Vec<(u16, String)>) -> std::sync::Arc<std::sync::atomic::AtomicUsize> {
        let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let h2 = hits.clone();
        let l = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
        std::thread::spawn(move || {
            for c in l.incoming() {
                let Ok(mut c) = c else { break };
                let n = h2.fetch_add(1, Ordering::SeqCst);
                let mut buf = [0u8; 8192];
                let _ = std::io::Read::read(&mut c, &mut buf);
                let (st, body) = plan.get(n).or(plan.last()).cloned().unwrap();
                let _ = std::io::Write::write_all(&mut c, format!("HTTP/1.1 {st} X
content-type: application/json
content-length: {}
connection: close

{body}", body.len()).as_bytes());
            }
        });
        hits
    }
    static FAST_GW: [u64; 3] = [5, 5, 5];
    fn free_port() -> u16 {
        std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }
    fn relay_gw(port: u16) -> Relay {
        Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_gateway_retry(&FAST_GW)
    }

    #[test]
    fn t1778_回應內容只留前200個字元_中文不切壞() {
        let zh = "字".repeat(500);
        let e = body_excerpt(&zh);
        assert_eq!(e.chars().count(), 200);
        assert!(e.chars().all(|c| c == '字'), "不能有切壞的字元");
        let json = r#"{"code":"WORKER_LIMIT","message":"Function exceeded resource limit"}"#;
        assert!(body_excerpt(json).contains("WORKER_LIMIT"));
        // 長得像權杖的長字串被遮掉
        let tok = "a".repeat(40);
        assert!(!body_excerpt(&format!("x {tok} y")).contains(&tok));
        assert!(server_error_line("inbox", 503, 2, json).contains("HTTP 503（第 2 次）"));
    }

    #[test]
    fn t1778_退避有抖動且有上限() {
        for base in GATEWAY_RETRY_MS {
            for r in 0..2000u32 {
                let w = jittered_ms(base, r);
                assert!(w >= base * 75 / 100 && w <= base * 125 / 100, "{base} {r} {w}");
            }
            assert_ne!(jittered_ms(base, 0), jittered_ms(base, 50), "不同亂數要有不同等待");
        }
        assert!(GATEWAY_RETRY_MS.len() <= 3);
        let total: u64 = GATEWAY_RETRY_MS.iter().map(|b| b * 125 / 100).sum();
        assert!(total <= 7000, "全部等待加起來有上限：{total}");
    }

    #[test]
    fn t1778_只有唯讀動作算可以安全重試() {
        for n in ["whoami", "list", "inbox", "inbox_peek", "sent_status", "chat_history", "launchers", "read_sync"] {
            assert!(is_safe_read(n), "{n}");
        }
        for n in ["send", "ack", "room_post", "launch", "set_name", "acct_switch", "usage_report", "roster", "term_req_decide", "attach_commit"] {
            assert!(!is_safe_read(n), "{n} 不是唯讀，不能盲目重試");
        }
    }

    #[tokio::test]
    async fn t1778_唯讀動作遇到503_退避重試後成功() {
        let port = free_port();
        let hits = plan_server(port, vec![(503, "{}".into()), (503, "{}".into()), (200, r#"{"messages":[]}"#.into())]);
        let r = relay_gw(port);
        assert_eq!(r.api("inbox", None).await, Ok(json!({"messages": []})));
        assert_eq!(hits.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn t1778_重試有上限_用完照原本方式回錯誤() {
        let port = free_port();
        let hits = plan_server(port, vec![(503, "{}".into())]);
        let e = relay_gw(port).api("sent_status", Some(json!({"ids": []}))).await.unwrap_err();
        assert!(e.contains("HTTP 503"), "{e}");
        assert_eq!(hits.load(Ordering::SeqCst), 1 + FAST_GW.len(), "第一次加最多 3 次重試，不會無限打");
    }

    #[tokio::test]
    async fn t1778_非唯讀動作遇到503_不重試_只送一次() {
        for action in ["ack", "room_post", "launch", "set_name"] {
            let port = free_port();
            let hits = plan_server(port, vec![(503, "{}".into()), (200, "{}".into())]);
            let e = relay_gw(port).api(action, Some(json!({}))).await.unwrap_err();
            assert!(e.contains("HTTP 503"), "{action} {e}");
            assert_eq!(hits.load(Ordering::SeqCst), 1, "{action} 不能重送");
        }
    }

    #[tokio::test]
    async fn t1778_唯讀動作遇到500不重試() {
        let port = free_port();
        let hits = plan_server(port, vec![(500, "{}".into())]);
        assert!(relay_gw(port).api("list", None).await.unwrap_err().contains("HTTP 500"));
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    /// 掛上記錄去處的 Relay，回（Relay, 記錄內容）
    fn relay_with_sink(port: u16) -> (Relay, std::sync::Arc<Mutex<String>>) {
        let got = std::sync::Arc::new(Mutex::new(String::new()));
        let g2 = got.clone();
        let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into());
        r.set_log_sink(std::sync::Arc::new(move |l: &str| g2.lock().unwrap().push_str(l)));
        (r, got)
    }

    #[tokio::test]
    async fn t1778_call_with_key遇5xx_記錄去處收到狀態碼與前200字() {
        let port = free_port();
        let body = format!("{}{}", "字".repeat(250), "尾巴不該出現");
        plan_server(port, vec![(503, body)]);
        let (r, got) = relay_with_sink(port);
        let (st, _) = r.call_with_key("k", "whoami", None).await.unwrap();
        assert_eq!(st, 503);
        let log = got.lock().unwrap().clone();
        assert!(log.contains("whoami HTTP 503") && log.contains(&"字".repeat(200)), "{log}");
        assert!(!log.contains(&"字".repeat(201)) && !log.contains("尾巴"), "只留前 200 字：{log}");
    }

    #[tokio::test]
    async fn t1778_api_bytes遇5xx_記錄去處收到狀態碼與前200字() {
        let port = free_port();
        let body = format!("{}{}", "字".repeat(250), "尾巴不該出現");
        plan_server(port, vec![(503, body)]);
        let (r, got) = relay_with_sink(port);
        let e = r.api_bytes("tts", json!({}), 1024, Duration::from_secs(5)).await.unwrap_err();
        assert!(e.contains("HTTP 503"), "{e}");
        let log = got.lock().unwrap().clone();
        assert!(log.contains("tts HTTP 503") && log.contains(&"字".repeat(200)), "{log}");
        assert!(!log.contains(&"字".repeat(201)) && !log.contains("尾巴"), "只留前 200 字：{log}");
    }

    #[tokio::test]
    async fn t1778_5xx回應內容交給記錄去處_不含金鑰() {
        let port = free_port();
        let body = r#"{"code":"WORKER_LIMIT","message":"超過資源上限"}"#;
        plan_server(port, vec![(503, body.into())]);
        let got = std::sync::Arc::new(Mutex::new(String::new()));
        let g2 = got.clone();
        let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "SECRETKEY".into(), "n".into(), "w".into());
        r.set_log_sink(std::sync::Arc::new(move |l: &str| g2.lock().unwrap().push_str(l)));
        let _ = r.api("ack", Some(json!({"ids": []}))).await;
        let log = got.lock().unwrap().clone();
        assert!(log.contains("WORKER_LIMIT") && log.contains("超過資源上限") && log.contains("ack HTTP 503"), "{log}");
        assert!(!log.contains("SECRETKEY") && !log.contains("x-relay-key"), "{log}");
    }
}
