use super::caller::{backend, http_status, Caller};
use super::ledger_cmd::member_of;
use super::who::{who_rows, WhoRow};
use super::{Fail, Io, R};
use crate::i18n;
use crate::identity::valid_id;
use crate::relay::{valid_pair_room, valid_partner_id, Relay};
use serde_json::{json, Value};

const LANG: &str = "zh-Hant";

pub(super) fn listed_member(members: &Value, node: &str, me: &Caller) -> String {
    if me.partner_id.is_some() {
        return member_of(node, me, me.partner_id.as_ref());
    }
    let mine = format!("{node}/{}", me.name);
    let id = who_rows(members, node, "").into_iter().find(|r| r.address == mine).and_then(|r| r.partner_id);
    id.map_or_else(|| member_of(node, me, None), |id| format!("p:{id}"))
}

pub(super) async fn my_member(rl: &Relay, node: &str, me: &Caller, io: &mut Io<'_>) -> String {
    if me.partner_id.is_some() {
        return member_of(node, me, me.partner_id.as_ref());
    }
    match rl.list().await {
        Ok(got) => listed_member(&got["members"], node, me),
        Err(e) => {
            elog!("asn-cli room: member list not readable, one-to-one rooms may be missing: {e}");
            io.errln(&i18n::text(LANG, "who.rooms_unread", &[]));
            member_of(node, me, None)
        }
    }
}

pub(super) async fn show(rl: &Relay, me: &Caller, room: &str, a: &super::room::Args, cmd: Option<&str>, io: &mut Io<'_>) -> R<i32> {
    let mut ask = json!({ "room": room, "as_agent": me.name, "mark": false, "limit": a.last.unwrap_or(20) });
    match a.since {
        Some(since) => (ask["since"], ask["limit"]) = (json!(since), json!(super::room::MAX_LAST)),
        None => ask["tail"] = json!(true),
    }
    let got = rl.api("room_read", Some(ask)).await.map_err(|e| match http_status(&e) {
        Some(403 | 404) => {
            elog!("asn-cli room: {room} not readable: {e}");
            Fail::new(3, i18n::text(LANG, "room.pair_not_mine", &[]))
        }
        _ => backend(e),
    })?;
    let msgs = got["messages"].as_array().cloned().unwrap_or_default();
    if a.json {
        msgs.iter().for_each(|m| io.outln(&super::room::json_line(m, cmd)));
        return Ok(0);
    }
    let seq = |m: Option<&Value>| m.and_then(|m| m["seq"].as_u64()).unwrap_or(0).to_string();
    io.outln(&i18n::text(LANG, "room.pair_head", &[("who", &label(&got["peer"])), ("room", room), ("from", &seq(msgs.first())), ("to", &seq(msgs.last())), ("all", &got["last_seq"].as_u64().unwrap_or(0).to_string())]));
    msgs.iter().for_each(|m| io.outln(&super::room::format_message(m, cmd)));
    if msgs.is_empty() {
        io.outln(&i18n::text(LANG, "room.pair_empty", &[]));
    }
    Ok(0)
}

pub(super) fn mine<'a>(list: &'a Value, member: &'a str) -> impl Iterator<Item = &'a Value> {
    list["pairs"].as_array().into_iter().flatten().filter(move |p| p["key"] == member)
}

pub(super) fn is_with(pair: &Value, row: &WhoRow) -> bool {
    let peer = &pair["peer"];
    peer["key"] == format!("n:{}", row.address).as_str() || row.partner_id.as_deref().is_some_and(|id| peer["partner_id"] == id)
}

fn label(peer: &Value) -> String {
    let who = peer["name"].as_str().unwrap_or("");
    match peer["node_name"].as_str().filter(|_| peer["kind"] != "human") {
        Some(device) => i18n::text(LANG, "room.pair_with_on", &[("who", who), ("device", device)]),
        None => i18n::text(LANG, "room.pair_with", &[("who", who)]),
    }
}

pub(super) fn as_group(pair: &Value, my_key: &str) -> Value {
    let peer = &pair["peer"];
    let speaker = if pair["last_from"] == pair["key"] { json!(i18n::text(LANG, "room.pair_me", &[])) } else { peer["name"].clone() };
    json!({ "id": pair["room"], "name": label(peer), "last_seq": pair["last_seq"], "last_body": pair["last_body"], "last_from_name": speaker, "last_from_kind": pair["last_from_kind"],
        "mine": [{ "member": my_key, "read_seq": pair["read_seq"], "unread": pair["unread"] }] })
}

fn unclear(key_words: String) -> Fail {
    Fail::new(1, format!("{key_words}\n{}", i18n::text(LANG, "room.open_usage", &[])))
}

fn ask_of(row: &WhoRow) -> Value {
    row.partner_id.as_ref().map_or_else(|| json!({ "node": row.node, "agent": row.name }), |id| json!({ "partner_id": id }))
}

async fn peer_of(rl: &Relay, want: &str) -> R<Value> {
    if want == "me" {
        return Ok(json!({ "person": true }));
    }
    if valid_partner_id(want) {
        return Ok(json!({ "partner_id": want }));
    }
    let (node, window) = want.split_once('/').map_or((want, None), |(node, window)| (node, Some(window.trim())));
    if !valid_id(node) || window == Some("") {
        return Err(unclear(i18n::text(LANG, "room.open_bad_peer", &[])));
    }
    if let Some(window) = window {
        return Ok(json!({ "node": node, "agent": window }));
    }
    let got = rl.list().await.map_err(backend)?;
    let there: Vec<WhoRow> = who_rows(&got["members"], node, "").into_iter().filter(|r| r.node == node).collect();
    match there.as_slice() {
        [] => Ok(json!({ "node": node })),
        [only] => Ok(ask_of(only)),
        many => {
            let all: Vec<&str> = many.iter().map(|r| r.address.as_str()).collect();
            Err(unclear(i18n::text(LANG, "room.open_many", &[("all", &all.join("、"))])))
        }
    }
}

async fn why_not(rl: &Relay, e: String) -> Fail {
    elog!("asn-cli room open: {e}");
    match http_status(&e) {
        Some(409) if e.contains("same_identity") => Fail::new(3, i18n::text(LANG, "room.open_self", &[])),
        Some(404) => match rl.api("room_list", None).await {
            Ok(list) if list["dm_rooms"] == true => Fail::new(3, i18n::text(LANG, "room.open_no_peer", &[])),
            Ok(_) => Fail::new(3, i18n::text(LANG, "room.open_not_yet", &[])),
            Err(e) => backend(e),
        },
        _ => backend(e),
    }
}

pub(super) fn wanted(argv: &[String]) -> R<Option<&str>> {
    let [sub, rest @ ..] = argv else { return Ok(None) };
    match rest {
        _ if sub != "open" => Ok(None),
        [help] if matches!(help.as_str(), "--help" | "-h") => Ok(Some("--help")),
        [one] if one.trim() == one && !one.starts_with('-') => Ok(Some(one)),
        _ => Err(Fail::new(1, i18n::text(LANG, "room.open_usage", &[]))),
    }
}

pub(super) async fn open(rl: &Relay, me: &Caller, want: &str, io: &mut Io<'_>) -> R<i32> {
    let ask = peer_of(rl, want).await?;
    io.outln(&opened(rl, me, ask).await?);
    Ok(0)
}

async fn opened(rl: &Relay, me: &Caller, mut ask: Value) -> R<String> {
    let owner_meant = ask["person"] == true;
    ask["from_agent"] = json!(me.name);
    let got = match rl.api("pair_open", Some(ask)).await {
        Ok(got) => got,
        Err(e) => return Err(why_not(rl, e).await),
    };
    if !owner_meant && got["peer"]["key"].as_str().is_some_and(|k| k.starts_with("u:")) {
        return Err(Fail::new(3, i18n::text(LANG, "room.open_owner", &[])));
    }
    got["room"].as_str().filter(|r| valid_pair_room(r)).map(String::from).ok_or_else(|| backend("pair_open answered without a room".into()))
}

pub(super) async fn open_only(rl: &Relay, me: &R<Caller>, rows: &mut [WhoRow], want: &str) -> R<()> {
    let is = |r: &WhoRow| [Some(&r.address), Some(&r.name), r.partner_id.as_ref()].into_iter().flatten().any(|s| s.eq_ignore_ascii_case(want));
    let (none, alone) = (rows.is_empty(), rows.len() == 1);
    let mut fits = rows.iter_mut().filter(|r| alone || is(r));
    let only = match (fits.next(), fits.next()) {
        (Some(only), None) => only,
        _ if none => return Ok(()),
        _ => return Err(Fail::new(1, i18n::text(LANG, "who.open_many", &[]))),
    };
    if only.room.is_none() {
        only.room = Some(opened(rl, me.as_ref().map_err(Clone::clone)?, ask_of(only)).await?);
    }
    Ok(())
}
