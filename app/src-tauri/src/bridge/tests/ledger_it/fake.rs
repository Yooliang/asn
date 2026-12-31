use super::super::*;
use crate::key_tables::{RoomIdTable, SeatIdTable};

#[derive(Default, Clone)]
pub(crate) struct DmSeat {
    pub(crate) label: String,
    pub(crate) from: u64,
    pub(crate) read: u64,
    pub(crate) delivered: u64,
    pub(crate) done: Vec<u64>,
}

#[derive(Default)]
pub(crate) struct DmRoom {
    pub(crate) last: u64,
    pub(crate) letters: Vec<Value>,
    pub(crate) seats: SeatIdTable<DmSeat>,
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
pub(crate) struct DmFake {
    pub(crate) on: bool,
    pub(crate) rooms: RoomIdTable<DmRoom>,
    pub(crate) calls: Vec<(String, Value)>,
    pub(crate) fail: Vec<String>,
    pub(crate) refuse: bool,
    pub(crate) refuse_reason: Option<&'static str>,
    pub(crate) undone: Option<(u16, Value)>,
    pub(crate) replay: Option<Value>,
    pub(crate) asked_rooms: Vec<(String, Value)>,
    pub(crate) posts: Vec<Value>,
    pub(crate) post_code: Vec<(u16, &'static str)>,
    pub(crate) lose_answer: bool,
}

const LETTER: [&str; 12] = ["from_node", "from_agent", "to_agent", "to_partner_id", "from_partner_id", "reply_to", "kind", "from_owner", "sender_display", "sender_device", "sender_engine", "trust"];

impl DmFake {
    fn room_way(&mut self, action: &str, body: &Value) -> (u16, Value) {
        let me = body["from_agent"].as_str().unwrap_or_default();
        let sits = |r: &DmRoom, who: &str| r.seats.iter().any(|(id, s)| s.label == who || *id == format!("n:T/{who}"));
        if !self.on {
            return if action == "pair_open" { (404, json!({ "error": "not_found" })) } else { (403, json!({ "error": "not_member" })) };
        }
        if action == "pair_open" {
            return match self.rooms.iter().find(|(_, r)| sits(r, me)) {
                Some((id, _)) if body["person"] == true || body["node"] == "W" => (200, json!({ "room": id, "key": format!("n:T/{me}") })),
                Some(_) => (404, json!({ "error": "not_found" })),
                None => (403, json!({ "error": "forbidden" })),
            };
        }
        if !self.post_code.is_empty() {
            let (code, why) = self.post_code.remove(0);
            return (code, json!({ "error": why }));
        }
        let room = body["room"].as_str().unwrap_or_default();
        if let Some(was) = self.posts.iter().position(|p| p["client_id"] == body["client_id"]) {
            return (200, json!({ "room": room, "seq": 900 + was as u64, "id": uid(701 + was as u32), "duplicate": true }));
        }
        let Some(r) = self.rooms.get(room).filter(|r| sits(r, me)) else { return (403, json!({ "error": "not_member" })) };
        self.posts.push(body.clone());
        if std::mem::take(&mut self.lose_answer) {
            return (504, json!({ "error": "gateway" }));
        }
        (200, json!({ "room": room, "seq": r.last + self.posts.len() as u64, "id": uid(700 + self.posts.len() as u32), "mentions": [] }))
    }

    pub(crate) fn posts_as_letters(&self) -> Vec<Value> {
        self.posts.iter().map(|p| {
            let mut m = p.clone();
            let r = p["room"].as_str().and_then(|r| self.rooms.get(r));
            if let Some(l) = r.and_then(|r| r.letters.iter().find(|l| l["seq"] == p["reply_to"])) {
                (m["reply_to"], m["to_node"], m["to_agent"]) = (l["id"].clone(), l["from_node"].clone(), l["from_agent"].clone());
            }
            m
        }).collect()
    }

    pub(crate) fn switched_on() -> DmFake {
        DmFake { on: true, ..Default::default() }
    }

    pub(crate) fn answer(&mut self, action: &str, body: &Value, groups: &[Value]) -> Option<(u16, Value)> {
        if self.refuse {
            let mut said = json!({ "error": "unauthorized" });
            if let Some(reason) = self.refuse_reason {
                said["reason"] = json!(reason);
            }
            return Some((401, said));
        }
        if action == "pair_open" || (action == "room_post" && body["room"].as_str().is_some_and(|r| r.starts_with("dm-"))) {
            self.asked_rooms.push((action.to_string(), body.clone()));
            return Some(self.room_way(action, body));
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
                let window = body["as_agent"].as_str();
                let key = window.map_or("n:T".to_string(), |w| format!("n:T/{w}"));
                let sits = self.rooms.get_mut(&room)?.seats.iter_mut().find(|(id, s)| **id == key || format!("n:T/{}", s.label) == key);
                let Some((_, seat)) = sits else { return Some((403, json!({ "error": "not_member" }))) };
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

    pub(crate) fn mails(&self) -> Vec<Value> {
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
