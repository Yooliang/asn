use super::*;

pub(super) const GIVEN_UP_MAX: usize = 500;

impl Outbox {
    pub(super) fn note_given_up(&mut self, reply_to: &str) {
        self.forget_given_up(reply_to);
        self.given_up.push_back((MailId::from(reply_to.to_string()), false));
        while self.given_up.len() > GIVEN_UP_MAX {
            self.given_up.pop_front();
        }
    }

    pub(super) fn was_given_up(&self, reply_to: &str) -> bool {
        self.has_gave_up(reply_to) || self.given_up.iter().any(|(m, _)| m.as_str() == reply_to)
    }

    pub(in crate::bridge::core) fn forget_given_up(&mut self, reply_to: &str) {
        self.given_up.retain(|(m, _)| m.as_str() != reply_to);
    }

    fn first_drop(&mut self, reply_to: &str) -> bool {
        self.given_up.iter_mut().find(|(m, _)| m.as_str() == reply_to).is_some_and(|(_, told)| !std::mem::replace(told, true))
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
        if self.outbox.first_drop(&o.id) && !self.is_engine_window(from) {
            self.tell_window(self.partner_at(from).as_ref(), &crate::i18n::text("zh-Hant", "bridge.reply_given_up", &[("id", &o.id)]));
        }
    }

    pub(super) fn marker_failed(&mut self, reply_to: &str, e: &str) {
        self.log.line(&format!("reply outbox: give-up marker not saved id={reply_to}: {e}"));
        if !std::mem::replace(&mut self.outbox.marker_told, true) {
            self.outbox_bad_pending.get_or_insert(self.now);
        }
    }

    pub(super) fn log_tomb_left(&mut self) {
        if let Some(e) = self.outbox.tomb_left.take() {
            self.log.line(&format!("reply outbox saved, but the give-up marker could not be removed: {e}"));
        }
    }

    #[cfg(test)]
    pub(crate) fn outbox_test_as_notice(&mut self, client_id: &str) {
        self.outbox.items.iter_mut().filter(|i| i.client_id == client_id).for_each(|i| i.notice = true);
    }
}
