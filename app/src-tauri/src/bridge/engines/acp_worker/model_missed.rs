use super::*;
use crate::bridge::engines::{acp_config::WorkerKey, acp_missed};

impl Worker {
    pub(in crate::bridge::engines) fn model_chosen_here(&self) {
        self.st.lock().unwrap().chosen_here = true;
    }

    fn missed_key(&self) -> Option<WorkerKey> {
        self.i.cfg.key().filter(|k| !self.i.store.is_shared(k))
    }

    fn missed_log(&self, done: Result<(), String>) {
        if let Err(e) = done {
            self.log(format!("missed model note not saved: {e}"));
        }
    }

    pub(super) fn settle_missed_model(&self, started: bool) {
        let Some(key) = self.missed_key() else { return };
        let (chosen_here, waiting, model) = {
            let s = self.st.lock().unwrap();
            (s.chosen_here, s.record_model_pending.is_some(), s.model.clone())
        };
        let dir = &self.i.work_dir;
        if self.i.record_model_on_start.is_none() {
            if started {
                self.missed_log(acp_missed::came_back(dir, &key, &self.effective_model()));
            }
        } else if waiting && started {
            self.missed_log(acp_missed::clear(dir, key.as_str()));
        } else if waiting && chosen_here && !model.is_empty() {
            self.missed_log(acp_missed::note(dir, &key, &model));
        }
    }

    pub(super) fn note_refused_model(&self, model: &str) {
        let chosen_here = self.st.lock().unwrap().chosen_here;
        if let Some(key) = self.missed_key().filter(|_| chosen_here) {
            self.missed_log(acp_missed::note(&self.i.work_dir, &key, model));
        }
    }

    pub(super) fn forget_missed_model(&self) {
        if let Some(key) = self.missed_key() {
            self.missed_log(acp_missed::clear(&self.i.work_dir, key.as_str()));
        }
    }
}
