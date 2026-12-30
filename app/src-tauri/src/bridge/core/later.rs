use super::*;
use crate::bridge::engines::acp_worker::OLD_TIMER;

const PAST_MAX: usize = 200;
const TIMERS_MAX: usize = 200;

impl Core {
    pub(super) fn keep_past(&mut self, id: &str) {
        if let Some(p) = self.pending.iter().find(|p| p.id == id && (p.channel || !p.no_reply)) {
            let alike = |q: &Pending| q.channel == p.channel;
            if self.past.iter().filter(|q| alike(q)).count() >= PAST_MAX {
                self.past.iter().position(alike).map(|i| self.past.remove(i));
            }
            self.past.push_back(p.clone());
        }
    }

    pub(super) async fn on_later(&mut self, from: &str, id: &str, text: &str) {
        let Some(p) = self.asked_by(id) else {
            self.log.line(&format!("later result from {from} id={id} dropped: the mail it belongs to is not known any more"));
            return;
        };
        if p.no_reply {
            return self.log.line(&format!("later result from {from} id={id} not sent: that mail needs no reply"));
        }
        let o = Origin::of(&p);
        let who = self.partner_seen(from);
        if let Some(r) = &p.room {
            if rooms::is_no_reply(text) {
                return;
            }
            let ok = self.post_room_parts(from, &o.id, (r, p.target_id.as_ref()), text).await;
            return self.log.line(&format!("later result from {from} id={id} posted={ok}"));
        }
        let to = Self::node_agent(&o.from_node, &o.from_agent);
        let sent = !matches!(self.send_reply_parts(from, &o, text, None).await.0, outbox::ReplyOutcome::Failed);
        if sent {
            self.corr_note(who.as_ref(), Dir::Replied, from, &to, &o.id, text, &[]);
        }
        self.log.line(&format!("later result from {from} id={id} sent={sent}"));
    }

    fn asked_by(&self, id: &str) -> Option<Pending> {
        match id.strip_prefix(OLD_TIMER) {
            Some(task) => self.timers.iter().find(|(t, _)| t == task).map(|(_, p)| p.clone()),
            None => self.pending.iter().chain(self.past.iter().rev().filter(|p| p.channel)).find(|p| p.id == id).cloned(),
        }
    }

    pub(super) fn on_timer(&mut self, task: String, asked_by: Option<String>) {
        let known = self.timers.iter().position(|(t, _)| *t == task);
        match (known, asked_by) {
            (None, Some(id)) => {
                let Some(p) = self.asked_by(&id) else {
                    return self.log.line(&format!("timer {task} id={id} not kept: that mail is not known any more"));
                };
                if self.timers.len() >= TIMERS_MAX {
                    self.timers.remove(0);
                }
                self.timers.push((task, Pending { state: State::Waiting, ..p }));
            }
            (Some(i), None) => {
                self.timers.remove(i);
            }
            _ => return,
        }
        self.persist();
    }
}
