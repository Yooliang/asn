use super::inbox_ledger::{count, is_msg, seq_of, text};
use super::ledger_files::{flat, number, refuse, Access, Answer, Ledger, Room};
use icu_normalizer::ComposingNormalizerBorrowed;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::LazyLock;

pub(crate) const LIMIT: usize = 50;
pub(crate) const PER_ROOM: usize = 20;
const BEFORE: usize = 12;
const AFTER: usize = 48;

static PIECE: LazyLock<Regex> = LazyLock::new(|| {
    let whole = r"(?s:.)[\p{M}\u{FF9E}\u{FF9F}\u{1160}-\u{11FF}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]*";
    Regex::new(&format!(r"[\s\u{{FEFF}}--\u{{85}}]+|[\u{{1F1E6}}-\u{{1F1FF}}]{{2}}|{whole}(?:\u{{200D}}{whole})*")).expect("fixed pattern")
});

const UNCHANGED_HAN: std::ops::Range<u32> = 0x4e00..0xa000;

fn is_blank(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

fn fold(piece: &str) -> String {
    let mut chars = piece.chars();
    if let (Some(only), None) = (chars.next(), chars.next()) {
        if only.is_ascii_digit() || only.is_ascii_lowercase() || (UNCHANGED_HAN.contains(&u32::from(only)) && only != '臺') {
            return only.into();
        }
    }
    let even = ComposingNormalizerBorrowed::new_nfkc().normalize(piece);
    even.chars().filter(|c| !is_blank(*c)).collect::<String>().to_lowercase().replace('臺', "台")
}

pub(crate) fn needle(query: &str) -> String {
    PIECE.find_iter(query).map(|p| fold(p.as_str())).collect()
}

fn spoken(pieces: &[&str]) -> String {
    pieces.iter().map(|p| if p.starts_with(is_blank) { " " } else { p }).collect()
}

fn find(body: &str, needle: &str) -> Option<Value> {
    if needle.is_empty() {
        return None;
    }
    let pieces: Vec<&str> = PIECE.find_iter(body).map(|p| p.as_str()).collect();
    let (mut even, mut ends) = (String::new(), Vec::with_capacity(pieces.len()));
    for piece in &pieces {
        even.push_str(&fold(piece));
        ends.push(even.len());
    }
    let from = even.find(needle)?;
    let to = from + needle.len();
    let first = ends.partition_point(|end| *end <= from);
    let last = ends.partition_point(|end| *end < to);
    let (low, high) = (first.saturating_sub(BEFORE), (last + 1 + AFTER).min(pieces.len()));
    Some(json!({
        "before": spoken(&pieces[low..first]).trim_start(), "hit": spoken(&pieces[first..=last]), "after": spoken(&pieces[last + 1..high]).trim_end(),
        "cut_before": low > 0, "cut_after": high < pieces.len(),
    }))
}

#[cfg(test)]
pub(crate) fn ledger_match(input: &Value) -> Value {
    let (Some(body), Some(query)) = (input["text"].as_str(), input["query"].as_str()) else { return refuse("bad_request") };
    json!({"ok": true, "found": find(body, &needle(query))})
}

pub(crate) fn ledger_top(input: &Value) -> Value {
    let good = |h: &Value| text(&h["room"]).is_some() && count(&h["seq"]).is_some() && count(&h["at_ms"]).is_some();
    let (Some(hits), Some(limit)) = (input["hits"].as_array().filter(|hits| hits.iter().all(good)), count(&input["limit"])) else { return refuse("bad_request") };
    let mut sorted: Vec<&Value> = hits.iter().collect();
    sorted.sort_by_key(|h| (-number(&h["at_ms"]), h["room"].as_str().unwrap_or_default(), -number(&h["seq"])));
    let mut taken: BTreeMap<&str, usize> = BTreeMap::new();
    let mut top: Vec<&Value> = Vec::new();
    for hit in sorted {
        let of_room = taken.entry(hit["room"].as_str().unwrap_or_default()).or_default();
        if *of_room < PER_ROOM && (top.len() as i64) < limit {
            *of_room += 1;
            top.push(hit);
        }
    }
    json!({"ok": true, "more": top.len() < hits.len(), "hits": top})
}

pub(crate) fn ledger_search(ledger: &Ledger, member: &str, query: &str, limit: usize) -> Value {
    flat(search(ledger, member, query, limit))
}

fn search(ledger: &Ledger, member: &str, query: &str, limit: usize) -> Answer<Value> {
    let ids = ledger.rooms()?;
    if ids.is_empty() {
        return Err(refuse("no_ledger"));
    }
    let needle = needle(query);
    let (mut hits, mut mine, mut unread) = (Vec::new(), 0, 0);
    for id in &ids {
        match room_hits(ledger, id, member, &needle) {
            Ok(found) => {
                mine += 1;
                hits.extend(found);
                if needle.is_empty() {
                    break;
                }
            }
            Err(e) if e["error"] == "not_member" => {}
            Err(_) => unread += 1,
        }
    }
    if mine + unread == 0 {
        return Err(refuse("not_member"));
    }
    let mut got = ledger_top(&json!({"hits": hits, "limit": limit}));
    got["unread"] = json!(unread);
    Ok(got)
}

fn room_hits(ledger: &Ledger, id: &str, member: &str, needle: &str) -> Answer<Vec<Value>> {
    let room = ledger.room(&json!({"room": id}), Access::Look)?;
    let visible = number(&room.seat(member)?["visible_from_seq"]);
    let mut hits = Vec::new();
    if needle.is_empty() {
        return Ok(hits);
    }
    each_newest(&room, visible, |row| {
        if let Some(mut hit) = find(row["msg"]["body"].as_str().unwrap_or_default(), needle) {
            for key in ["from", "from_node", "from_name", "from_label", "from_display_label", "from_kind", "legacy_id"] {
                hit[key] = row["msg"][key].clone();
            }
            hit["mine"] = json!(is_self(&row["msg"], member));
            (hit["room"], hit["kind"], hit["seq"], hit["at_ms"]) = (json!(id), room.kind.clone(), row["seq"].clone(), row["at_ms"].clone());
            hits.push(hit);
        }
        hits.len() <= PER_ROOM
    })?;
    if room.kind == "pair" && !hits.is_empty() {
        let mut peer = Value::Null;
        each_newest(&room, visible, |row| {
            let msg = &row["msg"];
            if !is_self(msg, member) {
                peer = json!({"id": msg["from"], "node": msg["from_node"], "name": msg["from_name"]});
            }
            peer.is_null()
        })?;
        hits.iter_mut().for_each(|hit| hit["peer"] = peer.clone());
    }
    Ok(hits)
}

fn is_self(msg: &Value, member: &str) -> bool {
    msg["from"].as_str().is_some_and(|from| from.strip_prefix('~').unwrap_or(from) == member)
}

fn each_newest(room: &Room, visible: i64, mut take: impl FnMut(&Value) -> bool) -> Answer<()> {
    let mut all = |rows: &[Value]| {
        let said = |r: &&Value| is_msg(r) && seq_of(r) > visible && r["msg"]["from_kind"] != "system" && r["msg"]["sys_topic"].is_null();
        rows.iter().rev().filter(said).all(&mut take)
    };
    if !all(&room.hot) {
        return Ok(());
    }
    for span in room.archives.iter().rev().filter(|a| a.to > visible) {
        if !all(&room.archive_rows(span)?) {
            return Ok(());
        }
    }
    Ok(())
}
