use super::*;
use crate::ledger_cloud::{ledger_accept, ledger_boot, ledger_report, ledger_reported, ledger_sync};
use crate::ledger_desk::ledger_mark;
use crate::ledger_files::{Ledger, Writer};
use crate::ledger_hand::{ledger_take, ledger_waiting};

const BY: &str = "bridge";
const PAGE: u64 = 100;
const PAGES: usize = 50;
const RENEW_MS: u64 = 5 * 60_000;

struct Slip {
    room: String,
    member: String,
    seq: i64,
    taken_at: Option<u64>,
}

pub(super) struct LedgerMail {
    ledger: Ledger,
    writer: Option<Arc<Writer>>,
    on: bool,
    used: bool,
    told_busy: bool,
    rooms: HashSet<String>,
    slips: HashMap<MailId, Slip>,
    agents: HashMap<String, String>,
}

impl LedgerMail {
    pub(super) fn new(home: &std::path::Path) -> LedgerMail {
        let ledger = Ledger::at(home);
        let used = ledger.root.join("rooms").exists();
        LedgerMail { ledger, writer: None, on: false, used, told_busy: false, rooms: HashSet::new(), slips: HashMap::new(), agents: HashMap::new() }
    }

    fn off(&mut self) {
        self.on = false;
        self.rooms.clear();
        self.slips.clear();
        self.writer = None;
    }
}

fn book(room: &str) -> Value {
    json!({ "room": room })
}

fn failed(v: &Value) -> Option<&str> {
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
    if let Some(to) = to {
        m["to_agent"] = json!(to);
    }
    Some(m)
}

impl Core {
    async fn ledger_do(&self, act: impl FnOnce(&Writer) -> Value + Send + 'static) -> Value {
        let Some(w) = self.ledger.writer.clone() else { return json!({ "error": "not_writer" }) };
        tokio::task::spawn_blocking(move || act(&w)).await.unwrap_or_else(|e| json!({ "error": e.to_string() }))
    }

    pub(super) fn ledger_expected(&self) -> bool {
        self.ledger.on || self.ledger.used
    }

    pub(super) fn ledger_has(&self, raw: &Value) -> bool {
        self.ledger.on && raw["room"].as_str().is_some_and(|room| self.ledger.rooms.contains(room))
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

    fn ledger_agent(&self, member: &str) -> Option<String> {
        if let Some(at) = member.strip_prefix("n:") {
            return Some(at.split_once('/').map(|(_, w)| w.to_string()).unwrap_or_default());
        }
        let here = member.strip_prefix("p:").and_then(|p| p.parse::<PartnerId>().ok()).and_then(|p| self.window(Some(&p)).map(|w| w.name.clone()));
        here.or_else(|| self.ledger.agents.get(member).cloned())
    }

    pub(super) async fn pull_pairs(&mut self, list: &Value) {
        let pairs: Vec<Value> = list["pairs"].as_array().into_iter().flatten().filter(|p| p["key"].as_str().is_some_and(|k| !k.starts_with("u:"))).cloned().collect();
        let mut by_room: BTreeMap<&str, Vec<&Value>> = BTreeMap::new();
        for p in &pairs {
            if let Some(room) = p["room"].as_str() {
                by_room.entry(room).or_default().push(p);
            }
        }
        let gone: Vec<String> = self.ledger.rooms.iter().filter(|r| !by_room.contains_key(r.as_str())).cloned().collect();
        for room in gone {
            self.ledger.rooms.remove(&room);
            let (book, now) = (book(&room), self.now as i64);
            self.ledger_do(move |w| ledger_sync(w, &book, &json!({ "members": [] }), now)).await;
        }
        let mut stock = Vec::new();
        for (room, seats) in by_room {
            match self.pull_pair(room, &seats).await {
                Ok(mails) => {
                    self.ledger.rooms.insert(room.to_string());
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
        for room in self.ledger.rooms.clone() {
            self.report_room(&room).await;
        }
    }
    async fn pull_pair(&mut self, room: &str, seats: &[&Value]) -> Result<Vec<Value>, String> {
        let last = seats.iter().filter_map(|s| s["last_seq"].as_i64()).max().unwrap_or(0);
        let mut got = self.ledger_seat(room, members_of(seats), cursors_of(seats)).await?;
        let mut last = last;
        for _ in 0..PAGES {
            let since = got["written_seq"].as_i64().unwrap_or(0);
            if since >= last && got["pull"] != true {
                break;
            }
            let page = self.read_page(room, since).await?;
            self.ledger_seat(room, members_of(&page.seats.iter().map(|s| json!({ "key": s["id"], "visible_from_seq": s["visible_from_seq"] })).collect::<Vec<_>>().iter().collect::<Vec<_>>()), cursors_of(&page.seats.iter().map(|s| json!({ "key": s["id"], "read_seq": s["read_seq"], "cursor": s["cursor"] })).collect::<Vec<_>>().iter().collect::<Vec<_>>())).await?;
            last = page.last;
            got = self.ledger_put(room, since, page, None).await?;
        }
        self.fill_gaps(room, got["missing"].clone()).await?;
        let mut mails = Vec::new();
        for seat in seats {
            let Some(member) = seat["key"].as_str().map(String::from) else { continue };
            let (book, who, now) = (book(room), member.clone(), self.now as i64);
            let waiting = self.ledger_do(move |w| ledger_waiting(&w.ledger, &book, &who, BY, now)).await;
            if let Some(why) = failed(&waiting) {
                return Err(why.to_string());
            }
            let to = self.ledger_agent(&member);
            for letter in waiting["letters"].as_array().into_iter().flatten() {
                let Some(mail) = mail_of(room, letter, to.as_deref()) else {
                    self.log.line(&format!("ledger: room={room} #{} has no sender details, left for the next pull", letter["seq"]));
                    continue;
                };
                let id = mail["id"].as_str().unwrap_or_default();
                let seq = letter["seq"].as_i64().unwrap_or(0);
                self.ledger.slips.entry(id.into()).or_insert(Slip { room: room.to_string(), member: member.clone(), seq, taken_at: None });
                mails.push(mail);
            }
        }
        Ok(mails)
    }

    async fn ledger_seat(&self, room: &str, members: Value, cursors: Value) -> Result<Value, String> {
        let (book, now) = (book(room), self.now as i64);
        let got = self.ledger_do(move |w| ledger_sync(w, &book, &json!({ "kind": "pair", "members": members, "cursors": cursors }), now)).await;
        failed(&got).map_or(Ok(got.clone()), |e| Err(e.to_string()))
    }

    async fn read_page(&mut self, room: &str, since: i64) -> Result<Page, String> {
        let got = self.relay.api("room_read", Some(json!({ "room": room, "since": since, "limit": PAGE, "by_node": true }))).await?;
        if !got["views"].is_array() {
            return Err("the server does not read by node".into());
        }
        for s in got["skipped"].as_array().into_iter().flatten() {
            self.log.line(&format!("ledger: room={room} member={} was not read: {}", s["id"], s["error"]));
        }
        let page = page_of(&got);
        for s in &page.seats {
            if let (Some(id), Some(agent)) = (s["id"].as_str(), s["agent"].as_str()) {
                self.ledger.agents.insert(id.to_string(), agent.to_string());
            }
        }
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
        let got = self.ledger_do(move |w| ledger_take(&w.ledger, &book, &member, seq, BY, now)).await;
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
        let mut rooms = HashSet::new();
        for id in ids {
            let Some(slip) = self.ledger.slips.get(id.as_str()) else {
                rest.push(id.clone());
                continue;
            };
            let (room, member, seq, now) = (slip.room.clone(), slip.member.clone(), slip.seq, self.now as i64);
            let book = book(&room);
            let got = self.ledger_do(move |w| ledger_mark(&w.ledger, &book, &member, &json!({ "step": "done", "by": BY, "seqs": [seq] }), now)).await;
            if let Some(why) = failed(&got) {
                self.log.line(&format!("id={id} cannot be marked done in the ledger, acking the old way: {why}"));
                rest.push(id.clone());
                continue;
            }
            self.ledger.slips.remove(id.as_str());
            self.note_acked(std::slice::from_ref(id));
            rooms.insert(room);
        }
        for room in rooms {
            self.report_room(&room).await;
        }
        rest
    }

    async fn report_room(&mut self, room: &str) {
        let at = book(room);
        let owed = self.ledger_do(move |w| ledger_report(w, &at)).await;
        let mut sent = serde_json::Map::new();
        for (member, owe) in owed["members"].as_object().cloned().unwrap_or_default() {
            let Some(agent) = self.ledger_agent(&member) else {
                self.log.line(&format!("ledger: room={room} cannot report for {member}: no window name known yet"));
                continue;
            };
            match self.report_member(room, &agent, &owe).await {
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

    async fn report_member(&self, room: &str, agent: &str, owe: &Value) -> Result<Value, String> {
        let ask = |more: Value| {
            let mut b = json!({ "room": room });
            if !agent.is_empty() {
                b["as_agent"] = json!(agent);
            }
            for (k, v) in more.as_object().into_iter().flatten() {
                b[k] = v.clone();
            }
            Some(b)
        };
        let (delivered, upto, read) = (owe["delivered"].as_i64(), owe["upto"].as_i64(), owe["read"].as_i64());
        if delivered.is_some() && upto < delivered {
            self.relay.api("room_delivered", ask(json!({ "upto": delivered }))).await?;
        }
        if let Some(read) = read {
            self.relay.api("room_read", ask(json!({ "since": read - 1, "limit": 1, "mark": true }))).await?;
        }
        if upto.is_some() || owe["seqs"].as_array().is_some_and(|s| !s.is_empty()) {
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
        let due: Vec<String> = self.ledger.slips.iter().filter(|(_, s)| s.taken_at.is_some_and(|t| self.now.saturating_sub(t) >= RENEW_MS)).map(|(id, _)| id.to_string()).collect();
        for id in due {
            self.take_letter(&id).await;
        }
    }
}
