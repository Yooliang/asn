use super::acp_policy::valid_conv_id;
use serde_json::Value;
use std::collections::HashSet;
use std::path::Path;
use std::time::UNIX_EPOCH;

pub fn subagent_convs(brain: &Path, conv: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut parents = vec![conv.to_string()];
    while let Some(parent) = parents.pop() {
        if !valid_conv_id(&parent) {
            continue;
        }
        let Ok(list) = std::fs::read_dir(brain.join(&parent).join(".system_generated").join("subagents")) else { continue };
        for entry in list.flatten() {
            let id = std::fs::read(entry.path())
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .and_then(|v| v.get("conversationId").and_then(Value::as_str).map(str::to_string));
            if let Some(id) = id.filter(|i| valid_conv_id(i) && i.as_str() != conv && !found.contains(i)) {
                parents.push(id.clone());
                found.push(id);
            }
        }
    }
    found
}

pub fn subagents_last_write_ms(brain: &Path, conv: &str) -> Option<u64> {
    subagent_convs(brain, conv)
        .iter()
        .filter_map(|id| std::fs::metadata(brain.join(id).join(".system_generated").join("logs").join("transcript.jsonl")).and_then(|m| m.modified()).ok())
        .filter_map(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .max()
}

pub fn timer_wait_ms(tool: &str, params: Option<&Value>) -> Option<u64> {
    if tool != "schedule" {
        return None;
    }
    let v = params?.get("DurationSeconds")?;
    let secs: u64 = v.as_u64().or_else(|| v.as_str()?.trim_matches('"').trim().parse().ok())?;
    Some(secs.saturating_mul(1000))
}

pub fn arm_timer(until: &mut u64, seen: &mut HashSet<String>, step: Option<&str>, ms: u64, now: u64) -> bool {
    if let Some(key) = step {
        if !seen.insert(key.to_string()) {
            return false;
        }
    }
    let at = now.saturating_add(ms);
    let longer = at > until.saturating_add(10_000);
    *until = (*until).max(at);
    longer
}
