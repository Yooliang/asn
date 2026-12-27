use super::{ContextRead, MAX_TOKENS};
use crate::key_tables::SessionIdTable;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Spent {
    pub input: u64,
    pub output: u64,
    pub cache_write: u64,
    pub cache_read: u64,
}

impl Spent {
    pub fn plus(self, o: Spent) -> Spent {
        Spent {
            input: self.input.saturating_add(o.input),
            output: self.output.saturating_add(o.output),
            cache_write: self.cache_write.saturating_add(o.cache_write),
            cache_read: self.cache_read.saturating_add(o.cache_read),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Compacted {
    pub times: u32,
    pub last_ms: u64,
    pub read_ms: u64,
}

pub(super) fn is_compacted(params: &Value) -> bool {
    params.pointer("/update/sessionUpdate").and_then(Value::as_str) == Some("auto_compact_completed")
}

#[derive(Default)]
pub(super) struct TurnUsage {
    limits: Vec<(String, u64)>,
    model: Option<String>,
    read: SessionIdTable<ContextRead>,
    compacted: SessionIdTable<Compacted>,
    spent: Option<Spent>,
}

fn whole(v: Option<&Value>) -> Option<u64> {
    v.and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0 && *n <= MAX_TOKENS).map(|n| n.round() as u64)
}

fn spent_of(response: &Value) -> Option<Spent> {
    response.get("usage").and_then(spent_told).or_else(|| spent_in_meta(response))
}

fn spent_in_meta(response: &Value) -> Option<Spent> {
    let u = response.pointer("/_meta/usage")?;
    let optional = |k: &str| u.get(k).map_or(Some(0), |v| whole(Some(v)));
    let (cache_read, cache_write) = (optional("cachedReadTokens")?, optional("cacheCreationTokens")?);
    let input = whole(u.get("inputTokens"))?.checked_sub(cache_read)?.checked_sub(cache_write)?;
    Some(Spent { input, output: whole(u.get("outputTokens"))?, cache_write, cache_read }).filter(|s| *s != Spent::default())
}

fn spent_told(u: &Value) -> Option<Spent> {
    let cached = |k: &str| u.get(k).filter(|v| !v.is_null()).map_or(Some(0), |v| whole(Some(v)));
    let (input, output, total) = (whole(u.get("inputTokens"))?, whole(u.get("outputTokens"))?, whole(u.get("totalTokens"))?);
    let (cache_read, cache_write) = (cached("cachedReadTokens")?, cached("cachedWriteTokens")?);
    let input = match total.checked_sub(input + output)? {
        0 => input.checked_sub(cache_read + cache_write)?,
        apart if apart == cache_read + cache_write => input,
        _ => return None,
    };
    Some(Spent { input, output, cache_write, cache_read }).filter(|s| *s != Spent::default())
}

impl TurnUsage {
    pub(super) fn opened(&mut self, response: &Value) {
        let Some(models) = response.get("models") else { return };
        let list = models.get("availableModels").and_then(Value::as_array).into_iter().flatten();
        self.limits = list.filter_map(|m| Some((m.get("modelId")?.as_str()?.to_string(), whole(m.pointer("/_meta/totalContextTokens")).filter(|n| *n > 0)?))).collect();
        self.model = models.get("currentModelId").and_then(Value::as_str).map(String::from);
    }

    pub(super) fn switched(&mut self, model_id: &str) {
        self.model = Some(model_id.to_string());
    }

    pub(super) fn compacted(&mut self, sid: &str, now: u64) {
        let c = self.compacted.entry(sid.to_string()).or_default();
        c.times = c.times.saturating_add(1);
        c.last_ms = now;
    }

    pub(super) fn compacted_of(&self, sid: &str) -> Option<Compacted> {
        self.compacted.get(sid).copied()
    }

    pub(super) fn ended(&mut self, sid: &str, response: &Value, now: u64) {
        self.spent = spent_of(response);
        if let Some(c) = self.compacted.get_mut(sid) {
            c.read_ms = now;
        }
        let Some(told) = response.pointer("/_meta/totalTokens") else { return };
        let limit = self.limits.iter().find(|(m, _)| Some(m) == self.model.as_ref()).map(|(_, n)| *n);
        let read = match (whole(Some(told)), limit) {
            (Some(used), Some(size)) => ContextRead::Known(used, size),
            (Some(used), None) => ContextRead::UsedOnly(used),
            _ => ContextRead::Unknown,
        };
        self.read.insert(sid.to_string(), read);
    }

    pub(super) fn of(&self, sid: &str) -> ContextRead {
        self.read.get(sid).copied().unwrap_or(ContextRead::Unheard)
    }

    pub(super) fn take_spent(&mut self) -> Option<Spent> {
        self.spent.take()
    }

    pub(super) fn keep_only(&mut self, sid: &str) {
        self.read.retain(|k, _| k == sid);
        self.compacted.retain(|k, _| k == sid);
    }
}

#[cfg(test)]
#[path = "turn_usage_tests.rs"]
mod tests;
