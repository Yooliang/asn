use super::*;
use crate::inbox_mode::MailApi;
use crate::ledger_desk::{ledger_read, ledger_replied};
use crate::ledger_files::Ledger;
use crate::ledger_rooms::mail_of;
use crate::letter_post::{post_letter, LetterSeat, Way};
use std::future::Future;
use std::time::Duration;

const SEATS_MAX: usize = 2000;

struct Within(Arc<Relay>, Duration);

impl MailApi for Within {
    fn call(&self, action: &str, body: Option<Value>) -> impl Future<Output = Result<Value, String>> + Send {
        self.0.api_with(action, body, self.1)
    }
}

fn kept_letter(ledger: &Ledger, asks: &Value) -> Option<Value> {
    let got = ledger_replied(ledger, asks);
    let found = &got["found"][0];
    let (room, seq) = (found["room"].as_str()?, &found["seq"]);
    letter_at(ledger, room, found["seats"].as_array()?.iter().filter_map(|s| s["member"].as_str()), seq)
}

pub(super) fn letter_at<'a>(ledger: &Ledger, room: &str, mut members: impl Iterator<Item = &'a str>, seq: &Value) -> Option<Value> {
    members.find_map(|who| {
        let read = ledger_read(ledger, &json!({ "room": room }), who, &json!({ "from": seq, "to": seq }));
        mail_of(room, &read["messages"][0], None)
    })
}

impl Core {
    pub(super) fn note_letter_seat(&mut self, id: &str, raw: &Value) {
        let Some(seat) = LetterSeat::of(raw) else { return };
        if self.ledger.letter_seats.len() >= SEATS_MAX {
            self.ledger.letter_seats.clear();
        }
        self.ledger.letter_seats.insert(id.into(), seat);
    }

    pub(super) fn letter_seat(&self, id: &str) -> Option<LetterSeat> {
        self.ledger.letter_seats.get(id).cloned()
    }

    #[cfg(test)]
    pub(in crate::bridge) fn forget_letter_seats_for_test(&mut self) {
        self.ledger.letter_seats.clear();
    }

    async fn seat_on_disk(&self, id: &str) -> Option<LetterSeat> {
        if id.is_empty() || !self.ledger_on() {
            return None;
        }
        let asks = json!([{ "id": id }]);
        let raw = self.ledger_do(move |w| kept_letter(&w.ledger, &asks).unwrap_or_default()).await;
        LetterSeat::of(&raw)
    }

    pub(super) async fn letter_place(&self, id: &str) -> Option<LetterSeat> {
        match self.letter_seat(id) {
            Some(seat) => Some(seat),
            None => self.seat_on_disk(id).await,
        }
    }

    pub(super) async fn seat_of(&self, id: &str) -> Option<LetterSeat> {
        if self.relay.pairs_on() { self.letter_place(id).await } else { None }
    }

    pub(super) async fn way_back(&self, id: &str, to: (&str, &str), speaker: &str) -> Way {
        match self.seat_of(id).await {
            Some(seat) if seat.came_from(to) => Way::Back(seat, speaker.to_string()),
            _ => Way::Old,
        }
    }

    pub(super) fn way_first(&self, speaker: &str) -> Way {
        if self.relay.pairs_on() { Way::First(speaker.to_string()) } else { Way::Old }
    }

    pub(super) async fn post_letter(&self, way: Way, old: Value, within: Option<Duration>) -> Result<Value, String> {
        let log = |l: &str| self.log.line(l);
        match within {
            Some(t) => post_letter(&Within(self.relay.clone(), t), way, old, &log).await,
            None => post_letter(&*self.relay, way, old, &log).await,
        }
    }
}
