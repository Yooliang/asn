use serde_json::Value;

const NAMING_MS: u64 = 2_000;

pub(super) fn still_naming(v: &Value, started: u64, now: u64) -> bool {
    v.get("nameSource").and_then(Value::as_str) == Some("derived") && now.checked_sub(started).is_some_and(|t| t < NAMING_MS)
}
