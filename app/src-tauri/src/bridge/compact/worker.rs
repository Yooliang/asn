use super::{quota_with_reason, Ctx, Quota, Win};
use crate::bridge::engines::acp_worker::Worker;
use crate::bridge::roster::usage_pct;
use serde_json::{json, Value};

fn weekly_quota(windows: &[Value], now_ms: i64) -> Quota {
    let read_at = windows.first().map(|w| w["read_at"].clone());
    quota_with_reason(&json!({ "status": "ok", "read_at": read_at, "windows": windows }), None, None, now_ms).0
}

fn grok_quota(now_ms: i64) -> Quota {
    let Some(login) = crate::grok_accounts::current_login(&crate::grok_accounts::grok_home()) else { return Quota::Unknown };
    let read = crate::quota_readers::report_extras(now_ms).grok;
    weekly_quota(read.get(&login.email).map(Vec::as_slice).unwrap_or_default(), now_ms)
}

fn own_quota(engine: &str) -> Quota {
    match engine {
        "grok" => grok_quota(crate::heartbeat::now_ms() as i64),
        _ => Quota::Unknown,
    }
}

impl Worker {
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

    #[test]
    fn _1917_grok_的額度只有每週那一條_太舊或沒讀到就當不確定() {
        let now = crate::quota_core::parse_iso_secs("2026-12-27T10:00:00Z").unwrap();
        let week = |at: &str| vec![json!({ "name": "weekly", "left_pct": 40, "resets_at": null, "read_at": at })];
        assert_eq!(weekly_quota(&week("2026-12-27T09:50:00Z"), now), Quota::WeeklyOnly { week: 40.0 });
        assert_eq!(weekly_quota(&week("2026-12-27T09:00:00Z"), now), Quota::Unknown);
        assert_eq!(weekly_quota(&[], now), Quota::Unknown);
        assert_eq!(own_quota("deepseek"), Quota::Unknown, "沒有額度可讀的只提醒，不自動換");
    }
}
