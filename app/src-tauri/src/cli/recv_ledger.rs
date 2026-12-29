use super::caller::{http_status, partner_for_reading, Caller};
use super::env::Env;
use crate::bridge::mail::tips::TipTexts;
use crate::bridge::name_gate::same_name;
use crate::ledger_cloud::settled;
use crate::ledger_desk::{ledger_mailbox, ledger_mark};
use crate::ledger_files::Access;
use crate::ledger_hand::{ledger_take, ledger_waiting};
use crate::ledger_rooms::{book, failed, mail_of, pairs_by_room, Ask, Kind, LedgerRooms, Say, Wire};
use crate::relay::{encode_component, Relay};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::Duration;

const LOOK_AGAIN: Duration = Duration::from_millis(100);
const LOOKS: usize = 30;

#[derive(Clone, Copy, PartialEq, Debug)]
pub(super) enum Stand {
    Open,
    Held,
    Over,
}

pub(super) struct Shelf {
    rooms: LedgerRooms,
    window: String,
    partner: Option<String>,
    by: String,
    here: HashSet<String>,
}

pub(super) struct Desk<'a> {
    pub(super) relay: &'a Relay,
    pub(super) texts: &'a mut TipTexts,
    pub(super) printed: &'a mut crate::key_tables::MailIdSet,
    pub(super) print: &'a mut dyn FnMut(&Value, &mut TipTexts),
    pub(super) now: u64,
    pub(super) log: Say<'a>,
}

pub(super) fn stands(home: &Path, now: u64) -> HashMap<String, Stand> {
    let ledger = LedgerRooms::at(home).ledger;
    let all = ledger_mailbox(&ledger, now as i64, true);
    let stand = |l: &Value| match l["phase"].as_str() {
        Some("done" | "failed") => Stand::Over,
        Some("held") => Stand::Held,
        _ => Stand::Open,
    };
    all["letters"].as_array().into_iter().flatten().filter_map(|l| Some((l["msg"]["legacy_id"].as_str()?.to_string(), stand(l)))).collect()
}

impl Shelf {
    pub(super) fn of(env: &Env, me: &Caller) -> Shelf {
        let mut rooms = LedgerRooms::at(&env.relay_home);
        rooms.remember_windows();
        Shelf { rooms, window: me.name.clone(), partner: partner_for_reading(env, me).map(|p| format!("p:{p}")), by: format!("recv-{}", std::process::id()), here: HashSet::new() }
    }

    pub(super) fn expected(&self) -> bool {
        self.rooms.expected()
    }

    pub(super) fn has(&self, mail: &Value) -> bool {
        mail["room"].as_str().is_some_and(|room| self.here.contains(room))
    }

    fn is_mine(&self, member: &str) -> Option<bool> {
        if self.partner.is_some() && member.starts_with("p:") {
            return Some(self.partner.as_deref() == Some(member));
        }
        self.rooms.window_of(member).map(|w| same_name(&w, &self.window))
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
        if !writing {
            self.rooms.remember_windows();
        }
        for (room, seats) in &pairs_by_room(list) {
            if seats.iter().all(|s| s["key"].as_str().and_then(|k| self.is_mine(k)) == Some(false)) {
                continue;
            }
            match self.pull_room(desk, room, seats, writing).await {
                Ok(()) => drop(self.here.insert(room.clone())),
                Err(why) => (desk.log)(&format!("ledger: room={room} not usable, its mail comes from the inbox: {why}")),
            }
        }
    }

    async fn pull_room(&mut self, desk: &mut Desk<'_>, room: &str, seats: &[&Value], writing: bool) -> Result<(), String> {
        let ask = Ask::pair(seats);
        let last = ask.last;
        if writing {
            let wire = &mut Wire { api: desk.relay, texts: &mut *desk.texts, now: desk.now, log: desk.log };
            self.rooms.collect(wire, room, ask).await?;
            if seats.iter().any(|s| s["key"].as_str().is_some_and(|k| self.is_mine(k).is_none())) {
                self.rooms.learn_windows(wire, room, last).await?;
            }
            self.rooms.uses(room, Kind::Pair);
        } else {
            self.wait_written(room, last).await?;
        }
        let mut ids = Vec::new();
        for seat in seats.iter().filter(|s| s["key"].as_str().and_then(|k| self.is_mine(k)) == Some(true)) {
            self.hand(desk, room, seat, &mut ids)?;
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
        for _ in 0..LOOKS {
            if self.rooms.ledger.room(&book(room), Access::Look).is_ok_and(|r| r.end >= last) {
                return Ok(());
            }
            tokio::time::sleep(LOOK_AGAIN).await;
        }
        Err("another program writes the ledger and has not got there yet".into())
    }

    fn hand(&self, desk: &mut Desk<'_>, room: &str, seat: &Value, ids: &mut Vec<String>) -> Result<(), String> {
        let (ledger, at, member, now) = (&self.rooms.ledger, book(room), seat["key"].as_str().unwrap_or_default(), desk.now as i64);
        let passed = |v: Value| failed(&v).map_or(Ok(v.clone()), |e| Err(e.to_string()));
        let waiting = passed(ledger_waiting(ledger, &at, member, &self.by, now))?;
        for letter in waiting["letters"].as_array().into_iter().flatten() {
            let seq = letter["seq"].as_i64().unwrap_or(0);
            if settled(&seat["cursor"], seq) {
                continue;
            }
            let Some(mail) = mail_of(room, letter, Some(&self.window)) else {
                (desk.log)(&format!("ledger: room={room} #{seq} has no sender details, left for the next pull"));
                continue;
            };
            if failed(&ledger_take(ledger, &at, member, seq, &self.by, now)).is_some() {
                continue;
            }
            let id = mail["id"].as_str().unwrap_or_default().to_string();
            if desk.printed.insert(id.clone()) {
                (desk.print)(&mail, desk.texts);
            }
            passed(ledger_mark(ledger, &at, member, &json!({ "step": "done", "by": self.by, "seqs": [seq] }), now))?;
            desk.printed.remove(&id);
            ids.push(id);
        }
        Ok(())
    }
}
