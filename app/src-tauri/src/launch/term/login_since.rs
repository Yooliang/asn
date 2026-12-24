use super::PartnerNotice;
use crate::key_tables::TermIdMap;
use crate::launch::claude_screen::{login_mark, status_code, ClaudeScreenKind, LoginMark};

pub(crate) fn needs_login(code: &str) -> bool {
    [ClaudeScreenKind::Login, ClaudeScreenKind::LoginCode].into_iter().any(|kind| status_code(kind) == code)
}

#[derive(Debug, Default)]
struct Seen {
    since: u64,
    mark: Option<LoginMark>,
}

#[derive(Debug, Default)]
pub(crate) struct LoginSince {
    marks: TermIdMap<LoginMark>,
    seen: TermIdMap<Seen>,
}

impl LoginSince {
    pub(crate) const fn new() -> Self {
        Self { marks: TermIdMap::new(), seen: TermIdMap::new() }
    }

    pub(crate) fn mark(&mut self, id: &str, text: &str) {
        match login_mark(text) {
            Some(m) => self.marks.insert(id.to_string(), m),
            None => self.marks.remove(id),
        };
    }

    pub(crate) fn note<'a>(&mut self, windows: impl Iterator<Item = (&'a String, &'a PartnerNotice)>, now_ms: u64) {
        let mut was = std::mem::take(&mut self.seen);
        let waiting: Vec<&String> = windows.filter(|(_, n)| needs_login(n.code)).map(|(id, _)| id).collect();
        self.marks.retain(|id, _| waiting.contains(&id));
        for id in waiting {
            let mark = self.marks.get(id).cloned();
            if mark.as_ref().is_some_and(LoginMark::done) {
                continue;
            }
            let old = was.remove(id).filter(|old| !matches!((&mark, &old.mark), (Some(new), Some(old)) if new.happened_after(old)));
            let since = old.map_or(now_ms, |old| old.since);
            self.seen.insert(id.clone(), Seen { since, mark });
        }
    }

    pub(crate) fn clear(&mut self) {
        self.marks.clear();
        self.seen.clear();
    }

    pub(crate) fn still_needed(&self, logged_in_after: &dyn Fn(u64) -> bool) -> bool {
        self.seen.values().any(|s| !logged_in_after(s.since))
    }
}

#[cfg(test)]
#[path = "login_since_tests.rs"]
mod tests;
