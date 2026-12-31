use super::{clip, Value};

pub(super) fn grok_helper(call: &Value) -> Option<String> {
    let field = |k: &str| call.get("rawInput").and_then(|r| r.get(k)).and_then(Value::as_str).unwrap_or("").trim();
    let what = match call.pointer("/_meta/x.ai~1tool/name").and_then(Value::as_str)? {
        "spawn_subagent" => format!("派分身：{}", if field("description").is_empty() { field("prompt") } else { field("description") }),
        "scheduler_create" => format!("定時（{}）：{}", field("interval"), field("prompt")),
        "scheduler_delete" => "取消定時".to_string(),
        "monitor" => format!("盯著看：{}", field("command")),
        _ => return None,
    };
    Some(clip(&what, 160))
}
