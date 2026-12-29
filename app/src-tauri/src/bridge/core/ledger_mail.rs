use super::*;
use crate::ledger_desk::{ledger_mark, ledger_read};
use crate::ledger_files::Writer;
use crate::ledger_hand::{ledger_keep, ledger_take, BRIDGE as BY};
use crate::ledger_pace::RENEW_MS;
use crate::ledger_rooms::{book, failed, mail_of, pairs_by_room, room_msg_of, Ask, Kind, LedgerRooms, Seat, Wire};

const GAVE_UP: &str = "交出去四次都沒有做完，不再重試";

#[derive(Clone)]
struct Slip {
    room: String,
    member: String,
    seq: i64,
    taken_at: Option<u64>,
    handed: bool,
}

pub(super) struct LedgerMail {
    rooms: LedgerRooms,
    slips: HashMap<MailId, Slip>,
    owed: crate::key_tables::RoomIdTable<()>,
    more_coming: bool,
}

impl LedgerMail {
    pub(super) fn new(home: &std::path::Path) -> LedgerMail {
        LedgerMail { rooms: LedgerRooms::at(home), slips: HashMap::new(), owed: HashMap::new(), more_coming: false }
    }

    fn off(&mut self) {
        self.slips.clear();
        self.owed.clear();
    }
}

macro_rules! wire {
    ($core:ident) => {
        &mut Wire { api: &*$core.relay, texts: &mut $core.tip_texts, now: $core.now, log: &|l: &str| $core.log.line(l) }
    };
}

impl Core {
    async fn ledger_do(&self, act: impl FnOnce(&Writer) -> Value + Send + 'static) -> Value {
        self.ledger.rooms.run(act).await
    }

    pub(super) fn ledger_expected(&self) -> bool {
        self.ledger.rooms.expected()
    }

    pub(super) fn ledger_has(&self, raw: &Value) -> bool {
        raw["room"].as_str().is_some_and(|room| self.ledger.rooms.kind(room).is_some())
    }

    pub(super) async fn ledger_follow(&mut self, list: &Value) -> bool {
        let on = self.ledger.rooms.follow(list, self.now, &|l: &str| self.log.line(l)).await;
        if !on {
            self.ledger.off();
        }
        on
    }

    fn ledger_agent(&self, member: &str) -> Option<String> {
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
                    self.ledger.rooms.skips(room);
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
        self.ledger.slips.entry(id.into()).or_insert(Slip { room: room.to_string(), member: member.to_string(), seq, taken_at: None, handed: false });
    }

    async fn pull_pair(&mut self, room: &str, seats: &[&Value]) -> Result<Vec<Value>, String> {
        self.ledger.rooms.collect(wire!(self), room, Ask::pair(seats)).await?;
        let mut mails = Vec::new();
        for member in seats.iter().filter_map(|s| s["key"].as_str()) {
            let waiting = self.ledger.rooms.waiting_for(room, member, BY, self.now).await?;
            let to = self.ledger_agent(member);
            for letter in waiting["letters"].as_array().into_iter().flatten() {
                match mail_of(room, letter, to.as_deref()) {
                    Some(mail) => {
                        let id = mail["id"].as_str().unwrap_or_default();
                        self.slip(id, room, member, letter["seq"].as_i64().unwrap_or(0));
                        if waiting["mine"].as_array().is_some_and(|m| m.contains(&letter["seq"])) && self.idx(id).is_some_and(|i| self.pending[i].state == State::Held) {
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
        self.ledger_leave(Kind::Group, |room| list.iter().any(|r| r["id"] == room)).await;
    }

    pub(super) async fn pull_group(&mut self, room: &Value) -> bool {
        let Some(id) = room["id"].as_str().filter(|_| self.ledger.rooms.on()) else { return false };
        let mine: Vec<&Value> = room["mine"].as_array().into_iter().flatten().filter(|m| m["member"].as_str().is_some_and(|key| !key.starts_with('~'))).collect();
        if mine.is_empty() {
            return false;
        }
        match self.pull_group_seats(id, room, &mine).await {
            Ok(()) => {
                self.ledger.rooms.uses(id, Kind::Group);
                self.report_room(id).await;
                true
            }
            Err(why) => {
                self.log.line(&format!("ledger: group={id} not usable, read the old way: {why}"));
                self.ledger.rooms.skips(id);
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
    }

    async fn mark_done(&self, slip: &Slip) -> Result<(), String> {
        let (book, member, seq, now) = (book(&slip.room), slip.member.clone(), slip.seq, self.now as i64);
        let got = self.ledger_do(move |w| ledger_mark(&w.ledger, &book, &member, &json!({ "step": "done", "by": BY, "seqs": [seq] }), now)).await;
        failed(&got).map_or(Ok(()), |e| Err(e.to_string()))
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
            let Some(slip) = self.ledger.slips.get(id.as_str()).cloned() else {
                rest.push(id.clone());
                continue;
            };
            if let Err(why) = self.mark_done(&slip).await {
                self.log.line(&format!("id={id} cannot be marked done in the ledger, acking the old way: {why}"));
                rest.push(id.clone());
                continue;
            }
            self.ledger.slips.remove(id.as_str());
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

    pub(super) async fn ledger_tick(&mut self) {
        self.settle_handed().await;
        let due: Vec<String> = self.ledger.slips.iter().filter(|(_, s)| s.taken_at.is_some_and(|t| self.now.saturating_sub(t) >= RENEW_MS)).map(|(id, _)| id.to_string()).collect();
        for id in due {
            self.take_letter(&id).await;
        }
        for (room, letters) in self.ledger.rooms.upkeep(self.now, &|l: &str| self.log.line(l)).await {
            for (member, seq) in letters {
                self.tell_gave_up(&room, &member, seq).await;
            }
            self.report_room(&room).await;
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
