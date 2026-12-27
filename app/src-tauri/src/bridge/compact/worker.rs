use super::{Ctx, Quota, Win, QUOTA_STALE_MS};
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

fn grok_quota(now_ms: i64) -> Quota {
    let Some(login) = crate::grok_accounts::current_login(&crate::grok_accounts::grok_home()) else { return Quota::Unknown };
    let read = crate::quota_readers::report_extras(now_ms).grok;
    weekly_quota(read.get(&login.email).map(Vec::as_slice).unwrap_or_default(), now_ms)
}

fn own_quota(engine: &str) -> Quota {
    let now_ms = crate::heartbeat::now_ms() as i64;
    match engine {
        "grok" => grok_quota(now_ms),
        "deepseek" => crate::deepseek_balance::handover_quota(crate::deepseek_balance::desk().usable(now_ms)),
        _ => Quota::Unknown,
    }
}

impl Worker {
    pub(crate) fn in_the_middle(&self) -> bool {
        self.ready_to_hand_over().is_err() || !self.background().is_empty()
    }

    pub(crate) fn compact_win(&self) -> Option<Win> {
        let c = self.compacted()?;
        let cfg = self.cfg();
        let context = self.context_usage().and_then(|(used, size)| usage_pct(used, size?)).map(|pct| Ctx { pct, at: c.read_ms });
        Some(Win { sid: self.session_id(), name: cfg.name.clone(), count: c.times, custom_config: false, context, last_compact_ms: c.last_ms, own_quota: Some(own_quota(&cfg.roster_engine)) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn _1917_grok_的額度只有每週那一條_太舊或沒讀到就當不確定() {
        let now = crate::quota_core::parse_iso_secs("2026-12-27T10:00:00Z").unwrap();
        let week = |at: &str| vec![json!({ "name": "weekly", "left_pct": 40, "resets_at": null, "read_at": at })];
        assert_eq!(weekly_quota(&week("2026-12-27T09:50:00Z"), now), Quota::WeeklyOnly { week: 40.0 });
        assert_eq!(weekly_quota(&week("2026-12-27T09:00:00Z"), now), Quota::Unknown);
        assert_eq!(weekly_quota(&[], now), Quota::Unknown);
        assert_eq!(own_quota("deepseek"), Quota::PaidByUse { usable: true }, "用錢算的不看額度上限，讀不到餘額照常換");
        assert_eq!(own_quota("gemini"), Quota::Unknown, "沒有額度可讀的只提醒，不自動換");
    }
}
