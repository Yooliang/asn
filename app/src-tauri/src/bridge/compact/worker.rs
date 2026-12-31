use super::{Ctx, Own, Quota, Win, QUOTA_STALE_MS};
use crate::bridge::engines::acp_worker::Worker;
use crate::bridge::roster::usage_pct;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

fn weekly_quota(windows: &[Value], now_ms: i64) -> Quota {
    let week = windows.iter().find(|w| w.get("name").and_then(Value::as_str) == Some("weekly"));
    let of = |k: &str| week.and_then(|w| w.get(k));
    let read = of("read_at").and_then(Value::as_str).and_then(crate::quota_core::parse_iso_secs);
    match (of("left_pct").and_then(Value::as_f64), read) {
        (Some(week), Some(at)) if (0..=QUOTA_STALE_MS).contains(&(now_ms - at)) => Quota::WeeklyOnly { week },
        _ => Quota::Unknown,
    }
}

fn own_quota(engine: &str, home: &Path, read: &HashMap<String, Vec<Value>>, now_ms: i64) -> Quota {
    if engine != "grok" {
        return Quota::Unknown;
    }
    let mine = crate::grok_accounts::current_login(home).and_then(|login| read.get(&login.email));
    weekly_quota(mine.map(Vec::as_slice).unwrap_or_default(), now_ms)
}

impl Worker {
    pub(crate) fn compact_win(&self) -> Option<Win> {
        let c = self.compacted()?;
        let cfg = self.cfg();
        let context = self.context_usage().and_then(|(used, size)| usage_pct(used, size?)).map(|pct| Ctx { pct, at: c.read_ms });
        let now = crate::heartbeat::now_ms() as i64;
        let quota = own_quota(&cfg.roster_engine, &crate::grok_accounts::grok_home(), &crate::quota_readers::report_extras(now).grok, now);
        let own = Some(Own { quota, busy: self.ready_to_hand_over().is_err() || !self.background().is_empty() });
        Some(Win { sid: self.session_id(), name: cfg.name.clone(), count: c.times, custom_config: false, context, last_compact_ms: c.last_ms, own })
    }
}

#[cfg(test)]
#[path = "worker_tests.rs"]
mod worker_tests;
