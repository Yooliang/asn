use super::reply_parts::reply_parts;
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
    #[serde(default)]
    pub done: usize,
    pub first_failed_at: u64,
    pub client_id: String,
    #[serde(default)]
    pub notice: bool,
    #[serde(default)]
    pub who: Option<PartnerId>,
    #[serde(default)]
    pub maybe_posted: bool,
}

impl RoomReply {
    fn room_ref(&self) -> RoomRef {
        RoomRef { id: self.room.clone(), seq: self.seq, window: self.window.clone(), member: self.member.clone() }
    }

    fn worth_again(&self, err: &str) -> bool {
        no_answer(err) || (self.notice || self.maybe_posted) && crate::relay::is_transient_api_err(err)
    }
}

#[derive(Default)]
pub(super) struct RoomOutbox {
    file: PathBuf,
    items: Vec<RoomReply>,
    attempts: u32,
    next_at: u64,
}

fn no_answer(err: &str) -> bool {
    let answered = [" HTTP 429", " HTTP 500"].iter().any(|said| err.contains(said));
    crate::relay::is_transient_api_err(err) && !answered
}

fn maybe_posted(err: &str) -> bool {
    no_answer(err) && !crate::relay::never_sent(err)
}

fn read_items(file: &std::path::Path) -> (Vec<RoomReply>, Option<String>) {
    let read = std::fs::read_to_string(file).map(|t| serde_json::from_str::<Vec<RoomReply>>(&t));
    let why = match read {
        Ok(Ok(v)) if v.is_empty() => return (v, None),
        Ok(Ok(v)) => {
            let note = format!("room reply outbox restored: {} item(s)", v.len());
            return (v, Some(note));
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (vec![], None),
        Ok(Err(e)) => e.to_string(),
        Err(e) => e.to_string(),
    };
    let kept = match std::fs::rename(file, file.with_extension("json.bad")) {
        Ok(()) => "kept as .bad".to_string(),
        Err(e) => format!("not set aside: {e}"),
    };
    (vec![], Some(format!("room reply outbox unreadable, starting empty ({kept}): {why}")))
}

impl RoomOutbox {
    pub fn load(work_dir: &std::path::Path, seats: &crate::bridge::room_seats::Seats) -> (RoomOutbox, Option<String>) {
        let file = work_dir.join(ROOM_OUTBOX_FILE);
        let (mut items, note) = read_items(&file);
        for i in items.iter_mut().filter(|i| i.who.is_none()) {
            i.who = seats.who(&i.room, &i.member).cloned();
        }
        (RoomOutbox { file, items, attempts: 0, next_at: 0 }, note)
    }

    fn save(&self) -> std::io::Result<()> {
        let text = serde_json::to_string(&self.items).map_err(std::io::Error::other)?;
        crate::settings::atomic::write(&self.file, text.as_bytes(), crate::settings::atomic::QUEUE)
    }

    pub fn rekey(&mut self, from: &PartnerId, to: &PartnerId) -> std::io::Result<()> {
        let mut theirs = self.items.iter_mut().filter(|i| i.who.as_ref() == Some(from)).peekable();
        if theirs.peek().is_none() {
            return Ok(());
        }
        theirs.for_each(|i| i.who = Some(to.clone()));
        self.save()
    }

    pub fn rewind(&mut self, now: u64) -> std::io::Result<()> {
        self.next_at = self.next_at.min(now);
        if self.items.iter().all(|i| i.first_failed_at <= now) {
            return Ok(());
        }
        self.items.iter_mut().for_each(|i| i.first_failed_at = i.first_failed_at.min(now));
        self.save()
    }

    fn drop_rest_of(&mut self, lost: &RoomReply) {
        let mut done = lost.done;
        while self.items.first().is_some_and(|i| i.from == lost.from && i.id == lost.id && i.room == lost.room && i.done > done) {
            done = self.items.remove(0).done;
        }
    }

    fn move_back_and_wait(&mut self, it: &RoomReply, now: u64) {
        let stays = |i: &RoomReply| if it.notice { i.client_id != it.client_id } else { i.room != it.room };
        let (first, last): (Vec<_>, Vec<_>) = std::mem::take(&mut self.items).into_iter().partition(stays);
        self.items = first.into_iter().chain(last).collect();
        self.attempts += 1;
        self.next_at = now + outbox::retry_gap(self.attempts.min(3));
    }

    fn note_maybe_posted(&mut self, client_id: &str, log: &BridgeLog) {
        self.items.iter_mut().filter(|i| i.client_id == client_id).for_each(|i| i.maybe_posted = true);
        if let Err(e) = self.save() {
            log.line(&format!("room reply outbox not saved, the note that a reply may already be posted is only in memory: {e}"));
        }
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
    pub(super) async fn post_room_parts(&mut self, from: &str, id: &str, to: (&RoomRef, Option<&PartnerId>), text: &str) -> &'static str {
        let mut ok = "true";
        for (i, part) in reply_parts(text).into_iter().enumerate() {
            ok = self.post_room_reply(from, id, to, (i, &part)).await;
            if ok == "false" {
                break;
            }
        }
        ok
    }

    async fn post_room_reply(&mut self, from: &str, id: &str, (r, who): (&RoomRef, Option<&PartnerId>), (done, text): (usize, &str)) -> &'static str {
        let behind = self.room_outbox.waits_for(&r.id);
        let client_id = crate::relay::new_client_id();
        let posted = if behind { Err(String::new()) } else { self.post_room_seated(r, who, text, &client_id).await };
        let err = match posted {
            Ok(()) => {
                self.corr_note(self.partner_seen(from).as_ref(), Dir::Replied, from, &format!("群組 {}", r.id), id, text, &[]);
                return "true";
            }
            Err(e) => e,
        };
        if (behind || no_answer(&err)) && self.hold_room_reply(from, id, (r, who), (done, text), (client_id, maybe_posted(&err))) {
            return "queued";
        }
        self.tell_room_reply_failed(from, id, &err, (done, text)).await;
        "false"
    }

    fn hold_room_reply(&mut self, from: &str, id: &str, (r, who): (&RoomRef, Option<&PartnerId>), (done, text): (usize, &str), (client_id, maybe_posted): (String, bool)) -> bool {
        self.hold_room_item(RoomReply {
            id: id.to_string(), from: from.to_string(), room: r.id.clone(), seq: r.seq, window: r.window.clone(), member: r.member.clone(),
            body: text.to_string(), done, first_failed_at: self.now, client_id, notice: false, who: who.cloned(), maybe_posted,
        })
    }

    pub(super) async fn post_room_notice_kept(&mut self, id: &str, (r, who): (&RoomRef, Option<&PartnerId>), body: &str, keep: bool) -> Option<bool> {
        let client_id = crate::relay::new_client_id();
        let Err(e) = self.post_room_seated(r, who, body, &client_id).await else { return Some(true) };
        if !crate::relay::is_transient_api_err(&e) {
            return Some(false);
        }
        keep.then(|| self.hold_room_item(RoomReply {
            id: id.to_string(), from: String::new(), room: r.id.clone(), seq: r.seq, window: r.window.clone(), member: r.member.clone(),
            body: body.to_string(), done: 0, first_failed_at: self.now, client_id, notice: true, who: who.cloned(), maybe_posted: maybe_posted(&e),
        }))
    }

    fn hold_room_item(&mut self, item: RoomReply) -> bool {
        let (id, room) = (item.id.clone(), item.room.clone());
        if self.room_outbox.items.len() >= ROOM_OUTBOX_MAX {
            self.log.line(&format!("room reply outbox full, id={id} not kept"));
            return false;
        }
        self.room_outbox.items.push(item);
        if let Err(e) = self.room_outbox.save() {
            self.room_outbox.items.pop();
            self.log.line(&format!("room reply outbox not saved, id={id} not kept: {e}"));
            return false;
        }
        if self.room_outbox.items.len() == 1 {
            self.room_outbox.attempts = 1;
            self.room_outbox.next_at = self.now + outbox::retry_gap(1);
        }
        self.log.line(&format!("room reply id={id} room={room} kept to be posted again ({} waiting)", self.room_outbox.items.len()));
        true
    }

    pub(crate) async fn room_outbox_tick(&mut self, now: u64) {
        if self.room_outbox.items.is_empty() || now < self.room_outbox.next_at {
            return;
        }
        for _ in 0..ROOM_OUTBOX_PER_TICK {
            let Some(it) = self.room_outbox.items.first().cloned() else { break };
            let result = self.post_room_seated(&it.room_ref(), it.who.as_ref(), &it.body, &it.client_id).await;
            if let Err(e) = &result {
                if it.worth_again(e) && now.saturating_sub(it.first_failed_at) < ROOM_OUTBOX_GIVE_UP_MS {
                    if maybe_posted(e) && !it.maybe_posted {
                        self.room_outbox.note_maybe_posted(&it.client_id, &self.log);
                    }
                    self.room_outbox.move_back_and_wait(&it, now);
                    return;
                }
            }
            self.room_outbox.items.remove(0);
            if result.is_err() {
                self.room_outbox.drop_rest_of(&it);
            }
            if let Err(e) = self.room_outbox.save() {
                self.log.line(&format!("room reply outbox not saved after id={}: {e}", it.id));
            }
            let from = it.who.as_ref().map(|w| self.shown_of(w)).filter(|n| !n.is_empty()).unwrap_or_else(|| it.from.clone());
            match result {
                result if it.notice => self.log.line(&format!("room notice id={} room={} posted={}", it.id, it.room, result.is_ok())),
                Ok(()) => {
                    self.log.line(&format!("room reply id={} room={} posted after the connection came back", it.id, it.room));
                    self.corr_note(it.who.clone().or_else(|| self.partner_seen(&from)).as_ref(), Dir::Replied, &from, &format!("群組 {}", it.room), &it.id, &it.body, &[]);
                }
                Err(e) => self.tell_room_reply_failed(&from, &it.id, &e, (it.done, &it.body)).await,
            }
        }
        self.room_outbox.attempts = 0;
    }

    #[cfg(test)]
    pub(crate) fn room_outbox_len(&self) -> usize {
        self.room_outbox.len()
    }
}
