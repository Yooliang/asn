use super::{rooms, InboxStore, MailApi};
use crate::bridge::core::room_msgs::first_cursor;
use crate::bridge::mail::tips::TipTexts;
use crate::bridge::room_seats::Seats;
use crate::bridge::rooms::{wake_hold, Cursors};
use crate::key_tables::MailIdTable;
use crate::ledger_desk::{ledger_letters_in, ledger_mailbox, ledger_mark};
use crate::ledger_files::{Access, Ledger};
use crate::ledger_hand::ledger_take;
use crate::ledger_rooms::{book as at, failed, mail_of, off_thread, pairs_by_room, partners_in, room_msg_of, Ask, Kind, LedgerRooms, Say, Seat, Stand, Wire};
use serde_json::{json, Value};
use std::path::Path;
use std::time::SystemTime;

const IMPORT: &str = "import";
const INBOX: &str = "inbox";

pub(super) struct Book {
    rooms: LedgerRooms,
    texts: TipTexts,
    told: Option<SystemTime>,
    others: Option<MailIdTable<Stand>>,
    full: bool,
}

fn seq_u64(v: &Value) -> u64 {
    v["seq"].as_u64().unwrap_or(0)
}

pub(crate) fn letter_id(seats: &Seats, letter: &Value) -> String {
    let (room, member) = (letter["room"].as_str().unwrap_or_default(), letter["member"].as_str().unwrap_or_default());
    match letter["msg"]["legacy_id"].as_str().filter(|_| letter["kind"] != "group") {
        Some(id) => id.to_string(),
        None => seats.mail_id(room, seq_u64(letter), letter["label"].as_str().unwrap_or(member)),
    }
}

pub(crate) fn record_of_letter(seats: &Seats, letter: &Value) -> Value {
    let (id, label) = (letter_id(seats, letter), letter["label"].as_str());
    let mut r = if letter["kind"] == "group" {
        rooms::record_of(&json!({ "id": letter["room"], "name": letter["name"] }), (&id, label.unwrap_or_default()), &room_msg_of(letter), "")
    } else {
        let msg = &letter["msg"];
        let known = mail_of("", letter, label).unwrap_or_else(|| {
            json!({ "id": id, "from_node": msg["from_node"], "from_agent": msg["from_name"], "trust": msg["trust"], "to_agent": label, "body": msg["body"], "created_at": msg["at"], "expects_reply": msg["expects_reply"], "attachments": msg["attachments"] })
        });
        super::record_of(&known, "")
    };
    r.as_object_mut().into_iter().for_each(|r| drop(r.remove("received_at")));
    r
}

pub(crate) struct Shelved {
    pub(crate) id: String,
    pub(crate) record: Value,
    pub(crate) tips: Value,
    pub(crate) over: bool,
    pub(crate) phase: String,
    by: Value,
    at: (Value, String, Value),
}

pub(crate) struct Reading {
    pub(crate) letters: Vec<Shelved>,
    pub(crate) broken: Vec<(String, String)>,
}

pub(crate) fn shelved(home: &Path, dir: &Path, now: u64, all: bool) -> Reading {
    let ledger = Ledger::at(home);
    if !dir.is_dir() || !ledger.root.join("rooms").exists() {
        return Reading { letters: vec![], broken: vec![] };
    }
    let (seats, _) = Seats::load(dir);
    let got = ledger_mailbox(&ledger, now as i64, all);
    let one = |l: &Value| Shelved { id: letter_id(&seats, l), record: record_of_letter(&seats, l), tips: l["own"]["tips"].clone(), over: Stand::of(l) == Stand::Over, phase: l["phase"].as_str().unwrap_or_default().to_string(), by: l["by"].clone(), at: (at(l["room"].as_str().unwrap_or_default()), l["member"].as_str().unwrap_or_default().to_string(), l["seq"].clone()) };
    let broken = got["broken"].as_object().into_iter().flatten().map(|(room, why)| (room.clone(), why.as_str().unwrap_or_default().to_string())).chain(failed(&got).map(|e| (String::new(), e.to_string()))).collect();
    Reading { letters: got["letters"].as_array().into_iter().flatten().map(one).collect(), broken }
}

pub(crate) fn finish(home: &Path, letter: &Shelved, now: u64) -> Result<(), String> {
    let (book, member, seq) = &letter.at;
    let ledger = Ledger::at(home);
    ledger_take(&ledger, book, member, seq.as_i64().unwrap_or(0), INBOX, now as i64);
    let got = ledger_mark(&ledger, book, member, &json!({ "step": "done", "by": INBOX, "seqs": [seq] }), now as i64);
    let refused = got["refused"][0][1].as_str().filter(|why| *why != "settled");
    failed(&got).or(refused).map_or(Ok(()), |why| Err(why.to_string()))
}

impl Shelved {
    pub(crate) fn hold(&self, home: &Path, by: &str, now: u64) -> Result<(), String> {
        if ["wait", "spent", "done", "failed"].contains(&self.phase.as_str()) {
            return Err(self.phase.clone());
        }
        let (book, member, seq) = &self.at;
        failed(&ledger_take(&Ledger::at(home), book, member, seq.as_i64().unwrap_or(0), by, now as i64)).map_or(Ok(()), |why| Err(why.to_string()))
    }

    pub(crate) fn give_back(&self, home: &Path, why: Option<&str>, now: u64) -> Result<bool, String> {
        if self.over {
            return Err(self.phase.clone());
        }
        let (book, member, seq) = &self.at;
        let got = ledger_mark(&Ledger::at(home), book, member, &json!({ "step": "failed", "by": self.by, "seqs": [seq], "why": why }), now as i64);
        failed(&got).or(got["refused"][0][1].as_str()).map_or(Ok(got["gave_up"][0].is_number()), |why| Err(why.to_string()))
    }

    pub(crate) async fn tell_sender<A: MailApi>(&self, home: &Path, api: &A, log: Say<'_>) {
        let (book, member, seq) = &self.at;
        LedgerRooms::at(home).tell_gave_up(api, book["room"].as_str().unwrap_or_default(), member, seq.as_i64().unwrap_or(0), log).await;
    }
}

fn touched(ledger: &Ledger) -> Option<SystemTime> {
    let files = std::fs::read_dir(ledger.root.join("rooms")).ok()?;
    files.flatten().filter(|f| f.file_name().to_string_lossy().ends_with(".ledger.jsonl")).filter_map(|f| f.metadata().ok()?.modified().ok()).max()
}

impl Book {
    fn at(home: &Path) -> Book {
        Book { rooms: LedgerRooms::at(home), texts: TipTexts::at(home), told: None, others: None, full: false }
    }

    async fn report_all<A: MailApi>(&mut self, api: &A, log: Say<'_>) {
        self.told = touched(&self.rooms.ledger);
        for room in self.rooms.all_of(Kind::Pair).into_iter().chain(self.rooms.all_of(Kind::Group)) {
            self.rooms.report(api, &room, |member| self.rooms.window_of(member), log).await;
        }
    }
}

impl InboxStore {
    pub(super) fn keep_book(&mut self, home: &Path) {
        self.book = Some(Book::at(home));
    }

    pub(super) fn book_expected(&self) -> bool {
        self.book.as_ref().is_some_and(|b| b.rooms.expected())
    }

    pub(super) fn booked(&self, mail: &Value) -> bool {
        self.book.as_ref().is_some_and(|b| mail["room"].as_str().is_some_and(|room| b.rooms.kind(room).is_some()))
    }

    pub(super) async fn elsewhere(&mut self, id: &str) -> Option<Stand> {
        let Book { rooms, others, .. } = self.book.as_mut()?;
        if others.is_none() {
            let (ledger, dir) = (rooms.ledger.clone(), self.dir.clone());
            let read = off_thread(move || {
                let (seats, _) = Seats::load(&dir);
                let all = ledger_mailbox(&ledger, crate::heartbeat::now_ms() as i64, true);
                all["letters"].as_array().into_iter().flatten().map(|l| (letter_id(&seats, l), Stand::of(l))).collect::<MailIdTable<_>>()
            });
            *others = Some(read.await.unwrap_or_default());
        }
        others.as_ref()?.get(id).copied()
    }

    pub(super) fn note_full(&mut self, stuck: bool, log: Say<'_>) {
        let Some(book) = self.book.as_mut() else { return };
        if stuck && !std::mem::replace(&mut book.full, stuck) {
            log("ledger: the inbox only returns letters the ledger already holds, newer ones without a ledger wait until some are done");
        }
        book.full = stuck;
    }

    pub(super) async fn follow_book<A: MailApi>(&mut self, api: &A, list: &Value, now: u64, log: Say<'_>) {
        let Some(Book { rooms, texts, others, .. }) = self.book.as_mut() else { return };
        *others = None;
        let was = rooms.on();
        if !rooms.follow(list, now, log).await {
            return;
        }
        if !was {
            rooms.remember().await;
        }
        let pairs = pairs_by_room(list);
        rooms.leave(Kind::Pair, |room| pairs.contains_key(room), now).await;
        let groups: Vec<&str> = list["rooms"].as_array().into_iter().flatten().filter(|r| !partners_in(r).is_empty()).filter_map(|r| r["id"].as_str()).collect();
        rooms.leave(Kind::Group, |room| groups.contains(&room), now).await;
        for (room, seats) in &pairs {
            match rooms.collect(&mut Wire { api, texts, now, log }, room, Ask::pair(seats)).await {
                Ok(got) => {
                    got.woken.iter().for_each(|w| log(&format!("ledger: stored room={room} {w}")));
                    rooms.uses(room, Kind::Pair);
                }
                Err(why) => {
                    log(&format!("ledger: room={room} not usable, its mail comes from the inbox: {why}"));
                    rooms.skips(room, Kind::Pair);
                }
            }
        }
        for room in pairs.keys() {
            self.import_stored(room, now, log).await;
        }
    }

    pub(super) async fn book_group<A: MailApi>(&mut self, api: &A, room: &Value, cursors: &mut Cursors, now: u64, log: Say<'_>) -> bool {
        let Some(book) = self.book.as_mut().filter(|b| b.rooms.on()) else { return false };
        let Some(id) = room["id"].as_str() else { return false };
        let mine = partners_in(room);
        if mine.is_empty() {
            return false;
        }
        if let Err(why) = book.collect_group(api, id, room, &mine, cursors, now, log).await {
            log(&format!("ledger: group={id} not usable, read the old way: {why}"));
            book.rooms.skips(id, Kind::Group);
            return false;
        }
        book.rooms.uses(id, Kind::Group);
        self.import_stored(id, now, log).await;
        true
    }

    async fn import_stored(&mut self, room: &str, now: u64, log: Say<'_>) {
        let Some(Book { rooms, .. }) = self.book.as_ref().filter(|b| b.rooms.kind(room).is_some()) else { return };
        let (ledger, dir, id) = (rooms.ledger.clone(), self.dir.clone(), room.to_string());
        let Ok((seats, open)) = off_thread(move || (Seats::load(&dir).0, ledger_letters_in(&ledger, &id, now as i64, false))).await else { return };
        for l in open["letters"].as_array().into_iter().flatten().filter(|l| wake_hold(&l["own"]) || self.seen.contains(&letter_id(&seats, l))) {
            let (at, member, seq) = (at(room), l["member"].as_str().unwrap_or_default().to_string(), l["seq"].clone());
            let got = rooms.run(move |w| ledger_mark(&w.ledger, &at, &member, &json!({ "step": "done", "by": IMPORT, "seqs": [seq] }), now as i64)).await;
            if let Some(why) = failed(&got) {
                log(&format!("ledger: room={room} #{} needs nothing here but could not be marked done: {why}", l["seq"]));
            }
        }
    }

    pub(super) async fn close_book<A: MailApi>(&mut self, api: &A, now: u64, log: Say<'_>) {
        let Some(book) = self.book.as_mut().filter(|b| b.rooms.on()) else { return };
        for (room, letters) in book.rooms.upkeep(now, log).await {
            for (member, seq) in letters {
                book.rooms.tell_gave_up(api, &room, &member, seq, log).await;
            }
        }
        book.report_all(api, log).await;
    }

    pub(super) async fn report_marks<A: MailApi>(&mut self, api: &A, log: Say<'_>) {
        let Some(book) = self.book.as_mut().filter(|b| b.rooms.on()) else { return };
        if touched(&book.rooms.ledger) != book.told {
            book.report_all(api, log).await;
        }
    }

    pub(super) async fn wipe_book_if_removed(&mut self, mail: &Result<usize, String>, log: Say<'_>) {
        if let Some(book) = self.book.as_mut() {
            book.rooms.wipe_if_removed(mail, log).await;
        }
    }
}

impl Book {
    #[allow(clippy::too_many_arguments)]
    async fn collect_group<A: MailApi>(&mut self, api: &A, id: &str, room: &Value, mine: &[&Value], cursors: &mut Cursors, now: u64, log: Say<'_>) -> Result<(), String> {
        let Book { rooms, texts, .. } = self;
        let last = room["last_seq"].as_i64().unwrap_or(0);
        let seats = rooms.seats_of(&mut Wire { api, texts, now, log }, id, mine, last).await?;
        let (ledger, book) = (rooms.ledger.clone(), at(id));
        let lost = off_thread(move || ledger.room(&book, Access::Look).is_err_and(|e| e["error"] == "broken_state")).await?;
        let first = |s: &Seat, m: &Value| cursors.get(&Cursors::key(id, &s.key)).unwrap_or_else(|| first_cursor(room, m, now)) as i64;
        let starts = seats.iter().zip(mine).map(|(s, m)| (s.who.clone(), json!({ "read_seq": m["read_seq"], "acked_seq": Some(first(s, m).min(last)).filter(|_| !lost) }))).collect();
        let members = seats.iter().map(|s| json!({ "id": s.who, "visible_from_seq": s.from, "label": s.key })).collect();
        let ask = Ask { kind: Kind::Group, name: room["name"].clone(), members, cursors: json!({}), starts: Value::Object(starts), last };
        let got = rooms.collect(&mut Wire { api, texts, now, log }, id, ask).await?;
        got.woken.iter().for_each(|w| log(&format!("ledger: stored room={id} {w}")));
        for s in &seats {
            let key = Cursors::key(id, &s.key);
            if cursors.get(&key).is_none_or(|c| (c as i64) < got.written) {
                if let Err(e) = cursors.set(&key, got.written.max(0) as u64) {
                    log(&format!("rooms cursor save failed: {e}"));
                }
            }
        }
        if got.written < got.last {
            return Err(format!("only read up to {} of {}", got.written, got.last));
        }
        Ok(())
    }
}
