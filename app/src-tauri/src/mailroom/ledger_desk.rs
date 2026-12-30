use super::inbox_ledger::{count, is_msg, ledger_letter_phase, ledger_letter_step, ledger_window, row_end, seq_of, text, CLAIM_MS, LEDGER_VERSION};
use super::ledger_cloud::{each_room, settled};
use super::ledger_files::{flat, number, passed, refuse, Access, Answer, Ledger, Room};
use super::ledger_hand::BRIDGE;
use super::text_clip::clip_chars;
use serde_json::{json, Value};

const PREVIEW: usize = 30;
const WHY: usize = 80;

pub(crate) fn is_person(member: &str) -> bool {
    member.starts_with("u:")
}

pub(crate) fn shown(row: &Value, member: &str) -> Value {
    json!({"seq": row["seq"], "at_ms": row["at_ms"], "msg": row["msg"], "own": row["per"][member]})
}

fn pick(rows: &[Value], seqs: &Value, member: &str) -> Vec<Value> {
    let wanted: Vec<i64> = seqs.as_array().into_iter().flatten().filter_map(count).collect();
    rows.iter().filter(|r| is_msg(r) && wanted.contains(&seq_of(r))).map(|r| shown(r, member)).collect()
}

fn phase(letter: &Value, now: i64) -> Value {
    ledger_letter_phase(&json!({"letter": letter, "now": now}))["phase"].take()
}

pub(crate) fn ledger_list(ledger: &Ledger, member: &str) -> Value {
    let ids = match ledger.rooms() {
        Ok(ids) => ids,
        Err(e) => return e,
    };
    let rooms: Vec<Value> = ids
        .iter()
        .filter_map(|id| match summary(ledger, id, member) {
            Ok(v) => Some(v),
            Err(e) if e["error"] == "not_member" => None,
            Err(e) => Some(json!({"room": id, "error": e["error"]})),
        })
        .collect();
    json!({"ok": true, "rooms": rooms})
}

fn summary(ledger: &Ledger, id: &str, member: &str) -> Answer<Value> {
    let room = ledger.room(&json!({"room": id}), Access::Look)?;
    let seat = room.seat(member)?;
    let (visible, read, acked) = (number(&seat["visible_from_seq"]), number(&seat["read_seq"]), number(&seat["cursor"]["acked_seq"]));
    let rows = room.rows_after(read.min(acked).max(visible))?;
    let messages: Vec<&Value> = rows.iter().filter(|r| is_msg(r) && seq_of(r) > visible).collect();
    let (missing, waiting) = match room.advance(member) {
        Ok(step) => (Value::Null, open_todo(&room, member, &step)),
        Err(mut e) if e["error"] == "need_views" => (e["ranges"].take(), 0),
        Err(e) if e["error"] == "need_pull" => (Value::Null, 0),
        Err(e) => return Err(e),
    };
    let spoken = messages.iter().rev().find(|r| r["msg"]["from_kind"] != "system" && r["msg"]["sys_topic"].is_null());
    let latest = spoken.map(|r| {
        let msg = &r["msg"];
        json!({
            "seq": r["seq"], "at_ms": r["at_ms"], "from": msg["from"], "from_name": msg["from_name"], "trust": msg["trust"],
            "preview": clip_chars(msg["body"].as_str().unwrap_or_default(), PREVIEW), "files": msg["attachments"].as_array().map_or(0, Vec::len),
        })
    });
    let fresh = messages.iter().filter(|r| seq_of(r) > read).count();
    Ok(json!({"room": id, "kind": room.kind, "fresh": fresh, "todo": waiting, "missing": missing, "latest": latest}))
}

pub(crate) fn ledger_mailbox(ledger: &Ledger, now: i64, all: bool) -> Value {
    let mut letters = Vec::new();
    let got = each_room(ledger, |id, _| {
        letters.extend(letters_in(ledger, id, now, all)?);
        Ok(None)
    });
    let mut got = match got {
        Ok(got) => got,
        Err(e) => return e,
    };
    letters.sort_by_key(|l| (number(&l["at_ms"]), seq_of(l)));
    json!({"ok": true, "letters": letters, "broken": got["broken"].take()})
}

pub(crate) fn ledger_letters_in(ledger: &Ledger, id: &str, now: i64, all: bool) -> Value {
    flat(letters_in(ledger, id, now, all).map(|letters| json!({"ok": true, "letters": letters})))
}

fn letters_in(ledger: &Ledger, id: &str, now: i64, all: bool) -> Answer<Vec<Value>> {
    let room = match ledger.room(&json!({"room": id}), Access::Look) {
        Err(e) if e["error"] == "not_member" => return Ok(Vec::new()),
        room => room?,
    };
    let mut letters = Vec::new();
    for member in room.partners() {
        letters.extend(letters_of(&room, id, &member, now, all)?);
    }
    Ok(letters)
}

fn letters_of(room: &Room, id: &str, member: &str, now: i64, all: bool) -> Answer<Vec<Value>> {
    let (seat, letters) = (room.seat(member)?, room.letters(member));
    let visible = number(&seat["visible_from_seq"]);
    let from = if all { visible } else { number(&seat["cursor"]["acked_seq"]).max(visible) };
    let mut out = Vec::new();
    for row in room.rows_after(from)?.iter().filter(|r| is_msg(r) && seq_of(r) > from) {
        let letter = &letters[seq_of(row).to_string()];
        if row["per"][member]["for_me"] != true && number(&letter["tries"]) == 0 {
            continue;
        }
        let over = if letter["end"].is_string() { letter["end"].clone() } else if settled(&seat["cursor"], seq_of(row)) { json!("done") } else { Value::Null };
        if over.is_string() && !all {
            continue;
        }
        let mut one = shown(row, member);
        for (k, v) in [("room", json!(id)), ("kind", room.kind.clone()), ("member", json!(member)), ("label", seat["label"].clone()), ("by", letter["by"].clone())] {
            one[k] = v;
        }
        if room.name.is_string() {
            one["name"] = room.name.clone();
        }
        one["phase"] = if over.is_string() { over } else { phase(letter, now) };
        out.push(one);
    }
    Ok(out)
}

fn open_todo(room: &Room, member: &str, step: &Value) -> usize {
    let letters = room.letters(member);
    let todo = step["room"]["todo"].as_array().into_iter().flatten().map(|r| number(&r[0]));
    todo.filter(|seq| letters[seq.to_string()]["end"].is_null()).count()
}

pub(crate) fn ledger_read(ledger: &Ledger, book: &Value, member: &str, range: &Value) -> Value {
    flat(read(ledger, book, member, range))
}

fn read(ledger: &Ledger, book: &Value, member: &str, range: &Value) -> Answer<Value> {
    if *book == "accounts" {
        return passed(ledger.accounts().read());
    }
    read_room(&ledger.room(book, Access::Look)?, member, range)
}

pub(crate) fn read_room(room: &Room, member: &str, range: &Value) -> Answer<Value> {
    let visible = number(&room.seat(member)?["visible_from_seq"]);
    let (Some(from), Some(to)) = (count(&range["from"]), count(&range["to"])) else { return Err(refuse("bad_request")) };
    let from = from.max(visible + 1);
    let rows = room.rows_after(from - 1)?;
    let inside = |r: &&Value| row_end(r) >= from && seq_of(r) <= to;
    let messages: Vec<Value> = rows.iter().filter(inside).filter(|r| is_msg(r)).map(|r| shown(r, member)).collect();
    let missing: Vec<Value> = rows.iter().filter(inside).filter(|r| r["unseen"] == true).map(|r| json!([seq_of(r).max(from), row_end(r).min(to)])).collect();
    Ok(json!({"ok": true, "messages": messages, "missing": missing}))
}

pub(crate) fn ledger_claim(ledger: &Ledger, book: &Value, member: &str, by: &str, now: i64) -> Value {
    flat(claim(ledger, book, member, by, now))
}

fn claim(ledger: &Ledger, book: &Value, member: &str, by: &str, now: i64) -> Answer<Value> {
    let mut room = ledger.room(book, Access::Change)?;
    let seat = room.seat(member)?.clone();
    if is_person(member) {
        return Err(refuse("not_supported"));
    }
    if by.is_empty() {
        return Err(refuse("bad_request"));
    }
    let letters = room.letters(member);
    let mine: Vec<i64> = letters.as_object().into_iter().flatten().filter(|(_, l)| l["by"] == by && phase(l, now) == "held").filter_map(|(seq, _)| seq.parse().ok()).collect();
    let (rows, got) = match mine.iter().min() {
        Some(first) => (room.rows_after(first - 1)?, json!({"context": [], "again": mine, "fresh": [], "claim": mine, "more": true, "read_to": seat["read_seq"], "renewed": true})),
        None => window(&room, &letters, member, &seat, now)?,
    };
    let until = now + CLAIM_MS;
    let events = got["claim"].as_array().into_iter().flatten().map(|seq| json!({"v": LEDGER_VERSION, "e": "claimed", "seq": seq, "m": member, "at": now, "by": by, "until": until})).collect();
    room.add_events(events)?;
    room.seats[member]["read_seq"] = got["read_to"].clone();
    let missing = room.settle(member)?;
    room.save()?;
    Ok(json!({
        "ok": true, "by": by, "until": until, "claimed": got["claim"], "more": got["more"], "renewed": got["renewed"] == true, "missing": missing,
        "context": pick(&rows, &got["context"], member), "again": pick(&rows, &got["again"], member), "fresh": pick(&rows, &got["fresh"], member),
    }))
}

fn window(room: &Room, letters: &Value, member: &str, seat: &Value, now: i64) -> Answer<(Vec<Value>, Value)> {
    let mut low = number(&seat["read_seq"]).min(number(&seat["cursor"]["acked_seq"])).max(number(&seat["visible_from_seq"]));
    loop {
        let rows = room.rows_after(low)?;
        let got = passed(ledger_window(&json!({"rows": rows, "letters": letters, "member": member, "seat": seat, "last_seq": room.end, "now": now})))?;
        let start = rows.first().map_or(1, seq_of);
        if got["context_short"] != true || start <= 1 {
            return Ok((rows, got));
        }
        low = start - 2;
    }
}

pub(crate) fn ledger_mark(ledger: &Ledger, book: &Value, member: &str, mark: &Value, now: i64) -> Value {
    flat(mark_letters(ledger, book, member, mark, now))
}

fn mark_letters(ledger: &Ledger, book: &Value, member: &str, mark: &Value, now: i64) -> Answer<Value> {
    let mut room = ledger.room(book, Access::Change)?;
    let visible = number(&room.seat(member)?["visible_from_seq"]);
    let bad = || refuse("bad_request");
    let step = text(&mark["step"]).filter(|s| ["injected", "done", "failed", "replied"].contains(s)).ok_or_else(bad)?;
    let seqs: Vec<i64> = mark["seqs"].as_array().and_then(|a| a.iter().map(count).collect()).filter(|s: &Vec<i64>| !s.is_empty()).ok_or_else(bad)?;
    let mut letters = room.letters(member);
    let rows = room.rows_after(seqs.iter().min().map_or(0, |s| s - 1))?;
    let (mut events, mut marked, mut refused, mut gave_up) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for seq in seqs {
        if seq <= visible || !rows.iter().any(|r| is_msg(r) && seq_of(r) == seq) {
            refused.push(json!([seq, "no_message"]));
            continue;
        }
        let key = seq.to_string();
        let (first, second) = if step == "done" && (mark["replied"] == true || !mark["reply_seq"].is_null()) { ("done", Some("replied")) } else { (step, None) };
        for kind in std::iter::once(first).chain(second) {
            if kind == "replied" && letters[&key]["replied"] == true {
                continue;
            }
            let event = event_of(kind, seq, member, mark, now);
            let mut after = ledger_letter_step(&json!({"letter": letters[&key], "event": event}));
            if after["ok"] != true {
                refused.push(json!([seq, after["refused"].as_str().unwrap_or("bad_request")]));
                continue;
            }
            letters[&key] = after["letter"].take();
            events.push(event);
            marked.push(json!([seq, kind]));
            if kind == "failed" && letters[&key]["end"] == "failed" {
                gave_up.push(seq);
            }
        }
    }
    room.add_events(events)?;
    let missing = room.settle(member)?;
    room.save()?;
    Ok(json!({"ok": true, "acked_seq": room.seats[member]["cursor"]["acked_seq"], "marked": marked, "refused": refused, "gave_up": gave_up, "missing": missing}))
}

pub(crate) fn ledger_answered(ledger: &Ledger, member: &str, mail_id: &str, now: i64) -> Value {
    flat(answered(ledger, member, mail_id, now))
}

fn row_of(room: &Room, mail_id: &str) -> Option<i64> {
    room.hot.iter().find(|r| is_msg(r) && r["msg"]["legacy_id"] == mail_id).map(seq_of)
}

fn answered(ledger: &Ledger, member: &str, mail_id: &str, now: i64) -> Answer<Value> {
    for id in ledger.rooms()? {
        let book = json!({"room": id});
        let Ok(room) = ledger.room(&book, Access::Look) else { continue };
        if room.seat(member).is_err() {
            continue;
        }
        if let Some(seq) = row_of(&room, mail_id) {
            let letter = &room.letters(member)[seq.to_string()];
            let bridge_holds = letter["by"] == BRIDGE && letter["end"].is_null();
            drop(room);
            if bridge_holds {
                let got = ledger_mark(ledger, &book, member, &json!({"step": "replied", "by": "reply", "seqs": [seq]}), now);
                return passed(got).map(|_| json!({"ok": true, "left": true}));
            }
            return passed(ledger_mark(ledger, &book, member, &json!({"step": "done", "replied": true, "by": "reply", "seqs": [seq]}), now));
        }
    }
    Ok(json!({"ok": true}))
}

pub(crate) fn seat_in<'a>(found: &'a Value, mine: &[String]) -> Option<&'a Value> {
    found["seats"].as_array().into_iter().flatten().find(|s| s["member"].as_str().is_some_and(|m| mine.iter().any(|k| k == m)))
}

pub(crate) fn ledger_replied(ledger: &Ledger, asks: &Value) -> Value {
    flat(replied(ledger, asks))
}

fn replied(ledger: &Ledger, asks: &Value) -> Answer<Value> {
    let mut places: Vec<(String, String, String, i64)> = Vec::new();
    let mut lost: Vec<String> = Vec::new();
    for ask in asks.as_array().into_iter().flatten() {
        let Some(id) = text(&ask["id"]) else { continue };
        match (text(&ask["room"]), text(&ask["member"]), ask["seq"].as_i64()) {
            (Some(room), Some(member), Some(seq)) => places.push((id.to_string(), room.to_string(), member.to_string(), seq)),
            _ => lost.push(id.to_string()),
        }
    }
    let (mut found, mut unread): (Vec<Value>, Vec<Value>) = (Vec::new(), Vec::new());
    if !lost.is_empty() {
        for room_id in ledger.rooms()? {
            let room = match ledger.room(&json!({"room": room_id}), Access::Look) {
                Ok(room) => room,
                Err(why) => {
                    unread.push(json!({"room": room_id, "why": why}));
                    continue;
                }
            };
            for id in &lost {
                let Some(seq) = row_of(&room, id) else { continue };
                let seats: Vec<Value> = room.seats.keys().filter(|m| !is_person(m)).map(|m| json!({"member": m, "replied": room.letters(m)[seq.to_string()]["replied"] == true})).collect();
                found.push(json!({"id": id, "room": room_id, "seq": seq, "seats": seats}));
            }
        }
    }
    places.sort_by(|a, b| a.1.cmp(&b.1));
    let mut yes: Vec<String> = Vec::new();
    let mut at = 0;
    while at < places.len() {
        let room_id = places[at].1.clone();
        let end = places[at..].iter().position(|p| p.1 != room_id).map_or(places.len(), |n| at + n);
        let room = match ledger.room(&json!({"room": room_id}), Access::Look) {
            Ok(room) => room,
            Err(why) => {
                unread.push(json!({"room": room_id, "why": why}));
                at = end;
                continue;
            }
        };
        for (id, _, member, seq) in &places[at..end] {
            if room.seat(member).is_ok() && room.letters(member)[seq.to_string()]["replied"] == true {
                yes.push(id.clone());
            }
        }
        at = end;
    }
    Ok(json!({"ok": true, "replied": yes, "found": found, "unread": unread}))
}

fn event_of(kind: &str, seq: i64, member: &str, mark: &Value, now: i64) -> Value {
    let mut event = json!({"v": LEDGER_VERSION, "e": kind, "seq": seq, "m": member, "at": now});
    if let Some(by) = text(&mark["by"]) {
        event["by"] = json!(by);
    }
    if kind == "replied" && !mark["reply_seq"].is_null() {
        event["reply_seq"] = mark["reply_seq"].clone();
    }
    if kind == "failed" {
        if let Some(why) = text(&mark["why"]) {
            event["why"] = json!(clip_chars(why, WHY));
        }
        for flag in ["final", "soon"].into_iter().filter(|f| mark[*f] == true) {
            event[flag] = json!(true);
        }
    }
    event
}

#[cfg(test)]
pub(crate) fn ledger_mark_read(ledger: &Ledger, book: &Value, member: &str, upto: i64) -> Value {
    flat(mark_read(ledger, book, member, upto))
}

#[cfg(test)]
fn mark_read(ledger: &Ledger, book: &Value, member: &str, upto: i64) -> Answer<Value> {
    let mut room = ledger.room(book, Access::Change)?;
    let read = number(&room.seat(member)?["read_seq"]);
    if !is_person(member) {
        return Err(refuse("not_supported"));
    }
    if upto < read {
        elog!("[ledger] {}: ignored a read mark going back from {read} to {upto}", room.id);
    }
    let read = upto.min(room.end).max(read);
    room.seats[member]["read_seq"] = json!(read);
    room.save()?;
    Ok(json!({"ok": true, "read_seq": read}))
}
