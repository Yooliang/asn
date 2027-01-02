use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Opened {
    pub held_since: u64,
    pub by_asn: bool,
}

pub type CodexProbe = Arc<dyn Fn(&str, Option<Opened>) -> Option<Opened> + Send + Sync>;

#[cfg(term_host)]
fn who_opened(session: &str, seen: Option<Opened>) -> Option<Opened> {
    use crate::launch::codex_open::desk::{Desk, RealDesk};
    use crate::launch::switch::{opened_by_asn, Os, RealOs};
    judge(RealDesk.opened_ms(session), seen, || {
        let pid = crate::bridge::engines::codex_ops::window_of_session(&RealOs, session)?;
        Some(opened_by_asn(&RealOs, &RealOs.processes(), pid))
    })
}

#[cfg(any(term_host, test))]
pub(crate) fn judge(held_since: Option<u64>, seen: Option<Opened>, look: impl FnOnce() -> Option<bool>) -> Option<Opened> {
    let held_since = held_since?;
    if seen.is_some_and(|s| s.held_since == held_since) {
        return seen;
    }
    look().map(|by_asn| Opened { held_since, by_asn })
}

impl Core {
    pub(super) fn default_codex_probe() -> Option<CodexProbe> {
        #[cfg(term_host)]
        if !cfg!(test) && crate::launch::codex_open::desk::manage_on() {
            return Some(Arc::new(who_opened));
        }
        None
    }

    pub(super) fn note_codex_facts(&mut self) {
        let Some(probe) = self.codex_probe.clone() else { return };
        let windows: Vec<(PartnerId, String, String)> = self
            .roster
            .iter()
            .filter(|w| w.engine == crate::bridge::engines::codex::ENGINE_ID)
            .filter_map(|w| {
                let id = w.partner_id.clone().filter(|id| !self.identity.is_unreported(id) && !self.just_closed.contains(id))?;
                Some((id, w.session_id.clone()?, w.cwd.clone()))
            })
            .collect();
        self.codex_probed.retain(|session, _| windows.iter().any(|w| w.1 == *session));
        for (id, session, cwd) in windows {
            let now = probe(&session, self.codex_probed.get(&session).copied());
            let asn_opened = now.is_some_and(|o| o.by_asn);
            match now {
                Some(o) => self.codex_probed.insert(session.clone(), o),
                None => self.codex_probed.remove(&session),
            };
            self.known.set_facts(&id, super::known::WindowFacts { session, cwd, asn_opened, perm: Vec::new(), hidden: false });
        }
    }
}
