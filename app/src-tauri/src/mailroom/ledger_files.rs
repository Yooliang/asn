use super::inbox_ledger::{count, gap_row, is_msg, ledger_advance, ledger_letters, ledger_old_days, ledger_scan, row_end, seq_of, text, LEDGER_VERSION};
use super::ledger_accounts::Accounts;
pub(crate) use super::ledger_answer::{failed, flat, lock_failed, passed, refuse, Answer};
use super::ledger_desk::is_person;
use super::{file_lock, private_fs};
use crate::private_fs::append_line_durable;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::{ErrorKind, Result as IoResult};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, Weak};

const ROWS: &str = ".jsonl";

#[derive(Clone)]
pub(crate) struct Ledger {
    pub(crate) root: PathBuf,
    pub(crate) step: fn(&str),
}

pub(crate) struct Writer {
    pub(crate) ledger: Ledger,
    _lock: file_lock::Held,
}

static WRITING_HERE: Mutex<BTreeMap<PathBuf, Weak<Writer>>> = Mutex::new(BTreeMap::new());

fn writing_here() -> MutexGuard<'static, BTreeMap<PathBuf, Weak<Writer>>> {
    WRITING_HERE.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Access {
    Look,
    Change,
    Make,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Span {
    pub(crate) day: String,
    pub(crate) from: i64,
    pub(crate) to: i64,
}

pub(crate) struct Room {
    ledger: Ledger,
    pub(crate) id: String,
    _lock: file_lock::Held,
    pub(crate) kind: Value,
    pub(crate) name: Value,
    pub(crate) end: i64,
    pub(crate) cleared_to: i64,
    pub(crate) archives: Vec<Span>,
    pub(crate) seats: Map<String, Value>,
    pub(crate) hot: Vec<Value>,
    pub(crate) events: Vec<Value>,
    pub(crate) seats_lost: bool,
    dirty: bool,
    saved: String,
}

impl Ledger {
    pub(crate) fn at(home: &Path) -> Ledger {
        Ledger { root: home.join("ledger"), step: |_| {} }
    }

    pub(crate) fn accounts(&self) -> Accounts {
        Accounts::at(self.root.parent().unwrap_or(&self.root))
    }

    pub(crate) fn writer(&self) -> Answer<Writer> {
        private_fs::create_dir_all(&self.root).map_err(|e| failed("cannot create the ledger folder", e))?;
        private_fs::restrict_dir(&self.root);
        let lock = file_lock::try_exclusive(&self.root.join("node.writer.lock")).map_err(|e| lock_failed("the writer", e))?;
        Ok(Writer { ledger: self.clone(), _lock: lock.ok_or_else(|| refuse("not_writer"))? })
    }

    pub(crate) fn shared_writer(&self) -> Answer<Arc<Writer>> {
        let mut here = writing_here();
        if let Some(w) = here.get(&self.root).and_then(Weak::upgrade) {
            return Ok(w);
        }
        let w = Arc::new(self.writer()?);
        here.retain(|_, w| w.strong_count() > 0);
        here.insert(self.root.clone(), Arc::downgrade(&w));
        Ok(w)
    }

    pub(crate) fn write_once<T>(&self, act: impl FnOnce(&Writer) -> Answer<T>) -> Answer<T> {
        let w = self.shared_writer()?;
        let done = act(&w);
        let here = writing_here();
        drop(w);
        drop(here);
        done
    }

    pub(crate) fn rooms(&self) -> Answer<Vec<String>> {
        let mut ids: Vec<String> = file_names(&self.root.join("rooms"))?
            .iter()
            .filter_map(|n| n.strip_suffix(".state.json").or_else(|| n.strip_suffix(ROWS)))
            .filter(|id| crate::identity::valid_id(id))
            .map(String::from)
            .collect();
        ids.sort();
        ids.dedup();
        Ok(ids)
    }

    pub(crate) fn file(&self, id: &str, kind: &str) -> PathBuf {
        self.root.join("rooms").join(format!("{id}.{kind}"))
    }

    fn state_file(&self, id: &str) -> PathBuf {
        self.file(id, "state.json")
    }

    pub(crate) fn events_file(&self, id: &str) -> PathBuf {
        self.file(id, "ledger.jsonl")
    }

    pub(crate) fn archive_dir(&self, id: &str) -> PathBuf {
        self.root.join("archive").join(id)
    }

    fn stateless(&self, id: &str) -> Value {
        refuse(if self.file(id, "jsonl").exists() { "broken_state" } else { "not_member" })
    }

    pub(crate) fn archive_file(&self, id: &str, day: &str) -> PathBuf {
        self.archive_dir(id).join([day, ROWS].concat())
    }

    pub(crate) fn archive_days(&self, id: &str) -> Answer<BTreeSet<String>> {
        let is_day = |d: &&str| ledger_old_days(&json!({"days": [d], "now": 0}))["ok"] == true;
        Ok(file_names(&self.archive_dir(id))?.iter().filter_map(|n| n.strip_suffix(ROWS)).filter(is_day).map(String::from).collect())
    }

    pub(crate) fn hold(&self, id: &str) -> Answer<file_lock::Held> {
        file_lock::exclusive(&self.file(id, "lock")).map_err(|e| lock_failed(id, e))
    }

    pub(crate) fn room(&self, book: &Value, access: Access) -> Answer<Room> {
        if *book == "accounts" {
            return Err(refuse("not_supported"));
        }
        let id = book["room"].as_str().filter(|id| crate::identity::valid_id(id)).ok_or_else(|| {
            elog!("[ledger] refused a book with a bad room id");
            refuse("bad_request")
        })?;
        if access == Access::Make {
            private_fs::create_dir_all(&self.root.join("rooms")).map_err(|e| failed("cannot create the rooms folder", e))?;
        } else if !self.state_file(id).exists() {
            return Err(self.stateless(id));
        }
        let lock = if access == Access::Look { file_lock::shared(&self.file(id, "lock")).map_err(|e| lock_failed(id, e))? } else { self.hold(id)? };
        Room::load(self, id, lock, access)
    }
}

pub(crate) fn file_names(dir: &Path) -> Answer<Vec<String>> {
    let entries = match std::fs::read_dir(dir) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries.map_err(|e| failed("cannot list a ledger folder", e))?,
    };
    entries.map(|e| e.map(|e| e.file_name().to_string_lossy().into_owned()).map_err(|e| failed("cannot list a ledger folder", e))).collect()
}

#[cfg(unix)]
pub(crate) fn sync_dir(dir: &Path) -> IoResult<()> {
    File::open(dir)?.sync_all()
}
#[cfg(not(unix))]
pub(crate) fn sync_dir(_: &Path) -> IoResult<()> {
    Ok(())
}

pub(crate) fn read_text(path: &Path) -> IoResult<Option<String>> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub(crate) fn read_rows(path: &Path) -> Answer<(Vec<Value>, bool)> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let text = read_text(path).map_err(|e| failed(&format!("cannot read {name}"), e))?.unwrap_or_default();
    let mut scan = ledger_scan(&json!({"lines": text.lines().collect::<Vec<_>>()}));
    let bad = scan["bad"].as_array().is_some_and(|b| !b.is_empty());
    if bad {
        elog!("[ledger] {name}: unreadable lines {}", scan["bad"]);
    }
    let dirty = bad || scan["repeated"].as_array().is_some_and(|r| !r.is_empty());
    match scan["rows"].take() {
        Value::Array(rows) => Ok((rows, dirty)),
        _ => Err(refuse("bad_request")),
    }
}

fn read_events(path: &Path) -> Answer<Vec<Value>> {
    let text = read_text(path).map_err(|e| failed("cannot read a ledger", e))?.unwrap_or_default();
    let (mut events, mut bad) = (Vec::new(), 0);
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        match serde_json::from_str(line) {
            Ok(ev) => events.push(ev),
            Err(_) => bad += 1,
        }
    }
    if bad > 0 {
        elog!("[ledger] {}: {bad} unreadable events", path.file_name().unwrap_or_default().to_string_lossy());
    }
    Ok(events)
}

pub(crate) fn lines_of(rows: &[Value]) -> String {
    rows.iter().map(|r| format!("{r}\n")).collect()
}

pub(crate) fn only_people_saw(row: &Value) -> bool {
    !is_msg(row) || row["per"].as_object().is_some_and(|per| per.keys().all(|m| is_person(m)))
}

fn doubted(rows: &[Value], after: i64) -> Option<Vec<Value>> {
    let sure = |r: &Value| !is_msg(r) && r["unseen"] != true && row_end(r) > after;
    rows.iter().any(sure).then(|| {
        let split = |r: &Value| match sure(r) {
            false => vec![r.clone()],
            true if seq_of(r) > after => vec![gap_row(seq_of(r), row_end(r), true)],
            true => vec![gap_row(seq_of(r), after, false), gap_row(after + 1, row_end(r), true)],
        };
        rows.iter().flat_map(split).collect()
    })
}

fn whole(rows: Vec<Value>, from: i64, to: i64) -> Vec<Value> {
    let (mut out, mut next) = (Vec::new(), from);
    for row in rows {
        let (lo, hi) = (seq_of(&row).max(next), row_end(&row).min(to));
        if lo > hi {
            continue;
        }
        if lo > next {
            out.push(gap_row(next, lo - 1, true));
        }
        out.push(if is_msg(&row) { row } else { gap_row(lo, hi, row["unseen"] == true) });
        next = hi + 1;
    }
    if next <= to {
        out.push(gap_row(next, to, true));
    }
    out
}

struct Saved {
    kind: Value,
    name: Value,
    written: i64,
    cleared_to: i64,
    archives: Vec<Span>,
    seats: Map<String, Value>,
}

fn read_saved(raw: &str, id: &str) -> Answer<Option<Saved>> {
    let Ok(v) = serde_json::from_str::<Value>(raw) else { return Ok(None) };
    if count(&v["v"]).is_some_and(|v| v != LEDGER_VERSION) {
        return Err(refuse("unknown_version"));
    }
    if v["room"].is_string() && v["room"] != id {
        elog!("[ledger] {id}: the state file belongs to another room");
        return Err(refuse("bad_request"));
    }
    let span = |a: &Value| Some(Span { day: text(&a["day"])?.into(), from: count(&a["from"])?, to: count(&a["to"])? });
    let read = || {
        Some(Saved {
            kind: v["kind"].clone(),
            name: v["name"].clone(),
            written: count(&v["written_seq"])?,
            cleared_to: count(&v["cleared_to"]).unwrap_or(0),
            archives: v["archives"].as_array()?.iter().map(span).collect::<Option<_>>()?,
            seats: v["seats"].as_object().filter(|s| s.values().all(good_seat))?.clone(),
        })
    };
    Ok(read())
}

fn good_seat(seat: &Value) -> bool {
    let numbers = |v: &Value, keys: &[&str]| keys.iter().all(|k| count(&v[*k]).is_some());
    let cursor = |v: &Value| numbers(v, &["delivered_seq", "acked_seq"]) && v["acked_ahead"].is_array();
    numbers(seat, &["read_seq", "visible_from_seq"]) && cursor(&seat["cursor"]) && cursor(&seat["reported"]) && numbers(&seat["reported"], &["read_seq"])
}

impl Room {
    fn load(ledger: &Ledger, id: &str, lock: file_lock::Held, access: Access) -> Answer<Room> {
        let raw = read_text(&ledger.state_file(id)).map_err(|e| failed(&format!("cannot read the state of {id}"), e))?;
        let saved = match &raw {
            Some(raw) => read_saved(raw, id)?,
            None if access != Access::Make => return Err(ledger.stateless(id)),
            None => None,
        };
        let (rows, mut dirty) = read_rows(&ledger.file(id, "jsonl"))?;
        let seats_lost = saved.is_none() && (raw.is_some() || !rows.is_empty());
        let saved = match saved {
            Some(saved) => saved,
            None if access != Access::Make => return Err(refuse("broken_state")),
            None => {
                if raw.is_some() {
                    elog!("[ledger] {id}: the state file is unreadable; rebuilding it from the messages");
                }
                rebuild(ledger, id, &rows)?
            }
        };
        let floor = saved.archives.last().map_or(saved.cleared_to, |a| a.to);
        let end = rows.last().map_or(floor, row_end).max(floor);
        if saved.written > end {
            elog!("[ledger] {id}: messages {}-{} are missing on disk; pulling them again", end + 1, saved.written);
        }
        let hot = whole(rows.clone(), floor + 1, end);
        dirty |= hot != rows;
        let events = read_events(&ledger.events_file(id))?;
        Ok(Room { ledger: ledger.clone(), id: id.into(), _lock: lock, kind: saved.kind, name: saved.name, end, cleared_to: saved.cleared_to, archives: saved.archives, seats: saved.seats, hot, events, seats_lost, dirty, saved: raw.unwrap_or_default() })
    }

    pub(crate) fn save(&mut self) -> Answer<()> {
        if self.seats_lost && self.seats.is_empty() {
            return Ok(());
        }
        let archives: Vec<Value> = self.archives.iter().map(|a| json!({"day": a.day, "from": a.from, "to": a.to})).collect();
        let mut state = json!({"v": LEDGER_VERSION, "room": self.id, "kind": self.kind, "written_seq": self.end, "cleared_to": self.cleared_to, "archives": archives, "seats": self.seats});
        if self.name.is_string() {
            state["name"] = self.name.clone();
        }
        let state = state.to_string();
        if state != self.saved {
            private_fs::write_private(&self.ledger.state_file(&self.id), state.as_bytes()).map_err(|e| failed(&format!("cannot save the state of {}", self.id), e))?;
            self.saved = state;
        }
        self.step("state");
        Ok(())
    }

    pub(crate) fn ledger(&self) -> &Ledger {
        &self.ledger
    }

    pub(crate) fn dirty(&self) -> bool {
        self.dirty
    }

    pub(crate) fn step(&self, point: &str) {
        (self.ledger.step)(point);
    }

    pub(crate) fn add_rows(&mut self, fresh: Vec<Value>) -> Answer<()> {
        if self.dirty {
            self.hot.extend(fresh);
            self.end = self.hot.last().map_or(self.end, row_end);
            return self.rewrite_hot();
        }
        if !fresh.is_empty() {
            let path = self.ledger.file(&self.id, "jsonl");
            self.append(&path, &fresh)?;
            self.hot.extend(fresh);
            self.end = self.hot.last().map_or(self.end, row_end);
        }
        self.step("hot");
        Ok(())
    }

    pub(crate) fn doubt_gaps(&mut self, after: i64) -> Answer<()> {
        for span in self.archives.clone().iter().filter(|a| a.to > after) {
            if let Some(rows) = doubted(&self.archive_rows(span)?, after) {
                self.rewrite_archive(&span.day, &rows)?;
            }
        }
        match doubted(&self.hot, after) {
            Some(rows) => {
                self.hot = rows;
                self.rewrite_hot()
            }
            None => Ok(()),
        }
    }

    pub(crate) fn pull_again_from(&mut self, start: i64) -> Answer<()> {
        let floor = self.archives.last().map_or(self.cleared_to, |a| a.to);
        let pulled = self.hot.iter().filter(|r| !only_people_saw(r)).map(row_end).next_back().unwrap_or(0);
        let end = start.max(floor).max(pulled);
        if end == self.end {
            return Ok(());
        }
        self.hot.retain(|r| seq_of(r) <= end);
        let reach = self.hot.last().map_or(floor, row_end);
        if reach > end {
            let cut = self.hot.pop().map(|r| gap_row(seq_of(&r), end, true));
            self.hot.extend(cut);
        } else if reach < end {
            self.hot.push(gap_row(reach + 1, end, true));
        }
        self.end = end;
        self.rewrite_hot()
    }

    pub(crate) fn rewrite_hot(&mut self) -> Answer<()> {
        private_fs::write_private(&self.ledger.file(&self.id, "jsonl"), lines_of(&self.hot).as_bytes()).map_err(|e| failed(&format!("cannot rewrite the messages of {}", self.id), e))?;
        self.dirty = false;
        self.step("hot");
        Ok(())
    }

    pub(crate) fn append(&self, path: &Path, rows: &[Value]) -> Answer<()> {
        let new = !path.exists();
        let done = append_line_durable(path, lines_of(rows).trim_end()).and_then(|()| match path.parent() {
            Some(dir) if new => sync_dir(dir),
            _ => Ok(()),
        });
        done.map_err(|e| failed(&format!("cannot append to {}", self.id), e))
    }

    pub(crate) fn add_events(&mut self, events: Vec<Value>) -> Answer<()> {
        if !events.is_empty() {
            self.append(&self.ledger.events_file(&self.id), &events)?;
            self.events.extend(events);
        }
        self.step("ledger");
        Ok(())
    }

    pub(crate) fn archive_rows(&self, span: &Span) -> Answer<Vec<Value>> {
        Ok(whole(read_rows(&self.ledger.archive_file(&self.id, &span.day))?.0, span.from, span.to))
    }

    pub(crate) fn rewrite_archive(&self, day: &str, rows: &[Value]) -> Answer<()> {
        private_fs::write_private(&self.ledger.archive_file(&self.id, day), lines_of(rows).as_bytes()).map_err(|e| failed(&format!("cannot rewrite the archive of {}", self.id), e))
    }

    pub(crate) fn rows_after(&self, seq: i64) -> Answer<Vec<Value>> {
        let mut rows = Vec::new();
        if self.cleared_to > seq.max(0) {
            rows.push(gap_row(1, self.cleared_to, false));
        }
        for span in self.archives.iter().filter(|a| a.to > seq) {
            rows.extend(self.archive_rows(span)?);
        }
        rows.extend(self.hot.iter().cloned());
        Ok(rows)
    }

    pub(crate) fn letters(&self, member: &str) -> Value {
        ledger_letters(&json!({"events": self.events, "member": member}))["letters"].take()
    }

    pub(crate) fn live(&self) -> Vec<String> {
        self.seats.iter().filter(|(_, s)| s["left_at_seq"].is_null()).map(|(m, _)| m.clone()).collect()
    }

    pub(crate) fn partners(&self) -> Vec<String> {
        self.live().into_iter().filter(|m| !is_person(m)).collect()
    }

    pub(crate) fn seat(&self, member: &str) -> Answer<&Value> {
        self.seats.get(member).filter(|s| s["left_at_seq"].is_null()).ok_or_else(|| refuse("not_member"))
    }

    pub(crate) fn advance(&self, member: &str) -> Answer<Value> {
        let seat = self.seat(member)?;
        let low = number(&seat["cursor"]["acked_seq"]).max(number(&seat["visible_from_seq"]));
        let rows: Vec<Value> = self.rows_after(low)?.into_iter().filter(|r| row_end(r) > low).collect();
        passed(ledger_advance(&json!({"rows": rows, "letters": self.letters(member), "member": member, "seat": seat, "last_seq": self.end})))
    }

    pub(crate) fn settle(&mut self, member: &str) -> Answer<Option<Value>> {
        match self.advance(member) {
            Ok(mut step) => {
                self.seats[member]["cursor"] = step["cursor"].take();
                Ok(None)
            }
            Err(mut e) if e["error"] == "need_views" => Ok(Some(e["ranges"].take())),
            Err(e) if e["error"] == "need_pull" => Ok(None),
            Err(e) => Err(e),
        }
    }
}

pub(crate) fn number(v: &Value) -> i64 {
    count(v).unwrap_or(0)
}

fn rebuild(ledger: &Ledger, id: &str, hot: &[Value]) -> Answer<Saved> {
    let before_hot = hot.first().map_or(i64::MAX, |r| seq_of(r) - 1);
    let mut archives: Vec<Span> = Vec::new();
    for day in ledger.archive_days(id)? {
        let (rows, _) = read_rows(&ledger.archive_file(id, &day))?;
        let (Some(first), Some(last)) = (rows.first(), rows.last()) else { continue };
        let from = archives.last().map_or(seq_of(first), |a| a.to + 1);
        let to = row_end(last).min(before_hot);
        if from <= to {
            archives.push(Span { day, from, to });
        }
    }
    let cleared_to = archives.first().map_or(0, |a| a.from - 1);
    let written = hot.last().map(row_end).or(archives.last().map(|a| a.to)).unwrap_or(0);
    Ok(Saved { kind: Value::Null, name: Value::Null, written, cleared_to, archives, seats: Map::new() })
}
