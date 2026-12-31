use super::caller::{backend, find_caller, http_status, identity, partner_for_reading, relay, Caller, Ident};
use super::env::Env;
use super::{Fail, Io, R};
use crate::bridge::rooms::group_label;
use crate::i18n;
use crate::relay::{valid_pair_room, valid_partner_id, Relay};
use serde_json::{json, Value};
use std::time::Duration;

const LANG: &str = "zh-Hant";
const ROOMS_WAIT: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 5 });

pub(super) fn say(key: &str, args: &[(&str, &str)]) -> String {
    i18n::text(LANG, key, args)
}

pub(super) fn switched_on(list: &Value) -> bool {
    list["dm_rooms"] == true
}

pub(super) fn off() -> Fail {
    Fail::new(3, say("room.pair_off", &[]))
}

fn mine<'a>(list: &'a Value, member: &'a str) -> impl Iterator<Item = &'a Value> {
    list["pairs"].as_array().into_iter().flatten().filter(move |p| p["key"] == member && p["room"].as_str().is_some_and(valid_pair_room))
}

pub(super) fn whose(env: &Env, node: &str, me: &Caller) -> String {
    super::ledger_cmd::member_of(node, me, partner_for_reading(env, me).as_ref())
}

pub(super) fn tell_if_unknown(list: &Value, member: &str, io: &mut Io<'_>) {
    if !member.starts_with("p:") && mine(list, member).next().is_none() && list["pairs"].as_array().is_some_and(|p| !p.is_empty()) {
        io.errln(&say("room.pair_me_unknown", &[]));
    }
}

fn title(peer: &Value) -> String {
    let name = group_label(peer["name"].as_str().unwrap_or(""));
    match peer["node_name"].as_str().filter(|d| !d.trim().is_empty()) {
        Some(device) => say("room.pair_title_on", &[("name", &name), ("device", &group_label(device))]),
        None => say("room.pair_title", &[("name", &name)]),
    }
}

pub(super) fn as_rooms(list: &Value, member: &str, my_name: &str) -> Vec<Value> {
    let row = |p: &Value| {
        let from = if p["last_from"] == p["key"] { json!(my_name) } else { p["peer"]["name"].clone() };
        let fresh = p["pending"].as_u64().or_else(|| p["unread"].as_u64()).unwrap_or(0);
        json!({ "id": p["room"], "pair": true, "name": title(&p["peer"]), "last_seq": p["last_seq"], "last_body": p["last_body"], "last_from_kind": p["last_from_kind"], "last_from_name": from, "fresh": fresh })
    };
    mine(list, member).map(row).collect()
}

pub(super) fn unlisted(room: &str) -> Value {
    json!({ "id": room, "pair": true, "name": say("room.pair_someone", &[]) })
}

pub(super) fn not_member() -> Fail {
    Fail::new(3, say("room.pair_not_member", &[]))
}

pub(super) struct Rooms(Vec<(String, String)>);

impl Rooms {
    pub(super) async fn known(env: &Env, id: &Ident, io: &mut Io<'_>) -> Rooms {
        let me = find_caller(env, "查群組").ok();
        let rl = relay(id, me.as_ref().map_or("", |m| m.name.as_str()));
        let list = match tokio::time::timeout(ROOMS_WAIT, rl.api("room_list&brief=1", None)).await.unwrap_or_else(|_| Err("no answer in time".into())) {
            Ok(list) => list,
            Err(e) => {
                elog!("asn-cli who: room_list failed, listing without room ids: {e}");
                io.errln(&say("who.rooms_unknown", &[]));
                return Rooms(Vec::new());
            }
        };
        let Some(me) = me else {
            if switched_on(&list) {
                io.errln(&say("who.me_unknown", &[]));
            }
            return Rooms(Vec::new());
        };
        let member = whose(env, &id.node, &me);
        tell_if_unknown(&list, &member, io);
        let rooms = mine(&list, &member).filter_map(|p| Some((p["peer"]["key"].as_str()?.to_string(), p["room"].as_str()?.to_string())));
        Rooms(rooms.collect())
    }

    pub(super) fn with(&self, node: &str, name: &str, partner: Option<&str>) -> Option<String> {
        let key = partner.map_or_else(|| format!("n:{node}/{name}"), |p| format!("p:{p}"));
        self.0.iter().find(|(peer, _)| *peer == key).map(|(_, room)| room.clone())
    }
}

fn partners_on<'a>(members: &'a Value, node: &str) -> Option<Vec<(&'a str, Option<&'a str>)>> {
    let m = members.as_array()?.iter().find(|m| m["id"] == node)?;
    let mut seen: Vec<(&str, Option<&str>)> = Vec::new();
    for ag in ["agents", "offline_agents"].iter().flat_map(|k| m[*k].as_array().into_iter().flatten()) {
        let Some(name) = ag["name"].as_str() else { continue };
        if !seen.iter().any(|(n, _)| *n == name) {
            seen.push((name, ag["partner_id"].as_str().filter(|p| valid_partner_id(p))));
        }
    }
    Some(seen)
}

pub(super) fn code_to_open(members: &Value, node: &str, partner: Option<&str>) -> Option<String> {
    let cloud = || members.as_array().into_iter().flatten().any(|m| m["id"] == node && m["kind"] == "cloud");
    partner.map(String::from).or_else(|| partners_on(members, node).filter(|all| all.len() == 1 && cloud()).map(|_| node.to_string()))
}

async fn peer_of(rl: &Relay, target: &str) -> R<Value> {
    if target == "me" {
        return Ok(json!({ "person": true }));
    }
    if valid_partner_id(target) {
        return Ok(json!({ "partner_id": target }));
    }
    if valid_pair_room(target) {
        return Err(Fail::new(1, say("room.open_is_room", &[("room", target)])));
    }
    let list = rl.list().await.map_err(backend)?;
    match partners_on(&list["members"], target).as_deref() {
        Some([(_, Some(partner))]) => Ok(json!({ "partner_id": partner })),
        Some([(name, None)]) => Ok(json!({ "node": target, "agent": name })),
        Some([_, _, ..]) => Err(Fail::new(1, say("room.open_many", &[]))),
        _ => Err(Fail::new(1, say("room.open_not_id", &[("given", target)]))),
    }
}

async fn why_not(rl: &Relay, e: String) -> Fail {
    let key = match http_status(&e) {
        Some(404) => "room.open_no_one",
        Some(403) if e.ends_with(" forbidden") => "room.open_who_are_you",
        Some(409) if e.ends_with(" same_identity") => return Fail::new(3, say("room.open_self", &[])),
        _ => return backend(e),
    };
    match rl.api("room_list&brief=1", None).await {
        Ok(list) if !switched_on(&list) => return off(),
        Ok(_) => {}
        Err(again) => return backend(again),
    }
    Fail::new(3, say(key, &[]))
}

pub(super) async fn open(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let usage = say("room.open_usage", &[]);
    if argv.iter().any(|a| a == "--help" || a == "-h") {
        io.outln(&usage);
        return Ok(0);
    }
    let target = match argv {
        [one] if !one.trim().is_empty() && !one.starts_with("--") => one.trim(),
        _ => return Err(Fail::new(1, usage)),
    };
    let id = identity(env, true)?;
    let me = find_caller(env, "查群組")?;
    let rl = relay(&id, &me.name);
    let mut ask = peer_of(&rl, target).await?;
    let person = ask["person"] == true;
    ask["from_agent"] = json!(me.name);
    let got = match rl.api("pair_open", Some(ask)).await {
        Ok(got) => got,
        Err(e) => return Err(why_not(&rl, e).await),
    };
    if !person && got["peer"]["key"].as_str().is_some_and(|k| k.starts_with("u:")) {
        return Err(Fail::new(3, say("room.open_is_person", &[])));
    }
    let room = got["room"].as_str().filter(|r| valid_pair_room(r)).ok_or_else(|| {
        elog!("asn-cli room open: unexpected reply: {got}");
        Fail::new(4, say("room.open_odd_reply", &[]))
    })?;
    io.outln(room);
    Ok(0)
}
