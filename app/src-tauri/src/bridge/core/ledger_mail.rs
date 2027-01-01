use super::*;
use crate::bridge::clock_step::moved_back;
use crate::ledger_desk::{ledger_mark, ledger_read, ledger_replied, seat_in};
use crate::ledger_files::Writer;
use crate::ledger_hand::{ledger_keep, ledger_take, BRIDGE as BY};
use crate::ledger_pace::RENEW_MS;
use crate::letter_post::LetterSeat;
use crate::ledger_rooms::{book, failed, mail_of, pairs_by_room, partners_in, room_msg_of, Ask, Kind, LedgerRooms, Seat, Wire};

const LOOK_AGAIN_MS: u64 = 10 * 60 * 1000;
const GAVE_UP: &str = "交出去四次都沒有做完，不再重試";

#[derive(Clone, Copy)]
pub(super) struct Stopped {
    pub(super) status_at: u64,
    pub(super) since: u64,
}

#[derive(Clone)]
pub(super) struct Slip {
    pub(super) room: String,
    pub(super) member: String,
    pub(super) seq: i64,
    pub(super) taken_at: Option<u64>,
    pub(super) seen_at: u64,
    pub(super) nudged: bool,
    pub(super) rest: Option<u64>,
    pub(super) gone: Option<u64>,
    pub(super) stopped: Option<Stopped>,
    handed: bool,
    typed: bool,
}

pub(super) struct LedgerMail {
    rooms: LedgerRooms,
    pub(super) titles: crate::key_tables::RoomIdTable<String>,
    pub(super) slips: HashMap<MailId, Slip>,
    cut: HashMap<MailId, u64>,
    owed: crate::key_tables::RoomIdTable<()>,
    places: crate::key_tables::MailIdTable<(String, String, i64)>,
    pub(super) replied: crate::key_tables::MailIdSet,
    not_found: crate::key_tables::MailIdTable<u64>,
    pub(super) tick_at: std::time::Instant,
    more_coming: bool,
    pub(super) undone_unsaved: Option<Value>,
    pub(super) letter_seats: crate::key_tables::MailIdTable<LetterSeat>,
}

impl LedgerMail {
    pub(super) fn new(home: &std::path::Path) -> LedgerMail {
        LedgerMail { rooms: LedgerRooms::at(home), titles: HashMap::new(), slips: HashMap::new(), cut: HashMap::new(), owed: HashMap::new(), places: HashMap::new(), replied: Default::default(), not_found: Default::default(), tick_at: std::time::Instant::now(), more_coming: false, undone_unsaved: None, letter_seats: HashMap::new() }
    }

    pub(super) fn cut_times(&mut self) -> impl Iterator<Item = &mut u64> {
        self.cut.values_mut()
    }

    fn off(&mut self) {
        self.slips.clear();
        self.places.clear();
        self.replied.clear();
        self.not_found.clear();
        self.cut.clear();
        self.owed.clear();
        self.letter_seats.clear();
    }
}

macro_rules! wire {
    ($core:ident) => {
        &mut Wire { api: &*$core.relay, texts: &mut $core.tip_texts, now: $core.now, log: &|l: &str| $core.log.line(l) }
    };
}

impl Core {
    pub(super) async fn ledger_do(&self, act: impl FnOnce(&Writer) -> Value + Send + 'static) -> Value {
        self.ledger.rooms.run(act).await
    }

    pub(super) fn ledger_on(&self) -> bool {
        self.ledger.rooms.on()
    }

    pub(super) fn ledger_expected(&self) -> bool {
        self.ledger.rooms.expected()
    }

    pub(super) fn ledger_uses(&self, room: &str) -> bool {
        self.ledger.rooms.kind(room).is_some()
    }

    pub(super) fn ledger_has(&self, raw: &Value) -> bool {
        raw["room"].as_str().is_some_and(|room| self.ledger_uses(room))
    }

    pub(super) async fn ledger_follow(&mut self, list: &Value) -> bool {
        self.relay.pairs_on.store(list["dm_rooms"] == true, std::sync::atomic::Ordering::Relaxed);
        let was = self.ledger.rooms.on();
        let on = self.ledger.rooms.follow(list, self.now, &|l: &str| self.log.line(l)).await;
        if on && !was {
            self.ledger.rooms.remember().await;
        }
        if !on {
            self.ledger.off();
        }
        on
    }

    pub(super) fn ledger_agent(&self, member: &str) -> Option<String> {
        let here = member.strip_prefix("p:").and_then(|p| p.parse::<PartnerId>().ok()).and_then(|p| self.window(Some(&p)).map(|w| w.name.clone()));
        here.or_else(|| self.ledger.rooms.window_of(member))
    }

    pub(super) async fn pull_pairs(&mut self, list: &Value) {
        let by_room = pairs_by_room(list);
        self.ledger_leave(Kind::Pair, |room| by_room.contains_key(room)).await;
        let mut stock = Vec::new();
        for (room, seats) in &by_room {
            match self.pull_pair(room, seats).await {
                Ok(mails) => {
                    self.ledger.rooms.uses(room, Kind::Pair);
                    stock.extend(mails);
                }
                Err(why) => {
                    self.log.line(&format!("ledger: room={room} not usable, its mail comes from the inbox: {why}"));
                    self.ledger.rooms.skips(room, Kind::Pair);
                }
            }
        }
        stock.sort_by(|a, b| (a["created_at"].as_str(), a["id"].as_str()).cmp(&(b["created_at"].as_str(), b["id"].as_str())));
        if !stock.is_empty() {
            self.pull_stock(stock).await;
        }
        for room in self.ledger.rooms.all_of(Kind::Pair) {
            self.report_room(&room).await;
        }
    }

    async fn ledger_leave(&mut self, kind: Kind, still: impl Fn(&str) -> bool) {
        let gone = self.ledger.rooms.leave(kind, still, self.now).await;
        self.ledger.slips.retain(|_, s| !gone.contains(&s.room));
    }

    fn slip(&mut self, id: &str, room: &str, member: &str, seq: i64) {
        self.ledger.places.insert(id.into(), (room.to_string(), member.to_string(), seq));
        self.ledger.slips.entry(id.into()).or_insert(Slip { room: room.to_string(), member: member.to_string(), seq, taken_at: None, seen_at: self.now, nudged: false, rest: None, gone: None, stopped: None, handed: false, typed: false });
    }

    fn drop_stale_slips(&mut self, room: &str, member: &str, waiting: &Value) {
        let open: Vec<i64> = waiting["letters"].as_array().into_iter().flatten().filter_map(|l| l["seq"].as_i64()).collect();
        self.ledger.slips.retain(|_, s| s.taken_at.is_some() || s.room != room || s.member != member || open.contains(&s.seq));
    }

    async fn pull_pair(&mut self, room: &str, seats: &[&Value]) -> Result<Vec<Value>, String> {
        self.ledger.rooms.collect(wire!(self), room, Ask::pair(seats)).await?;
        let mut mails = Vec::new();
        for member in seats.iter().filter_map(|s| s["key"].as_str()) {
            let waiting = self.ledger.rooms.waiting_for(room, member, BY, self.now).await?;
            self.drop_stale_slips(room, member, &waiting);
            let to = self.ledger_agent(member);
            for letter in waiting["letters"].as_array().into_iter().flatten() {
                match mail_of(room, letter, to.as_deref()) {
                    Some(mail) => {
                        let id = mail["id"].as_str().unwrap_or_default();
                        self.slip(id, room, member, letter["seq"].as_i64().unwrap_or(0));
                        if waiting["mine"].as_array().is_some_and(|m| m.contains(&letter["seq"])) && (self.waits_for_turn(id) || self.idx(id).is_some_and(|i| self.pending[i].state == State::Held)) {
                            self.ledger.slips.entry(id.into()).and_modify(|s| s.taken_at = s.taken_at.or(Some(0)));
                        }
                        mails.push(mail);
                    }
                    None => self.log.line(&format!("ledger: room={room} #{} has no sender details, left for the next pull", letter["seq"])),
                }
            }
        }
        Ok(mails)
    }

    pub(super) async fn ledger_groups(&mut self, list: &[Value]) {
        self.ledger_leave(Kind::Group, |room| list.iter().any(|r| r["id"] == room && !partners_in(r).is_empty())).await;
    }

    pub(super) async fn pull_group(&mut self, room: &Value) -> bool {
        let Some(id) = room["id"].as_str().filter(|_| self.ledger.rooms.on()) else { return false };
        let mine = partners_in(room);
        if mine.is_empty() {
            return false;
        }
        match self.pull_group_seats(id, room, &mine).await {
            Ok(()) => {
                self.ledger.rooms.uses(id, Kind::Group);
                self.ledger.titles.insert(id.to_string(), room["name"].as_str().unwrap_or_default().to_string());
                self.report_room(id).await;
                true
            }
            Err(why) => {
                self.log.line(&format!("ledger: group={id} not usable, read the old way: {why}"));
                self.ledger.rooms.skips(id, Kind::Group);
                false
            }
        }
    }

    async fn pull_group_seats(&mut self, id: &str, room: &Value, mine: &[&Value]) -> Result<(), String> {
        let last = room["last_seq"].as_i64().unwrap_or(0);
        let seats = self.ledger.rooms.seats_of(wire!(self), id, mine, last).await?;
        let start = |s: &Seat, m: &Value| self.cursors.get(&Cursors::key(id, &s.key)).unwrap_or_else(|| super::room_msgs::first_cursor(room, m, self.now)) as i64;
        let members = seats.iter().map(|s| json!({ "id": s.who, "visible_from_seq": s.from })).collect();
        let cursors = Value::Object(seats.iter().zip(mine).map(|(s, m)| (s.who.clone(), json!({ "read_seq": m["read_seq"], "delivered_seq": 0, "acked_seq": start(s, m).min(last), "acked_ahead": [] }))).collect());
        let got = self.ledger.rooms.collect(wire!(self), id, Ask { kind: Kind::Group, name: room["name"].clone(), members, cursors, starts: json!({}), last }).await?;
        self.rooms_behind |= got.written < got.last;
        for s in &seats {
            self.hand_group(id, room, &s.who, &s.key).await?;
        }
        Ok(())
    }

    async fn redo_group(&mut self, id: &str, room: &Value, who: &str, key: &str) -> Result<bool, String> {
        let ck = Cursors::key(id, key);
        let Some((high, ids)) = self.room_redo.get(&ck).cloned() else { return Ok(true) };
        let (at, member) = (book(id), who.to_string());
        let range = json!({ "from": self.cursors.get(&ck).unwrap_or(0) + 1, "to": high });
        let got = self.ledger_do(move |w| ledger_read(&w.ledger, &at, &member, &range)).await;
        if let Some(why) = failed(&got) {
            return Err(why.to_string());
        }
        for msg in got["messages"].as_array().into_iter().flatten().map(room_msg_of) {
            let mail_id = self.seats.mail_id(id, json_u64(msg.get("seq")), key);
            if !ids.contains(&mail_id) || !self.room_redo.get(&ck).is_some_and(|(_, left)| left.contains(&mail_id)) {
                continue;
            }
            if !self.handle_room_msg(room, key, &msg).await {
                return Ok(false);
            }
            if let Some((_, left)) = self.room_redo.get_mut(&ck) {
                left.remove(&mail_id);
            }
            self.save_room_redo();
        }
        self.room_redo.remove(&ck);
        self.save_room_redo();
        Ok(true)
    }

    async fn hand_group(&mut self, id: &str, room: &Value, who: &str, key: &str) -> Result<(), String> {
        if !self.redo_group(id, room, who, key).await? {
            self.rooms_behind = true;
            return Ok(());
        }
        let waiting = self.ledger.rooms.waiting_for(id, who, BY, self.now).await?;
        self.drop_stale_slips(id, who, &waiting);
        let msgs: Vec<Value> = waiting["letters"].as_array().into_iter().flatten().map(room_msg_of).collect();
        for msg in &msgs {
            let seq = json_u64(msg.get("seq"));
            let mail_id = self.seats.mail_id(id, seq, key);
            self.slip(&mail_id, id, who, seq as i64);
            if self.ledger.slips.get(mail_id.as_str()).is_some_and(|s| s.handed) {
                continue;
            }
            let took = self.handle_room_msg(room, key, msg).await;
            if !self.ledger.slips.contains_key(mail_id.as_str()) || (took && !self.take_letter(&mail_id).await) {
                continue;
            }
            if !took {
                self.room_dup_queue(id, key, seq, &msgs);
                self.rooms_behind = true;
                break;
            }
            self.room_dup_passed(id, seq, key);
            if let Some(slip) = self.ledger.slips.get_mut(mail_id.as_str()) {
                slip.handed = true;
            }
        }
        self.settle_handed().await;
        let ck = Cursors::key(id, key);
        let acked = json_u64(self.ledger.rooms.waiting_for(id, who, BY, self.now).await?.get("acked_seq"));
        if self.cursors.get(&ck) != Some(acked) {
            self.save_cursor(&ck, acked);
        }
        Ok(())
    }

    async fn settle_handed(&mut self) {
        let over: Vec<String> = self.ledger.slips.iter().filter(|(_, s)| s.handed).map(|(id, _)| id.to_string()).collect();
        for id in over {
            let Some(slip) = self.ledger.slips.get(id.as_str()).cloned() else { continue };
            match self.mark_done(&slip).await {
                Ok(()) => drop(self.ledger.slips.remove(id.as_str())),
                Err(why) => self.log.line(&format!("room={} #{} cannot be marked done in the ledger: {why}", slip.room, slip.seq)),
            }
        }
        self.settle_commands().await;
    }

    async fn settle_commands(&mut self) {
        let Some(po) = self.partner_ops.clone() else { return };
        let over: Vec<String> = self.ledger.slips.iter().filter(|(id, s)| !s.handed && po.command_state(id) == Some(true)).map(|(id, _)| id.to_string()).collect();
        self.ack_ids(&over).await;
    }

    async fn mark_done(&self, slip: &Slip) -> Result<(), String> {
        self.mark_step(slip, json!({ "step": "done" })).await.map(drop)
    }

    async fn mark_step(&self, slip: &Slip, mut mark: Value) -> Result<Value, String> {
        mark["by"] = json!(BY);
        mark["seqs"] = json!([slip.seq]);
        let (book, member, now) = (book(&slip.room), slip.member.clone(), self.now as i64);
        let got = self.ledger_do(move |w| ledger_mark(&w.ledger, &book, &member, &mark, now)).await;
        failed(&got).map_or(Ok(got.clone()), |e| Err(e.to_string()))
    }

    pub(super) fn ledger_slip(&self, id: &str) -> bool {
        self.ledger.slips.contains_key(id)
    }

    pub(super) fn ledger_slip_mut(&mut self, id: &str) -> Option<&mut Slip> {
        self.ledger.slips.get_mut(id)
    }

    pub(super) fn note_cut(&mut self, id: &str) {
        self.ledger.cut.insert(id.into(), self.now);
    }

    pub(super) fn forget_cut(&mut self, id: &str) {
        self.ledger.cut.remove(id);
    }

    pub(super) fn cut_short(&self, id: &str) -> bool {
        self.ledger.cut.get(id).is_some_and(|at| self.now.saturating_sub(*at) < AWAIT_GRACE_MS)
    }

    pub(super) fn follow_slip(&mut self, id: &str) {
        if let Some(slip) = self.ledger.slips.get_mut(id) {
            slip.typed = true;
        }
    }

    pub(super) fn ledger_clock_back(&mut self, by_ms: u64, now: u64) {
        for s in self.ledger.slips.values_mut() {
            for at in [&mut s.rest, &mut s.gone].into_iter().flatten().chain(s.stopped.as_mut().map(|t| &mut t.since)).chain([&mut s.seen_at]) {
                *at = moved_back(*at, by_ms, now);
            }
            s.taken_at = s.taken_at.map(|at| if at > now { 0 } else { at });
        }
        for at in self.ledger.not_found.values_mut() {
            *at = (*at).min(now);
        }
        self.ledger.rooms.clock_back(now);
        for id in self.typed_slips() {
            self.turn_clock_back(&id, by_ms, now);
        }
    }

    pub(super) fn typed_slips(&self) -> Vec<String> {
        self.ledger.slips.iter().filter(|(_, s)| s.typed).map(|(id, _)| id.to_string()).collect()
    }

    pub(super) async fn mark_injected(&self, id: &str) {
        let Some(slip) = self.ledger.slips.get(id) else { return };
        if let Err(why) = self.mark_step(slip, json!({ "step": "injected" })).await {
            self.log.line(&format!("id={id} cannot be marked as in the window in the ledger: {why}"));
        }
    }

    pub(super) async fn settle_typed_letter(&mut self, id: &str, replied: bool) {
        if let Some(slip) = self.ledger.slips.get(id).filter(|_| replied) {
            if let Err(why) = self.mark_step(slip, json!({ "step": "replied" })).await {
                self.log.line(&format!("id={id} cannot be marked replied in the ledger: {why}"));
            }
        }
        self.ack_ids(&[id.to_string()]).await;
    }

    pub(super) async fn fail_letter(&mut self, id: &str, why: &str, soon: bool) -> bool {
        let Some(slip) = self.ledger.slips.get(id).cloned() else { return false };
        match self.mark_step(&slip, json!({ "step": "failed", "soon": soon, "why": why })).await {
            Ok(got) => {
                self.ledger.slips.remove(id);
                if got["gave_up"].as_array().is_some_and(|g| !g.is_empty()) {
                    self.tell_gave_up(&slip.room, &slip.member, slip.seq).await;
                    self.report_room(&slip.room).await;
                }
                true
            }
            Err(why) => {
                self.log.line(&format!("id={id} cannot be put back in the ledger: {why}"));
                false
            }
        }
    }

    pub(super) async fn ledger_context(&self, room: &str, key: &str, seq: u64, n: u64) -> Option<Vec<Value>> {
        let slip = self.ledger.slips.get(self.seats.mail_id(room, seq, key).as_str())?;
        let (book, member, range) = (book(room), slip.member.clone(), json!({ "from": seq.saturating_sub(n), "to": seq - 1 }));
        let got = self.ledger_do(move |w| ledger_read(&w.ledger, &book, &member, &range)).await;
        let whole = got["ok"] == true && got["missing"].as_array().is_some_and(Vec::is_empty);
        whole.then(|| got["messages"].as_array().into_iter().flatten().map(room_msg_of).collect())
    }

    pub(super) fn stock_page(&self, stock: &[Value], exclude: &[String]) -> Vec<Value> {
        let open = |m: &&Value| !m["id"].as_str().is_some_and(|id| self.seen.contains(id)) && !m["to_agent"].as_str().is_some_and(|to| exclude.iter().any(|x| x == to));
        stock.iter().filter(open).take(INBOX_PAGE).cloned().collect()
    }

    pub(super) async fn take_letter(&mut self, id: &str) -> bool {
        let Some(slip) = self.ledger.slips.get(id) else { return true };
        if slip.taken_at.is_some_and(|t| self.now.saturating_sub(t) < RENEW_MS) {
            return true;
        }
        let (book, member, seq, now) = (book(&slip.room), slip.member.clone(), slip.seq, self.now as i64);
        let again = if slip.taken_at.is_some() { ledger_keep } else { ledger_take };
        let got = self.ledger_do(move |w| again(&w.ledger, &book, &member, seq, BY, now)).await;
        if let Some(why) = failed(&got) {
            self.log.line(&format!("id={id} not taken from the ledger: {why}"));
            self.ledger.slips.remove(id);
            return false;
        }
        if let Some(slip) = self.ledger.slips.get_mut(id) {
            slip.taken_at = Some(self.now);
        }
        true
    }

    pub(super) async fn settle_letters(&mut self, ids: &[String]) -> Vec<String> {
        let mut rest = Vec::new();
        for id in ids {
            if self.hold_for_turn(id).await {
                continue;
            }
            let Some(slip) = self.ledger.slips.get(id.as_str()).cloned() else {
                rest.push(id.clone());
                continue;
            };
            if let Err(why) = self.mark_done(&slip).await {
                self.log.line(&format!("id={id} cannot be marked done in the ledger, acking the old way: {why}"));
                if let Some(slip) = self.ledger.slips.get_mut(id.as_str()) {
                    (slip.typed, slip.handed) = (false, true);
                }
                rest.push(id.clone());
                continue;
            }
            self.ledger.slips.remove(id.as_str());
            self.forget_cut(id);
            self.note_acked(std::slice::from_ref(id));
            self.ledger.owed.insert(slip.room, ());
        }
        self.report_owed().await;
        rest
    }

    pub(in crate::bridge) fn more_coming(&mut self, yes: bool) {
        self.ledger.more_coming = yes;
    }

    pub(super) async fn report_owed(&mut self) {
        if self.ledger.more_coming {
            return;
        }
        for room in std::mem::take(&mut self.ledger.owed).into_keys() {
            self.report_room(&room).await;
        }
    }

    async fn report_room(&self, room: &str) {
        self.ledger.rooms.report(&*self.relay, room, |member| self.ledger_agent(member), &|l: &str| self.log.line(l)).await;
    }

    #[cfg(test)]
    pub(in crate::bridge) async fn ledger_tick_for_test(&mut self, now: u64) {
        self.now = now;
        self.ledger_tick().await;
    }

    #[cfg(test)]
    pub(in crate::bridge) fn stall_for_test(&mut self, ms: u64) {
        self.ledger.tick_at = std::time::Instant::now().checked_sub(std::time::Duration::from_millis(ms)).unwrap();
    }

    pub(super) async fn ledger_replied(&mut self, ids: &[String]) {
        if !self.ledger.rooms.on() {
            return;
        }
        let asks: Vec<Value> = ids
            .iter()
            .filter(|id| !self.ledger.replied.contains(*id))
            .filter_map(|id| match self.ledger.places.get(id) {
                Some((room, member, seq)) => Some(json!({"id": id, "room": room, "member": member, "seq": seq})),
                None => (self.ledger.not_found.get(id).is_none_or(|at| self.now.saturating_sub(*at) >= LOOK_AGAIN_MS) && self.pending.iter().any(|p| p.id == *id && p.letter)).then(|| json!({"id": id})),
            })
            .collect();
        if asks.is_empty() {
            return;
        }
        let lost: Vec<String> = asks.iter().filter(|a| a["room"].is_null()).filter_map(|a| a["id"].as_str().map(String::from)).collect();
        let count = asks.len();
        let asks = Value::Array(asks);
        let got = self.ledger_do(move |w| ledger_replied(&w.ledger, &asks)).await;
        if let Some(why) = failed(&got) {
            self.log.line(&format!("ledger: replied not read for {count} letter(s), the replied folder decides: {why}"));
            return;
        }
        for u in got["unread"].as_array().into_iter().flatten() {
            self.log.line(&format!("ledger: room={} not readable this round, its letters go by the replied folder: {}", u["room"].as_str().unwrap_or_default(), u["why"]["error"].as_str().unwrap_or("unknown")));
        }
        for f in got["found"].as_array().into_iter().flatten() {
            let (Some(id), Some(room), Some(seq)) = (f["id"].as_str(), f["room"].as_str(), f["seq"].as_i64()) else { continue };
            let Some(p) = self.pending.iter().find(|p| p.id == id) else { continue };
            let mine: Vec<String> = p.target_id.as_ref().map(|t| format!("p:{t}")).into_iter().chain([format!("n:{}/{}", self.cfg.node, p.target)]).collect();
            let seat = seat_in(f, &mine);
            let Some(seat) = seat else {
                self.log.line(&format!("ledger: id={id} found in room={room} but no seat here is {}, the replied folder decides", p.target));
                continue;
            };
            self.ledger.places.insert(id.into(), (room.to_string(), seat["member"].as_str().unwrap_or_default().to_string(), seq));
            if seat["replied"] == true {
                self.ledger.replied.insert(id.into());
            }
        }
        if got["unread"].as_array().is_none_or(Vec::is_empty) {
            let now = self.now;
            let placed: Vec<String> = lost.into_iter().filter(|id| !self.ledger.places.contains_key(id)).collect();
            self.ledger.not_found.extend(placed.into_iter().map(|id| (id, now)));
        }
        self.ledger.replied.extend(got["replied"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(String::from)));
    }

    fn forget_replied(&mut self) {
        let open: crate::key_tables::MailIdSet = self.pending.iter().map(|p| p.id.clone()).chain(self.ledger.slips.keys().map(|id| id.to_string())).collect();
        self.ledger.places.retain(|id, _| open.contains(id));
        self.ledger.replied.retain(|id| open.contains(id));
        self.ledger.not_found.retain(|id, _| open.contains(id));
    }

    pub(super) async fn ledger_tick(&mut self) {
        self.forget_replied();
        self.settle_handed().await;
        self.watch_turns().await;
        self.nudge_unclaimed().await;
        let due: Vec<String> = self.ledger.slips.iter().filter(|(_, s)| s.taken_at.is_some_and(|t| self.now.saturating_sub(t) >= RENEW_MS)).map(|(id, _)| id.to_string()).collect();
        for id in due {
            self.take_letter(&id).await;
        }
        let sweeping = self.ledger.rooms.sweep_due(self.now);
        for (room, letters) in self.ledger.rooms.upkeep(self.now, &|l: &str| self.log.line(l)).await {
            for (member, seq) in letters {
                self.tell_gave_up(&room, &member, seq).await;
            }
            self.report_room(&room).await;
        }
        if sweeping {
            self.tell_owner_undone().await;
            self.tell_owner_unanswered().await;
        }
    }

    async fn tell_gave_up(&mut self, room: &str, member: &str, seq: i64) {
        let (at, who) = (book(room), member.to_string());
        let got = self.ledger_do(move |w| ledger_read(&w.ledger, &at, &who, &json!({ "from": seq, "to": seq }))).await;
        let to = self.ledger_agent(member);
        let Some(m) = mail_of(room, &got["messages"][0], to.as_deref()).as_ref().and_then(Mail::from_json).filter(|m| !m.is_system_notice()) else { return };
        let origin = Origin { id: m.id.clone(), from_node: m.from_node.clone(), from_agent: m.from_agent.clone().unwrap_or_default() };
        let shown = DisplayName::new(m.to_agent.as_deref().unwrap_or_default());
        self.send_back(&origin, &Self::fail_notice_text(&shown, GAVE_UP), None, None).await;
    }

    pub(super) async fn ledger_answered(&mut self, inbox: &Result<(), String>) {
        if self.ledger.rooms.wipe_if_removed(inbox, &|l: &str| self.log.line(l)).await {
            self.ledger.off();
        }
    }
}

pub(crate) fn gave_up_notice(m: &Mail) -> (String, Value) {
    let text = Core::fail_notice_text(&DisplayName::new(m.to_agent.as_deref().unwrap_or_default()), GAVE_UP);
    let mut send = json!({ "to_node": m.from_node, "body": text, "reply_to": m.id, "from_agent": m.to_agent, "expects_reply": false, "client_id": crate::relay::new_client_id() });
    if let Some(agent) = m.from_agent.as_deref().filter(|a| !a.is_empty()) {
        send["to_agent"] = json!(agent);
    }
    (text, send)
}
