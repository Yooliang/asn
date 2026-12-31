use super::*;
use crate::launch::typing::{AgentTerm, AgentTerms};

impl<R: Runner, F: Fs> AgentTerms for TermService<R, F> {
    fn agent_terms(&self, profile: &str) -> Vec<AgentTerm> {
        let rows: Vec<_> = {
            let g = self.inner.lock().unwrap();
            self.own_rows(&g)
                .filter(|s| s.profile == profile && s.window.mux)
                .filter_map(|s| {
                    let term = AgentTerm { id: s.id.clone(), name: partner_label(&s.id, &s.title)?.to_string(), cwd: s.cwd.clone(), partner_id: s.partner_id.clone(), started_ms: s.window.started_ms };
                    Some((term, s.window.sock.clone(), s.pane_id, s.exit_nonce.clone()))
                })
                .collect()
        };
        if rows.is_empty() {
            return Vec::new();
        }
        let dir = match self.dir() {
            Ok(dir) => dir,
            Err(why) => {
                elog!("[typing] cannot look for {profile} terminals: {why}");
                return Vec::new();
            }
        };
        let w = self.wez(&dir);
        rows.into_iter().filter(|(_, sock, pane, nonce)| w.pane_probe(sock, *pane, nonce.as_deref()) == wezterm::PaneProbe::Alive).map(|(term, ..)| term).collect()
    }
}
