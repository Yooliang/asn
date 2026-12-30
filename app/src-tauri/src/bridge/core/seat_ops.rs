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
        for f in self.fwd_rooms.values_mut().filter(|f| f.room_id == id) {
            if let Some(m) = moved.iter().find(|m| m.from == f.member) {
                f.member = m.to.clone();
            }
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

    pub(super) fn room_now(&self, r: &RoomRef, who: Option<&PartnerId>) -> RoomRef {
        let seat = who.filter(|_| !r.window.is_empty()).and_then(|who| self.seats.seat_now(&r.id, who)).filter(|(member, _)| *member != r.member);
        seat.map_or_else(|| r.clone(), |(member, window)| RoomRef { member, window, ..r.clone() })
    }

    async fn reseat(&mut self, room_id: &str) {
        let list = match self.relay.api("room_list&brief=1", None).await {
            Ok(v) => v.get("rooms").and_then(Value::as_array).cloned().unwrap_or_default(),
            Err(e) => return self.log.line(&format!("room_list failed: {e}")),
        };
        for room in list.iter().filter(|r| r.get("id").and_then(Value::as_str) == Some(room_id)) {
            self.settle_seats(room);
        }
    }

    pub(super) async fn post_room_seated(&mut self, r: &RoomRef, who: Option<&PartnerId>, body: &str, client_id: &str) -> Result<(), String> {
        let at = self.room_now(r, who);
        let res = self.post_room_as(&at, body, client_id).await;
        if !res.as_ref().is_err_and(|e| e.contains("unknown_agent")) {
            return res;
        }
        self.reseat(&r.id).await;
        let moved = self.room_now(r, who);
        if moved == at { res } else { self.post_room_as(&moved, body, client_id).await }
    }

    pub(super) fn rekey_seats(&mut self, from: &PartnerId, to: &PartnerId) {
        if let Err(e) = self.seats.rekey(from, to) {
            self.log.line(&format!("rooms seats save failed: {e}"));
        }
        for p in self.past.iter_mut().chain(self.timers.iter_mut().chain(&mut self.background).map(|(_, p)| p)).filter(|p| p.target_id.as_ref() == Some(from)) {
            p.target_id = Some(to.clone());
        }
        let mut told = false;
        for (who, _, _) in self.told_only.values_mut().filter(|(who, _, _)| who.as_ref() == Some(from)) {
            *who = Some(to.clone());
            told = true;
        }
        if told {
            self.persist();
        }
        if let Err(e) = self.room_outbox.rekey(from, to) {
            self.log.line(&format!("room reply outbox save failed: {e}"));
        }
    }
}
