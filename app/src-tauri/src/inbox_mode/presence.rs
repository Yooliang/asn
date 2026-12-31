use serde_json::Value;
use std::path::Path;

pub const PRESENCE_FILE: &str = "presence.json";
const DEFAULT_TTL_SECS: f64 = 900.0;

pub struct Presence {
    pub status: String,
    pub detail: Option<String>,
}

fn detail_of(v: &Value) -> Option<String> {
    let tasks = v.get("tasks").and_then(Value::as_i64).filter(|n| *n > 0);
    let cleaned: Option<String> = v.get("detail").and_then(Value::as_str).map(|s| s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect::<String>());
    let text = cleaned.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let joined = match (tasks, text) {
        (Some(n), Some(t)) => format!("背景工作 {n} 件・{t}"),
        (Some(n), None) => format!("背景工作 {n} 件"),
        (None, Some(t)) => t.to_string(),
        (None, None) => return None,
    };
    Some(joined.chars().take(80).collect())
}

pub fn parse(raw: &str, now_secs: f64) -> Option<Presence> {
    let v: Value = serde_json::from_str(raw).ok()?;
    let status = v.get("status").and_then(Value::as_str)?;
    if status != "busy" && status != "waiting" {
        return None;
    }
    if status == "busy" {
        let updated = v.get("updated_at").and_then(Value::as_f64)?;
        let ttl = v.get("ttl_secs").and_then(Value::as_f64).unwrap_or(DEFAULT_TTL_SECS).clamp(60.0, 3600.0);
        let age = now_secs - updated;
        if age > ttl || age < -300.0 {
            return None;
        }
    }
    Some(Presence { status: status.to_string(), detail: detail_of(&v) })
}

pub fn read(dir: &Path, now_ms: u64) -> Option<Presence> {
    let meta = std::fs::metadata(dir.join(PRESENCE_FILE)).ok()?;
    if meta.len() > 16 * 1024 {
        return None;
    }
    let raw = std::fs::read_to_string(dir.join(PRESENCE_FILE)).ok()?;
    parse(&raw, now_ms as f64 / 1000.0)
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn busy_with_tasks_and_detail() {
        let p = parse(r#"{"status":"busy","detail":"審 PR","tasks":3,"updated_at":1000,"ttl_secs":900}"#, 1100.0).unwrap();
        assert_eq!(p.status, "busy");
        assert_eq!(p.detail.as_deref(), Some("背景工作 3 件・審 PR"));
    }

    #[test]
    fn expired_busy_is_idle() {
        assert!(parse(r#"{"status":"busy","updated_at":1000,"ttl_secs":60}"#, 2000.0).is_none());
        assert!(parse(r#"{"status":"busy"}"#, 1000.0).is_none());
    }

    #[test]
    fn waiting_without_ttl() {
        let p = parse(r#"{"status":"waiting","detail":"等回覆"}"#, 99999.0).unwrap();
        assert_eq!(p.status, "waiting");
        assert_eq!(p.detail.as_deref(), Some("等回覆"));
    }

    #[test]
    fn idle_and_garbage_are_none() {
        assert!(parse(r#"{"status":"idle"}"#, 0.0).is_none());
        assert!(parse("not json", 0.0).is_none());
    }
}
