use super::{ContextRead, MAX_TOKENS};
use crate::key_tables::SessionIdTable;
use serde_json::Value;

#[derive(Default)]
pub(super) struct TurnUsage {
    limits: Vec<(String, u64)>,
    model: Option<String>,
    read: SessionIdTable<ContextRead>,
}

fn whole(v: Option<&Value>) -> Option<u64> {
    v.and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0 && *n <= MAX_TOKENS).map(|n| n.round() as u64)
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

    pub(super) fn ended(&mut self, sid: &str, response: &Value) {
        let Some(told) = response.pointer("/_meta/totalTokens") else { return };
        let limit = self.limits.iter().find(|(m, _)| Some(m) == self.model.as_ref()).map(|(_, n)| *n);
        let read = match (whole(Some(told)), limit) {
            (Some(used), Some(size)) => ContextRead::Known(used, size),
            _ => ContextRead::Unknown,
        };
        self.read.insert(sid.to_string(), read);
    }

    pub(super) fn of(&self, sid: &str) -> ContextRead {
        self.read.get(sid).copied().unwrap_or(ContextRead::Unheard)
    }

    pub(super) fn keep_only(&mut self, sid: &str) {
        self.read.retain(|k, _| k == sid);
    }
}

#[cfg(test)]
#[path = "turn_usage_tests.rs"]
mod tests;
