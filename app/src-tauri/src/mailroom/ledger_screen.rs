use super::inbox_ledger::{count, gap_row, is_msg, seq_of};
use super::ledger_cloud::{drop_half_written, files_by_room, fill, new_seat, raise, read_page, take};
use super::ledger_desk::read_room;
use super::ledger_files::{flat, number, only_people_saw, passed, refuse, Access, Answer, Ledger, Room, Writer};
use super::ledger_upkeep::{ledger_forget, ledger_purge, ledger_trim, ledger_wipe, left_behind};
use crate::relay::Relay;
use serde_json::{json, Map, Value};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

const DAY_MS: i64 = 86_400_000;
const READ_MAX: i64 = 500;

struct Top {
    who: String,
    room: String,
    seen: i64,
}

impl Top {
    fn is(&self, who: &str, room: &str) -> bool {
        self.who == who && self.room == room
    }
}

pub(crate) struct ScreenBook {
    ledger: Ledger,
    swept: Mutex<bool>,
    told_busy: Mutex<bool>,
    told_stuck: Mutex<bool>,
    top: Mutex<Option<Top>>,
    tidied_at: Mutex<Option<i64>>,
}

pub(crate) fn person_of(token: Option<&str>) -> Option<String> {
    crate::auth::jwt_sub(token?).map(|id| format!("u:{id}"))
}

pub(crate) fn with_reader_key(mut answer: Value, token: Option<&str>) -> Value {
    if let (Some(o), Some(me)) = (answer.as_object_mut(), person_of(token)) {
        o.insert("key".into(), json!(format!("~{me}")));
    }
    answer
}

fn kept_under(room: &str) -> Value {
    json!({ "room": room })
}

fn none_held() -> Value {
    json!({"ok": true, "messages": [], "missing": []})
}

fn read(ledger: &Ledger, me: &str, room: &str, range: &Value) -> Answer<Value> {
    let not_mine = |e: &Value| e["error"] == "not_member";
    let room = match ledger.room(&kept_under(room), Access::Look) {
        Err(e) if not_mine(&e) => return Ok(none_held()),
        room => room?,
    };
    let (Some(asked), Some(to)) = (count(&range["from"]), count(&range["to"])) else { return Err(refuse("bad_request")) };
    let from = asked.max(to.min(room.end) - READ_MAX + 1);
    let got = match read_room(&room, me, &json!({"from": from, "to": to})) {
        Err(e) if not_mine(&e) => return Ok(none_held()),
        got => got?,
    };
    let given = |m: &Value| m["own"].as_object().is_some_and(|o| !o.is_empty());
    let (mine, others): (Vec<Value>, Vec<Value>) = got["messages"].as_array().cloned().unwrap_or_default().into_iter().partition(given);
    let mut missing: Vec<Value> = got["missing"].as_array().cloned().unwrap_or_default();
    missing.extend(others.iter().map(|m| json!([m["seq"], m["seq"]])));
    if from > asked {
        missing.push(json!([asked, from - 1]));
    }
    missing.sort_by_key(|r| number(&r[0]));
    Ok(json!({"ok": true, "messages": mine, "missing": missing}))
}

fn seat_from(room: &mut Room, me: &str, since: i64, bridged: bool) -> Answer<()> {
    let jumped = !bridged && room.end > 0 && since > room.end;
    if room.seat(me).is_err() {
        let mut seat = new_seat(0, &json!({"read_seq": since, "acked_seq": since}), &Value::Null);
        if let Some(old) = room.seats.get(me) {
            raise(&mut seat, "read_seq", number(&old["read_seq"]));
        }
        room.seats.insert(me.into(), seat);
    }
    if jumped {
        let lost = gap_row(room.end + 1, since, true);
        room.add_rows(vec![lost])?;
    }
    let seen_to = since.min(room.end);
    raise(&mut room.seats[me]["cursor"], "acked_seq", seen_to);
    Ok(())
}

fn keep(w: &Writer, me: &str, room: &str, page: &Value) -> Answer<i64> {
    if page["key"] != format!("~{me}") {
        return Err(refuse("not_yours"));
    }
    let since = count(&page["since"]).ok_or_else(|| refuse("bad_request"))?;
    let last = count(&page["last_seq"]).ok_or_else(|| refuse("bad_request"))?;
    let batch = json!({"since": since, "seen_from": 0, "last_seq": page["last_seq"], "full": page["full"], "views": one_view(me, &page["messages"])});
    let mut room = w.ledger.room(&kept_under(room), Access::Make)?;
    let got = read_page(&room.id, &batch)?;
    if room.seats_lost && !room.hot.iter().all(only_people_saw) {
        return Err(refuse("broken_state"));
    }
    let bridged = !room.partners().is_empty();
    if room.kind.is_null() {
        room.kind = json!(if room.id.starts_with("dm-") { "dm" } else { "group" });
    }
    seat_from(&mut room, me, since, bridged)?;
    if room.end > since {
        fill(&mut room, me, &got, &batch)?;
    }
    if !bridged {
        take(&mut room, got, &batch)?;
    }
    if page["seen"] == true {
        let read_to = room.hot.iter().filter(|r| is_msg(r) && r["per"].get(me).is_some()).map(seq_of).next_back().unwrap_or(0);
        raise(&mut room.seats[me], "read_seq", read_to);
    }
    room.settle(me)?;
    room.save()?;
    Ok(if bridged { last } else { room.end })
}

fn one_view(me: &str, messages: &Value) -> Value {
    Value::Object(Map::from_iter([(me.to_string(), messages.clone())]))
}

fn land(w: &Writer, me: &str, room: &str, messages: &Value) -> Answer<Option<i64>> {
    let mut room = match w.ledger.room(&kept_under(room), Access::Change) {
        Err(e) if e["error"] == "not_member" => return Ok(None),
        room => room?,
    };
    let last = messages.as_array().and_then(|m| m.iter().filter_map(|m| count(&m["seq"])).max());
    let (Some(last), Ok(_)) = (last, room.seat(me)) else { return Ok(None) };
    let bridged = !room.partners().is_empty();
    if bridged {
        let end = room.end;
        for m in messages.as_array().into_iter().flatten().filter(|m| (1..=end).contains(&number(&m["seq"]))) {
            let one = json!({"since": number(&m["seq"]) - 1, "last_seq": m["seq"], "views": one_view(me, &json!([m]))});
            let got = read_page(&room.id, &one)?;
            fill(&mut room, me, &got, &one)?;
        }
    } else {
        let batch = json!({"push": true, "last_seq": last, "views": one_view(me, messages)});
        let got = read_page(&room.id, &batch)?;
        take(&mut room, got, &batch)?;
    }
    room.settle(me)?;
    room.save()?;
    Ok(Some(if bridged { last } else { room.end }))
}

fn leave(w: &Writer, me: &str, room: &str) -> Answer<()> {
    let mut room = match w.ledger.room(&kept_under(room), Access::Change) {
        Err(e) if e["error"] == "not_member" => return Ok(()),
        room => room?,
    };
    let end = room.end;
    if let Some(seat) = room.seats.get_mut(me).filter(|s| s["left_at_seq"].is_null()) {
        seat["left_at_seq"] = json!(end);
    }
    room.save()
}

fn only_locks_left(ledger: &Ledger) -> bool {
    files_by_room(ledger, |name| !name.ends_with(".lock")).is_ok_and(|files| files.is_empty())
}

fn locked<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl ScreenBook {
    pub(crate) fn at(home: &Path) -> ScreenBook {
        ScreenBook { ledger: Ledger::at(home), swept: Mutex::default(), told_busy: Mutex::default(), told_stuck: Mutex::default(), top: Mutex::default(), tidied_at: Mutex::default() }
    }

    fn write<T>(&self, act: impl FnOnce(&Writer) -> Answer<T>) -> Answer<T> {
        let mut swept = locked(&self.swept);
        self.ledger.write_once(|w| {
            if !std::mem::replace(&mut *swept, true) {
                if let Err(e) = drop_half_written(&w.ledger) {
                    elog!("[ledger] a half-written file stayed: {}", e["error"]);
                }
            }
            act(w)
        })
    }

    fn kept(&self, done: Answer<Value>) -> Value {
        let busy = done.as_ref().is_err_and(|e| e["error"] == "not_writer");
        if busy && !std::mem::replace(&mut *locked(&self.told_busy), true) {
            elog!("[ledger] another program is writing here; the screen reads from the backend and keeps nothing until it stops");
        }
        if done.is_ok() {
            *locked(&self.told_busy) = false;
        }
        if busy { json!({"ok": true, "kept": false}) } else { flat(done) }
    }

    fn write_as<T>(&self, still_in: &dyn Fn() -> bool, act: impl FnOnce(&Writer) -> Answer<T>) -> Answer<T> {
        self.write(|w| {
            if !still_in() {
                return Err(refuse("signed_out"));
            }
            let done = act(w);
            if !still_in() {
                *locked(&self.top) = None;
                passed(ledger_forget(&w.ledger))?;
                return Err(refuse("signed_out"));
            }
            done
        })
    }

    pub(crate) fn read(&self, me: &str, room: &str, range: &Value) -> Value {
        let past_top = locked(&self.top).as_ref().is_some_and(|t| t.is(me, room) && count(&range["from"]).is_some_and(|from| from > t.seen));
        if past_top {
            return none_held();
        }
        flat(read(&self.ledger, me, room, range))
    }

    pub(crate) fn take(&self, still_in: &dyn Fn() -> bool, me: &str, room: &str, page: &Value) -> Value {
        self.kept(self.write_as(still_in, |w| {
            let nothing_new = page["messages"].as_array().is_some_and(|m| m.is_empty());
            let known = locked(&self.top).as_ref().is_some_and(|t| t.is(me, room) && page["last_seq"] == t.seen && page["since"] == t.seen);
            if !(nothing_new && known) {
                *locked(&self.top) = None;
                let seen = keep(w, me, room, page)?;
                *locked(&self.top) = Some(Top { who: me.into(), room: room.into(), seen });
            }
            Ok(json!({"ok": true}))
        }))
    }

    pub(crate) fn land(&self, still_in: &dyn Fn() -> bool, me: &str, room: &str, messages: &Value) -> Value {
        self.kept(self.write_as(still_in, |w| {
            let seen = land(w, me, room, messages)?;
            if let (Some(seen), Some(top)) = (seen, locked(&self.top).as_mut().filter(|t| t.is(me, room))) {
                top.seen = seen;
            }
            Ok(json!({"ok": true}))
        }))
    }

    pub(crate) fn leave(&self, me: &str, room: &str) -> Value {
        self.kept(self.write(|w| {
            *locked(&self.top) = None;
            leave(w, me, room).map(|()| json!({"ok": true}))
        }))
    }

    pub(crate) fn tidy_daily(&self, now: i64) {
        let due = locked(&self.tidied_at).is_none_or(|at| !(0..DAY_MS).contains(&(now - at)));
        if !due || only_locks_left(&self.ledger) {
            return;
        }
        *locked(&self.tidied_at) = Some(now);
        if let Err(e) = self.tidy(now).or_else(|e| if e["error"] == "not_writer" { Ok(()) } else { Err(e) }) {
            elog!("[ledger] daily tidy failed: {}", e["error"]);
        }
    }

    fn tidy(&self, now: i64) -> Answer<()> {
        let mut stuck = Map::new();
        for id in self.ledger.rooms()? {
            let done = self.write(|w| passed(ledger_trim(w, &kept_under(&id), now)));
            if let Err(e) = done {
                stuck.insert(id, e["error"].clone());
            }
        }
        let purged = self.write(|w| passed(ledger_purge(w, now)))?;
        stuck.extend(purged["broken"].as_object().cloned().unwrap_or_default());
        if !stuck.is_empty() {
            elog!("[ledger] daily tidy left some rooms alone: {}", json!(stuck));
        }
        Ok(())
    }

    pub(crate) fn wipe_if_removed(&self, relay: &Relay) {
        if !relay.device_removed() || (only_locks_left(&self.ledger) && left_behind(&self.ledger).is_none_or(|old| only_locks_left(&old))) {
            return;
        }
        let wiped = self.write(|w| {
            *locked(&self.top) = None;
            passed(ledger_wipe(w))
        });
        match wiped {
            Ok(_) => elog!("[ledger] this device was removed from the account; its messages were cleared"),
            Err(_) if std::mem::replace(&mut *locked(&self.told_stuck), true) => {}
            Err(e) => elog!("[ledger] this device was removed from the account, but its messages could not be cleared yet: {e}"),
        }
    }
}
