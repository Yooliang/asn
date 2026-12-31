use super::*;

pub(super) struct Followed {
    setting: String,
    id: PartnerId,
}

impl Core {
    pub(super) fn note_seats(&self) {
        let ids = self.roster.iter().filter_map(|w| w.partner_id.clone());
        self.roster_health.set_seats(ids.map(|id| (id.clone(), self.known.alias_of(&id))).collect());
    }

    pub(super) fn follow_unaddressed(&mut self) {
        let Some(dir) = self.cfg.data_dir.clone() else { return };
        let set = crate::bridge::read_settings(&dir).unaddressed_to;
        let kept = self.unaddressed_id.take().filter(|f| f.setting == set && self.window(Some(&f.id)).is_some()).map(|f| f.id);
        if set.is_empty() {
            return;
        }
        let here = self.partners_at(None, &set);
        let Some(id) = kept else {
            if let [one] = here.as_slice() {
                self.unaddressed_id = Some(Followed { setting: set, id: one.clone() });
            }
            return;
        };
        let now_called = self.shown_of(&id);
        if here.contains(&id) || self.partners_at(None, &now_called).as_slice() != [id.clone()] {
            self.unaddressed_id = Some(Followed { setting: set, id });
            return;
        }
        let saved = crate::bridge::update_settings(&dir, |s| {
            if s.unaddressed_to == set {
                s.unaddressed_to = now_called.clone();
            }
        });
        let setting = match saved {
            Ok(()) => {
                self.log.line(&format!("unaddressed mail now goes to {now_called}: the partner set in the settings was renamed from {set}"));
                now_called
            }
            Err(e) => {
                self.log.line(&format!("unaddressed mail setting still says {set}, the partner is now {now_called}: {e}"));
                set
            }
        };
        self.unaddressed_id = Some(Followed { setting, id });
    }
}
