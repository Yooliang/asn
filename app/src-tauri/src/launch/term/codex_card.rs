use super::*;
use crate::launch::claude_screen::{option_label, FullOption};
use crate::launch::codex_screen::{approval, CodexApproval};
use crate::launch::switch;

pub(super) const ANSWER_IN_CODEX: &str = "這個提示要到 Codex 視窗回答";

fn codex_offer(shown: &DisplayName, asked: &CodexApproval) -> PhoneOffer {
    let full_len = asked.text.chars().count();
    let options_full: Vec<FullOption> = asked.options.iter().map(|o| FullOption { n: o.n, label: option_label(&o.label), kind: o.kind, needs_text: o.needs_text }).collect();
    PhoneOffer {
        name: shown.to_string(),
        text: asked.text.chars().take(super::notices::PHONE_TEXT_MAX).collect(),
        complete: asked.complete && full_len <= super::notices::PHONE_TEXT_MAX,
        options: Vec::new(),
        options_full,
        risk: super::perm_risk::Risk::default(),
        full_len,
        answer_in_window: true,
        hash: crate::term_remote::hash_hex(&format!("codex\u{0}{}", asked.text)),
    }
}

impl<R: Runner, F: Fs> TermService<R, F> {
    pub(super) fn codex_row_of(&self, partner: &PartnerId) -> Option<String> {
        self.current_partner_rows(partner).into_iter().find(|row| self.is_codex_row(row))
    }

    pub(super) fn codex_process_of(&self, os: &dyn switch::Os, partner: &PartnerId) -> Option<u32> {
        let row = self.codex_row_of(partner)?;
        let host = self.inner.lock().unwrap().sessions.iter().find(|s| s.id == row)?.window.gui_pid;
        let under = self.runner.descendants_of(host);
        let codex = os.processes().into_iter().filter(|p| under.contains(&p.pid) && super::open_wait::engine_of(os, p) == Some(crate::bridge::engines::codex::ENGINE_ID));
        codex.map(|p| p.pid).find(|pid| self.term_of_process(os, *pid).and_then(|term| self.row_of_term(&term)).as_deref() == Some(row.as_str()))
    }

    #[cfg(term_host)]
    pub(super) fn live_process_of(&self, partner: &PartnerId) -> Option<u32> {
        #[cfg(windows)]
        let os = switch::RealOs;
        #[cfg(not(windows))]
        let os = super::term_ident::ProcOs::new();
        self.live_session_of(partner).or_else(|| self.codex_process_of(&os, partner))
    }

    pub(super) fn codex_offer_with(&self, partner: &PartnerId, pid: Option<u32>) -> Result<PhoneOffer, String> {
        let (snap, text) = self.partner_screen_checked(partner, pid)?;
        let asked = approval(&text).ok_or(PROMPT_GONE)?;
        Ok(codex_offer(&self.row_display(&snap.id), &asked))
    }
}
