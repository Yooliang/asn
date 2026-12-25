use super::*;

const NOTE: &str = "（收發室）這則因收發室重開重送，上一輪可能做到一半，先確認現況再動手。";

fn with_note(text: &str) -> String {
    match text.split_once('\n') {
        Some((head, rest)) => format!("{head}\n{NOTE}\n{rest}"),
        None => format!("{text}\n{NOTE}"),
    }
}

impl Core {
    pub(super) fn respond_keep(&mut self, id: &str, text: &str) {
        if let Some(i) = self.idx(id).filter(|&i| !self.pending[i].no_reply) {
            self.pending[i].redo = Some(text.to_string());
        }
    }

    pub(super) fn respond_done(&mut self, id: &str) {
        if self.cfg.respond.is_none() {
            return;
        }
        channel_turns::clear(&self.cfg.work_dir, id);
        self.redo_parts.remove(id);
        if let Some(i) = self.idx(id) {
            self.pending[i].redo = None;
            self.persist();
        }
    }

    pub(super) fn respond_note_left(&mut self) {
        self.respond_left = self.pending.iter().filter(|p| p.redo.is_some()).map(|p| p.id.clone().into()).collect();
    }

    pub(super) async fn respond_redo(&mut self) {
        let Some(me) = self.cfg.respond.clone() else { return };
        let left = std::mem::take(&mut self.respond_left);
        let open: Vec<(String, String)> = self.pending.iter().filter(|p| left.contains(&p.id) && matches!(p.state, State::Waiting | State::Notified)).filter_map(|p| Some((p.id.clone(), p.redo.clone()?))).collect();
        for (id, text) in open {
            if channel_turns::resent(&self.cfg.work_dir, &id) {
                self.log.line(&format!("id={id} unfinished after one resend: giving up"));
                self.on_fail(&id, CHANNEL_GIVE_UP).await;
                continue;
            }
            if let Err(e) = self.sink.say(forward_text(&self.parser.nonce, &id, &me, &with_note(&text))) {
                self.log.line(&format!("id={id} not handed again: {e}"));
                break;
            }
            if let Err(e) = channel_turns::mark_resent(&self.cfg.work_dir, &id) {
                self.log.line(&format!("id={id} cannot record the resend: {e}"));
            }
            self.respond_open = true;
            if let Some(i) = self.idx(&id) {
                (self.pending[i].state, self.pending[i].t, self.pending[i].notified_at, self.pending[i].replied) = (State::Waiting, self.now, None, false);
            }
            self.log.line(&format!("id={id} unfinished before the worker restarted: handed again once"));
        }
        self.persist();
    }

    #[cfg(test)]
    pub(in crate::bridge) async fn respond_parts_for_test(&mut self, id: &str, parts: &[&str]) {
        let me = self.cfg.respond.clone().unwrap();
        let o = Origin::of(&self.pending[self.idx(id).unwrap()]);
        for part in parts {
            self.send_reply(&me, &o, part, None).await;
        }
        self.respond_done(id);
    }
}
