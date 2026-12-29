use super::inbox_ledger::{
    count, is_msg, ledger_fill, ledger_hot_row, ledger_intake, row_seq, seq_of, text, CONTEXT, LEDGER_VERSION,
};
use super::ledger_desk::is_person;
use super::ledger_files::{failed, file_names, flat, number, only_people_saw, passed, refuse, Access, Answer, Ledger, Room, Writer};
use super::private_fs;
use super::room_cursor::{clip, norm, ranges_json, read_ranges, ROOM_ACK_MAX};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

const MAX_SEQ: i64 = i64::MAX;

pub(crate) fn raise(seat: &mut Value, key: &str, to: i64) {
    if to > number(&seat[key]) {
        seat[key] = json!(to);
    }
}

fn ahead_of(cursor: &Value) -> Vec<(i64, i64)> {
    read_ranges(&cursor["acked_ahead"]).unwrap_or_default()
}

fn join_cursor(cursor: &mut Value, other: &Value) {
    raise(cursor, "delivered_seq", number(&other["delivered_seq"]));
    raise(cursor, "acked_seq", number(&other["acked_seq"]));
    let both = norm([(0, number(&cursor["acked_seq"]))].into_iter().chain(ahead_of(cursor)).chain(ahead_of(other)));
    let acked = both.first().map_or(0, |r| r.1);
    cursor["acked_seq"] = json!(acked);
    cursor["acked_ahead"] = ranges_json(&clip(&both, acked + 1, MAX_SEQ));
}

pub(crate) fn settled(cursor: &Value, seq: i64) -> bool {
    seq <= number(&cursor["acked_seq"]) || ahead_of(cursor).iter().any(|(lo, hi)| (*lo..=*hi).contains(&seq))
}

pub(crate) fn new_seat(visible: i64, cloud: &Value, letters: &Value) -> Value {
    let read = number(&cloud["read_seq"]).max(visible);
    let unfinished = letters.as_object().into_iter().flatten().filter(|(_, l)| l["end"].is_null()).filter_map(|(seq, _)| seq.parse::<i64>().ok()).min();
    let acked = count(&cloud["acked_seq"]).unwrap_or_else(|| unfinished.map_or(read, |seq| read.min(seq - 1))).max(visible);
    let cursor = json!({"delivered_seq": 0, "acked_seq": acked, "acked_ahead": []});
    json!({"read_seq": read, "visible_from_seq": visible, "left_at_seq": null, "cursor": cursor, "reported": {"read_seq": read, "delivered_seq": 0, "acked_seq": acked, "acked_ahead": []}})
}

fn same_label(room: &Room, label: &Value) -> Option<Value> {
    let was = room.seats.values().find(|s| label.is_string() && s["label"] == *label && s["left_at_seq"].is_null())?;
    Some(json!({"read_seq": was["read_seq"], "acked_seq": was["cursor"]["acked_seq"], "acked_ahead": was["cursor"]["acked_ahead"]}))
}

fn first_seat(room: &Room, m: &Value, visible: i64, cloud: &Value, start: &Value) -> Value {
    let letters = room.letters(m["id"].as_str().unwrap_or_default());
    if cloud.is_object() {
        return new_seat(visible, cloud, &letters);
    }
    let from = same_label(room, &m["label"]).unwrap_or_else(|| start.clone());
    let mut seat = new_seat(visible, &from, &letters);
    join_cursor(&mut seat["cursor"], &from);
    seat
}

fn seat_members(room: &mut Room, members: &[Value], cursors: &Value, starts: &Value) -> Vec<Value> {
    let mut unplaced = Vec::new();
    let mut here = Vec::new();
    for m in members {
        let Some(id) = text(&m["id"]) else { continue };
        here.push(id);
        let visible = count(&m["visible_from_seq"]);
        match (room.seats.get_mut(id), visible) {
            (Some(seat), Some(visible)) => {
                seat["visible_from_seq"] = json!(visible);
                seat["left_at_seq"] = Value::Null;
            }
            (Some(seat), None) if seat["left_at_seq"].is_null() => {}
            (None, Some(visible)) => {
                let seat = first_seat(room, m, visible, &cursors[id], &starts[id]);
                room.seats.insert(id.into(), seat);
            }
            (_, None) => {
                elog!("[ledger] {}: no first visible number for a member who just joined; not seated", room.id);
                unplaced.push(json!(id));
            }
        }
        if let (Some(label), Some(seat)) = (text(&m["label"]), room.seats.get_mut(id)) {
            seat["label"] = json!(label);
        }
    }
    let end = room.end;
    for (_, seat) in room.seats.iter_mut().filter(|(id, seat)| !here.contains(&id.as_str()) && !is_person(id) && seat["left_at_seq"].is_null()) {
        seat["left_at_seq"] = json!(end);
    }
    room.seats_lost &= !unplaced.is_empty();
    unplaced
}

fn done_in_cloud(room: &Room, member: &str, cloud: &Value, now: i64) -> Answer<Vec<Value>> {
    let seat = room.seat(member)?;
    let low = number(&seat["cursor"]["acked_seq"]).max(number(&seat["visible_from_seq"]));
    let letters = room.letters(member);
    let rows = room.rows_after(low)?;
    let open = rows.iter().filter(|r| is_msg(r) && seq_of(r) > low && settled(cloud, seq_of(r))).filter(|r| {
        let letter = &letters[seq_of(r).to_string()];
        letter["end"].is_null() && (r["per"][member]["for_me"] == true || number(&letter["tries"]) > 0)
    });
    Ok(open.map(|r| json!({"v": LEDGER_VERSION, "e": "done", "seq": seq_of(r), "m": member, "at": now, "by": "cloud"})).collect())
}

pub(crate) fn missing_of(room: &mut Room) -> Answer<Map<String, Value>> {
    let mut missing = Map::new();
    for member in room.partners() {
        if let Some(ranges) = room.settle(&member)? {
            missing.insert(member, ranges);
        }
    }
    Ok(missing)
}

fn pull_from(room: &Room) -> i64 {
    if room.end > 0 { room.end } else { first_pull(room) }
}

fn first_pull(room: &Room) -> i64 {
    let start = |seat: &Value| (number(&seat["cursor"]["acked_seq"]) - CONTEXT as i64).max(number(&seat["visible_from_seq"]));
    room.partners().iter().map(|m| start(&room.seats[m])).min().unwrap_or(0)
}

pub(crate) fn ledger_sync(w: &Writer, book: &Value, cloud: &Value, now: i64) -> Value {
    flat(sync(w, book, cloud, now))
}

fn sync(w: &Writer, book: &Value, cloud: &Value, now: i64) -> Answer<Value> {
    let mut room = w.ledger.room(book, Access::Make)?;
    if !cloud["kind"].is_null() {
        room.kind = cloud["kind"].clone();
    }
    if cloud["name"].is_string() {
        room.name = cloud["name"].clone();
    }
    let cursors = &cloud["cursors"];
    let before = room.partners();
    let unplaced = cloud["members"].as_array().map(|members| seat_members(&mut room, members, cursors, &cloud["starts"])).unwrap_or_default();
    let (mut events, mut backfilled) = (Vec::new(), Map::new());
    for member in room.live() {
        let theirs = &cursors[&member];
        if !theirs.is_object() {
            continue;
        }
        let done = done_in_cloud(&room, &member, theirs, now)?;
        if !done.is_empty() {
            backfilled.insert(member.clone(), done.iter().map(|e| e["seq"].clone()).collect());
            events.extend(done);
        }
        let seat = &mut room.seats[&member];
        raise(seat, "read_seq", number(&theirs["read_seq"]));
        join_cursor(&mut seat["cursor"], theirs);
        raise(&mut seat["reported"], "read_seq", number(&theirs["read_seq"]));
        join_cursor(&mut seat["reported"], theirs);
    }
    if room.dirty() {
        room.rewrite_hot()?;
    }
    let joined: Vec<String> = room.partners().into_iter().filter(|m| !before.contains(m)).collect();
    if room.end > 0 && !joined.is_empty() {
        if before.is_empty() {
            room.pull_again_from(first_pull(&room))?;
        }
        let start = |m: &String| number(&room.seats[m]["cursor"]["acked_seq"]).max(number(&room.seats[m]["visible_from_seq"]));
        let after = joined.iter().map(start).min().unwrap_or(0);
        room.doubt_gaps(after)?;
    }
    room.add_events(events)?;
    let missing = missing_of(&mut room)?;
    room.save()?;
    Ok(json!({"ok": true, "written_seq": pull_from(&room), "live": room.partners().len(), "backfilled": backfilled, "missing": missing, "unplaced": unplaced}))
}

pub(crate) struct Page {
    rows: Vec<Value>,
    last: i64,
    full: bool,
}

pub(crate) fn read_page(room: &str, batch: &Value) -> Answer<Page> {
    let bad = || {
        elog!("[ledger] {room}: refused a batch it cannot read");
        refuse("bad_request")
    };
    let mut seen: BTreeMap<i64, Map<String, Value>> = BTreeMap::new();
    for (member, list) in batch["views"].as_object().ok_or_else(bad)? {
        for view in list.as_array().ok_or_else(bad)? {
            let seq = row_seq(&view["seq"]).ok_or_else(bad)?;
            if seen.entry(seq).or_default().insert(member.clone(), view.clone()).is_some() {
                return Err(bad());
            }
        }
    }
    let last = count(&batch["last_seq"]).ok_or_else(bad)?;
    let (mut rows, mut top_lost) = (Vec::new(), None);
    for (seq, views) in seen {
        let mut made = ledger_hot_row(&json!({"views": views}));
        top_lost = (made["ok"] != true).then_some(seq);
        match top_lost {
            None => rows.push(made["row"].take()),
            Some(seq) => elog!("[ledger] {room}: message {seq} has missing fields; kept as a gap"),
        }
    }
    let full = batch["full"] == true;
    Ok(match top_lost {
        Some(top) if full => Page { rows, last: top, full: false },
        _ => Page { rows, last, full },
    })
}

fn to_wake(room: &Room, rows: &[Value], only: Option<&str>) -> Map<String, Value> {
    let mut woken = Map::new();
    for member in room.partners().into_iter().filter(|m| only.is_none_or(|o| o == m)) {
        let (seat, letters) = (&room.seats[&member], room.letters(&member));
        let fresh: Vec<Value> = rows
            .iter()
            .filter(|r| r["per"][&member]["for_me"] == true && seq_of(r) > number(&seat["visible_from_seq"]))
            .filter(|r| !settled(&seat["cursor"], seq_of(r)) && letters[seq_of(r).to_string()]["end"].is_null())
            .map(|r| json!({"seq": seq_of(r), "wake": r["per"][&member]["wake"]}))
            .collect();
        if !fresh.is_empty() {
            woken.insert(member, json!(fresh));
        }
    }
    woken
}

pub(crate) fn ledger_accept(w: &Writer, book: &Value, batch: &Value) -> Value {
    flat(accept(w, book, batch))
}

fn accept(w: &Writer, book: &Value, batch: &Value) -> Answer<Value> {
    let mut room = w.ledger.room(book, Access::Change)?;
    if room.partners().is_empty() {
        return Err(refuse("not_member"));
    }
    let page = read_page(&room.id, batch)?;
    let only = text(&batch["fill"]);
    let fresh = match only {
        Some(member) => fill(&mut room, member, &page, batch)?,
        None => take(&mut room, page, batch)?,
    };
    let missing = missing_of(&mut room)?;
    room.save()?;
    let behind = only.map_or(number(&batch["last_seq"]) > room.end, |m| missing.contains_key(m));
    Ok(json!({"ok": true, "written_seq": room.end, "pull": behind, "woken": to_wake(&room, &fresh, only), "missing": missing}))
}

pub(crate) fn take(room: &mut Room, page: Page, batch: &Value) -> Answer<Vec<Value>> {
    let got = ledger_intake(&json!({
        "written_seq": room.end, "since": batch["since"], "seen_from": batch["seen_from"], "push": batch["push"], "rows": page.rows, "last_seq": page.last, "full": page.full,
    }));
    if !got["error"].is_null() {
        elog!("[ledger] {}: batch refused: {}", room.id, got["error"]);
    }
    let rows = passed(got)?["rows"].as_array().cloned().unwrap_or_default();
    room.add_rows(rows.clone())?;
    Ok(rows)
}

fn whole_letters(rows: &[Value], member: &str, page: &Page) -> Vec<Value> {
    let mut rows = rows.to_vec();
    for row in rows.iter_mut().filter(|row| is_msg(row) && !is_person(member) && only_people_saw(row)) {
        if let Some(sent) = page.rows.iter().find(|new| seq_of(new) == seq_of(row)) {
            row["msg"] = sent["msg"].clone();
        }
    }
    rows
}

fn keep_gaps(rows: &[Value], filled: Vec<Value>) -> Vec<Value> {
    let mut filled: BTreeMap<i64, Value> = filled.into_iter().filter(is_msg).map(|r| (seq_of(&r), r)).collect();
    rows.iter().map(|r| if is_msg(r) { filled.remove(&seq_of(r)) } else { None }.unwrap_or_else(|| r.clone())).collect()
}

pub(crate) fn fill(room: &mut Room, member: &str, page: &Page, batch: &Value) -> Answer<Vec<Value>> {
    let visible = number(&room.seat(member)?["visible_from_seq"]);
    let since = count(&batch["since"]).filter(|since| *since >= visible).ok_or_else(|| refuse("bad_request"))?;
    let bridged = !room.partners().is_empty();
    let mut fresh = Vec::new();
    let mut patch = |rows: &[Value]| -> Answer<Option<Vec<Value>>> {
        let rows = whole_letters(rows, member, page);
        let got = passed(ledger_fill(&json!({"rows": rows, "member": member, "since": since, "got": page.rows, "last_seq": page.last, "full": page.full})))?;
        let mut new = got["rows"].as_array().cloned().unwrap_or_default();
        if bridged && is_person(member) {
            new = keep_gaps(&rows, new);
        }
        let had: BTreeSet<i64> = rows.iter().filter(|r| r["per"].get(member).is_some()).map(seq_of).collect();
        fresh.extend(new.iter().filter(|r| r["per"][member]["for_me"] == true && !had.contains(&seq_of(r))).cloned());
        Ok((new != rows).then_some(new))
    };
    let hot = patch(&room.hot)?;
    for span in room.archives.iter().filter(|a| a.to > since) {
        if let Some(rows) = patch(&room.archive_rows(span)?)? {
            room.rewrite_archive(&span.day, &rows)?;
            room.step("archive");
        }
    }
    if let Some(rows) = hot {
        room.hot = rows;
        room.rewrite_hot()?;
    }
    fresh.sort_by_key(seq_of);
    Ok(fresh)
}

pub(crate) fn ledger_report(w: &Writer, book: &Value) -> Value {
    flat(report(w, book))
}

fn report(w: &Writer, book: &Value) -> Answer<Value> {
    let room = w.ledger.room(book, Access::Look)?;
    let mut owed = Map::new();
    for member in room.partners() {
        let seat = &room.seats[&member];
        let (cursor, told) = (&seat["cursor"], &seat["reported"]);
        let above = |key: &str| Some(number(&cursor[key])).filter(|n| *n > number(&told[key]));
        let upto = above("acked_seq");
        let (read, was) = (number(&seat["read_seq"]), number(&told["read_seq"]));
        let last_read = if read > was { room.rows_after(was)?.iter().filter(|r| is_msg(r) && seq_of(r) > was && seq_of(r) <= read).map(seq_of).next_back() } else { None };
        let mut seqs: Vec<i64> = ahead_of(cursor).into_iter().flat_map(|(lo, hi)| lo..=hi).filter(|seq| !settled(told, *seq)).collect();
        let more = seqs.len() > ROOM_ACK_MAX;
        seqs.truncate(ROOM_ACK_MAX);
        let delivered = above("delivered_seq");
        if delivered.is_some() || last_read.is_some() || upto.is_some() || !seqs.is_empty() {
            owed.insert(member, json!({"delivered": delivered, "read": last_read, "upto": upto, "seqs": seqs, "more": more}));
        }
    }
    Ok(json!({"ok": true, "members": owed}))
}

pub(crate) fn ledger_reported(w: &Writer, book: &Value, sent: &Value) -> Value {
    flat(reported(w, book, sent))
}

fn reported(w: &Writer, book: &Value, sent: &Value) -> Answer<Value> {
    let mut room = w.ledger.room(book, Access::Change)?;
    for (member, told) in sent.as_object().ok_or_else(|| refuse("bad_request"))? {
        let Some(seat) = room.seats.get_mut(member) else { continue };
        let seqs = told["seqs"].as_array().map(|a| a.iter().filter_map(count).map(|n| json!([n, n])).collect::<Vec<_>>()).unwrap_or_default();
        let read = number(&told["read"]).min(number(&seat["read_seq"]));
        raise(&mut seat["reported"], "read_seq", read);
        let (delivered, upto) = (number(&told["delivered"]).min(number(&seat["cursor"]["delivered_seq"])), number(&told["upto"]).min(number(&seat["cursor"]["acked_seq"])));
        join_cursor(&mut seat["reported"], &json!({"delivered_seq": delivered, "acked_seq": upto, "acked_ahead": seqs}));
    }
    room.save()?;
    Ok(json!({"ok": true}))
}

pub(crate) fn each_room(ledger: &Ledger, mut act: impl FnMut(&str, &Value) -> Answer<Option<Value>>) -> Answer<Value> {
    let (mut rooms, mut broken) = (Map::new(), Map::new());
    for id in ledger.rooms()? {
        match act(&id, &json!({"room": id})) {
            Ok(Some(v)) => drop(rooms.insert(id, v)),
            Ok(None) => {}
            Err(e) => drop(broken.insert(id, e["error"].clone())),
        }
    }
    Ok(json!({"ok": true, "rooms": rooms, "broken": broken}))
}

pub(crate) fn remove(path: &Path) -> Answer<()> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(failed("cannot delete a ledger file", e)),
        _ => Ok(()),
    }
}

pub(crate) fn files_by_room(ledger: &Ledger, wanted: impl Fn(&str) -> bool) -> Answer<Vec<(String, PathBuf)>> {
    let (rooms, archive) = (ledger.root.join("rooms"), ledger.root.join("archive"));
    let mut found = Vec::new();
    for name in file_names(&rooms)?.into_iter().filter(|n| wanted(n)) {
        found.push((name.split('.').next().unwrap_or_default().to_string(), rooms.join(name)));
    }
    for id in file_names(&archive)?.into_iter().filter(|id| crate::identity::valid_id(id)) {
        let dir = archive.join(&id);
        found.extend(file_names(&dir)?.into_iter().filter(|n| wanted(n)).map(|n| (id.clone(), dir.join(n))));
    }
    found.retain(|(id, _)| crate::identity::valid_id(id));
    Ok(found)
}

pub(crate) fn drop_half_written(ledger: &Ledger) -> Answer<()> {
    for (id, path) in files_by_room(ledger, private_fs::is_leftover)? {
        let _held = ledger.hold(&id)?;
        remove(&path)?;
    }
    Ok(())
}

pub(crate) fn ledger_boot(w: &Writer) -> Value {
    if let Err(e) = drop_half_written(&w.ledger) {
        return e;
    }
    flat(each_room(&w.ledger, |_, book| {
        let mut room = w.ledger.room(book, Access::Make)?;
        if room.dirty() {
            room.rewrite_hot()?;
        }
        let missing = missing_of(&mut room)?;
        room.save()?;
        Ok(Some(json!({"written_seq": pull_from(&room), "live": room.partners().len(), "missing": missing})))
    }))
}

