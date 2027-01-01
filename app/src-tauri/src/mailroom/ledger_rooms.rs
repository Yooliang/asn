use super::bridge::core::gave_up_notice;
use super::bridge::mail::{tips::TipTexts, Mail};
use super::bridge::notice_route;
use super::letter_post::{post_letter, Way};
use super::cli::caller::http_status;
use super::inbox_mode::MailApi;
use super::key_tables::{RoomIdTable, SeatIdTable};
use super::ledger_cloud::{ledger_accept, ledger_boot, ledger_report, ledger_reported, ledger_sync};
use super::ledger_desk::ledger_letters_in;
use super::ledger_files::{Access, Ledger, Writer};
use super::ledger_hand::ledger_waiting;
use super::ledger_pace::{SWEEP_MS, TRIM_MS};
use super::ledger_upkeep::{ledger_purge, ledger_sweep, ledger_trim, ledger_wipe};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};

const PAGE: u64 = 100;
const PAGES: usize = 50;

pub(crate) type Say<'a> = &'a (dyn Fn(&str) + Sync);

pub(crate) struct Wire<'a, A: MailApi> {
    pub(crate) api: &'a A,
    pub(crate) texts: &'a mut TipTexts,
    pub(crate) now: u64,
    pub(crate) log: Say<'a>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Kind {
    Pair,
    Group,
}

impl Kind {
    fn name(self) -> &'static str {
        if self == Kind::Pair { "pair" } else { "group" }
    }
}

#[derive(Clone)]
pub(crate) struct Seat {
    pub(crate) who: String,
    pub(crate) key: String,
    pub(crate) from: i64,
}

pub(crate) struct Ask {
    pub(crate) kind: Kind,
    pub(crate) name: Value,
    pub(crate) members: Value,
    pub(crate) cursors: Value,
    pub(crate) starts: Value,
    pub(crate) last: i64,
}

impl Ask {
    pub(crate) fn pair(seats: &[&Value]) -> Ask {
        let last = seats.iter().filter_map(|s| s["last_seq"].as_i64()).max().unwrap_or(0);
        Ask { kind: Kind::Pair, name: Value::Null, members: members_of(seats), cursors: cursors_of(seats), starts: json!({}), last }
    }
}

pub(crate) struct Collected {
    pub(crate) written: i64,
    pub(crate) last: i64,
    pub(crate) woken: Vec<String>,
}

pub(crate) struct LedgerRooms {
    pub(crate) ledger: Ledger,
    writer: Option<Arc<Writer>>,
    on: bool,
    used: bool,
    told_busy: bool,
    rooms: RoomIdTable<Kind>,
    unread: RoomIdTable<Kind>,
    windows: SeatIdTable<String>,
    seats: RoomIdTable<Vec<Seat>>,
    sweep_at: u64,
    trim_at: u64,
    wiped: bool,
    refused: Mutex<HashSet<(String, String, String)>>,
    ask_names: Mutex<HashSet<String>>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Stand {
    Open,
    Held,
    Over,
}

impl Stand {
    pub(crate) fn of(letter: &Value) -> Stand {
        match letter["phase"].as_str() {
            Some("done" | "failed") => Stand::Over,
            Some("held") => Stand::Held,
            _ => Stand::Open,
        }
    }
}

fn opened<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

pub(crate) async fn off_thread<T: Send + 'static>(act: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(act).await.map_err(|e| e.to_string())
}

pub(crate) fn book(room: &str) -> Value {
    json!({ "room": room })
}

pub(crate) fn failed(v: &Value) -> Option<&str> {
    v["error"].as_str()
}

fn passed(v: Value) -> Result<Value, String> {
    failed(&v).map_or(Ok(v.clone()), |e| Err(e.to_string()))
}

fn members_of(seats: &[&Value]) -> Value {
    seats.iter().map(|p| json!({ "id": p["key"], "visible_from_seq": p["visible_from_seq"], "label": p["label"] })).collect()
}

fn cursors_of(seats: &[&Value]) -> Value {
    let one = |p: &&Value| {
        let c = &p["cursor"];
        let at = json!({ "read_seq": p["read_seq"], "delivered_seq": c["delivered_seq"].as_i64().unwrap_or(0), "acked_seq": c["acked_seq"].as_i64().unwrap_or(0), "acked_ahead": if c["acked_ahead"].is_array() { c["acked_ahead"].clone() } else { json!([]) } });
        Some((p["key"].as_str()?.to_string(), at))
    };
    Value::Object(seats.iter().filter_map(one).collect())
}

pub(crate) fn pairs_by_room(list: &Value) -> BTreeMap<String, Vec<&Value>> {
    let mut rooms: BTreeMap<String, Vec<&Value>> = BTreeMap::new();
    for p in list["pairs"].as_array().into_iter().flatten().filter(|p| p["key"].as_str().is_some_and(|k| !k.starts_with("u:"))) {
        if let Some(room) = p["room"].as_str() {
            rooms.entry(room.to_string()).or_default().push(p);
        }
    }
    rooms
}

pub(crate) fn partners_in(group: &Value) -> Vec<&Value> {
    group["mine"].as_array().into_iter().flatten().filter(|m| m["member"].as_str().is_some_and(|key| !key.starts_with('~'))).collect()
}

struct Page {
    views: Map<String, Value>,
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

pub(crate) fn mail_of(room: &str, letter: &Value, to: Option<&str>) -> Option<Value> {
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

pub(crate) fn room_msg_of(letter: &Value) -> Value {
    let mut m = letter["msg"].clone();
    for (k, v) in letter["own"].as_object().into_iter().flatten() {
        m[k] = v.clone();
    }
    m["seq"] = letter["seq"].clone();
    m
}

impl LedgerRooms {
    pub(crate) fn at(home: &Path) -> LedgerRooms {
        let ledger = Ledger::at(home);
        let used = ledger.root.join("rooms").exists();
        LedgerRooms { ledger, writer: None, on: false, used, told_busy: false, rooms: HashMap::new(), unread: HashMap::new(), windows: HashMap::new(), seats: HashMap::new(), sweep_at: 0, trim_at: 0, wiped: false, refused: Default::default(), ask_names: Default::default() }
    }

    pub(crate) fn sweeping_first(mut self) -> LedgerRooms {
        self.sweep_at = 1;
        self
    }

    pub(crate) fn on(&self) -> bool {
        self.on
    }

    pub(crate) fn expected(&self) -> bool {
        self.on || self.used
    }

    pub(crate) fn kind(&self, room: &str) -> Option<Kind> {
        self.rooms.get(room).copied().filter(|_| self.on)
    }

    pub(crate) fn all_of(&self, kind: Kind) -> Vec<String> {
        self.rooms.iter().filter(|(_, k)| **k == kind).map(|(r, _)| r.clone()).collect()
    }

    pub(crate) fn off(&mut self) {
        self.on = false;
        self.rooms.clear();
        self.unread.clear();
        self.seats.clear();
        self.writer = None;
    }

    pub(crate) async fn run(&self, act: impl FnOnce(&Writer) -> Value + Send + 'static) -> Value {
        let Some(w) = self.writer.clone() else { return json!({ "error": "not_writer" }) };
        tokio::task::spawn_blocking(move || act(&w)).await.unwrap_or_else(|e| json!({ "error": e.to_string() }))
    }

    pub(crate) async fn follow(&mut self, list: &Value, now: u64, log: Say<'_>) -> bool {
        if list["dm_rooms"] != true {
            self.used = false;
            if self.on {
                log("ledger: two-person rooms are off, back to the inbox");
                self.off();
            }
            return false;
        }
        if self.on {
            return true;
        }
        let home = self.ledger.clone();
        let opened = tokio::task::spawn_blocking(move || {
            home.shared_writer().map(|w| {
                let boot = ledger_boot(&w);
                (w, boot)
            })
        })
        .await;
        match opened {
            Ok(Ok((w, boot))) => {
                log(&format!("ledger: writing here, {} rooms on disk{}", boot["rooms"].as_object().map_or(0, |r| r.len()), if boot["broken"].as_object().is_some_and(|b| !b.is_empty()) { format!(", broken {}", boot["broken"]) } else { String::new() }));
                self.writer = Some(w);
                self.on = true;
                self.sweep_at = Some(self.sweep_at).filter(|t| *t > 0).unwrap_or(now + SWEEP_MS);
                self.trim_at = self.trim_at.max(1);
                self.told_busy = false;
            }
            other => {
                if !std::mem::replace(&mut self.told_busy, true) {
                    let why = match other {
                        Ok(Err(e)) => e["error"].as_str().unwrap_or("io").to_string(),
                        Err(e) => e.to_string(),
                        Ok(Ok(_)) => String::new(),
                    };
                    log(&format!("ledger: cannot write here ({why}), mail still comes from the inbox"));
                }
            }
        }
        self.on
    }

    pub(crate) fn window_of(&self, member: &str) -> Option<String> {
        match member.strip_prefix("n:") {
            Some(at) => Some(at.split_once('/').map(|(_, w)| w.to_string()).unwrap_or_default()),
            None => self.windows.get(member).cloned(),
        }
    }

    pub(crate) async fn remember(&mut self) {
        let ledger = self.ledger.clone();
        let read = off_thread(move || {
            let (mut kinds, mut windows) = (Vec::new(), Vec::new());
            for id in ledger.rooms().unwrap_or_default() {
                let Ok(room) = ledger.room(&book(&id), Access::Look) else { continue };
                let live = || room.seats.iter().filter(|(_, s)| s["left_at_seq"].is_null());
                for (member, label) in live().filter(|(m, _)| m.starts_with("p:")).filter_map(|(m, s)| Some((m, s["label"].as_str()?))) {
                    windows.push((member.clone(), label.split_once('~').map_or(label, |(_, w)| w).to_string()));
                }
                if !room.partners().is_empty() {
                    kinds.push((id, if room.kind == "group" { Kind::Group } else { Kind::Pair }));
                }
            }
            (kinds, windows)
        });
        let (kinds, windows) = read.await.unwrap_or_default();
        for (member, window) in windows {
            self.windows.entry(member).or_insert(window);
        }
        if self.on {
            for (room, kind) in kinds {
                self.rooms.entry(room).or_insert(kind);
            }
        }
    }

    pub(crate) fn uses(&mut self, room: &str, kind: Kind) {
        self.unread.remove(room);
        self.rooms.insert(room.to_string(), kind);
    }

    pub(crate) fn skips(&mut self, room: &str, kind: Kind) {
        self.rooms.remove(room);
        self.unread.insert(room.to_string(), kind);
    }

    pub(crate) async fn leave(&mut self, kind: Kind, still: impl Fn(&str) -> bool, now: u64) -> Vec<String> {
        let known = self.rooms.iter().chain(&self.unread).filter(|(_, k)| **k == kind);
        let gone: Vec<String> = known.map(|(r, _)| r.clone()).filter(|r| !still(r)).collect();
        for room in &gone {
            self.skips(room, kind);
            self.seats.remove(room);
            let (book, now) = (book(room), now as i64);
            if failed(&self.run(move |w| ledger_sync(w, &book, &json!({ "members": [] }), now)).await).is_none() {
                self.unread.remove(room);
            }
        }
        gone
    }

    pub(crate) async fn collect<A: MailApi>(&mut self, wire: &mut Wire<'_, A>, room: &str, ask: Ask) -> Result<Collected, String> {
        let mut woken = Vec::new();
        let Ask { kind, name, members, cursors, starts, mut last } = ask;
        let mut got = self.sit(kind, room, json!({ "name": name, "members": members, "cursors": cursors, "starts": starts }), wire.now).await?;
        let mut names = opened(&self.ask_names).contains(room);
        for _ in 0..PAGES {
            let since = got["written_seq"].as_i64().unwrap_or(0);
            if since >= last && got["pull"] != true && !std::mem::take(&mut names) {
                break;
            }
            let page = self.read_page(wire, room, since).await?;
            opened(&self.ask_names).remove(room);
            let seen: Vec<Value> = page.seats.iter().map(|s| json!({ "key": s["id"], "visible_from_seq": s["visible_from_seq"], "read_seq": s["read_seq"], "cursor": s["cursor"], "label": s[if kind == Kind::Pair { "agent" } else { "key" }] })).collect();
            let seen: Vec<&Value> = seen.iter().collect();
            self.sit(kind, room, json!({ "members": members_of(&seen), "cursors": if kind == Kind::Pair { cursors_of(&seen) } else { json!({}) }, "starts": starts }), wire.now).await?;
            last = page.last;
            got = self.put(room, since, page, None).await?;
            woken.extend(got["woken"].as_object().into_iter().flatten().map(|(member, letters)| format!("member={member} seq={}", letters.as_array().into_iter().flatten().map(|l| l["seq"].to_string()).collect::<Vec<_>>().join(","))));
        }
        self.fill_gaps(wire, room, got["missing"].clone()).await?;
        Ok(Collected { written: got["written_seq"].as_i64().unwrap_or(0), last, woken })
    }

    pub(crate) async fn waiting_for(&self, room: &str, member: &str, by: &str, now: u64) -> Result<Value, String> {
        let (book, member, by, now) = (book(room), member.to_string(), by.to_string(), now as i64);
        passed(self.run(move |w| ledger_waiting(&w.ledger, &book, &member, &by, now)).await)
    }

    pub(crate) async fn seats_of<A: MailApi>(&mut self, wire: &mut Wire<'_, A>, room: &str, mine: &[&Value], last: i64) -> Result<Vec<Seat>, String> {
        let find = |known: Option<&Vec<Seat>>| mine.iter().map(|m| known?.iter().find(|s| m["member"] == s.key.as_str()).cloned()).collect::<Option<Vec<Seat>>>();
        if let Some(seats) = find(self.seats.get(room)) {
            return Ok(seats);
        }
        self.read_page(wire, room, last).await?;
        find(self.seats.get(room)).ok_or_else(|| "the server does not say who sits here".to_string())
    }

    pub(crate) async fn learn_windows<A: MailApi>(&mut self, wire: &mut Wire<'_, A>, room: &str, last: i64) -> Result<(), String> {
        self.read_page(wire, room, last).await.map(drop)
    }

    async fn sit(&self, kind: Kind, room: &str, mut said: Value, now: u64) -> Result<Value, String> {
        said["kind"] = json!(kind.name());
        let (book, now) = (book(room), now as i64);
        passed(self.run(move |w| ledger_sync(w, &book, &said, now)).await)
    }

    async fn read_page<A: MailApi>(&mut self, wire: &mut Wire<'_, A>, room: &str, since: i64) -> Result<Page, String> {
        let mut said = vec![];
        let got = wire.texts.fetch(wire.api, "room_read", Some(json!({ "room": room, "since": since, "limit": PAGE, "by_node": true })), wire.now, &mut |l: &str| said.push(l.to_string())).await;
        said.iter().for_each(|l| (wire.log)(l));
        let got = got?;
        if !got["views"].is_array() {
            return Err("the server does not read by node".into());
        }
        for s in got["skipped"].as_array().into_iter().flatten() {
            (wire.log)(&format!("ledger: room={room} member={} was not read: {}", s["id"], s["error"]));
        }
        let page = page_of(&got);
        let mut seats = Vec::new();
        for s in &page.seats {
            let Some(who) = s["id"].as_str() else { continue };
            if let Some(agent) = s["agent"].as_str() {
                self.windows.insert(who.to_string(), agent.to_string());
            }
            if let (Some(key), Some(from)) = (s["key"].as_str(), s["visible_from_seq"].as_i64()) {
                seats.push(Seat { who: who.to_string(), key: key.to_string(), from });
            }
        }
        self.seats.insert(room.to_string(), seats);
        Ok(page)
    }

    async fn put(&self, room: &str, since: i64, page: Page, fill: Option<&str>) -> Result<Value, String> {
        let seen_from = page.seats.iter().filter_map(|s| s["visible_from_seq"].as_i64()).min().unwrap_or(0).min(since);
        let mut batch = json!({ "since": since, "seen_from": seen_from, "last_seq": page.last, "full": page.full, "views": page.views });
        if let Some(member) = fill {
            batch["views"] = json!({ member: page.views.get(member).cloned().unwrap_or(json!([])) });
            batch["fill"] = json!(member);
        }
        let book = book(room);
        passed(self.run(move |w| ledger_accept(w, &book, &batch)).await)
    }

    async fn fill_gaps<A: MailApi>(&mut self, wire: &mut Wire<'_, A>, room: &str, mut missing: Value) -> Result<(), String> {
        for _ in 0..PAGES {
            let Some((member, from)) = missing.as_object().and_then(|m| m.iter().find_map(|(id, r)| Some((id.clone(), r[0][0].as_i64()?)))) else { return Ok(()) };
            let page = self.read_page(wire, room, from - 1).await?;
            let got = self.put(room, from - 1, page, Some(&member)).await?;
            if got["missing"] == missing {
                return Err(format!("nothing new for {member} after reading from {from}"));
            }
            missing = got["missing"].clone();
        }
        Err("too many gaps for one pull".into())
    }

    pub(crate) async fn report<A: MailApi>(&self, api: &A, room: &str, name_of: impl Fn(&str) -> Option<String>, log: Say<'_>) {
        let Some(kind) = self.rooms.get(room).copied() else { return };
        let at = book(room);
        let owed = self.run(move |w| ledger_report(w, &at)).await;
        let mut sent = Map::new();
        for (member, owe) in owed["members"].as_object().cloned().unwrap_or_default() {
            let Some(window) = name_of(&member) else {
                log(&format!("ledger: room={room} cannot report for {member}: no window name known yet"));
                continue;
            };
            match tell(api, kind, json!({ "room": room, "as_agent": Some(window.as_str()).filter(|w| !w.is_empty()) }), &owe).await {
                Ok(()) => {
                    opened(&self.refused).retain(|(r, m, _)| r != room || *m != member);
                    sent.insert(member, owe);
                }
                Err(e) => {
                    log(&format!("ledger: report failed room={room} member={member}: {e}"));
                    if http_status(&e) == Some(403) && opened(&self.refused).insert((room.to_string(), member, window)) {
                        opened(&self.ask_names).insert(room.to_string());
                    }
                }
            }
        }
        if !sent.is_empty() {
            let at = book(room);
            let got = self.run(move |w| ledger_reported(w, &at, &Value::Object(sent))).await;
            if let Some(why) = failed(&got) {
                log(&format!("ledger: cannot note what was reported room={room}: {why}"));
            }
        }
    }

    pub(crate) fn clock_back(&mut self, now: u64) {
        self.sweep_at = self.sweep_at.min(now + SWEEP_MS);
        self.trim_at = self.trim_at.min(now + TRIM_MS);
    }

    pub(crate) fn sweep_due(&self, now: u64) -> bool {
        self.on && now >= self.sweep_at
    }

    pub(crate) async fn upkeep(&mut self, now: u64, log: Say<'_>) -> Vec<(String, Vec<(String, i64)>)> {
        let mut over = Vec::new();
        if self.sweep_due(now) {
            self.sweep_at = now + SWEEP_MS;
            over = self.sweep(now, log).await;
        }
        if self.on && now >= self.trim_at {
            self.trim_at = now + TRIM_MS;
            self.trim(now, log).await;
        }
        over
    }

    async fn sweep(&self, now: u64, log: Say<'_>) -> Vec<(String, Vec<(String, i64)>)> {
        let over = self.run(move |w| ledger_sweep(w, now as i64)).await;
        if let Some(why) = failed(&over) {
            log(&format!("ledger: sweep failed: {why}"));
        }
        let mut rooms = Vec::new();
        for (room, members) in over["rooms"].as_object().cloned().unwrap_or_default() {
            let mut letters = Vec::new();
            for (member, seqs) in members.as_object().cloned().unwrap_or_default() {
                log(&format!("ledger: room={room} member={member} {seqs} given up after four tries"));
                letters.extend(seqs.as_array().into_iter().flatten().filter_map(Value::as_i64).map(|seq| (member.clone(), seq)));
            }
            rooms.push((room, letters));
        }
        rooms
    }

    async fn trim(&self, now: u64, log: Say<'_>) {
        let now = now as i64;
        let done = self
            .run(move |w| match w.ledger.rooms() {
                Ok(rooms) => {
                    let trimmed: Vec<Value> = rooms.iter().map(|r| json!([r, ledger_trim(w, &book(r), now)])).filter(|t| !t[1]["error"].is_null() || t[1]["files"].as_array().is_some_and(|f| !f.is_empty()) || t[1]["lagging"].as_array().is_some_and(|l| !l.is_empty())).collect();
                    json!({ "ok": true, "rooms": trimmed, "purged": ledger_purge(w, now) })
                }
                Err(e) => e,
            })
            .await;
        if failed(&done).is_some() || done["rooms"] != json!([]) || done["purged"]["rooms"] != json!({}) || done["purged"]["broken"].as_object().is_some_and(|b| !b.is_empty()) {
            log(&format!("ledger: daily trim {done}"));
        }
    }

    pub(crate) async fn tell_gave_up<A: MailApi>(&self, api: &A, room: &str, member: &str, seq: i64, log: Say<'_>) {
        let (ledger, id) = (self.ledger.clone(), room.to_string());
        let letters = off_thread(move || ledger_letters_in(&ledger, &id, 0, true)).await.unwrap_or_default();
        let find = |l: &&Value| l["member"] == member && l["seq"] == seq && l["kind"] != "group";
        let Some(letter) = letters["letters"].as_array().into_iter().flatten().find(find) else { return };
        let Some(mail) = mail_of(room, letter, letter["label"].as_str()).as_ref().and_then(Mail::from_json).filter(|m| !m.is_system_notice()) else { return };
        let (text, send) = gave_up_notice(&mail);
        let told = match api.call("bridge_notice", Some(notice_route::body(&mail.id, (&mail.from_node, mail.from_agent.as_deref().unwrap_or("")), &text))).await {
            Err(e) if notice_route::falls_back(&e) => post_letter(api, Way::Old, send, log).await,
            told => told,
        };
        if let Err(e) = told {
            log(&format!("ledger: gave-up notice failed id={}: {e}", mail.id));
        }
    }

    pub(crate) async fn wipe_if_removed<T>(&mut self, answer: &Result<T, String>, log: Say<'_>) -> bool {
        let Err(why) = answer else {
            self.wiped = false;
            return false;
        };
        if self.wiped || !crate::relay::key_revoked(why) || !self.ledger.root.join("rooms").exists() {
            return false;
        }
        let (held, home) = (self.writer.clone(), self.ledger.clone());
        let wiped = tokio::task::spawn_blocking(move || match held {
            Some(w) => ledger_wipe(&w),
            None => home.shared_writer().map_or_else(|e| e, |w| ledger_wipe(&w)),
        })
        .await
        .unwrap_or_else(|e| json!({ "error": e.to_string() }));
        if let Some(stopped) = failed(&wiped) {
            log(&format!("ledger: this device was removed ({why}), its letters are still here: {stopped}"));
            return false;
        }
        log(&format!("ledger: this device was removed ({why}), its letters were cleared: {wiped}"));
        self.off();
        self.used = false;
        self.wiped = true;
        true
    }
}

async fn tell<A: MailApi>(api: &A, kind: Kind, seat: Value, owe: &Value) -> Result<(), String> {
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
        api.call("room_delivered", ask(json!({ "upto": delivered }))).await?;
    }
    if let Some(read) = read {
        api.call("room_read", ask(json!({ "since": read - 1, "limit": 1, "mark": true }))).await?;
    }
    if kind == Kind::Pair && (upto.is_some() || owe["seqs"].as_array().is_some_and(|s| !s.is_empty())) {
        api.call("room_ack", ask(json!({ "upto": upto, "seqs": owe["seqs"] }))).await?;
    }
    Ok(())
}
