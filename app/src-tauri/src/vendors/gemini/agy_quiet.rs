use super::acp_aside::Work;
use super::acp_policy::valid_conv_id;
use serde_json::Value;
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

const CLOCK_SLACK_MS: u64 = 5_000;

const AT_WORK_MS: u64 = 90_000;

fn quiet_ms(brain: &Path, id: &str, now: u64) -> Option<u64> {
    let written = std::fs::metadata(brain.join(id).join(".system_generated").join("logs").join("transcript.jsonl")).and_then(|m| m.modified()).ok()?;
    let at = written.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
    (at <= now + CLOCK_SLACK_MS).then(|| now.saturating_sub(at))
}

pub fn subagents_quiet_ms(brain: &Path, conv: &str, now: u64) -> Option<u64> {
    subagent_convs(brain, conv).iter().filter_map(|id| quiet_ms(brain, id, now)).min()
}

pub fn subagents_at_work(brain: &Path, conv: &str, turn_ms: u64, now: u64) -> Vec<Work> {
    let mut ids = subagent_convs(brain, conv);
    ids.retain(|id| quiet_ms(brain, id, now).is_some_and(|ms| ms < AT_WORK_MS && ms <= turn_ms));
    ids.sort();
    ids.into_iter().map(|id| Work { id, name: crate::i18n::text("zh-Hant", "partner.subagent_unnamed", &[]), kind: "subagent".into() }).collect()
}

pub fn timer_wait_ms(tool: &str, params: Option<&Value>) -> Option<u64> {
    if tool != "schedule" {
        return None;
    }
    let v = params?.get("DurationSeconds")?;
    let secs: u64 = v.as_u64().or_else(|| v.as_str()?.trim_matches('"').trim().parse().ok())?;
    Some(secs.saturating_mul(1000))
}

pub fn arm_timer(until: &mut u64, seen: &mut crate::key_tables::StepIdSet, step: Option<&str>, ms: u64, now: u64) -> bool {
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
