use super::caller::{backend, find_caller, http_status, identity, partner_for_reading, relay, Caller};
use super::env::Env;
use super::{Fail, Io, R};
use crate::i18n;
use crate::relay::{encode_component, valid_partner_id, Relay};
use serde_json::{json, Value};

const LANG: &str = "zh-Hant";

fn says(key: &str, args: &[(&str, &str)]) -> String {
    i18n::text(LANG, key, args)
}

pub(super) fn known_member(env: &Env, node: &str, me: &Caller) -> Option<String> {
    partner_for_reading(env, me).map(|p| super::ledger_cmd::member_of(node, me, Some(&p)))
}

pub(super) fn listed_member(members: &Value, node: &str, me: &Caller) -> String {
    let rows = super::who::who_rows(members, node, "");
    let id = rows.into_iter().find(|r| r.node == node && r.name == me.name).and_then(|r| r.partner_id);
    id.map_or_else(|| super::ledger_cmd::member_of(node, me, None), |id| format!("p:{id}"))
}

pub(super) async fn my_member(rl: &Relay, env: &Env, node: &str, me: &Caller, pairs: &Value) -> R<String> {
    if let Some(known) = known_member(env, node, me) {
        return Ok(known);
    }
    if pairs.as_array().is_none_or(Vec::is_empty) {
        return Ok(super::ledger_cmd::member_of(node, me, None));
    }
    Ok(listed_member(&rl.list().await.map_err(backend)?["members"], node, me))
}

pub(super) async fn show(rl: &Relay, me: &Caller, room: &str, a: &super::room::Args, cmd: Option<&str>, io: &mut Io<'_>) -> R<i32> {
    let which = a.since.map_or_else(|| format!("tail=1&limit={}", a.last.unwrap_or(20)), |since| format!("since={since}&limit=200"));
    let ask = format!("room_read&room={room}&as_agent={}&{which}&mark=0", encode_component(&me.name));
    let got = rl.api(&ask, None).await.map_err(|e| match http_status(&e) {
        Some(403 | 404) => Fail::new(3, says("room.pair_not_mine", &[])),
        _ => backend(e),
    })?;
    let msgs = got["messages"].as_array().cloned().unwrap_or_default();
    if a.json {
        msgs.iter().for_each(|m| io.outln(&super::room::json_line(m, cmd)));
        return Ok(0);
    }
    let seq = |m: Option<&Value>| m.and_then(|m| m["seq"].as_u64()).unwrap_or(0).to_string();
    io.outln(&says("room.pair_head", &[("who", &label(&got["peer"])), ("room", room), ("from", &seq(msgs.first())), ("to", &seq(msgs.last())), ("all", &got["last_seq"].as_u64().unwrap_or(0).to_string())]));
    msgs.iter().for_each(|m| io.outln(&super::room::format_message(m, cmd)));
    if msgs.is_empty() {
        io.outln(&says("room.pair_empty", &[]));
    }
    Ok(0)
}

pub(super) fn mine<'a>(list: &'a Value, member: &'a str) -> impl Iterator<Item = &'a Value> {
    list["pairs"].as_array().into_iter().flatten().filter(move |p| p["key"] == member)
}

pub(super) fn is_with(pair: &Value, node: &str, window: &str, partner: Option<&str>) -> bool {
    let peer = &pair["peer"];
    partner.map_or_else(|| peer["key"] == format!("n:{node}/{window}").as_str(), |id| peer["partner_id"] == id)
}

fn label(peer: &Value) -> String {
    let who = peer["name"].as_str().unwrap_or("");
    match peer["node_name"].as_str().filter(|_| peer["kind"] != "human") {
        Some(device) => says("room.pair_with_on", &[("who", who), ("device", device)]),
        None => says("room.pair_with", &[("who", who)]),
    }
}

pub(super) fn as_group(pair: &Value, my_key: &str) -> Value {
    let peer = &pair["peer"];
    let speaker = if pair["last_from"] == pair["key"] { json!(says("room.pair_me", &[])) } else { peer["name"].clone() };
    json!({ "id": pair["room"], "name": label(peer), "last_seq": pair["last_seq"], "last_body": pair["last_body"], "last_from_name": speaker, "last_from_kind": pair["last_from_kind"],
        "mine": [{ "member": my_key, "read_seq": pair["read_seq"] }] })
}

fn peer_of(want: &str) -> R<Value> {
    if want == "me" {
        return Ok(json!({ "person": true }));
    }
    if valid_partner_id(want) {
        return Ok(json!({ "partner_id": want }));
    }
    match want.split_once('/') {
        Some((node, window)) if !node.is_empty() && !window.trim().is_empty() => Ok(json!({ "node": node, "agent": window.trim() })),
        _ => Err(Fail::new(1, format!("{}\n{}", says("room.open_bad_peer", &[]), says("room.open_usage", &[])))),
    }
}

async fn why_not(rl: &Relay, e: String) -> Fail {
    match http_status(&e) {
        Some(409) if e.contains("same_identity") => Fail::new(3, says("room.open_self", &[])),
        Some(404) => match rl.api("room_list", None).await {
            Ok(list) if list["dm_rooms"] == true => Fail::new(3, says("room.open_no_peer", &[])),
            Ok(_) => Fail::new(3, says("room.open_not_yet", &[])),
            Err(e) => backend(e),
        },
        _ => backend(e),
    }
}

pub async fn open(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let usage = || says("room.open_usage", &[]);
    let want = match argv {
        [a] if matches!(a.as_str(), "--help" | "-h") => {
            io.outln(&usage());
            return Ok(0);
        }
        [a] if !a.starts_with('-') => a.trim(),
        _ => return Err(Fail::new(1, usage())),
    };
    let mut ask = peer_of(want)?;
    let id = identity(env, true)?;
    let me = find_caller(env, "查群組")?;
    ask["from_agent"] = json!(me.name);
    let rl = relay(&id, &me.name);
    let got = match rl.api("pair_open", Some(ask)).await {
        Ok(got) => got,
        Err(e) => return Err(why_not(&rl, e).await),
    };
    let room = got["room"].as_str().filter(|r| crate::relay::valid_pair_room(r)).ok_or_else(|| backend("pair_open answered without a room".into()))?;
    io.outln(room);
    Ok(0)
}
