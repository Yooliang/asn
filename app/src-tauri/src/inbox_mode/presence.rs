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
        (Some(n), Some(t)) => format!("{}・{t}", crate::i18n::text("zh-Hant", "partner.background_tasks", &[("count", &n.to_string())])),
        (Some(n), None) => crate::i18n::text("zh-Hant", "partner.background_tasks", &[("count", &n.to_string())]),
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
    fn future_beyond_five_minutes_is_idle() {
        assert!(parse(r#"{"status":"busy","updated_at":2000,"ttl_secs":900}"#, 1000.0).is_none());
        assert!(parse(r#"{"status":"busy","updated_at":1300,"ttl_secs":900}"#, 1000.0).is_some());
    }

    #[test]
    fn detail_control_chars_and_truncation() {
        let long = "x".repeat(100);
        let raw = format!(r#"{{"status":"waiting","detail":"a\nb\u0007{long}"}}"#);
        let p = parse(&raw, 0.0).unwrap();
        let detail = p.detail.unwrap();
        assert_eq!(detail.chars().count(), 80);
        assert!(detail.starts_with("a b "));
        assert!(!detail.chars().any(char::is_control));
    }

    #[test]
    fn oversized_file_is_not_read() {
        let d = tempfile::tempdir().unwrap();
        let pad = " ".repeat(16 * 1024);
        std::fs::write(d.path().join(super::PRESENCE_FILE), format!(r#"{{"status":"waiting","detail":"{pad}"}}"#)).unwrap();
        assert!(super::read(d.path(), 0).is_none());
    }

    #[test]
    fn roster_window_carries_presence() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join(super::PRESENCE_FILE), r#"{"status":"busy","detail":"審 PR","tasks":2,"updated_at":1,"ttl_secs":900}"#).unwrap();
        let pr = super::read(d.path(), 100_000);
        let ws = crate::inbox_mode::roster_windows("皮皮", "muse", &d.path().join("沒有"), &d.path().join("沒有2"), |_| true, 100_000, pr, &Default::default());
        let agent = &crate::inbox_mode::roster_body_of(&ws)["agents"][0];
        assert_eq!(agent["status"], "busy");
        assert_eq!(agent["detail"], "背景工作 2 件・審 PR");
        assert_eq!(agent["engine"], "muse");
    }

    #[tokio::test]
    async fn roster_report_reads_presence_file_from_inbox_dir() {
        use crate::cli::testsupport::{Fake, Req, Resp};
        use crate::inbox_mode::tests::{cfg_for, relay, wait_until};
        use std::sync::Arc;
        let d = tempfile::tempdir().unwrap();
        let now = crate::heartbeat::now_ms() / 1000;
        std::fs::write(d.path().join(super::PRESENCE_FILE), format!(r#"{{"status":"busy","detail":"審 PR","tasks":2,"updated_at":{now},"ttl_secs":900}}"#)).unwrap();
        let fake = Fake::start(|req: &Req, _| match req.action().as_str() {
            "roster" | "ack" => Resp::ok(serde_json::json!({"ok": true})),
            "inbox" => Resp::ok(serde_json::json!({"messages": []})),
            _ => Resp::json(404, serde_json::json!({})),
        });
        let mut cfg = cfg_for(d.path(), "皮皮");
        cfg.engine = "muse".into();
        let store = crate::inbox_mode::InboxStore::open(d.path()).unwrap();
        let (wake, shutdown) = (Arc::new(tokio::sync::Notify::new()), Arc::new(tokio::sync::Notify::new()));
        let h = tokio::spawn(crate::inbox_mode::run_loop(relay(&fake.url()), store, cfg, Arc::new(crate::bridge::core::BridgeLog::new(None)), wake, shutdown.clone()));
        assert!(wait_until(|| !fake.of("roster").is_empty()).await, "沒有回報名單");
        shutdown.notify_one();
        tokio::time::timeout(std::time::Duration::from_secs(3), h).await.unwrap().unwrap();
        let body = fake.of("roster")[0].json();
        let agent = &body["agents"][0];
        assert_eq!(agent["status"], "busy", "{body}");
        assert_eq!(agent["detail"], "背景工作 2 件・審 PR", "{body}");
        assert_eq!(agent["engine"], "muse", "{body}");
    }

    #[test]
    fn idle_and_garbage_are_none() {
        assert!(parse(r#"{"status":"idle"}"#, 0.0).is_none());
        assert!(parse("not json", 0.0).is_none());
    }
}
