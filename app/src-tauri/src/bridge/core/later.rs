use super::*;

const PAST_MAX: usize = 200;

impl Core {
    pub(super) fn keep_past(&mut self, id: &str) {
        if let Some(p) = self.pending.iter().find(|p| p.id == id && p.channel) {
            if self.past.len() >= PAST_MAX {
                self.past.pop_front();
            }
            self.past.push_back(p.clone());
        }
    }

    pub(super) async fn on_later(&mut self, from: &str, id: &str, text: &str) {
        let Some(p) = self.pending.iter().chain(self.past.iter().rev()).find(|p| p.id == id).cloned() else {
            self.log.line(&format!("later result from {from} id={id} dropped: the mail it belongs to is not known any more"));
            return;
        };
        let o = Origin::of(&p);
        let who = self.partner_seen(from);
        let (to, sent) = match &p.room {
            Some(_) if rooms::is_no_reply(text) => return,
            Some(r) => (format!("群組 {}", r.id), self.post_room(r, text).await),
            None => (Self::node_agent(&o.from_node, &o.from_agent), !matches!(self.send_reply(from, &o, text, None).await, outbox::ReplyOutcome::Failed)),
        };
        if sent {
            self.corr_note(who.as_ref(), Dir::Replied, from, &to, &o.id, text, &[]);
        }
        self.log.line(&format!("later result from {from} id={id} sent={sent}"));
    }
}
