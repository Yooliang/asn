use super::{read_mod_status, valid_sid, MOD_ENDED_DETAIL, MOD_STATUS_MAX_BYTES};
use serde_json::Value;
use std::path::Path;

pub const TYPED_MAIL_MOD_MIN: [u64; 3] = [0, 3, 16];

pub const SUBMIT_MOD_MIN: [u64; 3] = [0, 3, 20];

pub fn mod_takes_typed_mail(dir: &Path, sid: &str, now_ms: u64) -> bool {
    mod_takes_mail_at(dir, sid, now_ms, &TYPED_MAIL_MOD_MIN)
}

pub fn mod_takes_submit(dir: &Path, sid: &str, now_ms: u64) -> bool {
    mod_takes_mail_at(dir, sid, now_ms, &SUBMIT_MOD_MIN)
}

pub fn mod_live_state(dir: &Path, sid: &str) -> Option<(String, Option<String>)> {
    if !valid_sid(sid) {
        return None;
    }
    let path = dir.join(format!("{sid}.json"));
    if std::fs::metadata(&path).ok()?.len() > MOD_STATUS_MAX_BYTES {
        return None;
    }
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
    if v.get("sessionId").and_then(Value::as_str) != Some(sid) || v.get("detail").and_then(Value::as_str).map(str::trim) == Some(MOD_ENDED_DETAIL) {
        return None;
    }
    let state = v.get("state").and_then(Value::as_str).unwrap_or("").to_string();
    let control = v.get("control").and_then(|c| c.get("id")).and_then(Value::as_str).map(str::to_string);
    Some((state, control))
}

fn mod_takes_mail_at(dir: &Path, sid: &str, now_ms: u64, min: &[u64; 3]) -> bool {
    if !valid_sid(sid) {
        return false;
    }
    let path = dir.join(format!("{sid}.json"));
    if read_mod_status(&path, sid, now_ms).is_none() {
        return false;
    }
    let Some(v) = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return false };
    if v.get("state").and_then(Value::as_str) == Some("waiting_user") || v.get("waitingTool").is_some() {
        return false;
    }
    v.get("plugin")
        .and_then(Value::as_str)
        .and_then(|p| p.strip_prefix("asn@"))
        .and_then(|p| p.split('.').map(|n| n.parse::<u64>().ok()).collect::<Option<Vec<u64>>>())
        .is_some_and(|v| v.as_slice() >= min.as_slice())
}

pub fn mod_control_result(dir: &Path, sid: &str, id: &str) -> Option<(bool, String)> {
    if !valid_sid(sid) {
        return None;
    }
    let path = dir.join(format!("{sid}.json"));
    if std::fs::metadata(&path).ok()?.len() > MOD_STATUS_MAX_BYTES {
        return None;
    }
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
    let c = v.get("control").filter(|c| c.get("id").and_then(Value::as_str) == Some(id))?;
    Some((c.get("ok").and_then(Value::as_bool).unwrap_or(false), c.get("detail").and_then(Value::as_str).unwrap_or("").to_string()))
}
