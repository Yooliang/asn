use super::PartnerNotice;
use crate::key_tables::TermIdMap;
use crate::launch::claude_screen::{status_code, ClaudeScreenKind};

pub(crate) fn needs_login(code: &str) -> bool {
    [ClaudeScreenKind::Login, ClaudeScreenKind::LoginCode].into_iter().any(|kind| status_code(kind) == code)
}

#[derive(Debug, Default)]
pub(crate) struct LoginSince(TermIdMap<u64>);

impl LoginSince {
    pub(crate) const fn new() -> Self {
        Self(TermIdMap::new())
    }

    pub(crate) fn note<'a>(&mut self, windows: impl Iterator<Item = (&'a String, &'a PartnerNotice)>, now_ms: u64) {
        let was = std::mem::take(&mut self.0);
        self.0 = windows.filter(|(_, n)| needs_login(n.code)).map(|(id, _)| (id.clone(), was.get(id).copied().unwrap_or(now_ms))).collect();
    }

    pub(crate) fn clear(&mut self) {
        self.0.clear();
    }

    pub(crate) fn still_needed(&self, logged_in_after: &dyn Fn(u64) -> bool) -> bool {
        self.0.values().any(|&since| !logged_in_after(since))
    }
}

#[cfg(test)]
#[path = "login_since_tests.rs"]
mod tests;
