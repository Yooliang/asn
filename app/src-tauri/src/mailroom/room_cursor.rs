use serde_json::{json, Value};

pub(crate) const ROOM_ACK_MAX: usize = 100;
#[cfg(test)]
pub(crate) const ROOM_PENDING_MAX: i64 = 50;
const MAX_SAFE: i64 = 9_007_199_254_740_991;

pub(crate) type Ranges = Vec<(i64, i64)>;

struct Cursor {
    delivered_seq: i64,
    acked_seq: i64,
    acked_ahead: Ranges,
}

struct Room {
    last_seq: i64,
    todo: Ranges,
    all: Ranges,
}

pub(crate) fn bad() -> Value {
    json!({"error": "bad_request"})
}

fn int(v: &Value) -> Option<i64> {
    let n = match v.as_i64() {
        Some(n) => n,
        None => {
            let f = v.as_f64()?;
            if f.fract() != 0.0 || f.abs() > MAX_SAFE as f64 {
                return None;
            }
            f as i64
        }
    };
    (-MAX_SAFE..=MAX_SAFE).contains(&n).then_some(n)
}

fn seq(v: &Value) -> Option<i64> {
    int(v).filter(|n| *n >= 0)
}

pub(crate) fn norm(ranges: impl IntoIterator<Item = (i64, i64)>) -> Ranges {
    let mut sorted: Ranges = ranges.into_iter().filter(|(lo, hi)| lo <= hi).collect();
    sorted.sort();
    let mut out: Ranges = Vec::new();
    for (lo, hi) in sorted {
        match out.last_mut() {
            Some(last) if lo <= last.1 + 1 => last.1 = last.1.max(hi),
            _ => out.push((lo, hi)),
        }
    }
    out
}

pub(crate) fn clip(ranges: &[(i64, i64)], lo: i64, hi: i64) -> Ranges {
    norm(ranges.iter().map(|(a, b)| ((*a).max(lo), (*b).min(hi))))
}

fn has(ranges: &[(i64, i64)], seq: i64) -> bool {
    ranges.iter().any(|(lo, hi)| seq >= *lo && seq <= *hi)
}

fn minus(ranges: &[(i64, i64)], cut: &[(i64, i64)]) -> Ranges {
    let mut out = Vec::new();
    for &(lo, hi) in ranges {
        let mut from = lo;
        for &(a, b) in cut {
            if b < from || a > hi {
                continue;
            }
            if a > from {
                out.push((from, a - 1));
            }
            from = from.max(b + 1);
            if from > hi {
                break;
            }
        }
        if from <= hi {
            out.push((from, hi));
        }
    }
    out
}

pub(crate) fn read_ranges(v: &Value) -> Option<Ranges> {
    if v.is_null() {
        return Some(Vec::new());
    }
    v.as_array()?.iter().map(|r| {
        let pair = r.as_array().filter(|p| p.len() == 2)?;
        let (lo, hi) = (seq(&pair[0])?, seq(&pair[1])?);
        (lo <= hi).then_some((lo, hi))
    }).collect()
}

fn read_cursor(v: &Value) -> Option<Cursor> {
    if !v["acked_ahead"].is_array() {
        return None;
    }
    Some(Cursor { delivered_seq: seq(&v["delivered_seq"])?, acked_seq: seq(&v["acked_seq"])?, acked_ahead: norm(read_ranges(&v["acked_ahead"])?) })
}

fn read_room(v: &Value) -> Option<Room> {
    let last_seq = seq(&v["last_seq"])?;
    let todo = read_ranges(&v["todo"])?;
    let other = read_ranges(&v["other"])?;
    let all = norm(todo.iter().chain(other.iter()).copied());
    Some(Room { last_seq, todo: norm(todo), all })
}

fn read_both(cursor: &Value, room: &Value) -> Option<(Cursor, Room)> {
    let (c, r) = (read_cursor(cursor)?, read_room(room)?);
    let top = c.acked_ahead.last().map_or(-1, |x| x.1);
    (c.acked_seq <= r.last_seq && top <= r.last_seq).then_some((c, r))
}

pub(crate) fn ranges_json(ranges: &[(i64, i64)]) -> Value {
    Value::Array(ranges.iter().map(|(lo, hi)| json!([lo, hi])).collect())
}

fn advance(c: &Cursor, r: &Room, newly_handled: Ranges, delivered: Option<i64>) -> Value {
    let last = r.last_seq;
    let mut joined = c.acked_ahead.clone();
    joined.extend(newly_handled);
    let mut handled = clip(&joined, 0, last);
    handled.push((0, c.acked_seq));
    let handled = norm(handled);
    let open = minus(&clip(&r.todo, c.acked_seq + 1, last), &handled);
    let acked = c.acked_seq.max(open.first().map_or(last, |x| x.0 - 1));
    let ahead = clip(&handled, acked + 1, MAX_SAFE);
    let ahead_top = ahead.last().map_or(-1, |x| x.1);
    let delivered_seq = c.delivered_seq.max(delivered.map_or(-1, |d| d.min(last))).max(acked).max(ahead_top);
    let acked_moved = acked != c.acked_seq || ahead != c.acked_ahead;
    json!({
        "ok": true,
        "cursor": {"delivered_seq": delivered_seq, "acked_seq": acked, "acked_ahead": ranges_json(&ahead)},
        "moved": {"acked": acked_moved, "delivered": delivered_seq > c.delivered_seq},
    })
}

pub(crate) fn room_cursor_step(cursor: &Value, room: &Value, event: &Value) -> Value {
    let Some((c, r)) = read_both(cursor, room) else { return bad() };
    match event["t"].as_str() {
        Some("delivered") => match seq(&event["upto"]) {
            Some(upto) => advance(&c, &r, Vec::new(), Some(upto)),
            None => bad(),
        },
        Some("ack") => {
            let (seqs, upto) = (&event["seqs"], &event["upto"]);
            if seqs.is_null() && upto.is_null() {
                return bad();
            }
            let list: Option<Vec<i64>> = if seqs.is_null() {
                Some(Vec::new())
            } else {
                seqs.as_array().filter(|a| a.len() <= ROOM_ACK_MAX).and_then(|a| a.iter().map(int).collect())
            };
            let upto = if upto.is_null() { Some(0) } else { seq(upto) };
            let (Some(list), Some(upto)) = (list, upto) else { return bad() };
            let mut newly_handled: Ranges = list.into_iter().filter(|s| has(&r.all, *s)).map(|s| (s, s)).collect();
            if upto > 0 {
                newly_handled.push((1, upto));
            }
            advance(&c, &r, newly_handled, None)
        }
        _ => bad(),
    }
}

#[cfg(test)]
pub(crate) fn room_cursor_pending(cursor: &Value, room: &Value, limit: &Value) -> Value {
    let Some((c, r)) = read_both(cursor, room) else { return bad() };
    let n = int(limit).unwrap_or(ROOM_PENDING_MAX).clamp(1, ROOM_PENDING_MAX) as usize;
    let seqs: Vec<i64> = minus(&clip(&r.todo, c.acked_seq + 1, MAX_SAFE), &c.acked_ahead).into_iter().flat_map(|(lo, hi)| lo..=hi).take(n).collect();
    json!({"ok": true, "seqs": seqs})
}
