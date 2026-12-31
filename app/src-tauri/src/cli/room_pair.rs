use super::caller::{backend, find_caller, http_status, identity, partner_for_reading, relay, Caller, Ident};
use super::env::Env;
use super::{Fail, Io, R};
use crate::bridge::rooms::group_label;
use crate::i18n;
use crate::partner::id::PartnerId;
use crate::relay::{valid_pair_room, Relay};
use serde_json::{json, Value};
use std::time::Duration;

const LANG: &str = "zh-Hant";
const ROOMS_WAIT: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 5 });

pub(super) fn switched_on(list: &Value) -> bool {
    list["dm_rooms"] == true
}

pub(super) fn off() -> Fail {
    Fail::new(3, i18n::text(LANG, "room.pair_off", &[]))
}

fn mine<'a>(list: &'a Value, member: &'a str) -> impl Iterator<Item = &'a Value> {
    list["pairs"].as_array().into_iter().flatten().filter(move |p| p["key"] == member && p["room"].as_str().is_some_and(valid_pair_room))
}

pub(super) fn whose(env: &Env, node: &str, me: &Caller) -> String {
    super::ledger_cmd::member_of(node, me, partner_for_reading(env, me).as_ref())
}

pub(super) fn tell_if_unknown(list: &Value, member: &str, io: &mut Io<'_>) {
    if !member.starts_with("p:") && mine(list, member).next().is_none() && list["pairs"].as_array().is_some_and(|p| !p.is_empty()) {
        io.errln(&i18n::text(LANG, "room.pair_me_unknown", &[]));
    }
}

fn title(peer: &Value) -> String {
    let name = group_label(peer["name"].as_str().unwrap_or(""));
    match peer["node_name"].as_str().filter(|d| !d.trim().is_empty()) {
        Some(device) => i18n::text(LANG, "room.pair_title_on", &[("name", &name), ("device", &group_label(device))]),
        None => i18n::text(LANG, "room.pair_title", &[("name", &name)]),
    }
}

pub(super) fn as_rooms(list: &Value, member: &str, i_am: &str) -> Vec<Value> {
    let row = |p: &Value| {
        let from = if p["last_from"] == p["key"] { json!(i_am) } else { p["peer"]["name"].clone() };
        let fresh = p["pending"].as_u64().or_else(|| p["unread"].as_u64()).unwrap_or(0);
        json!({ "id": p["room"], "pair": true, "name": title(&p["peer"]), "last_seq": p["last_seq"], "last_body": p["last_body"], "last_from_kind": p["last_from_kind"], "last_from_name": from, "fresh": fresh })
    };
    mine(list, member).map(row).collect()
}

pub(super) fn unlisted(room: &str) -> Value {
    json!({ "id": room, "pair": true, "name": i18n::text(LANG, "room.pair_someone", &[]) })
}

pub(super) fn heading(title: &str, room: &str, range: Option<(u64, u64)>, total: u64) -> String {
    let total = total.to_string();
    match range {
        Some((from, to)) => i18n::text(LANG, "room.pair_heading", &[("title", title), ("room", room), ("from", &from.to_string()), ("to", &to.to_string()), ("total", &total)]),
        None => i18n::text(LANG, "room.pair_heading_empty", &[("title", title), ("room", room), ("total", &total)]),
    }
}

pub(super) async fn read(rl: &Relay, me: &Caller, room: &str, since: Option<u64>, limit: u64) -> R<Value> {
    let mut ask = json!({ "room": room, "from_agent": me.name, "limit": limit, "mark": false });
    match since {
        Some(n) => ask["since"] = json!(n),
        None => ask["tail"] = json!(true),
    }
    let refused = |e: String| if super::send_pair::gone(&e) { Fail::new(3, i18n::text(LANG, "room.pair_not_member", &[])) } else { backend(e) };
    rl.api("room_read", Some(ask)).await.map_err(refused)
}

pub(super) struct Rooms(Vec<(String, String)>);

impl Rooms {
    pub(super) async fn known(env: &Env, id: &Ident, io: &mut Io<'_>) -> Rooms {
        let me = find_caller(env, super::room::LOOKING_UP).ok();
        let rl = relay(id, me.as_ref().map_or("", |m| m.name.as_str()));
        let list = match tokio::time::timeout(ROOMS_WAIT, rl.api("room_list&brief=1", None)).await.unwrap_or_else(|_| Err("no answer in time".into())) {
            Ok(list) => list,
            Err(e) => {
                elog!("asn-cli who: room_list failed, listing without room ids: {e}");
                io.errln(&i18n::text(LANG, "who.rooms_unknown", &[]));
                return Rooms(Vec::new());
            }
        };
        let Some(me) = me else {
            if switched_on(&list) {
                io.errln(&i18n::text(LANG, "who.me_unknown", &[]));
            }
            return Rooms(Vec::new());
        };
        let member = whose(env, &id.node, &me);
        tell_if_unknown(&list, &member, io);
        let rooms = mine(&list, &member).filter_map(|p| Some((p["peer"]["key"].as_str()?.to_string(), p["room"].as_str()?.to_string())));
        Rooms(rooms.collect())
    }

    pub(super) fn with(&self, seat: &str) -> Option<String> {
        self.0.iter().find(|(peer, _)| peer == seat).map(|(_, room)| room.clone())
    }
}

pub(super) fn partner_of(row: &Value) -> Option<PartnerId> {
    row["partner_id"].as_str()?.parse().ok()
}

fn partners_on<'a>(members: &'a Value, node: &str) -> Vec<&'a Value> {
    let here = members.as_array().into_iter().flatten().find(|m| m["id"] == node);
    here.into_iter().flat_map(|m| ["agents", "offline_agents"].into_iter().flat_map(|k| m[k].as_array().into_iter().flatten())).collect()
}

pub(super) fn code_to_open(members: &Value, node: &str, partner: Option<&PartnerId>) -> Option<String> {
    let cloud = || members.as_array().into_iter().flatten().any(|m| m["id"] == node && m["kind"] == "cloud");
    partner.map(PartnerId::to_string).or_else(|| (partners_on(members, node).len() == 1 && cloud()).then(|| node.to_string()))
}

async fn peer_of(rl: &Relay, given: &str) -> R<Value> {
    if given == "me" {
        return Ok(json!({ "person": true }));
    }
    if given.parse::<PartnerId>().is_ok() {
        return Ok(json!({ "partner_id": given }));
    }
    if valid_pair_room(given) {
        return Err(Fail::new(1, i18n::text(LANG, "room.open_is_room", &[("room", given)])));
    }
    let list = rl.list().await.map_err(backend)?;
    match partners_on(&list["members"], given)[..] {
        [one] => Ok(partner_of(one).map_or_else(|| json!({ "node": given, "agent": one["name"] }), |p| json!({ "partner_id": p.to_string() }))),
        [_, _, ..] => Err(Fail::new(1, i18n::text(LANG, "room.open_many", &[]))),
        _ => Err(Fail::new(1, i18n::text(LANG, "room.open_not_id", &[("given", given)]))),
    }
}

async fn why_not(rl: &Relay, e: String) -> Fail {
    let why = match http_status(&e) {
        Some(404) => i18n::text(LANG, "room.open_not_found", &[]),
        Some(403) if e.ends_with(" forbidden") => i18n::text(LANG, "room.open_who_are_you", &[]),
        Some(409) if e.ends_with(" same_identity") => return Fail::new(3, i18n::text(LANG, "room.open_self", &[])),
        _ => return backend(e),
    };
    match rl.api("room_list&brief=1", None).await {
        Ok(list) if !switched_on(&list) => off(),
        Ok(_) => Fail::new(3, why),
        Err(again) => backend(again),
    }
}

pub(super) async fn open(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let usage = i18n::text(LANG, "room.open_usage", &[]);
    if argv.iter().any(|a| a == "--help" || a == "-h") {
        io.outln(&usage);
        return Ok(0);
    }
    let given = match argv {
        [one] if !one.trim().is_empty() && !one.starts_with("--") => one.trim(),
        _ => return Err(Fail::new(1, usage)),
    };
    let id = identity(env, true)?;
    let me = find_caller(env, super::room::LOOKING_UP)?;
    let rl = relay(&id, &me.name);
    let mut ask = peer_of(&rl, given).await?;
    let person = ask["person"] == true;
    ask["from_agent"] = json!(me.name);
    let got = match rl.api("pair_open", Some(ask)).await {
        Ok(got) => got,
        Err(e) => return Err(why_not(&rl, e).await),
    };
    if !person && got["peer"]["key"].as_str().is_some_and(|k| k.starts_with("u:")) {
        return Err(Fail::new(3, i18n::text(LANG, "room.open_is_person", &[])));
    }
    let room = got["room"].as_str().filter(|r| valid_pair_room(r)).ok_or_else(|| {
        elog!("asn-cli room open: unexpected reply: {got}");
        Fail::new(4, i18n::text(LANG, "room.open_odd_reply", &[]))
    })?;
    io.outln(room);
    Ok(0)
}
