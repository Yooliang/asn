use super::{InboxStore, MailApi};
use crate::bridge::core::room_msgs::{first_cursor, ROOM_PAGE, ROOM_PAGES};
use crate::bridge::room_seats::{members_of, Seats};
use crate::bridge::rooms::{member_window, wake_hold, Cursors};
use crate::cli::caller::http_status;
use crate::partner::id::PartnerId;
use crate::relay::encode_component;
use serde_json::{json, Value};

const KEEP: [&str; 10] = ["from", "from_name", "from_label", "from_display_label", "relation", "from_note", "from_ask_cards", "from_exec_cards", "card_request", "wake"];

pub struct Read {
    pub cursors: Cursors,
    pub seats: Seats,
    pub more: bool,
}

impl Read {
    pub fn load(dir: &std::path::Path, log: &(dyn Fn(&str) + Sync)) -> Read {
        let (seats, note) = Seats::load(dir);
        if let Some(n) = note {
            log(&n);
        }
        Read { cursors: Cursors::load(dir), seats, more: false }
    }
}

pub(super) fn record_of(room: &Value, (id, member): (&str, &str), msg: &Value, received_at: &str) -> Value {
    let text = |v: &Value, k: &str| v.get(k).cloned().unwrap_or(Value::Null);
    let window = member_window(member);
    let mut r = super::record_of(msg, received_at);
    r["id"] = json!(id);
    r["room"] = text(room, "id");
    r["room_name"] = text(room, "name");
    r["seq"] = text(msg, "seq");
    r["from_node"] = text(msg, "from");
    r["from_agent"] = text(msg, "from_name");
    r["to_agent"] = if window.is_empty() { Value::Null } else { json!(window) };
    r["created_at"] = text(msg, "at");
    for k in KEEP {
        if let Some(v) = msg.get(k).filter(|v| !v.is_null()) {
            r[k] = v.clone();
        }
    }
    r
}

fn seq_of(v: &Value) -> u64 {
    v.get("seq").and_then(Value::as_u64).unwrap_or(0)
}

pub async fn pull<A: MailApi>(api: &A, store: &mut InboxStore, read: &mut Read, who: &(dyn Fn(&str) -> Option<PartnerId> + Sync), now: u64, now_iso: &(dyn Fn() -> String + Sync), log: &(dyn Fn(&str) + Sync)) -> Result<usize, String> {
    read.more = false;
    let list = match api.call("room_list", None).await {
        Err(e) if matches!(http_status(&e), Some(403 | 404)) => return Ok(0),
        r => r?,
    };
    store.follow_book(api, &list, now, log).await;
    let (mut stored, mut failed) = (0, None);
    for room in list.get("rooms").and_then(Value::as_array).into_iter().flatten() {
        let Some(id) = room.get("id").and_then(Value::as_str) else { continue };
        let here: Vec<(String, PartnerId)> = members_of(room).into_iter().filter_map(|m| Some((m.clone(), who(&member_window(&m))?))).collect();
        if let Err(e) = read.seats.settle(room, &here, &mut read.cursors, now) {
            log(&format!("rooms seats save failed: {e}"));
        }
        if store.book_group(api, room, &mut read.cursors, now, log).await {
            continue;
        }
        for mine in room.get("mine").and_then(Value::as_array).into_iter().flatten() {
            let Some(member) = mine.get("member").and_then(Value::as_str) else { continue };
            match pull_member(api, store, read, (room, id, mine, member), now, now_iso, log).await {
                Ok(n) => stored += n,
                Err(e) => failed = failed.or(Some(format!("room={id} member={member}: {e}"))),
            }
        }
    }
    store.close_book(api, now, log).await;
    failed.map_or(Ok(stored), Err)
}

async fn pull_member<A: MailApi>(
    api: &A,
    store: &mut InboxStore,
    Read { cursors, seats, more: left }: &mut Read,
    (room, id, mine, member): (&Value, &str, &Value, &str),
    now: u64,
    now_iso: &(dyn Fn() -> String + Sync),
    log: &(dyn Fn(&str) + Sync),
) -> Result<usize, String> {
    let key = Cursors::key(id, member);
    let save = |cursors: &mut Cursors, v: u64| {
        if let Err(e) = cursors.set(&key, v) {
            log(&format!("rooms cursor save failed: {e}"));
        }
    };
    let last = room.get("last_seq").and_then(Value::as_u64).unwrap_or(0);
    let mut cur = cursors.get(&key).unwrap_or_else(|| first_cursor(room, mine, now));
    save(cursors, cur);
    let window = member_window(member);
    let as_agent = if window.is_empty() { String::new() } else { format!("&as_agent={}", encode_component(&window)) };
    let mut stored = 0;
    for _ in 0..ROOM_PAGES {
        if last <= cur {
            break;
        }
        let page = api.call(&format!("room_read&room={}{as_agent}&since={cur}&limit={ROOM_PAGE}", encode_component(id)), None).await?;
        let mut msgs: Vec<&Value> = page.get("messages").and_then(Value::as_array).into_iter().flatten().filter(|m| seq_of(m) > cur).collect();
        msgs.sort_by_key(|m| seq_of(m));
        for m in &msgs {
            let mail = seats.mail_id(id, seq_of(m), member);
            if m.get("for_me").and_then(Value::as_bool) == Some(true) && !wake_hold(m) && !store.has(&mail) && store.elsewhere(&mail).await.is_none() {
                if let Err(e) = store.append(&mail, &record_of(room, (&mail, member), m, &now_iso())) {
                    save(cursors, cur);
                    return Err(format!("#{} inbox write failed: {e}", seq_of(m)));
                }
                log(&format!("room={id} #{} member={member}: stored id={mail}", seq_of(m)));
                stored += 1;
            }
            cur = seq_of(m);
        }
        let more = msgs.len() >= ROOM_PAGE;
        if !more {
            cur = cur.max(page.get("last_seq").and_then(Value::as_u64).unwrap_or(0));
        }
        save(cursors, cur);
        if !more {
            return Ok(stored);
        }
    }
    *left |= last > cur;
    Ok(stored)
}
