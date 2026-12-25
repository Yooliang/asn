use super::*;
use serde::{Deserialize, Serialize};

pub(super) const ROOM_OUTBOX_FILE: &str = "room-reply-outbox.json";
const ROOM_OUTBOX_MAX: usize = 200;
const ROOM_OUTBOX_PER_TICK: usize = 10;
const ROOM_OUTBOX_GIVE_UP_MS: u64 = 86_400_000;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(super) struct RoomReply {
    pub id: String,
    pub from: String,
    pub room: String,
    pub seq: u64,
    pub window: String,
    pub member: String,
    pub body: String,
    pub first_failed_at: u64,
    pub client_id: String,
}

impl RoomReply {
    fn room_ref(&self) -> RoomRef {
        RoomRef { id: self.room.clone(), seq: self.seq, window: self.window.clone(), member: self.member.clone() }
    }
}

#[derive(Default)]
pub(super) struct RoomOutbox {
    file: PathBuf,
    items: Vec<RoomReply>,
    attempts: u32,
    next_at: u64,
}

fn set_aside(file: &std::path::Path, why: &str) -> String {
    let bad = file.with_extension("json.bad");
    match std::fs::rename(file, &bad) {
        Ok(()) => format!("room reply outbox unreadable, kept as {ROOM_OUTBOX_FILE}.bad, starting empty: {why}"),
        Err(e) => format!("room reply outbox unreadable and not set aside ({e}), starting empty: {why}"),
    }
}

impl RoomOutbox {
    pub fn load(work_dir: &std::path::Path) -> (RoomOutbox, Option<String>) {
        let file = work_dir.join(ROOM_OUTBOX_FILE);
        let (items, note) = match std::fs::read_to_string(&file) {
            Ok(t) => match serde_json::from_str::<Vec<RoomReply>>(&t) {
                Ok(v) => {
                    let note = (!v.is_empty()).then(|| format!("room reply outbox restored: {} item(s)", v.len()));
                    (v, note)
                }
                Err(e) => (vec![], Some(set_aside(&file, &e.to_string()))),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (vec![], None),
            Err(e) => (vec![], Some(set_aside(&file, &e.to_string()))),
        };
        (RoomOutbox { file, items, attempts: 0, next_at: 0 }, note)
    }

    fn save(&self) -> std::io::Result<()> {
        let text = serde_json::to_string(&self.items).map_err(std::io::Error::other)?;
        crate::settings::atomic::write(&self.file, text.as_bytes(), crate::settings::atomic::QUEUE)
    }

    fn waits_for(&self, room: &str) -> bool {
        self.items.iter().any(|i| i.room == room)
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.items.len()
    }
}

impl Core {
    pub(super) async fn post_room_reply(&mut self, from: &str, id: &str, r: &RoomRef, text: &str) -> &'static str {
        let behind = self.room_outbox.waits_for(&r.id);
        let client_id = crate::relay::new_client_id();
        let posted = if behind { Err(String::new()) } else { self.post_room_as(r, text, &client_id).await };
        let err = match posted {
            Ok(()) => {
                self.corr_note(self.partner_seen(from).as_ref(), Dir::Replied, from, &format!("群組 {}", r.id), id, text, &[]);
                return "true";
            }
            Err(e) => e,
        };
        if (behind || crate::relay::never_sent(&err)) && self.hold_room_reply(from, id, r, text, client_id) {
            return "queued";
        }
        self.tell_room_reply_failed(from, id, &err).await;
        "false"
    }

    fn hold_room_reply(&mut self, from: &str, id: &str, r: &RoomRef, text: &str, client_id: String) -> bool {
        if self.room_outbox.items.len() >= ROOM_OUTBOX_MAX {
            self.log.line(&format!("room reply outbox full, id={id} not kept"));
            return false;
        }
        self.room_outbox.items.push(RoomReply {
            id: id.to_string(), from: from.to_string(), room: r.id.clone(), seq: r.seq, window: r.window.clone(), member: r.member.clone(),
            body: text.to_string(), first_failed_at: self.now, client_id,
        });
        if let Err(e) = self.room_outbox.save() {
            self.room_outbox.items.pop();
            self.log.line(&format!("room reply outbox not saved, id={id} not kept: {e}"));
            return false;
        }
        if self.room_outbox.items.len() == 1 {
            self.room_outbox.attempts = 1;
            self.room_outbox.next_at = self.now + outbox::retry_gap(1);
        }
        self.log.line(&format!("room reply id={id} room={} kept until the connection is back ({} waiting)", r.id, self.room_outbox.items.len()));
        true
    }

    pub(crate) async fn room_outbox_tick(&mut self, now: u64) {
        if self.room_outbox.items.is_empty() || now < self.room_outbox.next_at {
            return;
        }
        for _ in 0..ROOM_OUTBOX_PER_TICK {
            let Some(it) = self.room_outbox.items.first().cloned() else { break };
            let result = self.post_room_as(&it.room_ref(), &it.body, &it.client_id).await;
            if let Err(e) = &result {
                if crate::relay::never_sent(e) && now.saturating_sub(it.first_failed_at) < ROOM_OUTBOX_GIVE_UP_MS {
                    self.room_outbox.attempts += 1;
                    self.room_outbox.next_at = now + outbox::retry_gap(self.room_outbox.attempts.min(3));
                    return;
                }
            }
            self.room_outbox.items.remove(0);
            if let Err(e) = self.room_outbox.save() {
                self.log.line(&format!("room reply outbox not saved after id={}: {e}", it.id));
            }
            match result {
                Ok(()) => {
                    self.log.line(&format!("room reply id={} room={} posted after the connection came back", it.id, it.room));
                    self.corr_note(self.partner_seen(&it.from).as_ref(), Dir::Replied, &it.from, &format!("群組 {}", it.room), &it.id, &it.body, &[]);
                }
                Err(e) => self.tell_room_reply_failed(&it.from, &it.id, &e).await,
            }
        }
        self.room_outbox.attempts = 0;
    }

    #[cfg(test)]
    pub(crate) fn room_outbox_len(&self) -> usize {
        self.room_outbox.len()
    }
}
