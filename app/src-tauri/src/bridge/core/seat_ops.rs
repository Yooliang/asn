use super::*;
use crate::bridge::room_seats;

impl Core {
    fn seated(&self, member: &str) -> Option<PartnerId> {
        self.partner_seen(&self.member_target("room", member)).filter(|id| !self.identity.is_fleeting(id))
    }

    pub(super) fn settle_seats(&mut self, room: &Value) {
        let here: Vec<(String, PartnerId)> = room_seats::members_of(room).into_iter().filter_map(|m| Some((m.clone(), self.seated(&m)?))).collect();
        let moved = match self.seats.settle(room, &here, &mut self.cursors, self.now) {
            Ok(moved) => moved,
            Err(e) => return self.log.line(&format!("rooms seats save failed: {e}")),
        };
        if moved.is_empty() {
            return;
        }
        let id = room.get("id").and_then(Value::as_str).unwrap_or("");
        if let Err(e) = self.held.follow(id, &moved) {
            self.log.line(&format!("rooms held save failed: {e}"));
        }
        let redo: Vec<_> = moved.iter().filter_map(|m| Some((Cursors::key(id, &m.to), self.room_redo.remove(&Cursors::key(id, &m.from))?))).collect();
        if !redo.is_empty() {
            self.room_redo.extend(redo);
            self.save_room_redo();
        }
        for m in moved {
            for p in self.pending.iter_mut().filter(|p| p.target_id.as_ref() == Some(&m.who)) {
                if let Some(r) = p.room.as_mut().filter(|r| r.id == id && r.member == m.from) {
                    r.window = m.post_as();
                    r.member = m.to.clone();
                }
            }
            self.log.line(&format!("room={id} member {} is now {}: read position moved along", m.from, m.to));
        }
        self.persist();
    }

    pub(super) fn seat_window(&self, room_id: &str, member: &str) -> Option<PartnerId> {
        self.seats.who(room_id, member).filter(|who| self.window(Some(who)).is_some()).cloned()
    }

    pub(super) fn rekey_seats(&mut self, from: &PartnerId, to: &PartnerId) {
        if let Err(e) = self.seats.rekey(from, to) {
            self.log.line(&format!("rooms seats save failed: {e}"));
        }
    }
}
