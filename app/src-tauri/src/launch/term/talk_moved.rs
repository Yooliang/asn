use super::term_ident::TermSeen;
use super::TermService;
use crate::bridge::engines::codex::ENGINE_ID;
use crate::launch::wezterm::{Fs, Runner};

impl<R: Runner, F: Fs> TermService<R, F> {
    pub(super) fn follow_new_talks(&self, seen: &[TermSeen]) -> Result<(), String> {
        let mut moved = false;
        {
            let mut g = self.inner.lock().unwrap();
            for s in seen.iter().filter(|s| !s.before.is_empty()) {
                let Some(now) = &s.session else { continue };
                let older = |engine: &str, held: &Option<String>| engine == ENGINE_ID && held.as_ref().is_some_and(|h| s.before.contains(h));
                for row in g.sessions.iter_mut().filter(|r| older(&r.engine, &r.session_id)) {
                    row.session_id = Some(now.clone());
                    moved = true;
                }
                for row in g.parked.iter_mut().filter(|r| older(&r.engine, &r.session_id)) {
                    row.session_id = Some(now.clone());
                    moved = true;
                }
            }
        }
        if moved { self.persist() } else { Ok(()) }
    }
}
