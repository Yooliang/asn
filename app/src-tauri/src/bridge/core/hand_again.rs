use super::*;

const HANDED_AGAIN_MAX: usize = 1000;

impl Core {
    pub(super) fn never_left(&self, p: &Pending) -> bool {
        self.cfg.forward_hook && self.via_worker(p.target_id.as_ref()) && !self.parser.tried_to_send(&p.id) && forward_gate::read_applied(&self.cfg.work_dir, &p.id).is_none() && !self.handed_again.contains(&p.id)
    }

    pub(super) fn hand_again(&mut self, p: &Pending) {
        if self.handed_again.len() >= HANDED_AGAIN_MAX {
            self.handed_again.clear();
        }
        self.handed_again.insert(p.id.as_str().into());
        self.log.line(&format!("forward timeout while offline id={} -> {}: never sent to the window, will be handed again once", p.id, p.target));
        self.remove(&p.id);
        if p.room.is_some() {
            self.rewind_rooms(std::slice::from_ref(p));
        }
        self.retry_at.get_or_insert(self.now);
    }

    pub(super) fn rewind_rooms(&mut self, again: &[Pending]) {
        let asked: Vec<(&str, &RoomRef)> = again.iter().filter_map(|p| Some((p.id.as_str(), p.room.as_ref()?))).collect();
        for (id, r) in &asked {
            let ck = Cursors::key(&r.id, &r.member);
            let cur = self.cursors.get(&ck).unwrap_or(0);
            let (hi, ids) = self.room_redo.entry(ck).or_insert((cur, HashSet::new()));
            *hi = cur.max(*hi);
            ids.insert(id.to_string());
        }
        self.save_room_redo();
        for (_, r) in asked {
            let (ck, before) = (Cursors::key(&r.id, &r.member), r.seq.saturating_sub(1));
            if self.cursors.get(&ck).is_some_and(|c| c > before) {
                self.save_cursor(&ck, before);
            }
            self.log.line(&format!("room={} #{} unfinished: cursor moved back, will be handed again once", r.id, r.seq));
        }
    }
}
