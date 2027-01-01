use super::*;
use crate::bridge::engines::acp_worker::{stopped_text, OLD_TIMER};

const PAST_MAX: usize = 200;
const TIMERS_MAX: usize = 200;
const BACKGROUND_MAX: usize = 200;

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
        self.send_later(from, p, text).await;
    }

    async fn send_later(&mut self, from: &str, p: Pending, text: &str) {
        let id = p.id.as_str();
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
        let mut sent = true;
        let (said, last) = self.last_word(&o.id, text, None);
        let mut parts = reply_parts::reply_parts(&said).into_iter().peekable();
        while let Some(part) = parts.next().filter(|_| sent) {
            let expects = parts.peek().map(|_| false).or(last);
            sent = !matches!(self.send_part(from, &o, &part, expects).await, outbox::ReplyOutcome::Failed);
        }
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

    pub(super) fn on_background(&mut self, id: String, on: bool) {
        let known = self.background.iter().position(|(k, _)| *k == id);
        match (known, on) {
            (None, true) => {
                let Some(p) = self.asked_by(&id) else {
                    return self.log.line(&format!("background work id={id} not kept: that mail is not known any more"));
                };
                if self.background.len() >= BACKGROUND_MAX {
                    let (oldest, _) = self.background.remove(0);
                    self.log.line(&format!("background work id={oldest} not kept any more: already {BACKGROUND_MAX} mails"));
                }
                self.background.push((id, Pending { state: State::Waiting, redo: None, ..p }));
            }
            (Some(i), false) => {
                self.background.remove(i);
            }
            _ => return,
        }
        self.persist();
    }

    pub(super) async fn background_left_tick(&mut self) {
        if !self.roster_ok {
            return;
        }
        while let Some(id) = self.background_left.pop() {
            let Some((_, p)) = self.background.iter().find(|(k, _)| *k == id).cloned() else { continue };
            let who = self.roster.iter().find(|w| w.partner_id.is_some() && w.partner_id == p.target_id).map_or_else(|| p.target.clone(), |w| w.name.clone());
            self.send_later(&who, p, &stopped_text(&who)).await;
            self.on_background(id, false);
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
