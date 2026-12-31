use super::unmoved::Kept;
use super::*;

impl Core {
    pub(super) fn rekey_kept_files(&mut self, from: &PartnerId, to: &PartnerId) {
        if let Err(e) = self.outbox.rekey(from, to) {
            self.log.line(&format!("reply outbox not moved from {from} to {to}: {e}"));
        }
        self.unmoved.follow(from, to);
        for what in [Kept::Letters, Kept::Usage] {
            self.move_kept(what, from, to);
        }
    }

    pub(in crate::bridge::core) fn retry_unmoved(&mut self, now: u64) {
        for (what, from, to) in self.unmoved.due(now) {
            self.move_kept(what, &from, &to);
        }
    }

    fn move_kept(&self, what: Kept, from: &PartnerId, to: &PartnerId) {
        let now = self.now;
        match what {
            Kept::Letters => self.unmoved.settle(what, from, to, self.corr.rekey(from, to, &self.shown_of(to), now), now),
            Kept::Usage => {
                let Some(dir) = self.cfg.data_dir.clone() else { return };
                let (unmoved, old, new) = (self.unmoved.clone(), from.clone(), to.clone());
                crate::bridge::usage_totals::rekey_later(dir, from.clone(), to.clone(), move |res| unmoved.settle(what, &old, &new, res, now));
            }
        }
    }
}

#[cfg(test)]
impl Core {
    pub(in crate::bridge) fn test_keep_notice_for(&mut self, id: &PartnerId) {
        self.outbox.items.push(super::outbox::OutboxItem { client_id: crate::relay::new_client_id(), to_node: "W".into(), to_agent: "W-A".into(), reply_to: "00000000-0000-0000-0000-000000008734".into(), from_agent: "T-B".into(), notice: true, behalf: Some(id.clone()), first_failed_at: self.now, next_at: self.now, ..Default::default() });
        self.outbox.persist().unwrap();
    }

    pub(in crate::bridge) fn test_saved_notice_behalf(&self) -> Vec<Option<PartnerId>> {
        super::outbox::Outbox::load(&self.cfg.work_dir).0.items.into_iter().map(|i| i.behalf).collect()
    }
}

#[cfg(test)]
impl Core {
    pub(in crate::bridge) fn test_tell_only(&mut self, id: &str, to: &PartnerId) {
        let back = Origin { id: id.to_string(), from_node: "W".into(), from_agent: "W-B".into() };
        self.told_only.insert(id.into(), (Some(to.clone()), Some(back), self.now));
        self.persist();
    }

    pub(in crate::bridge) fn test_move_id(&mut self, from: &PartnerId, to: &PartnerId) {
        assert!(self.identity.directory.rekey(&self.identity.token, self.identity.gen, from, to));
        self.move_to_new_ids(&[(from.clone(), to.clone())]);
    }

    pub(in crate::bridge) fn test_told_to(&self, id: &str) -> Option<Option<PartnerId>> {
        self.told_only.get(id).map(|(to, _, _)| to.clone())
    }
}
