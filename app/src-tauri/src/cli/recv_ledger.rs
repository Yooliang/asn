use super::caller::{http_status, partner_for_reading, Caller};
use super::env::Env;
use super::recv::is_window;
use crate::bridge::mail::tips::TipTexts;
use crate::i18n;
use crate::ledger_cloud::settled;
use crate::ledger_desk::{ledger_mailbox, ledger_mark};
use crate::ledger_files::{Access, Ledger};
use crate::ledger_hand::{ledger_take, ledger_waiting};
use crate::key_tables::{MailIdSet, MailIdTable};
use crate::ledger_rooms::{book, failed, mail_of, off_thread, pairs_by_room, Ask, Kind, LedgerRooms, Say, Stand, Wire};
use crate::relay::{encode_component, Relay};
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};

const LOOK_AGAIN: Duration = Duration::from_millis(100);
const LOOK_FOR: Duration = Duration::from_secs(3);

pub(super) struct Shelf {
    rooms: LedgerRooms,
    window: String,
    seat: Option<String>,
    by: String,
    here: Vec<String>,
    wait_until: Instant,
}

pub(super) struct Broken {
    pub(super) why: std::io::Error,
    pub(super) next: String,
}

pub(super) fn comes_again() -> String {
    i18n::text("zh-Hant", "err.recv_print_failed_again", &[])
}

pub(super) struct Desk<'a> {
    pub(super) relay: &'a Relay,
    pub(super) texts: &'a mut TipTexts,
    pub(super) printed: &'a mut MailIdSet,
    pub(super) print: &'a mut dyn FnMut(&Value, &mut TipTexts) -> std::io::Result<()>,
    pub(super) broken: &'a mut Option<Broken>,
    pub(super) now: u64,
    pub(super) log: Say<'a>,
}

pub(super) async fn stands(home: &Path, now: u64) -> MailIdTable<Stand> {
    let ledger = LedgerRooms::at(home).ledger;
    let all = off_thread(move || ledger_mailbox(&ledger, now as i64, true)).await.unwrap_or_default();
    all["letters"].as_array().into_iter().flatten().filter_map(|l| Some((l["msg"]["legacy_id"].as_str()?.to_string(), Stand::of(l)))).collect()
}

impl Shelf {
    pub(super) async fn of(env: &Env, me: &Caller) -> Shelf {
        let mut rooms = LedgerRooms::at(&env.person_home("ledger")).sweeping_first();
        rooms.remember().await;
        Shelf { rooms, window: me.name.clone(), seat: partner_for_reading(env, me).map(|p| format!("p:{p}")), by: format!("recv-{}", std::process::id()), here: Vec::new(), wait_until: Instant::now() }
    }

    pub(super) fn expected(&self) -> bool {
        self.rooms.expected()
    }

    pub(super) async fn wipe_if_removed<T>(&mut self, answer: &Result<T, String>, log: Say<'_>) {
        self.rooms.wipe_if_removed(answer, log).await;
    }

    pub(super) fn has(&self, mail: &Value) -> bool {
        mail["room"].as_str().is_some_and(|room| self.here.iter().any(|r| r == room))
    }

    fn is_mine(&self, member: &str) -> Option<bool> {
        if let Some(seat) = self.seat.as_deref().filter(|_| member.starts_with("p:")) {
            return Some(seat == member);
        }
        self.rooms.window_of(member).map(|w| is_window(&w, &self.window))
    }

    pub(super) async fn pull(&mut self, desk: &mut Desk<'_>) -> Result<(), String> {
        self.here.clear();
        let list = match desk.relay.api("room_list&brief=1", None).await {
            Err(e) if matches!(http_status(&e), Some(403 | 404)) => return Ok(()),
            list => list?,
        };
        let writing = self.rooms.follow(&list, desk.now, &|_| {}).await;
        if list["dm_rooms"] != true {
            return Ok(());
        }
        self.pull_rooms(desk, &list, writing).await;
        for (room, letters) in self.rooms.upkeep(desk.now, desk.log).await {
            for (member, seq) in letters {
                self.rooms.tell_gave_up(desk.relay, &room, &member, seq, desk.log).await;
            }
            self.rooms.report(desk.relay, &room, |m| self.rooms.window_of(m), desk.log).await;
        }
        self.rooms.off();
        Ok(())
    }

    async fn pull_rooms(&mut self, desk: &mut Desk<'_>, list: &Value, writing: bool) {
        self.wait_until = Instant::now() + LOOK_FOR;
        for (room, seats) in &pairs_by_room(list) {
            if seats.iter().all(|s| s["key"].as_str().and_then(|k| self.is_mine(k)) == Some(false)) {
                continue;
            }
            match self.pull_room(desk, room, seats, writing).await {
                Ok(()) => self.here.push(room.clone()),
                Err(why) => (desk.log)(&format!("ledger: room={room} not usable, its mail comes from the inbox: {why}")),
            }
            if desk.broken.is_some() {
                return;
            }
        }
    }

    async fn pull_room(&mut self, desk: &mut Desk<'_>, room: &str, seats: &[&Value], writing: bool) -> Result<(), String> {
        let ask = Ask::pair(seats);
        let last = ask.last;
        if writing {
            let wire = &mut Wire { api: desk.relay, texts: &mut *desk.texts, now: desk.now, log: desk.log };
            self.rooms.collect(wire, room, ask).await?;
            if self.unsure(seats) {
                self.rooms.learn_windows(wire, room, last).await?;
            }
            self.rooms.uses(room, Kind::Pair);
        } else {
            self.wait_written(room, last).await?;
            if self.unsure(seats) {
                self.rooms.remember().await;
            }
        }
        if self.unsure(seats) {
            return Err("cannot tell whose seat this is".into());
        }
        let mut ids = Vec::new();
        for seat in seats.iter().filter(|s| s["key"].as_str().and_then(|k| self.is_mine(k)) == Some(true)) {
            self.hand(desk, room, seat, &mut ids).await?;
            if desk.broken.is_some() {
                break;
            }
        }
        if writing {
            self.rooms.report(desk.relay, room, |m| self.rooms.window_of(m), desk.log).await;
        } else if !ids.is_empty() {
            let told = desk.relay.api(&format!("ack&agent={}", encode_component(&self.window)), Some(json!({ "ids": ids }))).await;
            if let Err(e) = told {
                (desk.log)(&format!("ledger: ack failed room={room}: {e}; the program writing the ledger reports it later"));
            }
        }
        Ok(())
    }

    async fn wait_written(&self, room: &str, last: i64) -> Result<(), String> {
        loop {
            let (ledger, at) = (self.rooms.ledger.clone(), book(room));
            if off_thread(move || ledger.room(&at, Access::Look).is_ok_and(|r| r.end >= last)).await? {
                return Ok(());
            }
            if Instant::now() >= self.wait_until {
                return Err("another program writes the ledger and has not got there yet".into());
            }
            tokio::time::sleep(LOOK_AGAIN).await;
        }
    }

    fn unsure(&self, seats: &[&Value]) -> bool {
        seats.iter().any(|s| s["key"].as_str().is_some_and(|k| self.is_mine(k).is_none()))
    }

    async fn local(&self, act: impl FnOnce(&Ledger, &str) -> Value + Send + 'static) -> Result<Value, String> {
        let (ledger, by) = (self.rooms.ledger.clone(), self.by.clone());
        let got = off_thread(move || act(&ledger, &by)).await?;
        failed(&got).map_or(Ok(got.clone()), |e| Err(e.to_string()))
    }

    async fn hand(&self, desk: &mut Desk<'_>, room: &str, seat: &Value, ids: &mut Vec<String>) -> Result<(), String> {
        let (at, member, now) = (book(room), seat["key"].as_str().unwrap_or_default().to_string(), desk.now as i64);
        let mut unreadable = None;
        let (a, m) = (at.clone(), member.clone());
        let waiting = self.local(move |l, by| ledger_waiting(l, &a, &m, by, now)).await?;
        for letter in waiting["letters"].as_array().into_iter().flatten() {
            let seq = letter["seq"].as_i64().unwrap_or(0);
            if settled(&seat["cursor"], seq) {
                continue;
            }
            let Some(mail) = mail_of(room, letter, Some(&self.window)) else {
                unreadable = Some(format!("#{seq} has no sender details"));
                continue;
            };
            let (a, m) = (at.clone(), member.clone());
            match self.local(move |l, by| ledger_take(l, &a, &m, seq, by, now)).await {
                Err(why) if why == "taken" || why == "no_message" => continue,
                took => drop(took?),
            }
            let id = mail["id"].as_str().unwrap_or_default().to_string();
            if desk.printed.insert(id.clone()) {
                if let Err(why) = (desk.print)(&mail, desk.texts) {
                    desk.printed.remove(&id);
                    let next = self.put_back(desk, room, &member, seq, &why.to_string()).await;
                    *desk.broken = Some(Broken { why, next });
                    return Ok(());
                }
            }
            let (a, m) = (at.clone(), member.clone());
            self.local(move |l, by| ledger_mark(l, &a, &m, &json!({ "step": "done", "by": by, "seqs": [seq] }), now)).await?;
            desk.printed.remove(&id);
            ids.push(id);
        }
        unreadable.map_or(Ok(()), Err)
    }

    async fn put_back(&self, desk: &Desk<'_>, room: &str, member: &str, seq: i64, why: &str) -> String {
        let (at, m, now, why) = (book(room), member.to_string(), desk.now as i64, format!("cannot print: {why}"));
        match self.local(move |l, by| ledger_mark(l, &at, &m, &json!({ "step": "failed", "by": by, "seqs": [seq], "soon": true, "why": why }), now)).await {
            Ok(got) if got["gave_up"].as_array().is_some_and(|g| !g.is_empty()) => {
                self.rooms.tell_gave_up(desk.relay, room, member, seq, desk.log).await;
                i18n::text("zh-Hant", "err.recv_print_failed_gave_up", &[])
            }
            Ok(_) => comes_again(),
            Err(e) => {
                (desk.log)(&format!("ledger: room={room} #{seq} cannot be put back: {e}; it comes again when the claim runs out"));
                i18n::text("zh-Hant", "err.recv_print_failed_later", &[])
            }
        }
    }
}
