use serde_json::{Map, Value};

pub(crate) const FIVE_STALE_MS: i64 = 30 * 60_000;
pub(crate) const STALE_MARGIN_MS: i64 = 2 * 60_000;
pub(crate) const LOOK_EVERY_MS: i64 = 10 * 60_000;
pub(crate) const FIVE_KEEP_MS: i64 = FIVE_STALE_MS - STALE_MARGIN_MS - LOOK_EVERY_MS;
pub(crate) const REST_MAX_MS: i64 = 60 * 60_000;

tokio::task_local! {
    pub(super) static NUDGED: bool;
}

#[derive(Clone, Debug, PartialEq)]
pub struct SentReport {
    print: String,
    until_ms: i64,
    answer: Value,
}

fn without_reads(v: &Value) -> Value {
    match v {
        Value::Object(m) => Value::Object(m.iter().filter(|(k, _)| k.as_str() != "read_at").map(|(k, v)| (k.clone(), without_reads(v))).collect::<Map<_, _>>()),
        Value::Array(a) => Value::Array(a.iter().map(without_reads).collect()),
        other => other.clone(),
    }
}

fn reads(v: &Value, out: &mut Vec<i64>) {
    match v {
        Value::Object(m) => {
            if let Some(at) = m.get("read_at").and_then(Value::as_str).and_then(crate::quota_core::parse_iso_secs) {
                out.push(at);
            }
            m.values().for_each(|x| reads(x, out));
        }
        Value::Array(a) => a.iter().for_each(|x| reads(x, out)),
        _ => {}
    }
}

pub(super) fn sent(body: &Value, answer: Value, now_ms: i64) -> SentReport {
    let mut at = vec![];
    reads(body, &mut at);
    let until_ms = at.into_iter().min().map_or(i64::MAX, |r| r.saturating_add(FIVE_KEEP_MS)).min(now_ms.saturating_add(REST_MAX_MS));
    SentReport { print: without_reads(body).to_string(), until_ms, answer }
}

pub(super) fn rested(before: Option<&SentReport>, body: &Value, now_ms: i64) -> Option<Value> {
    let b = before?;
    (now_ms < b.until_ms && without_reads(body).to_string() == b.print).then(|| b.answer.clone())
}

pub(super) fn may_rest(relay: &crate::relay::Relay) -> bool {
    relay.link.polls.watch().is_slow() && NUDGED.try_with(|n| !*n).unwrap_or(false)
}
