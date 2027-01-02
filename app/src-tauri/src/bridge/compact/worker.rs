use super::{Ctx, Quota, Win, QUOTA_STALE_MS};
use crate::bridge::engines::acp_worker::Worker;
use crate::bridge::roster::usage_pct;
use crate::quota_readers::ReadWindows;
use serde_json::Value;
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

fn own_quota(engine: &str, home: &Path, read: &ReadWindows, now_ms: i64) -> Quota {
    if engine != "grok" {
        return Quota::Unknown;
    }
    let mine = crate::grok_accounts::current_login(home).and_then(|login| read.get("grok")?.get(&login.email));
    weekly_quota(mine.map(Vec::as_slice).unwrap_or_default(), now_ms)
}

#[derive(Clone, Debug)]
pub struct WorkerWin {
    pub win: Win,
    pub busy: bool,
}

impl Worker {
    pub(crate) fn compact_win(&self) -> Option<WorkerWin> {
        let c = self.compacted()?;
        let cfg = self.cfg();
        let context = self.context_usage().and_then(|(used, size)| usage_pct(used, size?)).map(|pct| Ctx { pct, at: c.read_ms });
        let now = crate::heartbeat::now_ms() as i64;
        let own_quota = Some(own_quota(&cfg.roster_engine, &crate::grok_accounts::grok_home(), &crate::quota_readers::read_windows(now), now));
        let win = Win { sid: self.session_id(), name: cfg.name.clone(), count: c.times, custom_config: false, context, last_compact_ms: c.last_ms, own_quota };
        Some(WorkerWin { win, busy: self.ready_to_hand_over().is_err() || !self.background().is_empty() })
    }
}

#[cfg(test)]
#[path = "worker_tests.rs"]
mod worker_tests;
