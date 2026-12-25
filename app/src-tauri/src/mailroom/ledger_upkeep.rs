use super::inbox_ledger::{count, ledger_cut, ledger_letter_phase, ledger_letter_step, ledger_old_days, row_end, seq_of, LEDGER_VERSION};
use super::ledger_cloud::{each_room, files_by_room, missing_of, remove};
#[cfg(any(test, feature = "gui"))]
use super::ledger_desk::is_person;
use super::ledger_files::{failed, file_names, flat, lines_of, number, passed, read_rows, read_text, sync_dir, Access, Answer, Ledger, Room, Span, Writer};
use super::private_fs;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

const OWNER: &str = "node.json";

impl Room {
    fn save_for_good(&mut self) -> Answer<()> {
        self.save()?;
        sync_dir(&self.ledger().root.join("rooms")).map_err(|e| failed("cannot flush the rooms folder", e))
    }

    fn drop_events(&mut self, over: impl Fn(&Value) -> bool) -> Answer<()> {
        let keep: Vec<Value> = self.events.iter().filter(|ev| !over(ev)).cloned().collect();
        if keep.len() < self.events.len() {
            private_fs::write_private(&self.ledger().events_file(&self.id), lines_of(&keep).as_bytes()).map_err(|e| failed(&format!("cannot shrink the ledger of {}", self.id), e))?;
            self.events = keep;
        }
        self.step("ledger");
        Ok(())
    }

    fn add_archive(&mut self, span: Span, rows: &[Value]) -> Answer<()> {
        let path = self.ledger().archive_file(&self.id, &span.day);
        private_fs::create_dir_all(&self.ledger().archive_dir(&self.id)).map_err(|e| failed("cannot create the archive folder", e))?;
        let (on_disk, dirty) = read_rows(&path)?;
        let known = self.archives.last().filter(|a| a.day == span.day).cloned();
        if !dirty && on_disk.last().map_or(0, row_end) == known.as_ref().map_or(0, |a| a.to) {
            self.append(&path, rows)?;
        } else {
            let mut all = known.as_ref().map(|a| self.archive_rows(a)).transpose()?.unwrap_or_default();
            all.extend_from_slice(rows);
            self.rewrite_archive(&span.day, &all)?;
        }
        match self.archives.last_mut().filter(|a| a.day == span.day) {
            Some(last) => last.to = span.to,
            None => self.archives.push(span),
        }
        Ok(())
    }
}

pub(crate) fn ledger_trim(w: &Writer, book: &Value, now: i64) -> Value {
    flat(trim(w, book, now))
}

fn trim(w: &Writer, book: &Value, now: i64) -> Answer<Value> {
    let mut room = w.ledger.room(book, Access::Change)?;
    let last_day = room.archives.last().map(|a| a.day.clone());
    let cut = passed(ledger_cut(&json!({"rows": room.hot, "seats": room.seats, "now": now, "last_day": last_day})))?;
    for file in cut["files"].as_array().into_iter().flatten() {
        let span = Span { day: file["day"].as_str().unwrap_or_default().into(), from: number(&file["from"]), to: number(&file["to"]) };
        let rows: Vec<Value> = room.hot.iter().filter(|r| seq_of(r) >= span.from && row_end(r) <= span.to).cloned().collect();
        room.add_archive(span, &rows)?;
        room.step("archive");
    }
    room.save_for_good()?;
    if let Some(keep) = count(&cut["keep_from"]) {
        room.hot.retain(|r| seq_of(r) >= keep);
        room.rewrite_hot()?;
    }
    let cut_to = room.archives.last().map_or(room.cleared_to, |a| a.to);
    let acked: BTreeMap<String, i64> = room.seats.iter().map(|(m, s)| (m.clone(), number(&s["cursor"]["acked_seq"]).min(cut_to))).collect();
    room.drop_events(|ev| ev["m"].as_str().and_then(|m| acked.get(m)).is_some_and(|to| seq_of(ev) <= *to))?;
    Ok(json!({"ok": true, "files": cut["files"], "lagging": cut["lagging"]}))
}

pub(crate) fn ledger_purge(w: &Writer, now: i64) -> Value {
    flat(each_room(&w.ledger, |id, book| {
        let mut room = w.ledger.room(book, Access::Change)?;
        let mut days = w.ledger.archive_days(id)?;
        days.extend(room.archives.iter().map(|a| a.day.clone()));
        let old = passed(ledger_old_days(&json!({"days": days, "now": now})))?["days"].take();
        let gone = |day: &str| old.as_array().is_some_and(|o| o.iter().any(|d| d == day));
        room.cleared_to = room.archives.iter().filter(|a| gone(&a.day)).map(|a| a.to).chain([room.cleared_to]).max().unwrap_or(0);
        room.archives.retain(|a| !gone(&a.day));
        room.save_for_good()?;
        for day in days.iter().filter(|d| gone(d)) {
            remove(&w.ledger.archive_file(id, day))?;
            room.step("deleted");
        }
        Ok(Some(old).filter(|o| *o != json!([])))
    }))
}

pub(crate) fn ledger_sweep(w: &Writer, now: i64) -> Value {
    flat(each_room(&w.ledger, |_, book| {
        let mut room = w.ledger.room(book, Access::Change)?;
        let (mut events, mut gave_up) = (Vec::new(), Map::new());
        for member in room.live() {
            let letters = room.letters(&member);
            let mut ended = Vec::new();
            for (seq, letter) in letters.as_object().into_iter().flatten().filter(|(_, l)| ledger_letter_phase(&json!({"letter": l, "now": now}))["phase"] == "spent") {
                let event = json!({"v": LEDGER_VERSION, "e": "failed", "seq": seq.parse::<i64>().unwrap_or(0), "m": member, "at": now, "by": "sweep", "why": "spent", "final": true});
                if ledger_letter_step(&json!({"letter": letter, "event": event}))["ok"] == true {
                    ended.push(event["seq"].clone());
                    events.push(event);
                }
            }
            if !ended.is_empty() {
                gave_up.insert(member, json!(ended));
            }
        }
        if events.is_empty() {
            return Ok(None);
        }
        room.add_events(events)?;
        missing_of(&mut room)?;
        room.save()?;
        Ok(Some(json!(gave_up)))
    }))
}

pub(crate) fn ledger_wipe(w: &Writer) -> Value {
    flat(passed(w.ledger.accounts().clear()).and_then(|_| wipe_all(&w.ledger)))
}

pub(crate) fn ledger_adopt(w: &Writer, node: &str) -> Value {
    flat(adopt(w, node))
}

fn adopt(w: &Writer, node: &str) -> Answer<Value> {
    let path = w.ledger.root.join(OWNER);
    let noted = read_text(&path).map_err(|e| failed("cannot read whose ledger this is", e))?;
    let owner = noted.map(|text| serde_json::from_str::<Value>(&text).unwrap_or_default()["node"].take());
    if owner.as_ref().is_some_and(|o| o == node) {
        return Ok(json!({"ok": true, "cleared": false}));
    }
    if owner.is_some() {
        wipe_all(&w.ledger)?;
    }
    private_fs::write_private(&path, json!({"v": LEDGER_VERSION, "node": node}).to_string().as_bytes()).map_err(|e| failed("cannot note whose ledger this is", e))?;
    Ok(json!({"ok": true, "cleared": owner.is_some()}))
}

#[cfg(any(test, feature = "gui"))]
pub(crate) fn ledger_forget(ledger: &Ledger) -> Value {
    flat(passed(ledger.accounts().clear()).and_then(|_| {
        each_room(ledger, |_, book| {
            let mut room = ledger.room(book, Access::Make)?;
            room.seats.retain(|member, _| !is_person(member));
            room.save()?;
            room.drop_events(|ev| ev["m"].as_str().is_some_and(is_person))?;
            Ok(None)
        })
    }))
}

#[cfg(any(test, feature = "gui"))]
pub(crate) fn forget_on_login_change(home: std::path::PathBuf) -> Box<dyn Fn() + Send + Sync> {
    Box::new(move || {
        let done = ledger_forget(&Ledger::at(&home));
        if done["ok"] != true || done["broken"].as_object().is_some_and(|b| !b.is_empty()) {
            elog!("[ledger] something of the last login stayed on this computer: {} {}", done["error"], done["broken"]);
        }
    })
}

fn wipe_all(ledger: &Ledger) -> Answer<Value> {
    remove(&ledger.root.join("undone.json"))?;
    let mut files = files_by_room(ledger, |name| !name.ends_with(".lock"))?;
    files.sort_by_key(|(_, path)| !path.to_string_lossy().ends_with(".state.json"));
    let mut left = 0;
    for (id, path) in files {
        let gone = ledger.hold(&id).and_then(|_held| remove(&path));
        left += usize::from(gone.is_err());
    }
    for id in file_names(&ledger.root.join("archive"))? {
        left += usize::from(std::fs::remove_dir(ledger.archive_dir(&id)).is_err());
    }
    if left > 0 {
        return Err(json!({"error": "io", "left": left}));
    }
    remove(&ledger.root.join(OWNER))?;
    Ok(json!({"ok": true}))
}
