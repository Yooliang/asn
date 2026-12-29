use super::*;

impl Core {
    pub(super) fn rekey_kept_files(&mut self, from: &PartnerId, to: &PartnerId) {
        let mut told = false;
        for (who, _) in self.told_only.values_mut().filter(|(who, _)| who.as_ref() == Some(from)) {
            *who = Some(to.clone());
            told = true;
        }
        if told {
            self.persist();
        }
        if let Err(e) = self.outbox.rekey(from, to) {
            self.log.line(&format!("reply outbox not moved from {from} to {to}: {e}"));
        }
        let shown = self.shown_of(to);
        if let Err(e) = self.corr.rekey(from, to, &shown, self.now) {
            self.log.line(&format!("correspondence log not moved from {from} to {to}: {e}"));
        }
        if let Some(dir) = self.cfg.data_dir.clone() {
            if let Err(e) = crate::bridge::usage_totals::rekey(&dir, from, to) {
                self.log.line(&format!("usage totals not moved from {from} to {to}: {e}"));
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
        self.told_only.insert(id.into(), (Some(to.clone()), Some(back)));
        self.persist();
    }

    pub(in crate::bridge) fn test_told_to(&self, id: &str) -> Option<Option<PartnerId>> {
        self.told_only.get(id).map(|(to, _)| to.clone())
    }
}
