use super::*;

pub const PAIR_ACTIONS: [&str; 5] = ["pair_open", "room_read", "room_post", "room_delivered", "room_ack"];
pub const PAIR_ACK_MAX: usize = 100;
const SEQ_MAX: u64 = 999_999_999_999_999;

pub fn valid_pair_room(s: &str) -> bool {
    s.len() == 23 && s.starts_with("dm-") && s[3..].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn seq_field(o: &serde_json::Map<String, Value>, key: &str) -> Result<Option<u64>, String> {
    match o.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_u64().filter(|n| *n <= SEQ_MAX).map(Some).ok_or_else(|| "訊息序號格式不對".to_string()),
    }
}

fn flag(o: &serde_json::Map<String, Value>, key: &str) -> Result<bool, String> {
    match o.get(key) {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err("欄位格式不對".into()),
    }
}

fn open_body(o: &serde_json::Map<String, Value>) -> Result<Value, String> {
    let partner = o.get("partner_id").and_then(Value::as_str);
    let node = o.get("node").and_then(Value::as_str);
    match (partner, node) {
        (Some(p), None) if valid_partner_id(p) => Ok(json!({ "partner_id": p })),
        (None, Some(n)) if valid_room_id(n) => match o.get("agent") {
            None | Some(Value::Null) => Ok(json!({ "node": n })),
            Some(Value::String(g)) if g.is_empty() => Ok(json!({ "node": n })),
            Some(Value::String(g)) if super::builders::valid_room_agent(g) => Ok(json!({ "node": n, "agent": g })),
            Some(_) => Err("視窗名格式不對".into()),
        },
        _ => Err("對象要給夥伴代號或設備代號其中一個".into()),
    }
}

pub fn build_pair_body(action: &str, raw: &Value, screen: &str) -> Result<Value, String> {
    if !PAIR_ACTIONS.contains(&action) {
        return Err("不認得的兩人對話動作".into());
    }
    let o = raw.as_object().ok_or("兩人對話的內容格式不對")?;
    if action == "pair_open" {
        return open_body(o);
    }
    let room = o.get("room").and_then(Value::as_str).unwrap_or("");
    if !valid_pair_room(room) {
        return Err("兩人對話代號格式不對".into());
    }
    let mut b = json!({ "room": room });
    match action {
        "room_read" => {
            if let Some(s) = seq_field(o, "since")? {
                b["since"] = json!(s);
            }
            b["limit"] = json!(seq_field(o, "limit")?.unwrap_or(50).clamp(1, 200));
            b["mark"] = json!(flag(o, "mark")?);
            if flag(o, "tail")? {
                b["tail"] = json!(true);
            }
        }
        "room_post" => {
            let nudge = flag(o, "nudge")?;
            if nudge && o.get("expects_reply").and_then(Value::as_bool) == Some(true) {
                return Err(super::bodies::NUDGE_NO_REPLY.into());
            }
            let nudged = super::bodies::nudge_text(screen);
            let body = if nudge { nudged.as_str() } else { o.get("body").and_then(Value::as_str).unwrap_or("") };
            if body.trim().is_empty() || body.chars().count() > 20_000 {
                return Err("訊息要 1 到 20000 字".into());
            }
            b["body"] = json!(body);
            if let Some(n) = seq_field(o, "reply_to")?.filter(|n| *n > 0) {
                b["reply_to"] = json!(n);
            }
            match o.get("expects_reply") {
                None | Some(Value::Null) => {}
                Some(Value::Bool(v)) => b["expects_reply"] = json!(v),
                Some(_) => return Err("欄位格式不對".into()),
            }
            if flag(o, "voice")? {
                b["voice"] = json!(true);
            }
            match o.get("client_id") {
                None | Some(Value::Null) => {}
                Some(Value::String(id)) if super::builders::is_uuid_str(id) => b["client_id"] = json!(id),
                Some(_) => return Err("訊息代碼格式不對".into()),
            }
        }
        "room_delivered" => {
            b["upto"] = json!(seq_field(o, "upto")?.ok_or("要帶收到哪一則")?);
        }
        _ => {
            let seqs = match o.get("seqs") {
                None | Some(Value::Null) => Vec::new(),
                Some(Value::Array(a)) if a.len() <= PAIR_ACK_MAX => a.iter().map(|v| v.as_u64().filter(|n| (1..=SEQ_MAX).contains(n)).ok_or("訊息序號格式不對")).collect::<Result<Vec<_>, _>>()?,
                Some(_) => return Err(format!("一次最多確認 {PAIR_ACK_MAX} 則")),
            };
            let upto = seq_field(o, "upto")?;
            if seqs.is_empty() && upto.is_none() {
                return Err("要帶處理完的訊息".into());
            }
            b["seqs"] = json!(seqs);
            if let Some(u) = upto {
                b["upto"] = json!(u);
            }
        }
    }
    Ok(b)
}
