use crate::device_id::PickGate;
use serde_json::{json, Value};
use std::path::Path;

pub fn challenge(dir: &Path, node: &str) -> Result<Value, String> {
    let prep = crate::device_id::live::pick_prepare(dir, node, crate::auth::now_ms(), crate::known_pick::options_for)?.ok_or_else(|| "not_ready".to_string())?;
    match prep.gate {
        PickGate::Blocked => Ok(json!({ "state": "blocked" })),
        PickGate::Locked { minutes } => Ok(json!({ "state": "locked", "minutes": minutes })),
        PickGate::Open => {
            let id = crate::known_pick::issue(node, &prep.sign_pub, prep.answer)?;
            let name = crate::device_id::live::local_name(dir, node)?.unwrap_or_default();
            Ok(json!({ "state": "ok", "id": id, "options": prep.options, "name": name }))
        }
    }
}

#[cfg(desktop)]
pub fn node_of(id: &str) -> Option<String> {
    crate::known_pick::node_of(id)
}

pub fn answer(dir: &Path, id: &str, pick: i64) -> Result<String, String> {
    let Some(node) = crate::known_pick::node_of(id) else { return Ok("expired".to_string()) };
    match crate::device_id::live::pick_gate(dir, &node, crate::auth::now_ms())? {
        None => return Ok("expired".to_string()),
        Some(PickGate::Blocked) => return Ok("blocked".to_string()),
        Some(PickGate::Locked { .. }) => return Ok("locked".to_string()),
        Some(PickGate::Open) => {}
    }
    let out = crate::known_pick::answer(id, pick);
    match out {
        crate::known_pick::Outcome::Wrong => {
            let now = crate::auth::now_ms();
            crate::device_id::live::pick_record_wrong(dir, &node, now)?;
            if crate::device_id::live::pick_gate(dir, &node, now)? == Some(PickGate::Blocked) {
                return Ok("blocked".to_string());
            }
        }
        crate::known_pick::Outcome::NoneMatch => {
            crate::device_id::live::pick_block(dir, &node)?;
            elog!("本人表示指紋選項都和那台不一樣，沒有記住");
        }
        _ => {}
    }
    Ok(out.as_str().to_string())
}

pub fn confirm_passed(dir: &Path, id: &str, verified: impl FnOnce(&str) -> bool) -> Result<bool, String> {
    let Some((node, sign_pub)) = crate::known_pick::take_passed(id) else { return Ok(false) };
    if !verified(&node) {
        return Ok(false);
    }
    crate::device_id::live::confirm(dir, &node, &crate::device_id::fingerprint(&sign_pub), crate::auth::now_ms())
}
