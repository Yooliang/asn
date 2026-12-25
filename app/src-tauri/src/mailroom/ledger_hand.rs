use super::inbox_ledger::{is_msg, ledger_letter_phase, seq_of, CLAIM_MS, LEDGER_VERSION};
use super::ledger_cloud::settled;
use super::ledger_desk::{is_person, ledger_mark, shown};
use super::ledger_files::{flat, number, refuse, Access, Answer, Ledger, Room};
use serde_json::{json, Value};

pub(crate) const BRIDGE: &str = "bridge";
const RENEW_MS: i64 = CLAIM_MS / 2;

struct Hand {
    letters: Value,
    rows: Vec<Value>,
    visible: i64,
}

impl Hand {
    fn of(room: &Room, member: &str) -> Answer<Hand> {
        if is_person(member) {
            return Err(refuse("not_supported"));
        }
        room.advance(member)?;
        let seat = room.seat(member)?;
        let (visible, acked) = (number(&seat["visible_from_seq"]), number(&seat["cursor"]["acked_seq"]));
        let mut rows = room.rows_after(acked.max(visible))?;
        rows.retain(|r| is_msg(r) && seq_of(r) > visible && !settled(&seat["cursor"], seq_of(r)));
        Ok(Hand { letters: room.letters(member), rows, visible })
    }

    fn letter(&self, seq: i64) -> &Value {
        &self.letters[seq.to_string()]
    }

    fn owed(&self, row: &Value, member: &str) -> bool {
        let letter = self.letter(seq_of(row));
        letter["end"].is_null() && (row["per"][member]["for_me"] == true || number(&letter["tries"]) > 0)
    }

    fn free(&self, seq: i64, by: &str, now: i64) -> bool {
        let letter = self.letter(seq);
        match ledger_letter_phase(&json!({"letter": letter, "now": now}))["phase"].as_str() {
            Some("open") => true,
            Some("held") => letter["by"] == by,
            _ => false,
        }
    }
}

pub(crate) fn ledger_waiting(ledger: &Ledger, book: &Value, member: &str, by: &str, now: i64) -> Value {
    flat(waiting(ledger, book, member, by, now))
}

fn waiting(ledger: &Ledger, book: &Value, member: &str, by: &str, now: i64) -> Answer<Value> {
    let room = ledger.room(book, Access::Look)?;
    let hand = Hand::of(&room, member)?;
    let rows: Vec<Value> = hand.rows.iter().filter(|r| hand.owed(r, member) && hand.free(seq_of(r), by, now)).map(|r| shown(r, member)).collect();
    let cursor = &room.seat(member)?["cursor"];
    Ok(json!({"ok": true, "letters": rows, "acked_seq": cursor["acked_seq"], "end": room.end}))
}

pub(crate) fn ledger_take(ledger: &Ledger, book: &Value, member: &str, seq: i64, by: &str, now: i64) -> Value {
    flat(take(ledger, book, member, seq, by, now))
}

fn take(ledger: &Ledger, book: &Value, member: &str, seq: i64, by: &str, now: i64) -> Answer<Value> {
    if by.is_empty() {
        return Err(refuse("bad_request"));
    }
    let mut room = ledger.room(book, Access::Change)?;
    let hand = Hand::of(&room, member)?;
    if !hand.rows.iter().any(|r| seq_of(r) == seq && hand.owed(r, member)) {
        return Err(refuse("no_message"));
    }
    if !hand.free(seq, by, now) {
        return Err(refuse("taken"));
    }
    let held = |s: i64| s == seq || hand.letter(s)["by"].is_string();
    let first_left = hand.rows.iter().filter(|r| hand.owed(r, member)).map(seq_of).find(|s| !held(*s));
    let read_to = first_left.map_or(room.end, |s| s - 1).max(hand.visible);
    let fresh = hand.letter(seq)["by"] != by || number(&hand.letter(seq)["until"]) - now < RENEW_MS;
    if fresh {
        room.add_events(vec![json!({"v": LEDGER_VERSION, "e": "claimed", "seq": seq, "m": member, "at": now, "by": by, "until": now + CLAIM_MS})])?;
    }
    let seat = &mut room.seats[member];
    if read_to > number(&seat["read_seq"]) {
        seat["read_seq"] = json!(read_to);
    }
    room.save()?;
    Ok(json!({"ok": true, "read_seq": room.seats[member]["read_seq"]}))
}

pub(crate) fn ledger_answered(ledger: &Ledger, member: &str, letter: &str, now: i64) -> Value {
    let rooms = match ledger.rooms() {
        Ok(rooms) => rooms,
        Err(e) => return e,
    };
    for id in rooms {
        let book = json!({"room": id});
        let Some((seq, by)) = letter_at(ledger, &book, member, letter) else { continue };
        if by == BRIDGE {
            return json!({"ok": true, "room": id, "seq": seq, "left": true});
        }
        for step in ["done", "replied"] {
            let got = ledger_mark(ledger, &book, member, &json!({"step": step, "seqs": [seq]}), now);
            if got["ok"] != true {
                return got;
            }
        }
        return json!({"ok": true, "room": id, "seq": seq});
    }
    json!({"ok": true})
}

fn letter_at(ledger: &Ledger, book: &Value, member: &str, letter: &str) -> Option<(i64, String)> {
    let room = ledger.room(book, Access::Look).ok()?;
    let hand = Hand::of(&room, member).ok()?;
    let seq = hand.rows.iter().find(|r| r["msg"]["legacy_id"] == letter).map(seq_of)?;
    let end = hand.letter(seq)["end"].is_null();
    end.then(|| (seq, hand.letter(seq)["by"].as_str().unwrap_or_default().to_string()))
}
