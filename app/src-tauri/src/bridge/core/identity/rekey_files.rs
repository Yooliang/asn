use super::unmoved::IdFile;
use super::*;

impl Core {
    pub(super) fn rekey_kept_files(&mut self, from: &PartnerId, to: &PartnerId) {
        if let Err(e) = self.outbox.rekey(from, to) {
            self.log.line(&format!("reply outbox not moved from {from} to {to}: {e}"));
        }
        if let Err(e) = crate::bridge::core::marks::rekey_delivered(&self.cfg.work_dir, from, to) {
            self.log.line(&format!("delivery records not moved from {from} to {to}: {e}"));
        }
        self.unmoved.follow(from, to);
        let files: &[IdFile] = if self.cfg.data_dir.is_some() { &[IdFile::Letters, IdFile::Usage] } else { &[IdFile::Letters] };
        self.unmoved.begin(files, from, to, self.now);
        for file in files.iter().copied() {
            self.move_file(file, from, to, self.now);
        }
    }

    pub(in crate::bridge::core) fn retry_unmoved(&mut self, now: u64) {
        for (file, from, to) in self.unmoved.due(now) {
            self.move_file(file, &from, &to, now);
        }
    }

    fn move_file(&self, file: IdFile, from: &PartnerId, to: &PartnerId, now: u64) {
        match file {
            IdFile::Letters => self.unmoved.settle(file, from, to, self.corr.rekey(from, to, &self.shown_of(to), now)),
            IdFile::Usage => {
                let Some(dir) = self.cfg.data_dir.clone() else { return };
                let (unmoved, directory, old, new) = (self.unmoved.clone(), self.identity.directory.clone(), from.clone(), to.clone());
                let newest = move || directory.now_id(&new);
                crate::bridge::usage_totals::rekey_later(dir, from.clone(), newest.clone(), move |res| unmoved.settle(file, &old, &newest(), res));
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
        self.test_change_id_only(from, to);
        self.move_to_new_ids(&[(from.clone(), to.clone())]);
    }

    pub(in crate::bridge) fn test_change_id_only(&mut self, from: &PartnerId, to: &PartnerId) {
        assert!(self.identity.directory.rekey(&self.identity.token, self.identity.gen, from, to));
    }

    pub(in crate::bridge) fn test_told_to(&self, id: &str) -> Option<Option<PartnerId>> {
        self.told_only.get(id).map(|(to, _, _)| to.clone())
    }
}
