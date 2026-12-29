use super::*;
use crate::ledger_cloud::{ledger_accept, ledger_boot, ledger_report, ledger_reported, ledger_sync};
use crate::ledger_desk::{ledger_mark, ledger_read};
use crate::ledger_files::{Ledger, Writer};
use crate::ledger_hand::{ledger_keep, ledger_take, ledger_waiting, BRIDGE as BY};
use crate::ledger_pace::{RENEW_MS, SWEEP_MS, TRIM_MS};
use crate::ledger_upkeep::{ledger_purge, ledger_sweep, ledger_trim, ledger_wipe};

const PAGE: u64 = 100;
const PAGES: usize = 50;
const GAVE_UP: &str = "交出去四次都沒有做完，不再重試";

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
    handed: bool,
    typed: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Pair,
    Group,
}

impl Kind {
    fn name(self) -> &'static str {
        if self == Kind::Pair { "pair" } else { "group" }
    }
}

#[derive(Clone)]
struct Seat {
    who: String,
    key: String,
    from: i64,
}

pub(super) struct LedgerMail {
    ledger: Ledger,
    writer: Option<Arc<Writer>>,
    on: bool,
    used: bool,
    told_busy: bool,
    rooms: crate::key_tables::RoomIdTable<Kind>,
    pub(super) titles: crate::key_tables::RoomIdTable<String>,
    pub(super) slips: HashMap<MailId, Slip>,
    cut: HashMap<MailId, u64>,
    windows: crate::key_tables::SeatIdTable<String>,
    seats: crate::key_tables::RoomIdTable<Vec<Seat>>,
    sweep_at: u64,
    trim_at: u64,
    wiped: bool,
    owed: crate::key_tables::RoomIdTable<()>,
    more_coming: bool,
    pub(super) undone_unsaved: Option<Value>,
}

impl LedgerMail {
    pub(super) fn new(home: &std::path::Path) -> LedgerMail {
        let ledger = Ledger::at(home);
        let used = ledger.root.join("rooms").exists();
        LedgerMail { ledger, writer: None, on: false, used, told_busy: false, rooms: HashMap::new(), titles: HashMap::new(), slips: HashMap::new(), cut: HashMap::new(), windows: HashMap::new(), seats: HashMap::new(), sweep_at: 0, trim_at: 0, wiped: false, owed: HashMap::new(), more_coming: false, undone_unsaved: None }
    }

    fn off(&mut self) {
        self.on = false;
        self.rooms.clear();
        self.seats.clear();
        self.slips.clear();
        self.cut.clear();
        self.owed.clear();
        self.writer = None;
    }
}

fn book(room: &str) -> Value {
    json!({ "room": room })
}

pub(super) fn failed(v: &Value) -> Option<&str> {
    v["error"].as_str()
}

fn members_of(pairs: &[&Value]) -> Value {
    pairs.iter().map(|p| json!({ "id": p["key"], "visible_from_seq": p["visible_from_seq"] })).collect()
}

fn cursors_of(pairs: &[&Value]) -> Value {
    let one = |p: &&Value| {
        let c = &p["cursor"];
        let at = json!({ "read_seq": p["read_seq"], "delivered_seq": c["delivered_seq"].as_i64().unwrap_or(0), "acked_seq": c["acked_seq"].as_i64().unwrap_or(0), "acked_ahead": if c["acked_ahead"].is_array() { c["acked_ahead"].clone() } else { json!([]) } });
        Some((p["key"].as_str()?.to_string(), at))
    };
    Value::Object(pairs.iter().filter_map(one).collect())
}

struct Page {
    views: serde_json::Map<String, Value>,
    seats: Vec<Value>,
    last: i64,
    full: bool,
}

fn page_of(got: &Value) -> Page {
    let shared: HashMap<i64, &Value> = got["messages"].as_array().into_iter().flatten().filter_map(|m| Some((m["seq"].as_i64()?, m))).collect();
    let whole = |own: &Value| {
        let mut m = own["seq"].as_i64().and_then(|seq| shared.get(&seq)).map(|m| (*m).clone()).unwrap_or(json!({}));
        for (k, v) in own.as_object().into_iter().flatten() {
            m[k] = v.clone();
        }
        m
    };
    let seats = got["views"].as_array().cloned().unwrap_or_default();
    let views = seats.iter().filter_map(|v| Some((v["id"].as_str()?.to_string(), v["messages"].as_array()?.iter().map(whole).collect()))).collect();
    Page { views, seats, last: got["last_seq"].as_i64().unwrap_or(0), full: got["full"] == true }
}

fn mail_of(room: &str, letter: &Value, to: Option<&str>) -> Option<Value> {
    let (msg, own) = (&letter["msg"], &letter["own"]);
    let mut m = own["letter"].clone();
    if !m.is_object() || !msg["legacy_id"].is_string() {
        return None;
    }
    for (key, from) in [("id", "legacy_id"), ("body", "body"), ("created_at", "at"), ("expects_reply", "expects_reply"), ("voice", "voice"), ("attachments", "attachments")] {
        if !msg[from].is_null() {
            m[key] = msg[from].clone();
        }
    }
    m["room"] = json!(room);
    m["seq"] = letter["seq"].clone();
    if own["tips"].is_object() {
        m["tips"] = own["tips"].clone();
    }
    if let Some(to) = to {
        m["to_agent"] = json!(to);
    }
    Some(m)
}

fn room_msg_of(letter: &Value) -> Value {
    let mut m = letter["msg"].clone();
    for (k, v) in letter["own"].as_object().into_iter().flatten() {
        m[k] = v.clone();
    }
    m["seq"] = letter["seq"].clone();
    m
}

impl Core {
    pub(super) async fn ledger_do(&self, act: impl FnOnce(&Writer) -> Value + Send + 'static) -> Value {
        let Some(w) = self.ledger.writer.clone() else { return json!({ "error": "not_writer" }) };
        tokio::task::spawn_blocking(move || act(&w)).await.unwrap_or_else(|e| json!({ "error": e.to_string() }))
    }

    pub(super) fn ledger_expected(&self) -> bool {
        self.ledger.on || self.ledger.used
    }

    pub(super) fn ledger_uses(&self, room: &str) -> bool {
        self.ledger.rooms.contains_key(room)
    }

    pub(super) fn ledger_has(&self, raw: &Value) -> bool {
        self.ledger.on && raw["room"].as_str().is_some_and(|room| self.ledger.rooms.contains_key(room))
    }

    pub(super) async fn ledger_follow(&mut self, list: &Value) -> bool {
        if list["dm_rooms"] != true {
            self.ledger.used = false;
            if self.ledger.on {
                self.log.line("ledger: two-person rooms are off, back to the inbox");
                self.ledger.off();
            }
            return false;
        }
        if self.ledger.on {
            return true;
        }
        let home = self.ledger.ledger.clone();
        let opened = tokio::task::spawn_blocking(move || {
            home.writer().map(|w| {
                let boot = ledger_boot(&w);
                (w, boot)
            })
        })
        .await;
        match opened {
            Ok(Ok((w, boot))) => {
                self.log.line(&format!("ledger: writing here, {} rooms on disk{}", boot["rooms"].as_object().map_or(0, |r| r.len()), if boot["broken"].as_object().is_some_and(|b| !b.is_empty()) { format!(", broken {}", boot["broken"]) } else { String::new() }));
                self.ledger.writer = Some(Arc::new(w));
                self.ledger.on = true;
                self.ledger.sweep_at = self.now + SWEEP_MS;
                self.ledger.trim_at = self.now;
                self.ledger.told_busy = false;
            }
            other => {
                if !std::mem::replace(&mut self.ledger.told_busy, true) {
                    let why = match other {
                        Ok(Err(e)) => e["error"].as_str().unwrap_or("io").to_string(),
                        Err(e) => e.to_string(),
                        Ok(Ok(_)) => String::new(),
                    };
                    self.log.line(&format!("ledger: cannot write here ({why}), mail still comes from the inbox"));
                }
            }
        }
        self.ledger.on
    }

    pub(super) fn ledger_agent(&self, member: &str) -> Option<String> {
        if let Some(at) = member.strip_prefix("n:") {
            return Some(at.split_once('/').map(|(_, w)| w.to_string()).unwrap_or_default());
        }
        let here = member.strip_prefix("p:").and_then(|p| p.parse::<PartnerId>().ok()).and_then(|p| self.window(Some(&p)).map(|w| w.name.clone()));
        here.or_else(|| self.ledger.windows.get(member).cloned())
    }

    pub(super) async fn pull_pairs(&mut self, list: &Value) {
        let pairs: Vec<Value> = list["pairs"].as_array().into_iter().flatten().filter(|p| p["key"].as_str().is_some_and(|k| !k.starts_with("u:"))).cloned().collect();
        let mut by_room: BTreeMap<&str, Vec<&Value>> = BTreeMap::new();
        for p in &pairs {
            if let Some(room) = p["room"].as_str() {
                by_room.entry(room).or_default().push(p);
            }
        }
        self.ledger_leave(Kind::Pair, |room| by_room.contains_key(room)).await;
        let mut stock = Vec::new();
        for (room, seats) in by_room {
            match self.pull_pair(room, &seats).await {
                Ok(mails) => {
                    self.ledger.rooms.insert(room.to_string(), Kind::Pair);
                    stock.extend(mails);
                }
                Err(why) => {
                    self.log.line(&format!("ledger: room={room} not usable, its mail comes from the inbox: {why}"));
                    self.ledger.rooms.remove(room);
                }
            }
        }
        stock.sort_by(|a, b| (a["created_at"].as_str(), a["id"].as_str()).cmp(&(b["created_at"].as_str(), b["id"].as_str())));
        if !stock.is_empty() {
            self.pull_stock(stock).await;
        }
        for room in self.ledger.rooms.iter().filter(|(_, k)| **k == Kind::Pair).map(|(r, _)| r.clone()).collect::<Vec<_>>() {
            self.report_room(&room).await;
        }
    }

    async fn ledger_leave(&mut self, kind: Kind, still: impl Fn(&str) -> bool) {
        let gone: Vec<String> = self.ledger.rooms.iter().filter(|(r, k)| **k == kind && !still(r)).map(|(r, _)| r.clone()).collect();
        for room in gone {
            self.ledger.rooms.remove(&room);
            self.ledger.seats.remove(&room);
            self.ledger.slips.retain(|_, s| s.room != room);
            let (book, now) = (book(&room), self.now as i64);
            self.ledger_do(move |w| ledger_sync(w, &book, &json!({ "members": [] }), now)).await;
        }
    }
    async fn collect(&mut self, kind: Kind, room: &str, members: Value, cursors: Value, last: i64) -> Result<(), String> {
        let mut last = last;
        let mut got = self.ledger_seat(kind, room, members, cursors).await?;
        for _ in 0..PAGES {
            let since = got["written_seq"].as_i64().unwrap_or(0);
            if since >= last && got["pull"] != true {
                break;
            }
            let page = self.read_page(room, since).await?;
            let seen: Vec<Value> = page.seats.iter().map(|s| json!({ "key": s["id"], "visible_from_seq": s["visible_from_seq"], "read_seq": s["read_seq"], "cursor": s["cursor"] })).collect();
            let seen: Vec<&Value> = seen.iter().collect();
            self.ledger_seat(kind, room, members_of(&seen), if kind == Kind::Pair { cursors_of(&seen) } else { json!({}) }).await?;
            last = page.last;
            got = self.ledger_put(room, since, page, None).await?;
        }
        self.rooms_behind |= kind == Kind::Group && got["written_seq"].as_i64().unwrap_or(0) < last;
        self.fill_gaps(room, got["missing"].clone()).await
    }

    async fn waiting_for(&self, room: &str, member: &str) -> Result<Value, String> {
        let (book, member, now) = (book(room), member.to_string(), self.now as i64);
        let got = self.ledger_do(move |w| ledger_waiting(&w.ledger, &book, &member, BY, now)).await;
        failed(&got).map_or(Ok(got.clone()), |e| Err(e.to_string()))
    }

    fn slip(&mut self, id: &str, room: &str, member: &str, seq: i64) {
        self.ledger.slips.entry(id.into()).or_insert(Slip { room: room.to_string(), member: member.to_string(), seq, taken_at: None, seen_at: self.now, nudged: false, rest: None, gone: None, handed: false, typed: false });
    }

    fn drop_stale_slips(&mut self, room: &str, member: &str, waiting: &Value) {
        let open: Vec<i64> = waiting["letters"].as_array().into_iter().flatten().filter_map(|l| l["seq"].as_i64()).collect();
        self.ledger.slips.retain(|_, s| s.taken_at.is_some() || s.room != room || s.member != member || open.contains(&s.seq));
    }

    async fn pull_pair(&mut self, room: &str, seats: &[&Value]) -> Result<Vec<Value>, String> {
        let last = seats.iter().filter_map(|s| s["last_seq"].as_i64()).max().unwrap_or(0);
        self.collect(Kind::Pair, room, members_of(seats), cursors_of(seats), last).await?;
        let mut mails = Vec::new();
        for member in seats.iter().filter_map(|s| s["key"].as_str()) {
            let waiting = self.waiting_for(room, member).await?;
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
        self.ledger_leave(Kind::Group, |room| list.iter().any(|r| r["id"] == room)).await;
    }

    pub(super) async fn pull_group(&mut self, room: &Value) -> bool {
        let Some(id) = room["id"].as_str().filter(|_| self.ledger.on) else { return false };
        let mine: Vec<&Value> = room["mine"].as_array().into_iter().flatten().filter(|m| m["member"].as_str().is_some_and(|key| !key.starts_with('~'))).collect();
        if mine.is_empty() {
            return false;
        }
        match self.pull_group_seats(id, room, &mine).await {
            Ok(()) => {
                self.ledger.rooms.insert(id.to_string(), Kind::Group);
                self.ledger.titles.insert(id.to_string(), room["name"].as_str().unwrap_or_default().to_string());
                self.report_room(id).await;
                true
            }
            Err(why) => {
                self.log.line(&format!("ledger: group={id} not usable, read the old way: {why}"));
                self.ledger.rooms.remove(id);
                false
            }
        }
    }

    async fn seats_of(&mut self, id: &str, mine: &[&Value], last: i64) -> Result<Vec<Seat>, String> {
        let find = |known: Option<&Vec<Seat>>| mine.iter().map(|m| known?.iter().find(|s| m["member"] == s.key.as_str()).cloned()).collect::<Option<Vec<Seat>>>();
        if let Some(seats) = find(self.ledger.seats.get(id)) {
            return Ok(seats);
        }
        self.read_page(id, last).await?;
        find(self.ledger.seats.get(id)).ok_or_else(|| "the server does not say who sits here".to_string())
    }

    async fn pull_group_seats(&mut self, id: &str, room: &Value, mine: &[&Value]) -> Result<(), String> {
        let last = room["last_seq"].as_i64().unwrap_or(0);
        let seats = self.seats_of(id, mine, last).await?;
        let start = |s: &Seat, m: &Value| self.cursors.get(&Cursors::key(id, &s.key)).unwrap_or_else(|| super::room_msgs::first_cursor(room, m, self.now)) as i64;
        let members = seats.iter().map(|s| json!({ "id": s.who, "visible_from_seq": s.from })).collect();
        let cursors = Value::Object(seats.iter().zip(mine).map(|(s, m)| (s.who.clone(), json!({ "read_seq": m["read_seq"], "delivered_seq": 0, "acked_seq": start(s, m).min(last), "acked_ahead": [] }))).collect());
        self.collect(Kind::Group, id, members, cursors, last).await?;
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
        let waiting = self.waiting_for(id, who).await?;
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
        let acked = json_u64(self.waiting_for(id, who).await?.get("acked_seq"));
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

    async fn ledger_seat(&self, kind: Kind, room: &str, members: Value, cursors: Value) -> Result<Value, String> {
        let (book, now) = (book(room), self.now as i64);
        let got = self.ledger_do(move |w| ledger_sync(w, &book, &json!({ "kind": kind.name(), "members": members, "cursors": cursors }), now)).await;
        failed(&got).map_or(Ok(got.clone()), |e| Err(e.to_string()))
    }

    async fn read_page(&mut self, room: &str, since: i64) -> Result<Page, String> {
        let got = self.post_with_tips("room_read", json!({ "room": room, "since": since, "limit": PAGE, "by_node": true })).await?;
        if !got["views"].is_array() {
            return Err("the server does not read by node".into());
        }
        for s in got["skipped"].as_array().into_iter().flatten() {
            self.log.line(&format!("ledger: room={room} member={} was not read: {}", s["id"], s["error"]));
        }
        let page = page_of(&got);
        let mut seats = Vec::new();
        for s in &page.seats {
            let Some(who) = s["id"].as_str() else { continue };
            if let Some(agent) = s["agent"].as_str() {
                self.ledger.windows.insert(who.to_string(), agent.to_string());
            }
            if let (Some(key), Some(from)) = (s["key"].as_str(), s["visible_from_seq"].as_i64()) {
                seats.push(Seat { who: who.to_string(), key: key.to_string(), from });
            }
        }
        self.ledger.seats.insert(room.to_string(), seats);
        Ok(page)
    }

    async fn ledger_put(&self, room: &str, since: i64, page: Page, fill: Option<&str>) -> Result<Value, String> {
        let seen_from = page.seats.iter().filter_map(|s| s["visible_from_seq"].as_i64()).min().unwrap_or(0).min(since);
        let mut batch = json!({ "since": since, "seen_from": seen_from, "last_seq": page.last, "full": page.full, "views": page.views });
        if let Some(member) = fill {
            batch["views"] = json!({ member: page.views.get(member).cloned().unwrap_or(json!([])) });
            batch["fill"] = json!(member);
        }
        let book = book(room);
        let got = self.ledger_do(move |w| ledger_accept(w, &book, &batch)).await;
        failed(&got).map_or(Ok(got.clone()), |e| Err(e.to_string()))
    }

    async fn fill_gaps(&mut self, room: &str, mut missing: Value) -> Result<(), String> {
        for _ in 0..PAGES {
            let Some((member, from)) = missing.as_object().and_then(|m| m.iter().find_map(|(id, r)| Some((id.clone(), r[0][0].as_i64()?)))) else { return Ok(()) };
            let page = self.read_page(room, from - 1).await?;
            let got = self.ledger_put(room, from - 1, page, Some(&member)).await?;
            if got["missing"] == missing {
                return Err(format!("nothing new for {member} after reading from {from}"));
            }
            missing = got["missing"].clone();
        }
        Err("too many gaps for one pull".into())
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

    async fn report_room(&mut self, room: &str) {
        let Some(kind) = self.ledger.rooms.get(room).copied() else { return };
        let at = book(room);
        let owed = self.ledger_do(move |w| ledger_report(w, &at)).await;
        let mut sent = serde_json::Map::new();
        for (member, owe) in owed["members"].as_object().cloned().unwrap_or_default() {
            let Some(window) = self.ledger_agent(&member) else {
                self.log.line(&format!("ledger: room={room} cannot report for {member}: no window name known yet"));
                continue;
            };
            match self.report_member(kind, json!({ "room": room, "as_agent": Some(window).filter(|w| !w.is_empty()) }), &owe).await {
                Ok(told) => drop(sent.insert(member, told)),
                Err(e) => self.log.line(&format!("ledger: report failed room={room} member={member}: {e}")),
            }
        }
        if !sent.is_empty() {
            let at = book(room);
            let got = self.ledger_do(move |w| ledger_reported(w, &at, &Value::Object(sent))).await;
            if let Some(why) = failed(&got) {
                self.log.line(&format!("ledger: cannot note what was reported room={room}: {why}"));
            }
        }
    }

    async fn report_member(&self, kind: Kind, seat: Value, owe: &Value) -> Result<Value, String> {
        let ask = |more: Value| {
            let mut b = seat.clone();
            b.as_object_mut().into_iter().for_each(|b| b.retain(|_, v| !v.is_null()));
            for (k, v) in more.as_object().into_iter().flatten() {
                b[k] = v.clone();
            }
            Some(b)
        };
        let (delivered, upto, read) = (owe["delivered"].as_i64(), owe["upto"].as_i64(), owe["read"].as_i64());
        if kind == Kind::Pair && delivered.is_some() && upto < delivered {
            self.relay.api("room_delivered", ask(json!({ "upto": delivered }))).await?;
        }
        if let Some(read) = read {
            self.relay.api("room_read", ask(json!({ "since": read - 1, "limit": 1, "mark": true }))).await?;
        }
        if kind == Kind::Pair && (upto.is_some() || owe["seqs"].as_array().is_some_and(|s| !s.is_empty())) {
            self.relay.api("room_ack", ask(json!({ "upto": upto, "seqs": owe["seqs"] }))).await?;
        }
        Ok(owe.clone())
    }

    #[cfg(test)]
    pub(in crate::bridge) async fn ledger_tick_for_test(&mut self, now: u64) {
        self.now = now;
        self.ledger_tick().await;
    }

    pub(super) async fn ledger_tick(&mut self) {
        self.settle_handed().await;
        self.watch_turns().await;
        self.nudge_unclaimed().await;
        let due: Vec<String> = self.ledger.slips.iter().filter(|(_, s)| s.taken_at.is_some_and(|t| self.now.saturating_sub(t) >= RENEW_MS)).map(|(id, _)| id.to_string()).collect();
        for id in due {
            self.take_letter(&id).await;
        }
        if self.ledger.on && self.now >= self.ledger.sweep_at {
            self.ledger.sweep_at = self.now + SWEEP_MS;
            self.sweep_ledger().await;
            self.tell_owner_undone().await;
            self.tell_owner_unanswered().await;
        }
        if self.ledger.on && self.now >= self.ledger.trim_at {
            self.ledger.trim_at = self.now + TRIM_MS;
            self.trim_ledger().await;
        }
    }

    async fn sweep_ledger(&mut self) {
        let now = self.now as i64;
        let over = self.ledger_do(move |w| ledger_sweep(w, now)).await;
        if let Some(why) = failed(&over) {
            self.log.line(&format!("ledger: sweep failed: {why}"));
        }
        for (room, members) in over["rooms"].as_object().cloned().unwrap_or_default() {
            for (member, seqs) in members.as_object().cloned().unwrap_or_default() {
                self.log.line(&format!("ledger: room={room} member={member} {seqs} given up after four tries"));
                for seq in seqs.as_array().into_iter().flatten().filter_map(Value::as_i64) {
                    self.tell_gave_up(&room, &member, seq).await;
                }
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

    async fn trim_ledger(&mut self) {
        let now = self.now as i64;
        let done = self.ledger_do(move |w| match w.ledger.rooms() {
            Ok(rooms) => {
                let trimmed: Vec<Value> = rooms.iter().map(|r| json!([r, ledger_trim(w, &book(r), now)])).filter(|t| !t[1]["error"].is_null() || t[1]["files"].as_array().is_some_and(|f| !f.is_empty()) || t[1]["lagging"].as_array().is_some_and(|l| !l.is_empty())).collect();
                json!({ "ok": true, "rooms": trimmed, "purged": ledger_purge(w, now) })
            }
            Err(e) => e,
        })
        .await;
        self.log.line(&format!("ledger: daily trim {done}"));
    }

    pub(super) async fn ledger_answered(&mut self, inbox: &Result<(), String>) {
        let Err(why) = inbox else {
            self.ledger.wiped = false;
            return;
        };
        if self.ledger.wiped || !crate::relay::key_revoked(why) || !self.ledger.ledger.root.join("rooms").exists() {
            return;
        }
        let (held, home) = (self.ledger.writer.clone(), self.ledger.ledger.clone());
        let wiped = tokio::task::spawn_blocking(move || match held {
            Some(w) => ledger_wipe(&w),
            None => home.writer().map_or_else(|e| e, |w| ledger_wipe(&w)),
        })
        .await
        .unwrap_or_else(|e| json!({ "error": e.to_string() }));
        self.log.line(&format!("ledger: this device was removed ({why}), its letters were cleared: {wiped}"));
        if failed(&wiped).is_none() {
            self.ledger.off();
            self.ledger.used = false;
            self.ledger.wiped = true;
        }
    }
}
