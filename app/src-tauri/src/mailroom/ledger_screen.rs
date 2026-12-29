use super::inbox_ledger::{count, gap_row, is_msg, seq_of, text};
use super::ledger_cloud::{fill, new_seat, raise, read_page, take};
use super::ledger_desk::ledger_read;
use super::ledger_files::{flat, number, passed, refuse, Access, Answer, Ledger, Room, Writer};
use super::ledger_upkeep::{ledger_forget, ledger_purge, ledger_trim, ledger_wipe};
use crate::relay::Relay;
use serde_json::{json, Map, Value};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

const DAY_MS: i64 = 86_400_000;
const READ_MAX: i64 = 2_000;

#[derive(Default)]
struct Held {
    writer: Option<Writer>,
    top: Option<(String, String, i64)>,
    tidied_at: Option<i64>,
}

pub(crate) struct ScreenBook {
    ledger: Ledger,
    held: Mutex<Held>,
}

pub(crate) fn person_of(token: Option<&str>) -> Option<String> {
    use base64::Engine;
    let body = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(token?.split('.').nth(1)?.trim_end_matches('=')).ok()?;
    let id = serde_json::from_slice::<Value>(&body).ok()?["sub"].as_str()?.to_lowercase();
    crate::attach::is_uuid(&id).then(|| format!("u:{id}"))
}

pub(crate) fn signed_for(mut answer: Value, token: Option<&str>) -> Value {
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
    let end = match ledger.room(&kept_under(room), Access::Look) {
        Err(e) if e["error"] == "not_member" => return Ok(none_held()),
        room => room?.end,
    };
    let (Some(asked), Some(to)) = (count(&range["from"]), count(&range["to"])) else { return Err(refuse("bad_request")) };
    let from = asked.max(to.min(end) - READ_MAX + 1);
    let got = match passed(ledger_read(ledger, &kept_under(room), me, &json!({"from": from, "to": to}))) {
        Err(e) if e["error"] == "not_member" => return Ok(none_held()),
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

fn sit(room: &mut Room, me: &str, since: i64) -> Answer<()> {
    let jumped = room.end > 0 && since > room.end;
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
        raise(&mut room.seats[me]["cursor"], "acked_seq", since);
    }
    Ok(())
}

fn keep(w: &Writer, me: &str, room: &str, page: &Value) -> Answer<i64> {
    if page["key"] != format!("~{me}") {
        return Err(refuse("not_yours"));
    }
    let since = count(&page["since"]).ok_or_else(|| refuse("bad_request"))?;
    let batch = json!({"since": since, "seen_from": 0, "last_seq": page["last_seq"], "full": page["full"], "views": one_view(me, &page["messages"])});
    let mut room = w.ledger.room(&kept_under(room), Access::Make)?;
    let got = read_page(&room.id, &batch)?;
    room.kind = json!(if room.id.starts_with("dm-") { "dm" } else { "group" });
    sit(&mut room, me, since)?;
    if room.end > since {
        fill(&mut room, me, &got, &batch)?;
    }
    take(&mut room, got, &batch)?;
    if page["seen"] == true {
        let read_to = room.hot.iter().filter(|r| is_msg(r)).map(seq_of).next_back().unwrap_or(0);
        raise(&mut room.seats[me], "read_seq", read_to);
    }
    room.settle(me)?;
    room.save()?;
    Ok(room.end)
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
    let batch = json!({"push": true, "last_seq": last, "views": one_view(me, messages)});
    let got = read_page(&room.id, &batch)?;
    take(&mut room, got, &batch)?;
    room.settle(me)?;
    room.save()?;
    Ok(Some(room.end))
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

fn tidy(w: &Writer, now: i64) -> Answer<Value> {
    let mut stuck = Map::new();
    for id in w.ledger.rooms()? {
        let done = ledger_trim(w, &kept_under(&id), now);
        if let Some(code) = text(&done["error"]) {
            stuck.insert(id, json!(code));
        }
    }
    let purged = passed(ledger_purge(w, now))?;
    stuck.extend(purged["broken"].as_object().cloned().unwrap_or_default());
    Ok(json!({"ok": true, "stuck": stuck}))
}

impl ScreenBook {
    pub(crate) fn at(home: &Path) -> ScreenBook {
        ScreenBook { ledger: Ledger::at(home), held: Mutex::default() }
    }

    fn held(&self) -> MutexGuard<'_, Held> {
        self.held.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn write<T>(&self, act: impl FnOnce(&Writer, &mut Option<(String, String, i64)>) -> Answer<T>) -> Answer<T> {
        let Held { writer, top, .. } = &mut *self.held();
        if writer.is_none() {
            *writer = Some(self.ledger.writer()?);
        }
        writer.as_ref().map_or_else(|| Err(refuse("not_writer")), |w| act(w, top))
    }

    pub(crate) fn read(&self, me: &str, room: &str, range: &Value) -> Value {
        let past_top = self.held().top.as_ref().is_some_and(|(who, id, end)| who == me && id == room && count(&range["from"]).is_some_and(|from| from > *end));
        if past_top {
            return none_held();
        }
        flat(read(&self.ledger, me, room, range))
    }

    pub(crate) fn take(&self, me: &str, room: &str, page: &Value, now: i64) -> Value {
        let done = self.write(|w, top| {
            let nothing_new = page["messages"].as_array().is_some_and(|m| m.is_empty());
            let known = top.as_ref().is_some_and(|(who, id, end)| who == me && id == room && page["last_seq"] == *end && page["since"] == *end);
            if !(nothing_new && known) {
                *top = None;
                *top = Some((me.into(), room.into(), keep(w, me, room, page)?));
            }
            Ok(json!({"ok": true}))
        });
        self.tidy_daily(now);
        flat(done)
    }

    pub(crate) fn land(&self, me: &str, room: &str, messages: &Value) -> Value {
        flat(self.write(|w, top| {
            let end = land(w, me, room, messages)?;
            if let (Some(end), Some((who, id, at))) = (end, top.as_mut()) {
                if who == me && id == room {
                    *at = end;
                }
            }
            Ok(json!({"ok": true, "landed": end.is_some()}))
        }))
    }

    pub(crate) fn leave(&self, me: &str, room: &str) -> Value {
        flat(self.write(|w, top| {
            *top = None;
            leave(w, me, room).map(|()| json!({"ok": true}))
        }))
    }

    pub(crate) fn forget(&self) -> Value {
        self.held().top = None;
        ledger_forget(&self.ledger)
    }

    pub(crate) fn tidy_daily(&self, now: i64) {
        let due = self.held().tidied_at.is_none_or(|at| !(0..DAY_MS).contains(&(now - at)));
        if !due || !self.ledger.root.join("rooms").exists() {
            return;
        }
        self.held().tidied_at = Some(now);
        match self.write(|w, _| tidy(w, now)) {
            Ok(done) if done["stuck"].as_object().is_none_or(Map::is_empty) => {}
            Ok(done) => elog!("[ledger] daily tidy left some rooms alone: {}", done["stuck"]),
            Err(e) => elog!("[ledger] daily tidy failed: {}", e["error"]),
        }
    }

    pub(crate) fn wipe_if_removed(&self, relay: &Relay) {
        if !relay.device_removed() || self.ledger.rooms().is_ok_and(|r| r.is_empty()) {
            return;
        }
        let wiped = self.write(|w, top| {
            *top = None;
            passed(ledger_wipe(w))
        });
        elog!("[ledger] this device was removed from the account; its messages were cleared: {}", wiped.unwrap_or_else(|e| e));
    }
}
