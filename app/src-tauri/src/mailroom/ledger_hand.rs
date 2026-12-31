use super::inbox_ledger::{is_msg, ledger_letter_phase, seq_of, CLAIM_MS, LEDGER_VERSION, SKEW_MS};
use super::ledger_cloud::settled;
use super::ledger_desk::{is_person, shown};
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
    let free: Vec<&Value> = hand.rows.iter().filter(|r| hand.owed(r, member) && hand.free(seq_of(r), by, now)).collect();
    let mine: Vec<i64> = free.iter().map(|r| seq_of(r)).filter(|seq| hand.letter(*seq)["by"] == by).collect();
    let rows: Vec<Value> = free.iter().map(|r| shown(r, member)).collect();
    let cursor = &room.seat(member)?["cursor"];
    Ok(json!({"ok": true, "letters": rows, "mine": mine, "acked_seq": cursor["acked_seq"], "end": room.end}))
}

pub(crate) fn ledger_take(ledger: &Ledger, book: &Value, member: &str, seq: i64, by: &str, now: i64) -> Value {
    flat(take(ledger, book, member, seq, by, now, false))
}

pub(crate) fn ledger_keep(ledger: &Ledger, book: &Value, member: &str, seq: i64, by: &str, now: i64) -> Value {
    flat(take(ledger, book, member, seq, by, now, true))
}

pub(super) fn taken_later(letter: &Value, now: i64) -> bool {
    letter["by"].is_string() && now < number(&letter["claimed_at"]) - SKEW_MS
}

fn take(ledger: &Ledger, book: &Value, member: &str, seq: i64, by: &str, now: i64, never_let_go: bool) -> Answer<Value> {
    if by.is_empty() {
        return Err(refuse("bad_request"));
    }
    let mut room = ledger.room(book, Access::Change)?;
    let hand = Hand::of(&room, member)?;
    if !hand.rows.iter().any(|r| seq_of(r) == seq && hand.owed(r, member)) {
        return Err(refuse("no_message"));
    }
    let mine = hand.letter(seq)["by"] == by;
    let set_back = mine && taken_later(hand.letter(seq), now);
    let since = if mine && never_let_go { now.min(number(&hand.letter(seq)["until"])) } else { now };
    if !hand.free(seq, by, since) {
        return if set_back && never_let_go { Ok(json!({"ok": true, "later": true})) } else { Err(refuse("taken")) };
    }
    let held = |s: i64| s == seq || hand.letter(s)["by"].is_string();
    let first_left = hand.rows.iter().filter(|r| hand.owed(r, member)).map(seq_of).find(|s| !held(*s));
    let read_to = first_left.map_or(room.end, |s| s - 1).max(hand.visible);
    let fresh = set_back || hand.letter(seq)["by"] != by || number(&hand.letter(seq)["until"]) - now < RENEW_MS;
    if fresh {
        let mut events = vec![json!({"v": LEDGER_VERSION, "e": "claimed", "seq": seq, "m": member, "at": since, "by": by, "until": now + CLAIM_MS})];
        if set_back && hand.letter(seq)["injected"] == true {
            events.push(json!({"v": LEDGER_VERSION, "e": "injected", "seq": seq, "m": member, "at": since, "by": by}));
        }
        room.add_events(events)?;
    }
    let seat = &mut room.seats[member];
    if read_to > number(&seat["read_seq"]) {
        seat["read_seq"] = json!(read_to);
    }
    room.save()?;
    Ok(json!({"ok": true, "read_seq": room.seats[member]["read_seq"]}))
}
