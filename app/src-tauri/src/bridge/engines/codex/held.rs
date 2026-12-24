use super::{turn_open, Hold, Out};
use serde_json::Value;

pub(super) fn queue_paused(t: &Value) -> bool {
    t.get("status").and_then(Value::as_str) == Some("interrupted") && !turn_open(t)
}

impl Out {
    pub(super) fn hold(&mut self, latest: Option<&Value>, held_since: Option<u64>, now: u64, closed_tell_ms: u64) -> Option<Hold> {
        self.closed_at = held_since.is_none().then(|| self.closed_at.unwrap_or(now));
        let hold = match self.closed_at {
            Some(t) if now.saturating_sub(t) >= closed_tell_ms => Hold::Closed,
            None if latest.is_some_and(queue_paused) => Hold::Paused,
            _ => return None,
        };
        (!std::mem::replace(&mut self.told_held, true)).then_some(hold)
    }
}
