use super::inbox_ledger::HOT_DAYS;

pub(crate) const HOUR_MS: u64 = 3_600_000;
pub(crate) const RENEW_MS: u64 = 5 * 60_000;
pub(crate) const SWEEP_MS: u64 = 15 * 60_000;
pub(crate) const TRIM_MS: u64 = 24 * HOUR_MS;
pub(crate) const NUDGE_AFTER_MS: u64 = 30 * 60_000;
pub(crate) const NUDGE_MERGE_MS: u64 = 3_000;
pub(crate) const NUDGE_ROOMS: usize = 5;
pub(crate) const NO_REPLY_MS: u64 = 2 * HOUR_MS;
pub(crate) const BEHIND_MS: u64 = HOT_DAYS as u64 * 24 * HOUR_MS;
pub(crate) const TURN_SETTLE_MS: u64 = 5_000;
pub(crate) const TURN_START_MS: u64 = 5 * 60_000;
pub(crate) const TURN_GONE_MS: u64 = 15_000;

#[cfg(test)]
pub(crate) fn ledger_pace() -> serde_json::Value {
    serde_json::json!({
        "renew_ms": RENEW_MS, "sweep_ms": SWEEP_MS, "trim_ms": TRIM_MS,
        "nudge_after_ms": NUDGE_AFTER_MS, "nudge_merge_ms": NUDGE_MERGE_MS, "nudge_rooms": NUDGE_ROOMS,
        "no_reply_ms": NO_REPLY_MS, "turn_settle_ms": TURN_SETTLE_MS, "turn_start_ms": TURN_START_MS, "turn_gone_ms": TURN_GONE_MS,
    })
}
