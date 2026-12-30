use super::*;

pub(super) const GIVEN_UP_MAX: usize = 500;

impl Outbox {
    pub(super) fn note_given_up(&mut self, reply_to: &str) {
        let id = MailId::from(reply_to.to_string());
        self.given_up.retain(|(m, _)| *m != id);
        self.given_up.push_back((id, false));
        while self.given_up.len() > GIVEN_UP_MAX {
            self.given_up.pop_front();
        }
    }

    pub(super) fn was_given_up(&self, reply_to: &str) -> bool {
        let id = MailId::from(reply_to.to_string());
        self.has_gave_up(reply_to) || self.given_up.iter().any(|(m, _)| *m == id)
    }

    fn first_drop_after_notice(&mut self, reply_to: &str) -> bool {
        if self.has_gave_up(reply_to) {
            return false;
        }
        let id = MailId::from(reply_to.to_string());
        self.given_up.iter_mut().find(|(m, _)| *m == id).is_some_and(|(_, told)| !std::mem::replace(told, true))
    }

    pub(super) fn tomb_clear(&mut self) {
        let kept = std::mem::take(&mut self.tomb);
        if let Err(e) = self.tomb_write() {
            self.tomb = kept;
            self.tomb_left = Some(e.to_string());
        }
    }
}

impl Core {
    pub(super) fn drop_late_part(&mut self, from: &str, o: &Origin) {
        self.log.line(&format!("reply id={} later part dropped: the mail was already given up", o.id));
        if !self.outbox.first_drop_after_notice(&o.id) || self.is_engine_window(from) {
            return;
        }
        let to = Self::node_agent(&mail::head_name(&o.from_node), &mail::head_name(&o.from_agent));
        self.tell_window(self.partner_at(from).as_ref(), &format!("（收發室）你剛才對信件 {} 的回信沒有寄出：這封信的回信先前寄不出去，已經放棄。要告訴對方請另寄一封新信，第一行寫 [RELAY 寄信] to={to} reply=no（要等對方回信就寫 reply=yes）。（這是系統通知，不用回覆。）", o.id));
    }

    pub(super) fn marker_failed(&mut self, what: &str, reply_to: &str, e: &str) {
        self.log.line(&format!("reply outbox: give-up marker not {what} id={reply_to}: {e}"));
        if !std::mem::replace(&mut self.outbox.marker_told, true) {
            self.outbox_bad_pending.get_or_insert(self.now);
        }
    }

    pub(super) fn log_tomb_left(&mut self) {
        if let Some(e) = self.outbox.tomb_left.take() {
            self.log.line(&format!("reply outbox saved, but the give-up marker could not be removed: {e}"));
        }
    }
}
