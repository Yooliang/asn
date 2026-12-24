use super::inbox_ledger::{is_msg, seq_of, LEDGER_VERSION};
use super::ledger_cloud::{each_room, settled};
use super::ledger_desk::is_person;
use super::ledger_files::{failed, flat, number, Access, Answer, Ledger, Room, Writer};
use super::ledger_pace::BEHIND_MS;
use super::private_fs;
use serde_json::{json, Map, Value};
use std::io::ErrorKind;
use std::path::PathBuf;

fn file(ledger: &Ledger) -> PathBuf {
    ledger.root.join("undone.json")
}

fn read_told(ledger: &Ledger) -> Answer<Value> {
    let raw = match std::fs::read(file(ledger)) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(json!({})),
        raw => raw.map_err(|e| failed("cannot read what the owner was told", e))?,
    };
    let v: Value = serde_json::from_slice(&raw).unwrap_or_default();
    if !v["rooms"].is_object() {
        elog!("[ledger] the list of what the owner was told is unreadable; starting over");
    }
    Ok(v["rooms"].clone())
}

fn numbers(v: &Value) -> Vec<i64> {
    v.as_array().into_iter().flatten().filter_map(Value::as_i64).collect()
}

fn gave_up(room: &Room, member: &str) -> Vec<i64> {
    let letters = room.letters(member);
    letters.as_object().into_iter().flatten().filter(|(_, l)| l["end"] == "failed").filter_map(|(seq, _)| seq.parse().ok()).collect()
}

fn from_owner(row: &Value) -> bool {
    row["msg"]["trust"] == "owner" && row["msg"]["from"].as_str().is_some_and(|f| is_person(f.trim_start_matches('~')))
}

fn owed_to(room: &Room, member: &str, told: &Value, now: i64) -> Answer<Value> {
    let known = numbers(&told["gave_up"]);
    let mut lost: Vec<i64> = gave_up(room, member).into_iter().filter(|seq| !known.contains(seq)).collect();
    lost.sort_unstable();
    let seat = room.seat(member)?;
    let (cursor, letters) = (&seat["cursor"], room.letters(member));
    let low = number(&cursor["acked_seq"]).max(number(&seat["visible_from_seq"])).max(number(&told["behind"]));
    let rows = room.rows_after(low.min(lost.first().map_or(low, |seq| seq - 1)))?;
    let (heard, lost) = lost.into_iter().partition::<Vec<_>, _>(|seq| rows.iter().any(|r| is_msg(r) && seq_of(r) == *seq && from_owner(r)));
    let waits = |r: &&Value| {
        let letter = &letters[seq_of(r).to_string()];
        letter["end"].is_null() && (r["per"][member]["for_me"] == true || number(&letter["tries"]) > 0)
    };
    let old = |r: &&Value| is_msg(r) && seq_of(r) > low && now - number(&r["at_ms"]) >= BEHIND_MS as i64 && !settled(cursor, seq_of(r));
    let behind: Vec<i64> = rows.iter().filter(old).filter(waits).map(seq_of).collect();
    Ok(json!({"gave_up": lost, "heard": heard, "behind": behind}))
}

pub(crate) fn ledger_undone(w: &Writer, now: i64) -> Value {
    flat(read_told(&w.ledger).and_then(|told| {
        each_room(&w.ledger, |id, book| {
            let room = w.ledger.room(book, Access::Look)?;
            let mut owed = Map::new();
            for member in room.live().into_iter().filter(|m| !is_person(m)) {
                let one = owed_to(&room, &member, &told[id][&member], now)?;
                if one != json!({"gave_up": [], "heard": [], "behind": []}) {
                    owed.insert(member, one);
                }
            }
            Ok(Some(json!(owed)).filter(|_| !owed.is_empty()))
        })
    }))
}

pub(crate) fn ledger_undone_told(w: &Writer, sent: &Value) -> Value {
    flat(note_told(w, sent))
}

fn note_told(w: &Writer, sent: &Value) -> Answer<Value> {
    let mut told = read_told(&w.ledger)?;
    each_room(&w.ledger, |id, book| {
        let room = w.ledger.room(book, Access::Look)?;
        for (member, new) in sent[id].as_object().into_iter().flatten() {
            let (old, still) = (told[id][member].take(), gave_up(&room, member));
            let mut lost: Vec<i64> = [&old["gave_up"], &new["gave_up"], &new["heard"]].into_iter().flat_map(numbers).filter(|seq| still.contains(seq)).collect();
            lost.sort_unstable();
            lost.dedup();
            let behind = numbers(&new["behind"]).into_iter().chain([number(&old["behind"])]).max();
            told[id][member] = json!({"gave_up": lost, "behind": behind});
        }
        Ok(None)
    })?;
    let text = json!({"v": LEDGER_VERSION, "rooms": told}).to_string();
    private_fs::write_private(&file(&w.ledger), text.as_bytes()).map_err(|e| failed("cannot save what the owner was told", e))?;
    Ok(json!({"ok": true}))
}
