use super::token_count;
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

    fn of(u: &Value) -> Option<Spent> {
        let optional = |k: &str| u.get(k).map_or(Some(0), |_| token_count(u, k));
        let (cache_read, cache_write) = (optional("cachedReadTokens")?, optional("cacheCreationTokens")?);
        let input = token_count(u, "inputTokens")?.checked_sub(cache_read)?.checked_sub(cache_write)?;
        Some(Spent { input, output: token_count(u, "outputTokens")?, cache_write, cache_read }).filter(|s| *s != Spent::default())
    }

    fn of_standard(u: &Value) -> Option<Spent> {
        let cached = |k: &str| u.get(k).filter(|v| !v.is_null()).map_or(Some(0), |_| token_count(u, k));
        let (input, output, total) = (token_count(u, "inputTokens")?, token_count(u, "outputTokens")?, token_count(u, "totalTokens")?);
        let (cache_read, cache_write) = (cached("cachedReadTokens")?, cached("cachedWriteTokens")?);
        let input = match total.checked_sub(input.checked_add(output)?)? {
            0 => input.checked_sub(cache_read)?.checked_sub(cache_write)?,
            apart if apart == cache_read.checked_add(cache_write)? => input,
            _ => return None,
        };
        Some(Spent { input, output, cache_write, cache_read }).filter(|s| *s != Spent::default())
    }

    fn in_answer(response: &Value) -> Option<Spent> {
        match response.pointer("/_meta/usage") {
            Some(u) => Spent::of(u),
            None => response.get("usage").and_then(Spent::of_standard),
        }
    }
}

const KEEP: usize = 50;

#[derive(Default)]
pub(super) struct Tally {
    waiting: Option<Spent>,
    counted: Vec<String>,
    told_now: bool,
}

impl Tally {
    fn add(&mut self, prompt: &str, spent: Option<Spent>) -> bool {
        if self.counted.iter().any(|p| p == prompt) {
            return false;
        }
        let Some(n) = spent else { return false };
        if !prompt.is_empty() {
            if self.counted.len() >= KEEP {
                self.counted.remove(0);
            }
            self.counted.push(prompt.into());
        }
        self.waiting = Some(self.waiting.unwrap_or_default().plus(n));
        true
    }

    pub(super) fn begin(&mut self) {
        self.told_now = false;
    }

    pub(super) fn noted(&mut self, params: &Value) {
        let at = |p: &str| params.pointer(p).and_then(Value::as_str).unwrap_or("");
        if at("/update/sessionUpdate") == "turn_completed" && !at("/update/prompt_id").is_empty() {
            self.told_now |= self.add(at("/update/prompt_id"), params.pointer("/update/usage").and_then(Spent::of));
        }
    }

    pub(super) fn answered(&mut self, response: &Value) {
        let prompt = response.pointer("/_meta/promptId").and_then(Value::as_str).unwrap_or("");
        if !(prompt.is_empty() && self.told_now) {
            self.add(prompt, Spent::in_answer(response));
        }
    }

    pub(super) fn take(&mut self) -> Option<Spent> {
        self.waiting.take()
    }
}

#[cfg(test)]
#[path = "turn_spent_tests.rs"]
mod tests;
