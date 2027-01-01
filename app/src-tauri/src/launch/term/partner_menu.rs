use super::*;
use crate::launch::claude_screen::{phone_label, status_code, ClaudeOption, ClaudeScreenKind, FullOption, OptionKind};
use crate::launch::menu_screen::Menu;
use crate::launch::screen_reading::unknown::menu_of;
use crate::launch::perm_risk;

const SETTLE_WAIT: std::time::Duration = std::time::Duration::from_millis(300);
const SETTLE_TRIES: usize = 10;

pub(super) fn menu_code(screen: &str) -> Option<&'static str> {
    let kind = if menu_of(screen)?.asks_leave() { ClaudeScreenKind::Permission } else { ClaudeScreenKind::Question };
    Some(status_code(kind))
}

pub(super) fn menu_offer(shown: &DisplayName, asked: &Menu, cwd: Option<&str>) -> PhoneOffer {
    let full_len = asked.text.chars().count();
    let leave = asked.asks_leave();
    let options_full: Vec<FullOption> = asked.rows.iter().filter(|r| !r.typed).map(|r| FullOption { n: r.n, label: phone_label(&r.label), kind: r.kind }).collect();
    let listed = if asked.numbered { asked.rows.len() } else { 0 };
    PhoneOffer {
        name: shown.to_string(),
        text: asked.text.chars().take(super::notices::PHONE_TEXT_MAX).collect(),
        complete: asked.complete && full_len <= super::notices::PHONE_TEXT_MAX,
        options: options_full.iter().filter(|o| !leave || o.kind == OptionKind::Deny).map(|o| ClaudeOption { n: o.n, label: o.label.clone() }).collect(),
        options_typed: asked.typed_rows().into_iter().map(|(n, label)| ClaudeOption { n, label: phone_label(&label) }).collect(),
        tells_after: asked.tells_after(),
        options_full,
        risk: if leave { perm_risk::assess(&asked.text, listed, cwd.filter(|c| !c.is_empty())) } else { perm_risk::Risk::default() },
        full_len,
        hash: crate::term_remote::hash_hex(&format!("menu\u{0}{}", asked.text)),
    }
}

impl<R: Runner, F: Fs> TermService<R, F> {
    pub(super) fn menu_row_of(&self, partner: &PartnerId) -> Option<String> {
        match self.current_partner_rows(partner).as_slice() {
            [row] if !self.is_claude_row(row) => Some(row.clone()),
            _ => None,
        }
    }

    fn menu_on(&self, row: &str) -> Result<Option<(SessionSnap, Menu, PhoneOffer)>, String> {
        let snap = self.snapshot_p(row, true)?;
        self.verify_window(&snap)?;
        let (snap, text) = self.screen_of_live_window(row, snap)?;
        Ok(menu_of(&text).map(|asked| {
            let offer = menu_offer(&self.row_display(row), &asked, Some(&snap.cwd));
            (snap, asked, offer)
        }))
    }

    pub(super) fn menu_offer_with(&self, row: &str) -> Result<PhoneOffer, String> {
        self.menu_on(row)?.map(|(_, _, offer)| offer).ok_or_else(|| PROMPT_GONE.into())
    }

    pub(super) fn menu_answer_with(&self, row: &str, hash: &str, n: u32) -> Result<(), String> {
        let (snap, asked, offer) = self.menu_on(row)?.ok_or(PROMPT_GONE)?;
        if offer.hash != hash {
            return Err(super::screen_actions::ASK_CHANGED.into());
        }
        if !offer.options_full.iter().any(|o| o.n == n) {
            return Err(super::screen_actions::NO_SUCH_OPTION.into());
        }
        let goal = asked.rows.iter().position(|r| r.n == n).ok_or(super::screen_actions::NO_SUCH_OPTION)?;
        let mut look = || match self.menu_on(row) {
            Ok(Some((_, now, offer))) => Ok(Some((now.cursor.unwrap_or(usize::MAX), offer.hash))),
            Ok(None) => Ok(None),
            Err(e) if e == PARTNER_ENDED => Ok(None),
            Err(e) => Err(e),
        };
        match asked.cursor {
            Some(cursor) if !asked.numbered => self.usage_send_with(&snap, hash, cursor, goal, &mut look, USAGE_STEP_WAIT),
            at => self.press_once(&snap, hash, &if at == Some(goal) { encode_keys(&[AnswerKey::Enter])? } else { n.to_string() }, &mut look),
        }
    }

    fn press_once(&self, snap: &SessionSnap, hash: &str, key: &str, look: &mut dyn FnMut() -> Result<Option<(usize, String)>, String>) -> Result<(), String> {
        let dir = self.dir()?;
        self.wez(&dir).send_bytes(&snap.window.sock, snap.pane_id, key)?;
        for _ in 0..SETTLE_TRIES {
            self.runner.sleep(SETTLE_WAIT);
            match look() {
                Ok(Some((_, now))) if now == hash => {}
                Ok(_) => return Ok(()),
                Err(_) => return Err(USAGE_UNSURE.into()),
            }
        }
        Err(USAGE_STILL.into())
    }
}
