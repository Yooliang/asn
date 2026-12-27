use super::*;

pub type CodexProbe = Arc<dyn Fn(&str) -> bool + Send + Sync>;

#[cfg(term_host)]
fn opened_by_asn(session: &str) -> bool {
    use crate::launch::switch::{opened_by_asn, Os, RealOs};
    crate::bridge::engines::codex_ops::window_of_session(&RealOs, session).is_some_and(|pid| opened_by_asn(&RealOs, &RealOs.processes(), pid))
}

impl Core {
    pub(super) fn default_codex_probe() -> Option<CodexProbe> {
        #[cfg(term_host)]
        if !cfg!(test) && crate::launch::codex_open::desk::manage_on() {
            return Some(Arc::new(opened_by_asn));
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
            let asn_opened = *self.codex_probed.entry(session.clone()).or_insert_with(|| probe(&session));
            self.known.set_facts(&id, super::known::WindowFacts { session, cwd, asn_opened, perm: Vec::new(), hidden: false });
        }
    }
}
