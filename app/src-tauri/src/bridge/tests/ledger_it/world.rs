use super::fake::{DmFake, DmRoom, DmSeat};
use super::*;
use crate::cli::testsupport::{Fake, Req, Resp};
use std::path::Path;

pub(crate) const PAIR: &str = "dm-00000000000000000001";
pub(crate) const TEAM: &str = "group-one";

pub(crate) struct World {
    pub(crate) fake: Fake,
    pub(crate) dm: Arc<Mutex<DmFake>>,
    pub(crate) groups: Arc<Mutex<Vec<Value>>>,
    pub(crate) loose: Arc<Mutex<Vec<Value>>>,
    pub(crate) down: Arc<Mutex<Vec<String>>>,
}

pub(crate) fn letter_id(n: u64) -> String {
    format!("00000000-0000-4000-8000-{n:012}")
}

fn today(at: String) -> String {
    let now = crate::timeutil::iso_secs(crate::heartbeat::now_ms() as i64);
    format!("{}T{at}+00:00", &now[..10])
}

pub(crate) fn said(n: u64, to: &str) -> Value {
    json!({ "id": letter_id(n), "from_node": "W", "from_agent": "W-政策", "to_agent": to, "reply_to": null, "trust": "member", "from_owner": true, "sender_device": "工作機", "sender_engine": "claude",
        "body": format!("第{n}封"), "expects_reply": true, "voice": false, "created_at": today(format!("00:00:{:02}", n % 60)) })
}

pub(crate) fn mention(seq: u64, whom: &[&str]) -> Value {
    let me: serde_json::Map<String, Value> = whom.iter().map(|w| (w.to_string(), json!(true))).collect();
    json!({ "seq": seq, "from": "W~W-政策", "from_name": "政策", "from_label": "政策（王小明）", "from_kind": "ai", "relation": "mine_ai", "trust": "member", "body": format!("群組第{seq}則"), "mentions": [], "at": today(format!("00:01:{:02}", seq % 60)), "forMe": me })
}

fn group_page(groups: &[Value], req: &Req) -> Option<Resp> {
    let g = groups.iter().find(|g| g["id"].as_str() == req.param("room").as_deref())?;
    let since: u64 = req.param("since")?.parse().ok()?;
    let window = req.param("as_agent").unwrap_or_default();
    let msgs: Vec<Value> = g["messages"].as_array()?.iter().filter(|m| m["seq"].as_u64() > Some(since)).map(|m| {
        let mut m = m.clone();
        m["for_me"] = json!(m["forMe"][&window] == true);
        m
    }).collect();
    Some(Resp::ok(json!({ "messages": msgs, "last_seq": g["last_seq"] })))
}

impl World {
    pub(crate) fn start() -> World {
        let (dm, groups, loose, down) = (Arc::new(Mutex::new(DmFake::default())), Arc::new(Mutex::new(Vec::<Value>::new())), Arc::new(Mutex::new(Vec::<Value>::new())), Arc::new(Mutex::new(Vec::<String>::new())));
        let (d, g, l, off) = (dm.clone(), groups.clone(), loose.clone(), down.clone());
        let fake = Fake::start(move |req: &Req, _| {
            let action = req.action();
            if off.lock().unwrap().contains(&action) {
                return Resp::json(503, json!({ "error": "internal" }));
            }
            if off.lock().unwrap().contains(&format!("沒有 {action}")) {
                return Resp::json(404, json!({ "error": "not_found" }));
            }
            let (mut dm, groups) = (d.lock().unwrap(), g.lock().unwrap());
            if let Some((code, out)) = dm.answer(&action, &req.json(), &groups) {
                return Resp::json(code, out);
            }
            let waiting = || {
                let loose = l.lock().unwrap().clone();
                let mut all: Vec<Value> = dm.mails().into_iter().chain(loose).collect();
                all.sort_by_key(|m| m["created_at"].as_str().map(String::from));
                all
            };
            match action.as_str() {
                "inbox" => Resp::ok(json!({ "messages": waiting() })),
                "inbox_peek" => Resp::ok(json!({ "count": waiting().len(), "messages": waiting() })),
                "ack" => {
                    let ids = req.json()["ids"].clone();
                    l.lock().unwrap().retain(|m| !ids.as_array().unwrap().contains(&m["id"]));
                    Resp::ok(json!({ "acked": 1 }))
                }
                "room_list" => Resp::ok(json!({ "rooms": groups.iter().map(|g| json!({ "id": g["id"], "name": g["name"], "created_at": g["created_at"], "last_seq": g["last_seq"], "mine": g["mine"] })).collect::<Vec<_>>() })),
                "room_read" => group_page(&groups, req).unwrap_or_else(|| Resp::json(404, json!({ "error": "not_found" }))),
                "whoami" => Resp::ok(json!({ "node": "T", "bell_topic": "bell-test" })),
                _ => Resp::ok(json!({ "ok": true })),
            }
        });
        World { fake, dm, groups, loose, down }
    }

    pub(crate) fn on(self, seats: &[(&str, &str)]) -> World {
        let seats = seats.iter().map(|(id, label)| (id.to_string(), DmSeat { label: label.to_string(), ..Default::default() })).collect();
        let mut dm = self.dm.lock().unwrap();
        dm.on = true;
        dm.rooms.insert(PAIR.into(), DmRoom { seats, ..Default::default() });
        drop(dm);
        self
    }

    pub(crate) fn say(&self, seat: &str, seq: u64) {
        let mut dm = self.dm.lock().unwrap();
        let room = dm.rooms.get_mut(PAIR).unwrap();
        let mut letter = said(seq, &room.seats[seat].label);
        letter["seq"] = json!(seq);
        letter["seat"] = json!(seat);
        room.last = room.last.max(seq);
        room.letters.push(letter);
    }

    pub(crate) fn team(&self, mine: Value, messages: Vec<Value>) {
        let last = messages.iter().filter_map(|m| m["seq"].as_u64()).max().unwrap_or(0);
        *self.groups.lock().unwrap() = vec![json!({ "id": TEAM, "name": "專案群", "created_at": "2026-12-24T00:00:00Z", "last_seq": last, "mine": mine, "messages": messages })];
    }

    pub(crate) fn seat(&self, id: &str) -> DmSeat {
        self.dm.lock().unwrap().rooms[PAIR].seats[id].clone()
    }

    pub(crate) fn bodies(&self, action: &str) -> Vec<Value> {
        self.fake.of(action).iter().map(Req::json).collect()
    }
}

pub(crate) fn events(home: &Path, room: &str) -> Vec<Value> {
    let text = std::fs::read_to_string(home.join("ledger").join("rooms").join(format!("{room}.ledger.jsonl"))).unwrap_or_default();
    text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).map(|e| json!([e["e"], e["seq"], e["by"]])).collect()
}
