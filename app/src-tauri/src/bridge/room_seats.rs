use super::core::room_msgs::first_cursor;
use super::rooms::{member_window, room_uuid, Cursors};
use crate::partner::id::PartnerId;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};

const FILE: &str = "rooms-seats.json";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Seat {
    room: String,
    who: PartnerId,
    member: String,
    id_as: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Moved {
    pub who: PartnerId,
    pub from: String,
    pub to: String,
}

impl Moved {
    pub fn post_as(&self) -> String {
        member_window(&self.to)
    }
}

pub struct Seats {
    file: PathBuf,
    list: Vec<Seat>,
}

fn file_in(work_dir: &Path) -> PathBuf {
    work_dir.join(FILE)
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

pub fn members_of(room: &Value) -> Vec<String> {
    room.get("mine").and_then(Value::as_array).into_iter().flatten().map(|m| text(m, "member")).filter(|m| !member_window(m).is_empty()).collect()
}

impl Seats {
    pub fn load(work_dir: &Path) -> (Seats, Option<String>) {
        let file = file_in(work_dir);
        let read = match std::fs::read(&file) {
            Ok(b) => serde_json::from_slice(&b).map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
            Err(e) => Err(e.to_string()),
        };
        match read {
            Ok(list) => (Seats { file, list }, None),
            Err(e) => (Seats { file, list: vec![] }, Some(format!("{FILE} unreadable, starting over: {e}"))),
        }
    }

    fn save(&self) -> Result<(), String> {
        let list = serde_json::to_string(&self.list).map_err(|e| e.to_string())?;
        crate::settings::atomic::write(&self.file, list.as_bytes(), crate::settings::atomic::STATE).map(|_| ()).map_err(|e| e.to_string())
    }

    fn at(&self, room: &str, member: &str) -> Option<&Seat> {
        self.list.iter().find(|s| s.room == room && s.member == member)
    }

    pub fn who(&self, room: &str, member: &str) -> Option<&PartnerId> {
        self.at(room, member).map(|s| &s.who)
    }

    pub fn seat_now(&self, room: &str, who: &PartnerId) -> Option<(String, String)> {
        self.list.iter().find(|s| s.room == room && s.who == *who).map(|s| (s.member.clone(), member_window(&s.member)))
    }

    pub fn mail_id(&self, room: &str, seq: u64, member: &str) -> String {
        room_uuid(room, seq, self.at(room, member).map_or(member, |s| s.id_as.as_str()))
    }

    pub fn settle(&mut self, room: &Value, here: &[(String, PartnerId)], cursors: &mut Cursors, now: u64) -> Result<Vec<Moved>, String> {
        let id = text(room, "id");
        let listed = members_of(room);
        let mine: Vec<&(String, PartnerId)> = here.iter().filter(|(_, who)| here.iter().filter(|(_, w)| w == who).count() == 1).collect();
        let key = |member: &str| Cursors::key(&id, member);
        let (mut gone, mut put, mut moved) = (vec![], vec![], vec![]);
        for (member, who) in &mine {
            match self.list.iter().find(|s| s.room == id && s.who == *who) {
                Some(s) if s.member != *member => {
                    if let Some(v) = cursors.get(&key(&s.member)) {
                        gone.push(key(&s.member));
                        put.push((key(member), v));
                    }
                    moved.push(Moved { who: who.clone(), from: s.member.clone(), to: member.clone() });
                }
                Some(_) => {}
                None if self.at(&id, member).is_some() => gone.push(key(member)),
                None => {}
            }
        }
        let fresh: Vec<_> = mine.iter().filter(|(m, w)| cursors.get(&key(m)).is_none() && !self.list.iter().any(|s| s.room == id && s.who == *w)).collect();
        if let [(member, who)] = fresh.as_slice() {
            let node = member.split('~').next().unwrap_or("");
            let left: Vec<(String, u64)> = cursors.members(&id, &format!("{node}~")).into_iter().filter(|(m, _)| !listed.contains(m) && self.at(&id, m).is_none()).collect();
            if let [(old, v)] = left.as_slice() {
                let seen = room.get("mine").and_then(Value::as_array).into_iter().flatten().find(|m| text(m, "member") == *member).map_or(0, |m| first_cursor(room, m, now));
                gone.push(key(old));
                put.push((key(member), seen.max(*v)));
                moved.push(Moved { who: who.clone(), from: old.clone(), to: member.clone() });
            }
        }
        let before = self.list.clone();
        for (member, who) in &mine {
            let old = self.list.iter().find(|s| s.room == id && s.who == *who).map(|s| s.id_as.clone()).or_else(|| moved.iter().find(|m| m.who == *who).map(|m| m.from.clone()));
            let taken = |a: &str| before.iter().any(|s| s.room == id && s.id_as == a && s.who != *who);
            let id_as = old.unwrap_or_else(|| if taken(member) { format!("{member} {who}") } else { member.clone() });
            self.list.retain(|s| s.room != id || (s.who != *who && s.member != *member));
            self.list.push(Seat { room: id.clone(), who: who.clone(), member: member.clone(), id_as });
        }
        self.list.sort_by(|a, b| (&a.room, a.who.to_string()).cmp(&(&b.room, b.who.to_string())));
        if !(gone.is_empty() && put.is_empty()) {
            cursors.shift(&gone, put)?;
        }
        if self.list != before {
            self.save()?;
        }
        Ok(moved)
    }

    pub fn rekey(&mut self, from: &PartnerId, to: &PartnerId) -> Result<(), String> {
        if !self.list.iter().any(|s| s.who == *from) {
            return Ok(());
        }
        self.list.iter_mut().filter(|s| s.who == *from).for_each(|s| s.who = to.clone());
        self.save()
    }
}

#[cfg(test)]
mod tests;
