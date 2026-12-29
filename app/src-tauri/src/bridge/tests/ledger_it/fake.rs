use super::super::*;
use crate::key_tables::{RoomIdTable, SeatIdTable};

#[derive(Default, Clone)]
pub(in crate::bridge::tests) struct DmSeat {
    pub(in crate::bridge::tests) label: String,
    pub(in crate::bridge::tests) from: u64,
    pub(in crate::bridge::tests) read: u64,
    pub(in crate::bridge::tests) delivered: u64,
    pub(in crate::bridge::tests) done: Vec<u64>,
}

#[derive(Default)]
pub(in crate::bridge::tests) struct DmRoom {
    pub(in crate::bridge::tests) last: u64,
    pub(in crate::bridge::tests) letters: Vec<Value>,
    pub(in crate::bridge::tests) seats: SeatIdTable<DmSeat>,
}

impl DmRoom {
    fn acked(&self, seat: &DmSeat) -> u64 {
        (1..=self.last).take_while(|s| seat.done.contains(s) || !self.letters.iter().any(|l| l["seq"] == json!(s))).last().unwrap_or(0)
    }

    fn cursor(&self, seat: &DmSeat) -> Value {
        let acked = self.acked(seat);
        let ahead: Vec<Value> = seat.done.iter().filter(|s| **s > acked).map(|s| json!([s, s])).collect();
        json!({ "delivered_seq": seat.delivered.max(acked), "acked_seq": acked, "acked_ahead": ahead })
    }

    fn open(&self, seat: &DmSeat) -> Vec<Value> {
        self.letters.iter().filter(|l| !seat.done.iter().any(|s| l["seq"] == json!(s))).cloned().collect()
    }
}

#[derive(Default)]
pub(in crate::bridge::tests) struct DmFake {
    pub(in crate::bridge::tests) on: bool,
    pub(in crate::bridge::tests) rooms: RoomIdTable<DmRoom>,
    pub(in crate::bridge::tests) calls: Vec<(String, Value)>,
    pub(in crate::bridge::tests) fail: Vec<String>,
    pub(in crate::bridge::tests) refuse: bool,
    pub(in crate::bridge::tests) refuse_reason: Option<&'static str>,
    pub(in crate::bridge::tests) undone: Option<(u16, Value)>,
    pub(in crate::bridge::tests) replay: Option<Value>,
}

const LETTER: [&str; 12] = ["from_node", "from_agent", "to_agent", "to_partner_id", "from_partner_id", "reply_to", "kind", "from_owner", "sender_display", "sender_device", "sender_engine", "trust"];

impl DmFake {
    pub(in crate::bridge::tests) fn switched_on() -> DmFake {
        DmFake { on: true, ..Default::default() }
    }

    pub(in crate::bridge::tests) fn answer(&mut self, action: &str, body: &Value, groups: &[Value]) -> Option<(u16, Value)> {
        if self.refuse {
            let mut said = json!({ "error": "unauthorized" });
            if let Some(reason) = self.refuse_reason {
                said["reason"] = json!(reason);
            }
            return Some((401, said));
        }
        if !self.on {
            return None;
        }
        if !["send", "roster"].contains(&action) {
            self.calls.push((action.to_string(), body.clone()));
        }
        if self.fail.iter().any(|a| a == action) {
            return Some((500, json!({ "error": "internal" })));
        }
        let room = body["room"].as_str().unwrap_or_default().to_string();
        if let Some(real) = &self.replay {
            return match action {
                "room_list" => Some((200, json!({ "rooms": [], "dm_rooms": true, "pairs": real["pairs"] }))),
                "room_read" if body["by_node"] == true => {
                    let mut out = real["reads"].as_array()?.iter().find(|r| r["room"] == body["room"])?.clone();
                    let later = |list: &mut Value| list.as_array_mut().unwrap().retain(|m| m["seq"].as_u64() > body["since"].as_u64());
                    later(&mut out["messages"]);
                    out["views"].as_array_mut()?.iter_mut().for_each(|v| later(&mut v["messages"]));
                    Some((200, out))
                }
                "room_read" => Some((200, json!({ "ok": true, "messages": [] }))),
                a if a.starts_with("room_") => Some((200, json!({ "ok": true }))),
                _ => None,
            };
        }
        match action {
            "mail_undone_notice" => Some(self.undone.clone().unwrap_or((200, json!({ "ok": true, "notify": "sent" })))),
            "room_list" => {
                let pairs: Vec<Value> = self.rooms.iter().flat_map(|(id, r)| r.seats.iter().map(move |(key, s)| json!({ "room": id, "key": key, "last_seq": r.last, "read_seq": s.read, "visible_from_seq": s.from, "cursor": r.cursor(s) }))).collect();
                let rooms: Vec<Value> = groups.iter().map(|g| {
                    let mine: Vec<Value> = g["mine"].as_array().unwrap().iter().map(|m| json!({ "member": m["member"], "read_seq": m["read_seq"] })).collect();
                    json!({ "id": g["id"], "name": g["name"], "created_at": g["created_at"], "last_seq": g["last_seq"], "mine": mine })
                }).collect();
                Some((200, json!({ "rooms": rooms, "dm_rooms": true, "pairs": pairs })))
            }
            "room_read" if body["by_node"] == true && groups.iter().any(|g| g["id"] == body["room"]) => {
                let g = groups.iter().find(|g| g["id"] == body["room"])?;
                let after: Vec<&Value> = g["messages"].as_array()?.iter().filter(|m| m["seq"].as_u64() > body["since"].as_u64()).collect();
                let page: Vec<&Value> = after.iter().take(body["limit"].as_u64()? as usize).copied().collect();
                let shared: Vec<Value> = page.iter().map(|m| { let mut m = (*m).clone(); m.as_object_mut().unwrap().retain(|k, _| !["forMe", "tipsFor"].contains(&k.as_str())); m }).collect();
                let views: Vec<Value> = g["mine"].as_array()?.iter().map(|k| {
                    let key = k["member"].as_str().unwrap();
                    let label = key.split_once('~').map_or("", |(_, w)| w);
                    let own: Vec<Value> = page.iter().map(|m| {
                        let mut own = json!({ "seq": m["seq"], "for_me": m["forMe"].get(label) == Some(&json!(true)) });
                        if m["tipsFor"][label].is_object() && body["tips"] == 1 {
                            own["tips"] = m["tipsFor"][label].clone();
                        }
                        own
                    }).collect();
                    let id = k["id"].as_str().map_or_else(|| format!("n:{}", key.replacen('~', "/", 1)), String::from);
                    json!({ "id": id, "agent": label, "key": key, "visible_from_seq": k["from"].as_u64().unwrap_or(0), "read_seq": k["read_seq"], "messages": own })
                }).collect();
                Some((200, json!({ "kind": "group", "room": room, "last_seq": g["last_seq"], "full": page.len() < after.len(), "messages": shared, "views": views })))
            }
            "room_read" if body["mark"] == true && groups.iter().any(|g| g["id"] == body["room"]) => Some((200, json!({ "messages": [] }))),
            "room_read" if body["by_node"] == true => {
                let (r, since, limit) = (self.rooms.get(&room)?, body["since"].as_u64()?, body["limit"].as_u64()? as usize);
                let page: Vec<&Value> = r.letters.iter().filter(|l| l["seq"].as_u64() > Some(since)).take(limit).collect();
                let shared: Vec<Value> = page.iter().map(|l| json!({ "seq": l["seq"], "legacy_id": l["id"], "from": "p:sender", "from_kind": "ai", "from_name": l["sender_display"], "trust": l["trust"], "body": l["body"], "at": l["created_at"], "expects_reply": l["expects_reply"], "voice": l["voice"], "attachments": l["attachments"] })).collect();
                let views: Vec<Value> = r.seats.iter().map(|(id, s)| {
                    let own: Vec<Value> = page.iter().map(|l| {
                        let to_me = l["seat"] == json!(id);
                        let mut m = json!({ "seq": l["seq"], "for_me": to_me });
                        if to_me {
                            if l["tips"].is_object() && body["tips"] == 1 {
                                m["tips"] = l["tips"].clone();
                            }
                            m["letter"] = LETTER.iter().filter(|k| l.get(**k).is_some()).map(|k| (k.to_string(), l[*k].clone())).collect();
                        }
                        m
                    }).collect();
                    json!({ "id": id, "agent": s.label, "visible_from_seq": s.from, "read_seq": s.read, "cursor": r.cursor(s), "messages": own })
                }).collect();
                let full = page.last().is_some_and(|l| l["seq"].as_u64() < Some(r.last)) && page.len() == limit;
                Some((200, json!({ "kind": "pair", "room": room, "last_seq": r.last, "full": full, "messages": shared, "views": views })))
            }
            "room_read" | "room_delivered" | "room_ack" => {
                let seat = self.rooms.get_mut(&room)?.seats.get_mut(&body["as_agent"].as_str().map_or("n:T".to_string(), |w| format!("n:T/{w}")))?;
                match action {
                    "room_read" => seat.read = seat.read.max(body["since"].as_u64()? + 1),
                    "room_delivered" => seat.delivered = seat.delivered.max(body["upto"].as_u64()?),
                    _ => {
                        seat.done.extend(body["seqs"].as_array().into_iter().flatten().filter_map(Value::as_u64));
                        seat.done.extend(1..=body["upto"].as_u64().unwrap_or(0));
                    }
                }
                Some((200, if action == "room_read" { json!({ "ok": true, "messages": [] }) } else { json!({ "ok": true }) }))
            }
            "ack" => {
                let ids: Vec<Value> = body["ids"].as_array().cloned().unwrap_or_default();
                for r in self.rooms.values_mut() {
                    let done: Vec<u64> = r.letters.iter().filter(|l| ids.contains(&l["id"])).filter_map(|l| l["seq"].as_u64()).collect();
                    for s in r.seats.values_mut() {
                        s.done.extend(&done);
                    }
                }
                None
            }
            _ => None,
        }
    }

    pub(in crate::bridge::tests) fn mails(&self) -> Vec<Value> {
        if !self.on {
            return vec![];
        }
        self.rooms.iter().flat_map(|(id, r)| {
            r.seats.iter().flat_map(|(at, s)| r.open(s).into_iter().filter(|l| l["seat"] == json!(at) && l["seq"].as_u64() > Some(s.from)).collect::<Vec<_>>()).map(move |mut l| {
                l["room"] = json!(id);
                l
            })
        }).collect()
    }
}
