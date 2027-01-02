//! 請求本文的組法（開窗、夥伴操作、已讀、帳號、許可、群組）與它們用的檢查。
use super::*;

/// 視窗名：英數、連字號、中文，1～`PARTNER_NAME_MAX` 字，不能以連字號開頭（與後台、機器橋同一條規則）
pub fn valid_launch_name(s: &str) -> bool {
    let ok = |c: char, first: bool| c.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(&c) || (!first && c == '-');
    let n = s.chars().count();
    (1..=PARTNER_NAME_MAX).contains(&n) && s.chars().enumerate().all(|(i, c)| ok(c, i == 0))
}

/// 開夥伴、改名的名字不合規則時給人看的話
pub(super) const LAUNCH_NAME_HINT: &str = concat!("名字只能用英數、連字號、中文，1～", partner_name_max!(), " 字，不能以連字號開頭");

/// 工作資料夾路徑最多幾個字元（與後台 parseLaunch、資料庫 asn_relay_set_launcher 同一個數字）；本機加資料夾也用它擋（launch/cwds.rs）
pub const LAUNCH_CWD_MAX_CHARS: usize = 260;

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
    if cwd.is_empty() || cwd.chars().count() > LAUNCH_CWD_MAX_CHARS || cwd.chars().any(|c| c.is_control()) {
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
    if let Some(c) = client_id_of(o) {
        body["client_id"] = json!(c);
    }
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
pub(super) fn launch_pi_fields(o: &serde_json::Map<String, Value>) -> Result<Option<(&str, &str)>, String> {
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
pub(super) fn launch_model_field(o: &serde_json::Map<String, Value>) -> Result<Option<&str>, String> {
    match o.get("model") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if crate::model_id::valid_model_id(s) => Ok(Some(s.as_str())),
        Some(_) => Err("型號格式不對".into()),
    }
}

pub(super) fn is_uuid_str(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36 && b.iter().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { *c == b'-' } else { c.is_ascii_hexdigit() })
}

pub(crate) fn with_press_id(mut body: Value, id: Option<&str>) -> Value {
    if let Some(c) = id.filter(|c| is_uuid_str(c)) {
        body["client_id"] = json!(c);
    }
    body
}

fn client_id_of(o: &serde_json::Map<String, Value>) -> Option<&str> {
    o.get("client_id").and_then(Value::as_str).filter(|c| is_uuid_str(c))
}

pub fn build_launchers_body(ids: Option<&[String]>) -> Result<Value, String> {
    match ids {
        None => Ok(json!({})),
        Some(l) if l.len() <= 20 && l.iter().all(|i| is_uuid_str(i)) => Ok(json!({ "ids": l })),
        Some(_) => Err("要查的開窗紀錄格式不對".into()),
    }
}

pub fn build_launch_cancel_body(id: &str) -> Result<Value, String> {
    if is_uuid_str(id) { Ok(json!({ "id": id })) } else { Err("這次開窗的紀錄格式不對".into()) }
}

pub const PARTNER_OPS: [&str; 10] = ["info", "rename", "model", "close", "handover", "resume", "restart", "remove", "interrupt", "new_chat"];

fn valid_effort_str(e: &str) -> bool {
    (1..=16).contains(&e.len()) && e.bytes().all(|b| b.is_ascii_lowercase())
}

fn partner_id_field(o: &serde_json::Map<String, Value>) -> Result<Option<&str>, String> {
    match o.get("partner_id") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s.is_empty() => Ok(None),
        Some(Value::String(s)) if valid_partner_id(s) => Ok(Some(s.as_str())),
        Some(_) => Err("夥伴代號格式不對".into()),
    }
}

pub fn build_partner_op_body(raw: &Value) -> Result<Value, String> {
    let o = raw.as_object().ok_or("管理視窗的內容格式不對")?;
    let s = |k: &str| o.get(k).and_then(Value::as_str);
    let node = s("node").unwrap_or("");
    if !crate::identity::valid_id(node) {
        return Err(format!("電腦代號格式不對：{node}"));
    }
    let pid = partner_id_field(o)?;
    // 名字沒帶、null、空字串＝沒有；帶了就一定要合格（有代號時也一樣，不合格不能悄悄丟掉）
    let name = match o.get("name") {
        None | Some(Value::Null) => None,
        Some(Value::String(n)) if n.is_empty() => None,
        Some(Value::String(n)) if n.chars().count() <= 80 && !n.chars().any(|c| c.is_control()) => Some(n.as_str()),
        Some(_) => return Err("視窗名字不對".into()),
    };
    if pid.is_none() && name.is_none() {
        return Err("視窗名字不對".into());
    }
    let op = s("op").unwrap_or("");
    if !PARTNER_OPS.contains(&op) {
        return Err("不認得這個操作".into());
    }
    let mut b = json!({ "node": node, "op": op });
    if let Some(p) = pid {
        b["partner_id"] = json!(p);
    }
    if let Some(n) = name {
        b["name"] = json!(n);
    }
    if let Some(c) = client_id_of(o) {
        b["client_id"] = json!(c);
    }
    match op {
        "rename" => {
            let n = s("new_name").unwrap_or("");
            if !valid_launch_name(n) {
                return Err(LAUNCH_NAME_HINT.into());
            }
            b["new_name"] = json!(n);
        }
        "model" => {
            let (m, effort) = (s("model").unwrap_or(""), s("effort").unwrap_or(""));
            if !effort.is_empty() && !valid_effort_str(effort) {
                return Err(crate::i18n::text("zh-Hant", "partner.op_bad_effort", &[]));
            }
            if !(m.is_empty() && !effort.is_empty()) && !crate::model_id::valid_model_id(m) {
                return Err("模型名稱不對".into());
            }
            if !m.is_empty() {
                b["model"] = json!(m);
            }
            if !effort.is_empty() {
                b["effort"] = json!(effort);
            }
        }
        "handover" => {
            match o.get("note") {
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
            }
            if o.get("with_handoff") == Some(&json!(true)) {
                b["with_handoff"] = json!(true);
            }
        }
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
    let pid = partner_id_field(o)?;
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

/// 重新起算用量的內容（#2731）：只留 node 與夥伴代號，兩個都要有、格式與封存一樣嚴；其餘一律丟掉。
/// 這個動作只認夥伴代號：沒帶、null、空字串一律回錯，不能退回用名字認人。格式不對在打後台之前就回錯
pub fn build_partner_usage_since_body(raw: &Value) -> Result<Value, String> {
    let o = raw.as_object().ok_or("重新起算的內容格式不對")?;
    let node = o.get("node").and_then(Value::as_str).unwrap_or("");
    if !crate::identity::valid_id(node) {
        return Err(format!("電腦代號格式不對：{node}"));
    }
    let pid = partner_id_field(o)?.ok_or("夥伴代號格式不對")?;
    Ok(json!({ "node": node, "partner_id": pid }))
}

/// 切換帳號用的設備代號檢查（與 acct_remote.rs、後台同一條規則：identity::valid_id）與 email 檢查
pub(super) use crate::identity::valid_id as acct_node_ok;

/// email 正規化：去頭尾空白、轉小寫；必須剛好一個 `@`、兩邊都有字、3～120 字，不含空白、控制字元或檔名禁用字元。
/// 不合格回 None（帳號庫的 `claude_accounts::normalize_email` 也用這一支；這裡各平台都編）
pub(crate) fn acct_email(s: &str) -> Option<String> {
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

pub fn build_acct_ask_body(node: &str) -> Result<Value, String> {
    let mut body = build_acct_list_body(node)?;
    body["ask"] = json!(true);
    Ok(body)
}

const PHONE_SWITCH_VENDORS: [&str; 4] = ["claude", "grok", "codex", "minimax"];

pub fn build_acct_switch_body(node: &str, vendor: &str, email: &str, client_id: Option<&str>) -> Result<Value, String> {
    if !acct_node_ok(node) {
        return Err("設備代號不對".into());
    }
    if !PHONE_SWITCH_VENDORS.contains(&vendor) {
        return Err(crate::i18n::text("zh-Hant", "account.no_switch_here", &[]));
    }
    let email = acct_email(email).ok_or("email 格式不對")?;
    Ok(with_press_id(json!({ "node": node, "vendor": vendor, "email": email }), client_id))
}

fn uuid_ids_body(ids: &[String], err: &str) -> Result<Value, String> {
    if (1..=20).contains(&ids.len()) && ids.iter().all(|i| is_uuid_str(i)) {
        Ok(json!({ "ids": ids }))
    } else {
        Err(err.into())
    }
}

pub fn build_acct_status_body(ids: &[String]) -> Result<Value, String> {
    uuid_ids_body(ids, "要查的切換帳號紀錄格式不對")
}

pub fn build_acct_cancel_body(id: &str) -> Result<Value, String> {
    if !is_uuid_str(id) {
        return Err("這次切換帳號的紀錄格式不對".into());
    }
    Ok(json!({ "id": id }))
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
    uuid_ids_body(ids, "要查的操作紀錄格式不對")
}

pub fn valid_room_id(s: &str) -> bool {
    crate::identity::valid_id(s)
}

/// 視窗代發的視窗名：不含「~」、不含控制字元、最多 60 字
pub(super) fn valid_room_agent(s: &str) -> bool {
    s.chars().count() <= 60 && !s.contains('~') && !s.chars().any(|c| c.is_control())
}

pub fn build_room_read_action(room: &str, agent: Option<&str>, since: u64, limit: Option<u64>, mark: bool, held_to: Option<u64>) -> Result<String, String> {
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
    if let Some(to) = held_to.filter(|to| *to > 0) {
        a.push_str(&format!("&held_to={to}"));
    }
    Ok(a)
}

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
    if let Some(n) = o.get("reply_to").and_then(Value::as_u64).filter(|n| (1..1_000_000_000_000_000).contains(n)) {
        b["reply_to"] = json!(n);
    }
    if let Some(c) = o.get("client_id").and_then(Value::as_str).filter(|c| is_uuid_str(c)) {
        b["client_id"] = json!(c);
    }
    Ok(b)
}

/// 系統告警（#2440）的請求內容：只放行 room、code、signal、program、detail 五個欄位（後台也只看這五個）。
/// 沒有的欄位送 null；不收時間（時間由後台寫入時決定），也不收告警檔的任何原文
pub fn system_alert_body(room: &str, code: &str, signal: Option<&str>, program: &str, detail: Option<&str>) -> Value {
    json!({ "room": room, "code": code, "signal": signal, "program": program, "detail": detail })
}

pub const GROUP_CARDS_MAX: u64 = 99;

pub const GROUP_CARD_FIND_MAX: usize = 40;

pub const GROUP_ACTIONS: [&str; 21] = [
    "group_create", "group_invite_create", "group_invite_revoke", "group_invite_preview", "group_invite_accept",
    "group_upgrade", "group_leave", "group_ai_add", "group_ai_remove", "group_allow_others", "group_confirm_decide", "group_confirm_list",
    "group_rename", "group_note_list", "group_card_grant", "group_card_default_set", "group_card_empty_list", "group_card_find",
    "group_member_remove", "group_card_submit", "group_member_update",
];

pub fn valid_invite_code(s: &str) -> bool {
    (16..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn new_group_id(s: &str) -> bool {
    s.len() == 13 && s.starts_with('g') && s[1..].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(super) fn valid_window_key(k: &str) -> bool {
    let n = k.chars().count();
    (3..=120).contains(&n) && k.matches('~').count() == 1 && !k.starts_with('~') && !k.ends_with('~') && !k.chars().any(|c| c.is_control())
}

pub(super) fn window_keys(v: Option<&Value>, min: usize, max: usize) -> Result<Vec<String>, String> {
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

pub(super) fn group_room(o: &serde_json::Map<String, Value>) -> Result<&str, String> {
    o.get("room").and_then(Value::as_str).filter(|r| valid_room_id(r)).ok_or_else(|| "群組代號格式不對".to_string())
}

pub(super) fn group_node_agent(o: &serde_json::Map<String, Value>, b: &mut Value) -> Result<(), String> {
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

pub(super) fn group_seed(o: &serde_json::Map<String, Value>, b: &mut Value) -> Result<(), String> {
    if let Some(s) = o.get("seed").filter(|s| !s.is_null()) {
        let n = s.as_u64().filter(|n| *n <= 50).ok_or("複製的訊息數要在 0 到 50 之間")?;
        b["seed"] = json!(n);
    }
    Ok(())
}

fn group_name(v: &Value) -> Option<&str> {
    v.as_str().map(str::trim).filter(|n| !n.is_empty() && n.chars().count() <= 60 && crate::one_line::is_one_line(n))
}

pub fn build_group_body(action: &str, raw: &Value) -> Result<Value, String> {
    if !GROUP_ACTIONS.contains(&action) {
        return Err("不認得的群組動作".into());
    }
    let o = raw.as_object().ok_or("群組動作的內容格式不對")?;
    let uuid = |k: &str| o.get(k).and_then(Value::as_str).filter(|v| is_uuid_str(v)).map(String::from).ok_or_else(|| "編號格式不對".to_string());
    let mut b = json!({});
    match action {
        "group_create" => {
            b["name"] = json!(o.get("name").and_then(group_name).ok_or("群組名稱要 1 到 60 字")?);
            b["ai"] = json!(window_keys(o.get("ai"), 0, 20)?);
            if let Some(id) = o.get("id").and_then(Value::as_str).filter(|v| new_group_id(v)) {
                b["id"] = json!(id);
            }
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
            match o.get("ai_note") {
                None | Some(Value::Null) => {}
                Some(Value::String(n)) => b["ai_note"] = json!(n),
                Some(_) => return Err("身分備註格式不對".into()),
            }
            match o.get("consent") {
                None | Some(Value::Null) => {}
                Some(Value::Bool(c)) => b["consent"] = json!(c),
                Some(_) => return Err("額度同意格式不對".into()),
            }
            for k in ["ask_cards", "exec_cards"] {
                match o.get(k) {
                    None | Some(Value::Null) => {}
                    Some(v) => b[k] = json!(v.as_u64().filter(|n| *n <= GROUP_CARDS_MAX).ok_or("卡片張數要是 0 以上、不超過卡片上限的整數，請改小一點再送。")?),
                }
            }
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
                b["name"] = json!(group_name(n).ok_or("群組名稱要 1 到 60 字")?);
            }
        }
        "group_leave" | "group_confirm_list" | "group_note_list" => b["room"] = json!(group_room(o)?),
        "group_card_grant" => {
            b["room"] = json!(group_room(o)?);
            let m = o.get("member").and_then(Value::as_str)
                .filter(|m| m.strip_prefix("~u:").or_else(|| m.strip_prefix("x:")).is_some_and(is_uuid_str))
                .ok_or("成員格式不對")?;
            b["member"] = json!(m);
            b["ai"] = json!(o.get("ai").and_then(Value::as_str).filter(|a| valid_partner_id(a)).ok_or("夥伴格式不對")?);
            b["kind"] = json!(o.get("kind").and_then(Value::as_str).filter(|k| matches!(*k, "ask" | "exec")).ok_or("卡片種類不對")?);
            let set = match o.get("set") {
                None | Some(Value::Null) => false,
                Some(v) => v.as_bool().ok_or("補卡方式不對")?,
            };
            let n = o.get("count").and_then(Value::as_u64).filter(|n| *n >= u64::from(!set) && *n <= GROUP_CARDS_MAX).ok_or("補卡張數要是 1 以上、不超過卡片上限的整數，請改小一點再補。")?;
            b["count"] = json!(n);
            b["set"] = json!(set);
            if o.get("client_id").is_some_and(|v| !v.is_null()) {
                b["client_id"] = json!(uuid("client_id")?);
            }
        }
        "group_card_empty_list" => {}
        "group_card_default_set" => {
            for k in ["ask", "exec"] {
                b[k] = json!(o.get(k).and_then(Value::as_u64).filter(|n| *n <= GROUP_CARDS_MAX).ok_or("預設張數不對")?);
            }
        }
        "group_card_find" => {
            let q = o.get("q").and_then(Value::as_str).map(str::trim)
                .filter(|q| !q.is_empty() && q.chars().count() <= GROUP_CARD_FIND_MAX && !q.chars().any(char::is_control))
                .ok_or("要找的名字太長了，請改短一點再找。")?;
            b["q"] = json!(q);
        }
        "group_member_remove" => {
            b["room"] = json!(group_room(o)?);
            let m = o.get("member").and_then(Value::as_str).filter(|m| m.strip_prefix("x:").is_some_and(is_uuid_str)).ok_or("成員格式不對")?;
            b["member"] = json!(m);
        }
        "group_member_update" => {
            b["room"] = json!(group_room(o)?);
            let m = o.get("member").and_then(Value::as_str).filter(|m| m.strip_prefix("x:").is_some_and(is_uuid_str)).ok_or("成員格式不對")?;
            b["member"] = json!(m);
            b["ai_note"] = match o.get("ai_note") {
                Some(Value::Null) => Value::Null,
                Some(Value::String(n)) if n.chars().count() <= 50 && !n.chars().any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')) => json!(n),
                _ => return Err("身分備註要 50 字以內、不能有換行".into()),
            };
        }
        "group_rename" => {
            b["room"] = json!(group_room(o)?);
            b["name"] = json!(o.get("name").and_then(group_name).ok_or("群組名稱要 1 到 60 字")?);
        }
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
        "group_card_submit" => {
            b["room"] = json!(group_room(o)?);
            b["id"] = json!(uuid("id")?);
            b["submit"] = json!(o.get("submit").and_then(Value::as_bool).ok_or("缺少送出或先不要")?);
        }
        _ => return Err("不認得的群組動作".into()),
    }
    Ok(b)
}
