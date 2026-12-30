use super::*;

impl Core {
    pub(super) fn resend_unsent(&mut self, ids: Vec<String>) {
        if self.cfg.respond.is_some() || !self.cfg.forward_hook {
            return;
        }
        for id in ids {
            let waiting = self.idx(&id).is_some_and(|i| self.pending[i].state == State::Forwarding);
            if !waiting || self.probe_id.as_deref() == Some(id.as_str()) {
                continue;
            }
            let Some((to, text)) = self.fwd_text.get(&id).cloned() else { continue };
            if self.unsent_once.len() >= 1000 {
                self.unsent_once.clear();
            }
            if !self.unsent_once.insert(id.as_str().into()) {
                self.log.line(&format!("worker turn ended without sending id={id} again: waiting for the forward timeout"));
                continue;
            }
            let payload = self.register_forward(&id, &to, &text);
            self.write_inflight();
            match self.sink.say(payload) {
                Ok(_) => {
                    self.fwd_turn_open = Some(self.now);
                    self.log.line(&format!("worker turn ended without sending id={id}: handed again to {to}"));
                }
                Err(e) => self.log.line(&format!("worker turn ended without sending id={id}: hand again failed: {e}")),
            }
        }
    }

    pub(super) fn answered_anyway(&self, p: &Pending) -> bool {
        let may_have_arrived = !self.cfg.forward_hook || self.parser.tried_to_send(&p.id);
        self.replied_directly(&p.id) || (may_have_arrived && self.sent_to_sender(p))
    }
}
