use super::{Ctx, Own, Quota, Win, QUOTA_STALE_MS};
use crate::bridge::engines::acp_worker::Worker;
use crate::bridge::roster::usage_pct;
use serde_json::Value;

fn weekly_quota(windows: &[Value], now_ms: i64) -> Quota {
    let of = |k: &str| windows.first().and_then(|w| w.get(k));
    let read = of("read_at").and_then(Value::as_str).and_then(crate::quota_core::parse_iso_secs);
    match (of("left_pct").and_then(Value::as_f64), read) {
        (Some(week), Some(at)) if (0..=QUOTA_STALE_MS).contains(&(now_ms - at)) => Quota::WeeklyOnly { week },
        _ => Quota::Unknown,
    }
}

fn grok_weekly(now_ms: i64) -> Vec<Value> {
    let login = crate::grok_accounts::current_login(&crate::grok_accounts::grok_home());
    login.and_then(|l| crate::quota_readers::report_extras(now_ms).grok.get(&l.email).cloned()).unwrap_or_default()
}

fn own_quota(engine: &str, now_ms: i64, grok: impl FnOnce(i64) -> Vec<Value>) -> Quota {
    if engine == "grok" { weekly_quota(&grok(now_ms), now_ms) } else { Quota::Unknown }
}

impl Worker {
    pub(crate) fn compact_win(&self) -> Option<Win> {
        let c = self.compacted()?;
        let cfg = self.cfg();
        let context = self.context_usage().and_then(|(used, size)| usage_pct(used, size?)).map(|pct| Ctx { pct, at: c.read_ms });
        let own = Some(Own { quota: own_quota(&cfg.roster_engine, crate::heartbeat::now_ms() as i64, grok_weekly), busy: self.ready_to_hand_over().is_err() || !self.background().is_empty() });
        Some(Win { sid: self.session_id(), name: cfg.name.clone(), count: c.times, custom_config: false, context, last_compact_ms: c.last_ms, own })
    }
}

#[cfg(test)]
#[path = "worker_tests.rs"]
mod worker_tests;
