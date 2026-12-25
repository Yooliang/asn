use super::room_cursor::{bad, room_cursor_step, ROOM_ACK_MAX};
use super::timeutil::{civil_from_days, days_from_civil, parse_ts_ms};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) const LEDGER_VERSION: i64 = 1;
pub(crate) const CLAIM_MS: i64 = 600_000;
pub(crate) const SKEW_MS: i64 = 60_000;
pub(crate) const RETRY_MS: i64 = 60_000;
pub(crate) const TRIES: i64 = 4;
pub(crate) const CONTEXT: usize = 10;
pub(crate) const FRESH: usize = 20;
pub(crate) const HOT_DAYS: i64 = 7;
pub(crate) const HOLD_DAYS: i64 = 30;
pub(crate) const HOT_ROWS: usize = 5000;
pub(crate) const ARCHIVE_DAYS: i64 = 90;

const DAY_MS: i64 = 86_400_000;
const MAX_SAFE: i64 = 9_007_199_254_740_991;
const SHARED_KEYS: [&str; 20] = [
    "at", "from", "from_node", "from_name", "from_kind", "relation", "from_label", "from_display_label", "from_owner_name", "trust", "body",
    "mentions", "is_seed", "expects_reply", "reply_to_seq", "legacy_id", "voice", "forwarded_from", "about_partner_id", "sys_topic",
];
const ATTACHMENT_KEYS: [&str; 8] = ["id", "kind", "name", "mime", "bytes", "width", "height", "expired"];
const CHANGING_KEYS: [&str; 8] = ["seq", "attachments", "pending", "read_count", "read_total", "read_by", "unread_by", "wake_info"];
const EVENTS: [&str; 5] = ["claimed", "injected", "done", "failed", "replied"];

#[cfg(test)]
pub(crate) fn ledger_limits() -> Value {
    json!({
        "claim_ms": CLAIM_MS, "skew_ms": SKEW_MS, "retry_ms": RETRY_MS, "tries": TRIES,
        "context": CONTEXT, "fresh": FRESH,
        "hot_days": HOT_DAYS, "hold_days": HOLD_DAYS, "hot_rows": HOT_ROWS, "archive_days": ARCHIVE_DAYS,
    })
}

fn need_archive((lo, hi): (i64, i64)) -> Value {
    json!({"error": "need_archive", "range": [lo, hi]})
}

pub(super) fn count(v: &Value) -> Option<i64> {
    let whole = v.as_i64().or_else(|| v.as_f64().filter(|f| f.fract() == 0.0 && f.abs() <= MAX_SAFE as f64).map(|f| f as i64))?;
    (0..=MAX_SAFE).contains(&whole).then_some(whole)
}

pub(super) fn row_seq(v: &Value) -> Option<i64> {
    count(v).filter(|n| *n > 0)
}

pub(super) fn text(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.is_empty())
}

fn pick<'a>(from: &Map<String, Value>, keys: impl Iterator<Item = &'a str>) -> Value {
    Value::Object(keys.filter_map(|k| from.get(k).filter(|v| !v.is_null()).map(|v| (k.to_string(), v.clone()))).collect())
}

fn message_ms(at: &str) -> Option<i64> {
    let b = at.as_bytes();
    let shaped = |from: usize, shape: &str| b.len() >= from + shape.len() && shape.bytes().zip(&b[from..]).all(|(s, c)| if s == b'0' { c.is_ascii_digit() } else { s == *c });
    if !shaped(0, "0000-00-00T00:00:00") || &b[17..19] == b"60" {
        return None;
    }
    let mut end = 19;
    if b.get(end) == Some(&b'.') {
        let digits = b[end + 1..].iter().take_while(|c| c.is_ascii_digit()).count();
        if digits == 0 {
            return None;
        }
        end += 1 + digits;
    }
    let zone = &b[end..];
    let offset = zone.len() == 6 && (shaped(end, "+00:00") || shaped(end, "-00:00")) && &zone[1..3] < b"24".as_slice() && &zone[4..6] < b"60".as_slice();
    if zone != b"Z" && !offset {
        return None;
    }
    let num = |a: usize, z: usize| at[a..z].parse::<i64>().ok();
    let day = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    if civil_from_days(days_from_civil(day.0, day.1, day.2)) != day {
        return None;
    }
    parse_ts_ms(at)
}

pub(super) fn row_end(row: &Value) -> i64 {
    count(if row["k"] == "gap" { &row["to"] } else { &row["seq"] }).unwrap_or(0)
}

pub(super) fn seq_of(row: &Value) -> i64 {
    count(&row["seq"]).unwrap_or(0)
}

pub(super) fn is_msg(row: &Value) -> bool {
    row["k"] == "msg"
}

fn good_row(row: &Value) -> bool {
    let Some(seq) = row_seq(&row["seq"]) else { return false };
    if count(&row["v"]) != Some(LEDGER_VERSION) {
        return false;
    }
    if row["k"] == "gap" {
        return count(&row["to"]).is_some_and(|to| to >= seq);
    }
    is_msg(row) && count(&row["at_ms"]).is_some() && text(&row["msg"]["from"]).is_some() && row["msg"]["body"].is_string()
        && row["per"].as_object().is_some_and(|per| per.values().all(Value::is_object))
}

fn good_rows(v: &Value) -> Option<&Vec<Value>> {
    let rows = v.as_array()?;
    (rows.iter().all(good_row) && rows.windows(2).all(|w| seq_of(&w[1]) > row_end(&w[0]))).then_some(rows)
}

pub(super) fn gap_row(seq: i64, to: i64, unseen: bool) -> Value {
    let mut row = json!({"v": LEDGER_VERSION, "k": "gap", "seq": seq, "to": to});
    if unseen {
        row["unseen"] = json!(true);
    }
    row
}

fn push_gaps(out: &mut Vec<Value>, parts: &[(i64, i64, bool)]) {
    out.extend(parts.iter().filter(|(lo, hi, _)| lo <= hi).map(|(lo, hi, unseen)| gap_row(*lo, *hi, *unseen)));
}

fn for_me(row: &Value, member: &str) -> bool {
    row["per"][member]["for_me"] == true
}

pub(crate) fn ledger_hot_row(input: &Value) -> Value {
    let Some(views) = input["views"].as_object() else { return bad() };
    let members: BTreeSet<&String> = views.keys().collect();
    let Some(first) = members.first().and_then(|m| views[*m].as_object()) else { return bad() };
    let field = |k: &str| first.get(k).unwrap_or(&Value::Null);
    let Some(seq) = row_seq(field("seq")) else { return bad() };
    if !views.iter().all(|(m, v)| !m.is_empty() && v.is_object() && row_seq(&v["seq"]) == Some(seq)) || text(field("from")).is_none() || !field("body").is_string() {
        return bad();
    }
    let Some(at_ms) = field("at").as_str().and_then(message_ms).filter(|ms| *ms >= 0) else { return bad() };
    let mut msg = pick(first, SHARED_KEYS.into_iter());
    if let Some(files) = field("attachments").as_array().filter(|a| !a.is_empty()) {
        msg["attachments"] = files.iter().filter_map(Value::as_object).map(|a| pick(a, ATTACHMENT_KEYS.into_iter())).collect();
    }
    let own = |k: &&str| !SHARED_KEYS.contains(k) && !CHANGING_KEYS.contains(k);
    let per: Map<String, Value> = views.iter().filter_map(|(m, v)| v.as_object().map(|o| (m.clone(), pick(o, o.keys().map(String::as_str).filter(own))))).collect();
    json!({"ok": true, "row": {"v": LEDGER_VERSION, "k": "msg", "seq": seq, "at_ms": at_ms, "msg": msg, "per": per}})
}

pub(crate) fn ledger_scan(input: &Value) -> Value {
    let Some(lines) = input["lines"].as_array().and_then(|a| a.iter().map(Value::as_str).collect::<Option<Vec<_>>>()) else { return bad() };
    let (mut bad_lines, mut found) = (Vec::new(), Vec::new());
    for (i, line) in lines.iter().enumerate().filter(|(_, l)| !l.trim().is_empty()) {
        match serde_json::from_str::<Value>(line).ok().filter(good_row) {
            Some(row) => found.push((seq_of(&row), i + 1, row)),
            None => bad_lines.push(i + 1),
        }
    }
    found.sort_by_key(|(seq, line, _)| (*seq, *line));
    let (mut rows, mut repeated, mut holes): (Vec<Value>, Vec<usize>, Vec<Value>) = (Vec::new(), Vec::new(), Vec::new());
    for (seq, line, row) in found {
        let last = rows.last().map_or(seq - 1, row_end);
        if seq <= last {
            repeated.push(line);
            continue;
        }
        if seq > last + 1 {
            holes.push(json!([last + 1, seq - 1]));
        }
        rows.push(row);
    }
    repeated.sort_unstable();
    let written = rows.last().map_or(0, row_end);
    json!({"ok": true, "rows": rows, "bad": bad_lines, "repeated": repeated, "holes": holes, "written_seq": written})
}

pub(crate) fn ledger_intake(input: &Value) -> Value {
    let (Some(written), Some(last), Some(list)) = (count(&input["written_seq"]), count(&input["last_seq"]), input["rows"].as_array()) else { return bad() };
    if !list.iter().all(|r| good_row(r) && is_msg(r)) {
        return bad();
    }
    let mut sorted: Vec<&Value> = list.iter().collect();
    sorted.sort_by_key(|r| seq_of(r));
    if sorted.windows(2).any(|w| seq_of(w[0]) == seq_of(w[1])) {
        return bad();
    }
    let answer = |rows: Vec<Value>, at: i64, pull: bool| json!({"ok": true, "rows": rows, "written_seq": at, "pull": pull});
    let (mut out, mut at) = (Vec::new(), written);
    if input["push"] == true {
        for row in sorted {
            let seq = seq_of(row);
            if seq <= at {
                continue;
            }
            if seq > at + 1 {
                return answer(out, at, true);
            }
            out.push(row.clone());
            at = seq;
        }
        return answer(out, at, at < last);
    }
    let full = input["full"] == true;
    let (Some(since), Some(seen_from)) = (count(&input["since"]), count(&input["seen_from"])) else { return bad() };
    if seen_from > since || (since > written && written > 0) || (full && sorted.is_empty()) || sorted.iter().any(|r| seq_of(r) <= since) {
        return bad();
    }
    if last < since {
        return json!({"error": "cloud_behind"});
    }
    let unseen_to = if written == 0 { since } else { seen_from };
    let split = |from: i64, to: i64| [(from, to.min(unseen_to), true), (from.max(unseen_to + 1), to, false)];
    for row in sorted {
        let seq = seq_of(row);
        if seq <= at {
            continue;
        }
        push_gaps(&mut out, &split(at + 1, seq - 1));
        out.push(row.clone());
        at = seq;
    }
    if !full && last > at {
        push_gaps(&mut out, &split(at + 1, last));
        at = last;
    }
    answer(out, at, at < last)
}

pub(crate) fn ledger_fill(input: &Value) -> Value {
    let (Some(rows), Some(member), Some(got)) = (good_rows(&input["rows"]), text(&input["member"]), input["got"].as_array()) else { return bad() };
    let (Some(since), Some(last)) = (count(&input["since"]), count(&input["last_seq"])) else { return bad() };
    let full = input["full"] == true;
    if !got.iter().all(|r| good_row(r) && is_msg(r) && seq_of(r) > since && r["per"][member].is_object()) || (full && got.is_empty()) {
        return bad();
    }
    if last < since {
        return json!({"error": "cloud_behind"});
    }
    let fresh: BTreeMap<i64, &Value> = got.iter().map(|r| (seq_of(r), r)).collect();
    let reach = if full { fresh.keys().last().copied().unwrap_or(0) } else { last };
    let upto = rows.last().map_or(0, row_end).min(reach);
    let mut out = Vec::new();
    for row in rows {
        let seq = seq_of(row);
        if is_msg(row) {
            let mut row = row.clone();
            let mine = fresh.get(&seq).map(|new| new["per"][member].clone()).or_else(|| (seq > since && seq <= upto).then(|| json!({})));
            if let (None, Some(mine)) = (row["per"].get(member), mine) {
                row["per"][member] = mine;
            }
            out.push(row);
            continue;
        }
        let unseen = row["unseen"] == true;
        let parts = |from: i64, to: i64| {
            if unseen {
                vec![(from, to.min(since), true), (from.max(since + 1), to.min(upto), false), (from.max(since + 1).max(upto + 1), to, true)]
            } else {
                vec![(from, to, false)]
            }
        };
        let mut from = seq;
        for (at, new) in fresh.range(seq..=row_end(row)) {
            push_gaps(&mut out, &parts(from, at - 1));
            out.push((*new).clone());
            from = at + 1;
        }
        push_gaps(&mut out, &parts(from, row_end(row)));
    }
    json!({"ok": true, "rows": out, "upto": upto})
}

#[derive(Clone, Default, PartialEq)]
struct Letter {
    tries: i64,
    by: Option<String>,
    claimed_at: i64,
    until: i64,
    retry_at: i64,
    injected: bool,
    replied: bool,
    end: Option<String>,
    why: Option<String>,
}

impl Letter {
    fn read(v: &Value) -> Letter {
        let own = |k: &str| v[k].as_str().map(String::from);
        let n = |k: &str| count(&v[k]).unwrap_or(0);
        Letter { tries: n("tries"), by: own("by"), claimed_at: n("claimed_at"), until: n("until"), retry_at: n("retry_at"), injected: v["injected"] == true, replied: v["replied"] == true, end: own("end"), why: own("why") }
    }

    fn view(&self) -> Value {
        json!({"tries": self.tries, "by": self.by, "claimed_at": self.claimed_at, "until": self.until, "retry_at": self.retry_at, "injected": self.injected, "replied": self.replied, "end": self.end, "why": self.why})
    }

    fn held(&self, now: i64) -> bool {
        self.by.is_some() && now <= self.until && now >= self.claimed_at - SKEW_MS
    }

    fn retry_wait(&self) -> i64 {
        RETRY_MS * (1 << (self.tries - 1).clamp(0, TRIES))
    }

    fn waiting(&self, now: i64) -> bool {
        now < self.retry_at && now >= self.retry_at - self.retry_wait() - SKEW_MS
    }

    fn phase(&self, now: i64) -> &str {
        match &self.end {
            Some(end) => end,
            None if self.held(now) => "held",
            None if self.tries >= TRIES => "spent",
            None if self.waiting(now) => "wait",
            None => "open",
        }
    }

    fn step(&mut self, ev: &Value) -> Result<(), &'static str> {
        let (at, by) = (count(&ev["at"]).unwrap_or(0), ev["by"].as_str());
        if ev["e"] == "replied" {
            self.replied = true;
            return Ok(());
        }
        if self.end.is_some() {
            return Err("settled");
        }
        match ev["e"].as_str() {
            Some("done") => {
                self.by = None;
                self.end = Some("done".into());
                Ok(())
            }
            Some("claimed") => self.claim(at, by, count(&ev["until"]).unwrap_or(0)),
            Some("failed") => self.fail(at, ev),
            _ if self.by.as_deref() == by => {
                self.injected = true;
                Ok(())
            }
            _ => Err("not_holder"),
        }
    }

    fn claim(&mut self, at: i64, by: Option<&str>, until: i64) -> Result<(), &'static str> {
        let held = self.held(at);
        if held && self.by.as_deref() != by {
            return Err("taken");
        }
        if !held {
            if self.tries >= TRIES {
                return Err("spent");
            }
            if self.waiting(at) {
                return Err("wait");
            }
            self.tries += 1;
            self.by = by.map(String::from);
            self.injected = false;
        }
        (self.claimed_at, self.until) = (at, until);
        Ok(())
    }

    fn fail(&mut self, at: i64, ev: &Value) -> Result<(), &'static str> {
        let last = ev["final"] == true;
        let spent = self.tries >= TRIES;
        let holder = self.by.is_some() && self.by.as_deref() == ev["by"].as_str();
        if !holder && !(last && spent && !self.held(at)) {
            return Err("not_holder");
        }
        self.by = None;
        self.why = text(&ev["why"]).map(String::from);
        if last || spent {
            self.end = Some("failed".into());
        } else {
            self.injected = false;
            self.retry_at = if ev["soon"] == true { at } else { at + self.retry_wait() };
        }
        Ok(())
    }
}

fn good_event(ev: &Value) -> bool {
    let (Some(at), Some(kind)) = (count(&ev["at"]), ev["e"].as_str()) else { return false };
    if count(&ev["v"]) != Some(LEDGER_VERSION) || !EVENTS.contains(&kind) || row_seq(&ev["seq"]).is_none() || text(&ev["m"]).is_none() {
        return false;
    }
    match kind {
        "claimed" => text(&ev["by"]).is_some() && count(&ev["until"]).is_some_and(|u| u > at),
        "injected" => text(&ev["by"]).is_some(),
        _ => true,
    }
}

pub(crate) fn ledger_letter_step(input: &Value) -> Value {
    let event = &input["event"];
    if !good_event(event) {
        return bad();
    }
    let mut letter = Letter::read(&input["letter"]);
    match letter.step(event) {
        Ok(()) => json!({"ok": true, "letter": letter.view()}),
        Err(why) => json!({"ok": false, "letter": letter.view(), "refused": why}),
    }
}

pub(crate) fn ledger_letters(input: &Value) -> Value {
    let (Some(events), Some(member)) = (input["events"].as_array(), text(&input["member"])) else { return bad() };
    let (mut letters, mut bad_events) = (Map::new(), Vec::new());
    for (i, ev) in events.iter().enumerate() {
        if !good_event(ev) {
            bad_events.push(i + 1);
            continue;
        }
        if ev["m"] != member {
            continue;
        }
        let key = seq_of(ev).to_string();
        let mut letter = Letter::read(letters.get(&key).unwrap_or(&Value::Null));
        if letter.step(ev).is_ok() {
            letters.insert(key, letter.view());
        }
    }
    json!({"ok": true, "letters": letters, "bad": bad_events})
}

pub(crate) fn ledger_letter_phase(input: &Value) -> Value {
    match count(&input["now"]) {
        Some(now) => json!({"ok": true, "phase": Letter::read(&input["letter"]).phase(now)}),
        None => bad(),
    }
}

struct Seat {
    read: i64,
    visible: i64,
    acked: i64,
    ahead: Vec<(i64, i64)>,
}

impl Seat {
    fn read(v: &Value) -> Option<Seat> {
        let cursor = &v["cursor"];
        let ahead = cursor["acked_ahead"].as_array()?.iter().map(|r| r.as_array().filter(|p| p.len() == 2).and_then(|p| Some((count(&p[0])?, count(&p[1])?)))).collect::<Option<_>>()?;
        Some(Seat { read: count(&v["read_seq"])?, visible: count(&v["visible_from_seq"])?, acked: count(&cursor["acked_seq"])?, ahead })
    }

    fn is_ahead(&self, seq: i64) -> bool {
        self.ahead.iter().any(|(lo, hi)| (*lo..=*hi).contains(&seq))
    }

    fn settled(&self, seq: i64) -> bool {
        seq <= self.acked || self.is_ahead(seq)
    }
}

fn uncovered(rows: &[Value], from: i64, last: i64) -> Option<(i64, i64)> {
    let mut next = from + 1;
    for row in rows.iter().filter(|r| row_end(r) > from) {
        if seq_of(row) > next {
            return Some((next, last.min(seq_of(row) - 1)));
        }
        next = row_end(row) + 1;
    }
    (next <= last).then_some((next, last))
}

fn unknown_to(desk: &Desk, seat: &Seat) -> Option<Value> {
    let from = seat.acked.max(seat.visible) + 1;
    let mut out: Vec<(i64, i64)> = Vec::new();
    for row in desk.rows {
        let (lo, hi) = (seq_of(row).max(from), row_end(row).min(desk.last));
        let unknown = if is_msg(row) { row["per"].get(desk.member).is_none() && !seat.is_ahead(seq_of(row)) } else { row["unseen"] == true };
        if lo > hi || !unknown {
            continue;
        }
        match out.last_mut() {
            Some(tail) if tail.1 == lo - 1 => tail.1 = hi,
            _ => out.push((lo, hi)),
        }
    }
    (!out.is_empty()).then(|| json!({"error": "need_views", "ranges": out.iter().map(|(lo, hi)| json!([lo, hi])).collect::<Vec<_>>()}))
}

struct Desk<'a> {
    rows: &'a [Value],
    letters: &'a Map<String, Value>,
    member: &'a str,
    last: i64,
}

impl<'a> Desk<'a> {
    fn read(input: &'a Value) -> Option<Desk<'a>> {
        Some(Desk { rows: good_rows(&input["rows"])?, letters: input["letters"].as_object()?, member: text(&input["member"])?, last: count(&input["last_seq"])? })
    }

    fn letter(&self, seq: i64) -> Letter {
        Letter::read(self.letters.get(&seq.to_string()).unwrap_or(&Value::Null))
    }

    fn owes(&self, row: &Value) -> bool {
        let letter = self.letter(seq_of(row));
        for_me(row, self.member) || letter.tries > 0 || letter.end.is_some()
    }

    fn messages(&self, after: i64) -> impl Iterator<Item = &'a Value> + '_ {
        self.rows.iter().filter(move |r| is_msg(r) && seq_of(r) > after && seq_of(r) <= self.last)
    }
}

pub(crate) fn ledger_advance(input: &Value) -> Value {
    let (Some(desk), Some(seat)) = (Desk::read(input), Seat::read(&input["seat"])) else { return bad() };
    if seat.acked > desk.last || seat.ahead.iter().any(|(_, hi)| *hi > desk.last) {
        return json!({"error": "need_pull"});
    }
    if let Some(range) = uncovered(desk.rows, seat.acked.max(seat.visible), desk.last) {
        return need_archive(range);
    }
    if let Some(unknown) = unknown_to(&desk, &seat) {
        return unknown;
    }
    let (todo, other): (Vec<&Value>, Vec<&Value>) = desk.messages(seat.acked.max(seat.visible)).partition(|r| desk.owes(r));
    let spans = |list: &[&Value]| list.iter().map(|r| json!([seq_of(r), seq_of(r)])).collect::<Vec<_>>();
    let room = json!({"last_seq": desk.last, "todo": spans(&todo), "other": spans(&other)});
    let handled: Vec<i64> = todo.iter().map(|r| seq_of(r)).filter(|seq| desk.letter(*seq).end.is_some() && !seat.is_ahead(*seq)).collect();
    let before = &input["seat"]["cursor"];
    let mut step = room_cursor_step(before, &room, &json!({"t": "delivered", "upto": desk.last}));
    for seqs in handled.chunks(ROOM_ACK_MAX) {
        step = room_cursor_step(&step["cursor"], &room, &json!({"t": "ack", "seqs": seqs}));
    }
    if step["ok"] != true {
        return bad();
    }
    let cursor = step["cursor"].clone();
    let (acked, delivered) = (count(&cursor["acked_seq"]).unwrap_or(0), count(&cursor["delivered_seq"]).unwrap_or(0));
    let report = json!({
        "delivered": (delivered > count(&before["delivered_seq"]).unwrap_or(0)).then_some(delivered),
        "upto": (acked > seat.acked).then_some(acked),
        "seqs": handled.into_iter().filter(|seq| *seq > acked).collect::<Vec<_>>(),
    });
    json!({"ok": true, "cursor": cursor, "room": room, "report": report})
}

pub(crate) fn ledger_window(input: &Value) -> Value {
    if !input["seat"].is_object() || !input["seat"]["left_at_seq"].is_null() {
        return json!({"error": "not_member"});
    }
    let (Some(desk), Some(seat), Some(now)) = (Desk::read(input), Seat::read(&input["seat"]), count(&input["now"])) else { return bad() };
    if let Some(range) = uncovered(desk.rows, seat.acked.min(seat.read).max(seat.visible), desk.last) {
        return need_archive(range);
    }
    if let Some(unknown) = unknown_to(&desk, &seat) {
        return unknown;
    }
    let open = |r: &Value| !seat.settled(seq_of(r)) && desk.letter(seq_of(r)).phase(now) == "open";
    let (old, new): (Vec<&Value>, Vec<&Value>) = desk.messages(seat.visible).partition(|r| seq_of(r) <= seat.read);
    let waiting: Vec<i64> = old.iter().filter(|r| desk.owes(r) && open(r)).map(|r| seq_of(r)).collect();
    let again: Vec<i64> = waiting.iter().copied().take(FRESH).collect();
    let (mut fresh, mut claim, mut read_to) = (Vec::new(), again.clone(), desk.last);
    for row in new {
        if again.len() + fresh.len() >= FRESH {
            read_to = fresh.last().copied().unwrap_or(seat.read);
            break;
        }
        let owes = desk.owes(row);
        if owes && !open(row) {
            continue;
        }
        fresh.push(seq_of(row));
        if owes {
            claim.push(seq_of(row));
        }
    }
    let mut context: Vec<i64> = old.iter().map(|r| seq_of(r)).filter(|seq| !again.contains(seq)).rev().take(CONTEXT).collect();
    context.reverse();
    let start = desk.rows.first().map_or(desk.last + 1, seq_of);
    json!({
        "ok": true,
        "context_short": context.len() < CONTEXT && start > seat.visible + 1,
        "context": context,
        "more": waiting.len() > again.len() || read_to < desk.last,
        "again": again,
        "fresh": fresh,
        "claim": claim,
        "read_to": read_to.max(seat.read),
    })
}

fn day_text(ms: i64) -> String {
    let (y, m, d) = civil_from_days(ms.div_euclid(DAY_MS));
    format!("{y:04}-{m:02}-{d:02}")
}

fn day_ms(day: &str) -> Option<i64> {
    (day.len() == 10).then(|| message_ms(&format!("{day}T00:00:00Z"))).flatten()
}

pub(crate) fn ledger_cut(input: &Value) -> Value {
    let (Some(rows), Some(seats), Some(now)) = (good_rows(&input["rows"]), input["seats"].as_object(), count(&input["now"])) else { return bad() };
    let Some(all) = seats.iter().map(|(id, v)| Seat::read(v).map(|s| (id, s, v["left_at_seq"].is_null()))).collect::<Option<Vec<_>>>() else { return bad() };
    let mut day = match &input["last_day"] {
        Value::Null => String::new(),
        v => match v.as_str().filter(|d| day_ms(d).is_some()) {
            Some(d) => d.to_string(),
            None => return bad(),
        },
    };
    let live: Vec<(&String, Seat)> = all.into_iter().filter(|(_, _, here)| *here).map(|(id, s, _)| (id, s)).collect();
    let floor = live.iter().map(|(_, s)| s.read.min(s.acked)).min().unwrap_or(MAX_SAFE);
    let at = |row: &Value| count(&row["at_ms"]).unwrap_or(0);
    let older = |row: &Value, days: i64| now - at(row) >= days * DAY_MS;
    let mut left = rows.iter().filter(|r| is_msg(r)).count();
    let mut files: Vec<(String, i64, i64)> = Vec::new();
    let mut from = None;
    for row in rows {
        let start = *from.get_or_insert(seq_of(row));
        if !is_msg(row) {
            continue;
        }
        if !(left > HOT_ROWS || older(row, HOLD_DAYS) || (older(row, HOT_DAYS) && seq_of(row) <= floor)) {
            break;
        }
        left -= 1;
        day = day.max(day_text(at(row)));
        match files.last_mut() {
            Some(tail) if tail.0 == day => tail.2 = seq_of(row),
            _ => files.push((day.clone(), start, seq_of(row))),
        }
        from = None;
    }
    let mut lagging: Vec<&String> = live.iter().filter(|(_, s)| rows.iter().any(|r| is_msg(r) && older(r, HOT_DAYS) && seq_of(r) > s.acked)).map(|(id, _)| *id).collect();
    lagging.sort();
    json!({
        "ok": true,
        "keep_from": files.last().map(|f| f.2 + 1),
        "files": files.iter().map(|(day, from, to)| json!({"day": day, "from": from, "to": to})).collect::<Vec<_>>(),
        "lagging": lagging,
    })
}

pub(crate) fn ledger_old_days(input: &Value) -> Value {
    let days: Option<Vec<(&str, i64)>> = input["days"].as_array().and_then(|a| a.iter().map(|d| d.as_str().and_then(|d| day_ms(d).map(|ms| (d, ms)))).collect());
    let (Some(days), Some(now)) = (days, count(&input["now"])) else { return bad() };
    json!({"ok": true, "days": days.into_iter().filter(|(_, ms)| now - (ms + DAY_MS) >= ARCHIVE_DAYS * DAY_MS).map(|(d, _)| d).collect::<Vec<_>>()})
}
