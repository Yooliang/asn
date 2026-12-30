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

    pub(super) fn of_turn(response: &Value) -> Option<Spent> {
        let u = response.pointer("/_meta/usage")?;
        let optional = |k: &str| u.get(k).map_or(Some(0), |_| token_count(u, k));
        let (cache_read, cache_write) = (optional("cachedReadTokens")?, optional("cacheCreationTokens")?);
        let input = token_count(u, "inputTokens")?.checked_sub(cache_read)?.checked_sub(cache_write)?;
        Some(Spent { input, output: token_count(u, "outputTokens")?, cache_write, cache_read }).filter(|s| *s != Spent::default())
    }
}

#[cfg(test)]
#[path = "turn_spent_tests.rs"]
mod tests;
