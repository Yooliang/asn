use super::*;
use crate::launch::typing::{AgentTerm, AgentTerms};
use crate::claude_dirs::log_once;

impl<R: Runner, F: Fs> TermService<R, F> {
    pub(crate) fn agent_pids_in(&self, os: &dyn switch::Os, program: &str) -> Vec<(String, u32)> {
        let mut found: Vec<(String, u32)> = os
            .processes()
            .into_iter()
            .filter(|p| crate::gemini_quota::program_name(&p.name) == program)
            .filter_map(|p| Some((self.term_of_process(os, p.pid).and_then(|term| self.row_of_term(&term))?, p.pid)))
            .collect();
        found.sort();
        let doubled: Vec<String> = found.windows(2).filter(|two| two[0].0 == two[1].0).map(|two| two[0].0.clone()).collect();
        for row in &doubled {
            log_once(format!("[typing] terminal {row} has more than one {program} program, none is taken as its partner"));
        }
        found.into_iter().filter(|(row, _)| !doubled.contains(row)).collect()
    }
}

impl<R: Runner, F: Fs> AgentTerms for TermService<R, F> {
    fn agent_pids(&self, profile: &str) -> Vec<(String, u32)> {
        #[cfg(windows)]
        let os = switch::RealOs;
        #[cfg(not(windows))]
        let os = term_ident::ProcOs::new();
        self.agent_pids_in(&os, profile)
    }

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
                log_once(format!("[typing] cannot look for {profile} terminals: {why}"));
                return Vec::new();
            }
        };
        let w = self.wez(&dir);
        rows.into_iter().filter(|(_, sock, pane, nonce)| w.pane_probe(sock, *pane, nonce.as_deref()) == wezterm::PaneProbe::Alive).map(|(term, ..)| term).collect()
    }
}
