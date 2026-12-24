use super::*;
use crate::launch::claude_screen::{option_label, ClaudeOption, FullOption, OptionKind};
use crate::launch::codex_screen::{approval, CodexApproval, CodexOption};
use crate::launch::switch;

pub(super) const PICK_IN_CODEX: &str = "這一項請到 Codex 視窗選";
pub(super) const CODEX_STILL: &str = "已經送出，但畫面沒有變，請到 Codex 視窗看一下";
pub(super) const CODEX_UNSURE: &str = "已經送出，但確認不了結果，請到 Codex 視窗看一下";
const SETTLE_WAIT: std::time::Duration = std::time::Duration::from_millis(300);
const SETTLE_TRIES: usize = 10;

fn only_in_window(o: &CodexOption) -> bool {
    o.needs_text || o.n > 9 || !matches!(o.kind, OptionKind::AllowOnce | OptionKind::Deny)
}

fn codex_risk(asked: &CodexApproval) -> super::perm_risk::Risk {
    super::perm_risk::Risk { uncertain: true, ..super::perm_risk::assess(&asked.text, asked.options.len(), None) }
}

fn codex_offer(shown: &DisplayName, asked: &CodexApproval) -> PhoneOffer {
    let full_len = asked.text.chars().count();
    let options_full: Vec<FullOption> = asked.options.iter().map(|o| FullOption { n: o.n, label: option_label(&o.label), kind: o.kind, needs_text: o.needs_text, in_window: only_in_window(o) }).collect();
    let answer_in_window = options_full.iter().all(|o| o.in_window);
    PhoneOffer {
        name: shown.to_string(),
        text: asked.text.chars().take(super::notices::PHONE_TEXT_MAX).collect(),
        complete: asked.complete && full_len <= super::notices::PHONE_TEXT_MAX,
        options: options_full.iter().filter(|o| !o.in_window && o.kind == OptionKind::Deny).map(|o| ClaudeOption { n: o.n, label: o.label.clone() }).collect(),
        options_full,
        risk: codex_risk(asked),
        full_len,
        answer_in_window,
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

    pub(super) fn codex_answer_with(&self, partner: &PartnerId, hash: &str, n: u32, pid: Option<u32>) -> Result<(), String> {
        let read = || -> Result<Option<(SessionSnap, PhoneOffer)>, String> {
            let (snap, text) = self.partner_screen_checked(partner, pid)?;
            Ok(approval(&text).map(|asked| (snap, codex_offer(&DisplayName::new(""), &asked))))
        };
        let (snap, offer) = read()?.ok_or(PROMPT_GONE)?;
        if offer.hash != hash {
            return Err("提示內容變了，沒有送出".into());
        }
        let picked = offer.options_full.iter().find(|o| o.n == n).ok_or("這個提示沒有這個選項")?;
        if picked.in_window {
            return Err(PICK_IN_CODEX.into());
        }
        self.send_choice_digit(&snap, n)?;
        for _ in 0..SETTLE_TRIES {
            self.runner.sleep(SETTLE_WAIT);
            match read() {
                Ok(Some((_, now))) if now.hash == hash => {}
                Ok(_) => return Ok(()),
                Err(_) => return Err(CODEX_UNSURE.into()),
            }
        }
        Err(CODEX_STILL.into())
    }
}
