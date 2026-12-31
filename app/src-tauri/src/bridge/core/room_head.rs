use super::reply_notices::{again, head_of};
use super::reply_parts::reply_parts;
use super::*;
use crate::i18n::text;
use crate::ledger_files::{Access, Ledger};
use crate::letter_post::{LetterSeat, Way};
use crate::relay::valid_pair_room;

impl Core {
    pub(super) async fn room_head(&mut self, from: &str, mut h: SendHead, answering: Option<&str>) -> Option<SendHead> {
        let Some(room) = h.room.clone() else { return Some(h) };
        if !valid_pair_room(&room) {
            return self.not_into_room(from, &text("zh-Hant", "bridge.room_head_bad", &[("room", &room), ("head", &head_of(&h.body))]));
        }
        let answers = match answering.filter(|_| h.re.is_none()) {
            Some(id) => self.letter_place(id).await.filter(|seat| seat.room == room).map(|_| id.to_string()),
            None => None,
        };
        if answers.is_some() {
            h.re = answers;
            h.reply.get_or_insert_with(|| "no".to_string());
        }
        if h.reply.is_none() {
            return self.not_into_room(from, &text("zh-Hant", "bridge.room_head_no_reply", &[("room", &room), ("head", &head_of(&h.body))]));
        }
        let Some(re) = h.re.clone() else { return self.into_room(from, &room, None, &h).await };
        let number = re.parse::<u64>().ok();
        let found = match number {
            Some(seq) => self.letter_numbered(&room, seq).await,
            None => self.letter_place(&re).await.filter(|seat| seat.room == room).map(|seat| (re.clone(), seat)),
        };
        match (found, number) {
            (Some((id, seat)), _) => Some(SendHead { room: None, to_node: mail::head_name(&seat.from.0), to_agent: Some(mail::head_name(&seat.from.1)), re: Some(id), ..h }),
            (None, Some(_)) => {
                self.log.line(&format!("mail from {from} -> room {room}: #{re} is not a letter to this computer, sent with that number"));
                self.into_room(from, &room, number, &h).await
            }
            (None, None) => self.not_into_room(from, &text("zh-Hant", "bridge.room_head_elsewhere", &[("room", &room), ("id", &re), ("head", &head_of(&h.body))])),
        }
    }

    async fn letter_numbered(&self, room: &str, seq: u64) -> Option<(String, LetterSeat)> {
        if let Some((id, seat)) = self.ledger.letter_seats.iter().find(|(_, seat)| seat.seq == seq && seat.room == room) {
            return Some((id.to_string(), seat.clone()));
        }
        if !self.ledger_on() {
            return None;
        }
        let at = room.to_string();
        let raw = self.ledger_do(move |w| numbered(&w.ledger, &at, seq).unwrap_or_default()).await;
        Some((raw["id"].as_str()?.to_string(), LetterSeat::of(&raw)?))
    }

    async fn into_room(&mut self, from: &str, room: &str, re: Option<u64>, h: &SendHead) -> Option<SendHead> {
        if h.body.is_empty() {
            self.tell_empty(from, h);
            return None;
        }
        let parts = reply_parts(&h.body);
        for (i, part) in parts.iter().enumerate() {
            let waits = h.reply.as_deref() == Some("yes") && i + 1 == parts.len();
            match self.post_letter(Way::Room(room.to_string(), re, from.to_string()), json!({ "body": part, "expects_reply": waits }), None).await {
                Ok(sent) => {
                    let id = sent["id"].as_str().unwrap_or("?");
                    self.log.line(&format!("new mail from {from} -> room {room} id={id} sent=true"));
                    self.corr_note(self.partner_seen(from).as_ref(), Dir::Replied, from, room, id, part, &[]);
                }
                Err(e) => {
                    self.log.line(&format!("new mail from {from} -> room {room} failed: {e}"));
                    return self.not_into_room(from, &text("zh-Hant", "bridge.room_send_failed", &[("room", room), ("why", &why_not(&e)), ("again", &again(i)), ("head", &head_of(part))]));
                }
            }
        }
        None
    }

    fn not_into_room(&mut self, from: &str, why: &str) -> Option<SendHead> {
        self.log.line(&format!("mail from {from} to a room not sent"));
        self.tell_window(self.partner_at(from).as_ref(), why);
        None
    }
}

fn why_not(e: &str) -> String {
    if e.contains("not_member") || e.contains("unknown_agent") {
        text("zh-Hant", "bridge.room_why_outside", &[])
    } else if e.contains("not_receivable") {
        text("zh-Hant", "bridge.room_why_closed", &[])
    } else {
        room_post_reason(e).to_string()
    }
}

fn numbered(ledger: &Ledger, room: &str, seq: u64) -> Option<Value> {
    let members: Vec<String> = ledger.room(&json!({ "room": room }), Access::Look).ok()?.seats.keys().cloned().collect();
    letter_ways::letter_at(ledger, room, members.iter().map(String::as_str), &json!(seq))
}
