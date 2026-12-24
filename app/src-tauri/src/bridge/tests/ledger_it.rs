use super::*;
use crate::key_tables::{RoomIdTable, SeatIdTable};

mod typed;
mod undone;

const ROOM: &str = "dm-00000000000000000001";
const HER: &str = "n:T/T-乙";
const HIM: &str = "n:T/T-甲";

#[derive(Default, Clone)]
struct DmSeat {
    label: String,
    read: u64,
    delivered: u64,
    done: Vec<u64>,
}

#[derive(Default)]
struct DmRoom {
    last: u64,
    letters: Vec<Value>,
    seats: SeatIdTable<DmSeat>,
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
pub(super) struct DmFake {
    on: bool,
    rooms: RoomIdTable<DmRoom>,
    calls: Vec<(String, Value)>,
    fail: Vec<String>,
    refuse: bool,
    refuse_reason: Option<&'static str>,
    undone: Option<(u16, Value)>,
    replay: Option<Value>,
}

const LETTER: [&str; 12] = ["from_node", "from_agent", "to_agent", "to_partner_id", "from_partner_id", "reply_to", "kind", "from_owner", "sender_display", "sender_device", "sender_engine", "trust"];

impl DmFake {
    pub(super) fn switched_on() -> DmFake {
        DmFake { on: true, ..Default::default() }
    }

    pub(super) fn answer(&mut self, action: &str, body: &Value, groups: &[Value]) -> Option<(u16, Value)> {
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
                a if a.starts_with("room_") => Some((200, json!({ "ok": true }))),
                _ => None,
            };
        }
        match action {
            "mail_undone_notice" => Some(self.undone.clone().unwrap_or((200, json!({ "ok": true, "notify": "sent" })))),
            "room_list" => {
                let pairs: Vec<Value> = self.rooms.iter().flat_map(|(id, r)| r.seats.iter().map(move |(key, s)| json!({ "room": id, "key": key, "last_seq": r.last, "read_seq": s.read, "visible_from_seq": 0, "cursor": r.cursor(s) }))).collect();
                let rooms: Vec<Value> = groups.iter().map(|g| {
                    let mine: Vec<Value> = g["mine"].as_array().unwrap().iter().map(|m| json!({ "member": m["member"], "read_seq": m["read_seq"], "visible_from_seq": 0 })).collect();
                    json!({ "id": g["id"], "name": g["name"], "last_seq": g["last_seq"], "mine": mine })
                }).collect();
                Some((200, json!({ "rooms": rooms, "dm_rooms": true, "pairs": pairs })))
            }
            "room_read" if body["by_node"] == true && groups.iter().any(|g| g["id"] == body["room"]) => {
                let g = groups.iter().find(|g| g["id"] == body["room"])?;
                let page: Vec<&Value> = g["messages"].as_array()?.iter().filter(|m| m["seq"].as_u64() > body["since"].as_u64()).collect();
                let shared: Vec<Value> = page.iter().map(|m| { let mut m = (*m).clone(); m.as_object_mut().unwrap().remove("forMe"); m }).collect();
                let views: Vec<Value> = g["mine"].as_array()?.iter().map(|k| {
                    let key = k["member"].as_str().unwrap();
                    let label = key.split_once('~').map_or("", |(_, w)| w);
                    let own: Vec<Value> = page.iter().map(|m| json!({ "seq": m["seq"], "for_me": m["forMe"].get(label) == Some(&json!(true)) })).collect();
                    json!({ "id": format!("n:{}", key.replacen('~', "/", 1)), "agent": label, "key": key, "visible_from_seq": 0, "read_seq": k["read_seq"], "messages": own })
                }).collect();
                Some((200, json!({ "kind": "group", "room": room, "last_seq": g["last_seq"], "full": false, "messages": shared, "views": views })))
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
                            m["letter"] = LETTER.iter().filter(|k| l.get(**k).is_some()).map(|k| (k.to_string(), l[*k].clone())).collect();
                        }
                        m
                    }).collect();
                    json!({ "id": id, "agent": s.label, "visible_from_seq": 0, "read_seq": s.read, "cursor": r.cursor(s), "messages": own })
                }).collect();
                let full = page.last().is_some_and(|l| l["seq"].as_u64() < Some(r.last)) && page.len() == limit;
                Some((200, json!({ "kind": "pair", "room": room, "last_seq": r.last, "full": full, "messages": shared, "views": views })))
            }
            "room_read" | "room_delivered" | "room_ack" => {
                let seat = self.rooms.get_mut(&room)?.seats.get_mut(&format!("n:T/{}", body["as_agent"].as_str()?))?;
                match action {
                    "room_read" => seat.read = seat.read.max(body["since"].as_u64()? + 1),
                    "room_delivered" => seat.delivered = seat.delivered.max(body["upto"].as_u64()?),
                    _ => {
                        seat.done.extend(body["seqs"].as_array().into_iter().flatten().filter_map(Value::as_u64));
                        seat.done.extend(1..=body["upto"].as_u64().unwrap_or(0));
                    }
                }
                Some((200, json!({ "ok": true })))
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

    pub(super) fn mails(&self) -> Vec<Value> {
        if !self.on {
            return vec![];
        }
        self.rooms.iter().flat_map(|(id, r)| {
            r.seats.iter().flat_map(|(at, s)| r.open(s).into_iter().filter(|l| l["seat"] == json!(at)).collect::<Vec<_>>()).map(move |mut l| {
                l["room"] = json!(id);
                l
            })
        }).collect()
    }
}

fn letter(n: u32, extra: Value) -> Value {
    let mut m = mail(n, json!({ "created_at": format!("2023-11-14T22:{:02}:{:02}.000000+00:00", n / 60 % 60, n % 60), "sender_device": "工作機", "sender_engine": "claude", "from_owner": true, "voice": false }));
    for (k, v) in extra.as_object().unwrap() {
        m[k] = v.clone();
    }
    m
}

impl FakeRelay {
    fn pair(&self, seats: &[(&str, &str)]) {
        let mut s = self.st.lock().unwrap();
        s.dm.on = true;
        let seats = seats.iter().map(|(id, label)| (id.to_string(), DmSeat { label: label.to_string(), ..Default::default() })).collect();
        s.dm.rooms.insert(ROOM.into(), DmRoom { seats, ..Default::default() });
    }

    fn say(&self, seq: u64, l: Value) {
        self.say_to(HER, seq, l);
    }

    fn say_to(&self, seat: &str, seq: u64, mut l: Value) {
        l["seq"] = json!(seq);
        l["seat"] = json!(seat);
        let mut s = self.st.lock().unwrap();
        let r = s.dm.rooms.get_mut(ROOM).unwrap();
        r.last = r.last.max(seq);
        r.letters.push(l);
    }

    fn calls(&self, action: &str) -> Vec<Value> {
        self.st.lock().unwrap().dm.calls.iter().filter(|(a, _)| a == action).map(|(_, b)| b.clone()).collect()
    }

    fn seat(&self, id: &str) -> DmSeat {
        self.st.lock().unwrap().dm.rooms[ROOM].seats[id].clone()
    }
}

impl H {
    fn ledger(&self) -> std::path::PathBuf {
        self.work.path().join("ledger-home").join("ledger")
    }

    fn events(&self) -> Vec<(String, u64)> {
        let text = std::fs::read_to_string(self.ledger().join("rooms").join(format!("{ROOM}.ledger.jsonl"))).unwrap_or_default();
        text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).map(|e| (e["e"].as_str().unwrap().to_string(), e["seq"].as_u64().unwrap())).collect()
    }

    fn state(&self) -> Value {
        serde_json::from_str(&std::fs::read_to_string(self.ledger().join("rooms").join(format!("{ROOM}.state.json"))).unwrap()).unwrap()
    }

    async fn reopened(self, now: u64) -> H {
        let H { core, fr, work, sessions, .. } = self;
        drop(core);
        let sink = Arc::new(FakeSink::default());
        let mut core = new_core(&fr, work.path(), sessions.path(), sink.clone(), now);
        core.refresh_roster(now).await;
        H { core, fr, sink, work, sessions }
    }
}

const GROUP: &str = "group-one";

fn group(last: u64, mine: &[&str], for_whom: &[(u64, &str)]) -> Value {
    let msgs: Vec<Value> = (1..=last).map(|s| {
        let me: serde_json::Map<String, Value> = for_whom.iter().filter(|(q, _)| *q == s).map(|(_, w)| (w.to_string(), json!(true))).collect();
        json!({ "seq": s, "from": "W~W-政策", "from_name": "政策", "from_label": "政策（小良）", "from_kind": "ai", "relation": "mine_ai", "trust": "member", "body": format!("群組第 {s} 則"), "mentions": [], "at": format!("2023-11-14T22:13:{:02}.000000+00:00", s % 60), "forMe": me })
    }).collect();
    json!({ "id": GROUP, "name": "專案群", "last_seq": last, "mine": mine.iter().map(|m| json!({ "member": m, "read_seq": 1 })).collect::<Vec<_>>(), "messages": msgs })
}

impl H {
    fn group(&self, g: Value) {
        self.fr.st.lock().unwrap().rooms = vec![g];
    }

    fn texts(&self) -> Vec<String> {
        self.said().iter().map(|t| t.lines().filter(|l| !l.starts_with("你與收發室的往來記錄在：")).collect::<Vec<_>>().join("\n")).collect()
    }
}

const TWO: [(&str, &str); 2] = [("T-甲", "idle"), ("T-乙", "idle")];

#[tokio::test]
async fn _5162_開關打開_交給收發室的全文和舊路逐字相同() {
    let kinds = [json!({}), json!({ "expects_reply": false }), json!({ "voice": true }), json!({ "trust": "owner", "from_agent": "u:0123456789ab", "sender_display": "小良" }), json!({ "attachments": [{ "id": uid(77), "name": "圖.png", "mime": "image/png", "bytes": 12 }] })];
    let (mut old, mut new) = (harness(&TWO).await, harness(&TWO).await);
    new.fr.pair(&[(HER, "T-乙")]);
    new.core.pull("startup", T0 + 1).await;
    for (i, extra) in kinds.into_iter().enumerate() {
        let l = letter(i as u32 + 1, extra);
        old.fr.put(l.clone());
        new.fr.say(i as u64 + 1, l);
    }
    old.core.pull_mail("bell-mail", T0 + 2).await;
    new.core.pull_mail("bell-mail", T0 + 2).await;
    assert_eq!(old.said().len(), 5);
    assert!(new.texts() == old.texts(), "走帳本的\n{}\n走信箱的\n{}", new.texts().join("\n"), old.texts().join("\n"));
    assert_eq!(new.events().len(), 5, "五封都是從帳本領的");
}

#[tokio::test]
async fn _5162_後台真的回的那一份_橋讀得懂_交出去的全文和舊信箱那一份相同() {
    let text = include_str!("../../../../../shared/test-vectors/node-read.json").replace("wrk9b2", "T").replace("loose", "T-乙").replace("p01", "T-甲").replace("2026-12-24T00:00", "2023-11-14T22:00");
    let real: Value = serde_json::from_str(&text).unwrap();
    let (mut old, mut new) = (harness(&TWO).await, harness(&TWO).await);
    for m in real["inbox"].as_array().unwrap() {
        old.fr.put(m.clone());
    }
    old.core.pull("startup", T0 + 1).await;
    {
        let mut s = new.fr.st.lock().unwrap();
        s.dm = DmFake { on: true, replay: Some(real.clone()), ..Default::default() };
    }
    new.core.pull("startup", T0 + 1).await;
    new.core.pull("poll", T0 + 2).await;
    let sorted = |h: &H| { let mut t = h.texts(); t.sort(); t };
    assert_eq!(old.said().len(), real["inbox"].as_array().unwrap().len());
    assert!(sorted(&new) == sorted(&old), "走帳本的\n{}\n走信箱的\n{}", sorted(&new).join("\n"), sorted(&old).join("\n"));
    let told: Vec<Value> = new.fr.calls("room_delivered").iter().map(|b| json!([b["as_agent"], b["upto"]])).collect();
    assert_eq!(told, [json!(["T-乙", 3])], "後台已經記到送達的座位不再報一次");
    assert!(new.fr.calls("room_ack").is_empty(), "還沒做完");
}

#[tokio::test]
async fn _5162_開關打開_先領再交_轉交成功記做完_回報後台_不走舊的確認() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    assert_eq!(h.said().len(), 1);
    assert_eq!(h.events(), [("claimed".to_string(), 1)]);
    assert_eq!((h.fr.seat(HER).read, h.fr.seat(HER).delivered, h.fr.seat(HER).done.len()), (1, 1, 0), "領走就是已讀，還沒做完");
    worker_ok(&mut h.core, &uid(1), T0 + 3).await;
    assert_eq!(h.events(), [("claimed".to_string(), 1), ("done".to_string(), 1)]);
    assert_eq!(h.state()["seats"][HER]["cursor"]["acked_seq"], 1);
    assert_eq!(h.fr.seat(HER).done, [1]);
    assert_eq!(h.fr.st.lock().unwrap().ack_calls, 0);
    let before = h.fr.calls("room_ack").len();
    h.core.pull("poll", T0 + 4).await;
    assert_eq!((h.said().len(), h.fr.calls("room_ack").len()), (1, before), "做過的不再交、也不再報一次");
}

#[tokio::test]
async fn _5162_領了還沒做完就重開_再交一次不多算次數_做完才重開就不再交() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.fr.say(1, letter(1, json!({})));
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(2, letter(2, json!({})));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    assert_eq!(h.said().len(), 2);
    std::fs::remove_file(h.work.path().join("pending.json")).unwrap();
    let mut h = h.reopened(T0 + 60_000).await;
    h.core.pull("startup", T0 + 60_000).await;
    assert_eq!(h.events().iter().filter(|(_, s)| *s == 1).count(), 1, "用過帳本的，重開後第一輪就走帳本");
    h.core.pull("poll", T0 + 60_001).await;
    assert_eq!(h.said().len(), 2, "沒做完的兩封都再交一次，只交一次");
    assert_eq!(h.events().iter().filter(|(e, s)| e == "claimed" && *s == 2).count(), 1);
    worker_ok(&mut h.core, &uid(1), T0 + 60_002).await;
    worker_ok(&mut h.core, &uid(2), T0 + 60_003).await;
    let mut h = h.reopened(T0 + 120_000).await;
    h.core.pull("startup", T0 + 120_000).await;
    h.core.pull("poll", T0 + 120_001).await;
    assert!(h.said().is_empty(), "{:?}", h.said());
}

#[tokio::test]
async fn _5162_漏了門鈴又跳號_下一輪一次補齊_一封不漏一封不重() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    let seqs: Vec<u64> = (1..=120).filter(|s| s % 7 != 0).chain([140]).collect();
    for s in &seqs {
        h.fr.say(*s, letter(*s as u32, json!({ "expects_reply": false })));
    }
    for i in 0..8u64 {
        h.core.pull("poll", T0 + 10 + i).await;
        for s in &seqs {
            if h.core.fwd_probe(&uid(*s as u32)).is_some() && !h.fr.seat(HER).done.contains(s) {
                worker_ok(&mut h.core, &uid(*s as u32), T0 + 10 + i).await;
            }
        }
    }
    let said = h.said();
    for s in &seqs {
        assert_eq!(said.iter().filter(|t| t.contains(&format!("id={} ", uid(*s as u32)))).count(), 1, "第 {s} 封");
    }
    assert_eq!(h.state()["seats"][HER]["cursor"]["acked_seq"], 140);
    assert_eq!(h.state()["seats"][HER]["reported"]["acked_seq"], 140);
}

#[tokio::test]
async fn _5162_同一台兩位各寄對方_一次讀回來_各拿各的() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙"), (HIM, "T-甲")]);
    h.core.pull("startup", T0 + 1).await;
    let reads = h.fr.calls("room_read").len();
    h.fr.say(1, letter(1, json!({ "to_agent": "T-乙", "from_node": "T", "from_agent": "T-甲" })));
    h.fr.say_to(HIM, 2, letter(2, json!({ "to_agent": "T-甲", "from_node": "T", "from_agent": "T-乙" })));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    let asked = h.fr.calls("room_read").into_iter().skip(reads).filter(|b| b["by_node"] == true).count();
    assert_eq!(asked, 1);
    assert_eq!(h.said().len(), 2);
    assert!(h.said()[0].contains(" to=T-乙 ") && h.said()[1].contains(" to=T-甲 "), "{:?}", h.said());
}

#[tokio::test]
async fn _5162_開關關著_不建帳本_不多問後台() {
    let mut h = harness(&TWO).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("startup", T0 + 1).await;
    h.core.pull_mail("bell-mail", T0 + 2).await;
    assert_eq!(h.said().len(), 1);
    assert!(!h.work.path().join("ledger-home").exists());
    assert_eq!(h.fr.st.lock().unwrap().inbox_queries.len(), 2);
}

#[tokio::test]
async fn _5162_帳本不能寫的時候照舊從信箱收() {
    let mut h = harness(&TWO).await;
    let other = crate::ledger_files::Ledger::at(&h.work.path().join("ledger-home")).writer().unwrap();
    h.fr.pair(&[(HER, "T-乙")]);
    h.fr.say(1, letter(1, json!({})));
    h.core.pull("startup", T0 + 1).await;
    h.core.pull("poll", T0 + 2).await;
    assert_eq!(h.said().len(), 1);
    worker_ok(&mut h.core, &uid(1), T0 + 3).await;
    assert_eq!(h.fr.st.lock().unwrap().acked, [uid(1)]);
    assert_eq!(h.core.log.count("cannot write here (not_writer)"), 1);
    drop(other);
    h.fr.say(2, letter(2, json!({})));
    h.core.pull("poll", T0 + 4).await;
    h.core.pull("poll", T0 + 5).await;
    assert_eq!(h.said().len(), 2);
}

#[tokio::test]
async fn _5162_某個對話的狀態檔讀不懂_那個對話退回信箱_不漏信() {
    let mut h = harness(&TWO).await;
    let rooms = h.ledger().join("rooms");
    std::fs::create_dir_all(&rooms).unwrap();
    std::fs::write(rooms.join(format!("{ROOM}.state.json")), json!({ "v": 9 }).to_string()).unwrap();
    h.fr.pair(&[(HER, "T-乙")]);
    h.fr.say(1, letter(1, json!({})));
    h.core.pull("startup", T0 + 1).await;
    h.core.pull("poll", T0 + 2).await;
    assert_eq!(h.said().len(), 1);
    assert!(h.core.log.has("not usable, its mail comes from the inbox: unknown_version"));
    worker_ok(&mut h.core, &uid(1), T0 + 3).await;
    assert_eq!(h.fr.st.lock().unwrap().acked, [uid(1)]);
}

#[tokio::test]
async fn _5162_送不出去的信先不算做完_後台不通時下次再報() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.sink.down.store(true, Ordering::SeqCst);
    h.fr.say(1, letter(1, json!({})));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    assert!(h.said().is_empty());
    h.sink.down.store(false, Ordering::SeqCst);
    h.core.pull("poll", T0 + 3).await;
    assert_eq!(h.said().len(), 1);
    assert_eq!(h.events(), [("claimed".to_string(), 1)], "同一次領取接著做，不多算一次");
    h.fr.st.lock().unwrap().dm.fail = vec!["room_ack".into()];
    worker_ok(&mut h.core, &uid(1), T0 + 4).await;
    assert!(h.fr.seat(HER).done.is_empty());
    std::fs::remove_file(h.work.path().join("pending.json")).unwrap();
    let mut h = h.reopened(T0 + 5).await;
    h.core.pull("startup", T0 + 5).await;
    assert!(h.said().is_empty(), "本機做過的，後台還沒收到回報、信箱裡還看得到，也不再交一次");
    h.fr.st.lock().unwrap().dm.fail.clear();
    h.core.pull("poll", T0 + 6).await;
    assert_eq!((h.fr.seat(HER).done, h.said().len()), (vec![1], 0));
}

#[tokio::test]
async fn _5162_做得久的一直續期_不會被當成逾時() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull_mail("bell-mail", T0).await;
    for i in 1..=8u64 {
        h.core.ledger_tick_for_test(T0 + i * 5 * 60_000).await;
    }
    let ledger = crate::ledger_files::Ledger::at(&h.work.path().join("ledger-home"));
    let now = (T0 + 41 * 60_000) as i64;
    let other = crate::ledger_hand::ledger_take(&ledger, &json!({ "room": ROOM }), HER, 1, "someone", now);
    assert_eq!(other["error"], "taken");
}

#[tokio::test]
async fn _5162_開關關回去_改回信箱_沒做完的照樣收得到() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    worker_ok(&mut h.core, &uid(1), T0 + 3).await;
    h.fr.st.lock().unwrap().dm.on = false;
    h.fr.put(letter(2, json!({})));
    h.core.pull("poll", T0 + 4).await;
    assert_eq!(h.said().len(), 2);
    worker_ok(&mut h.core, &uid(2), T0 + 5).await;
    assert_eq!(h.fr.st.lock().unwrap().acked, [uid(2)]);
    assert!(h.ledger().join("rooms").exists(), "關回去檔案留著");
}

async fn with_groups(on: bool) -> H {
    let h = harness(&TWO).await;
    h.fr.st.lock().unwrap().dm.on = on;
    h
}

const BOTH: [&str; 2] = ["T~T-甲", "T~T-乙"];

#[tokio::test]
async fn _5162_群組走帳本_交出去的全文和舊路逐字相同_含前文() {
    let (mut old, mut new) = (with_groups(false).await, with_groups(true).await);
    for h in [&mut old, &mut new] {
        h.group(group(9, &BOTH, &[(5, "T-乙"), (8, "T-甲"), (8, "T-乙")]));
        h.core.pull("startup", T0 + 1).await;
    }
    assert_eq!(old.said().len(), 3);
    let sorted = |h: &H| { let mut t = h.texts(); t.sort(); t };
    assert!(sorted(&new) == sorted(&old), "走帳本的\n{}\n舊路的\n{}", new.texts().join("\n"), old.texts().join("\n"));
}

#[tokio::test]
async fn _5162_群組兩位成員一次讀回來_前文從本機拿_只回報已讀() {
    let mut h = with_groups(true).await;
    h.group(group(9, &BOTH, &[(5, "T-乙"), (8, "T-甲"), (8, "T-乙")]));
    h.core.pull("startup", T0 + 1).await;
    h.core.pull("poll", T0 + 2).await;
    assert_eq!(h.said().len(), 3);
    let reads = h.fr.calls("room_read");
    assert_eq!(reads.iter().filter(|b| b["by_node"] == true).count(), 1);
    let mut marks: Vec<(String, u64)> = reads.iter().filter(|b| b["mark"] == true).map(|b| (b["as_agent"].as_str().unwrap().into(), b["since"].as_u64().unwrap() + 1)).collect();
    marks.sort();
    assert_eq!(marks, [("T-乙".to_string(), 9), ("T-甲".to_string(), 9)]);
    assert!(h.fr.st.lock().unwrap().room_reads.is_empty(), "前文不再另外問後台");
    assert!(h.fr.calls("room_ack").is_empty() && h.fr.calls("room_delivered").is_empty(), "收到哪、處理到哪只記在本機");
}

#[tokio::test]
async fn _5162_群組重開_關回去_再打開_都不重播() {
    let mut h = with_groups(true).await;
    h.group(group(6, &BOTH, &[(5, "T-乙")]));
    h.core.pull("startup", T0 + 1).await;
    assert_eq!(h.said().len(), 1);
    let mut h = h.reopened(T0 + 60_000).await;
    h.core.pull("startup", T0 + 60_000).await;
    assert!(h.said().is_empty());
    h.fr.st.lock().unwrap().dm.on = false;
    h.core.pull("poll", T0 + 60_001).await;
    assert!(h.said().is_empty(), "關回去接著本機的位置");
    h.group(group(8, &BOTH, &[(5, "T-乙"), (7, "T-乙")]));
    h.core.pull("poll", T0 + 60_002).await;
    assert_eq!(h.said().len(), 1);
    h.fr.st.lock().unwrap().dm.on = true;
    std::fs::remove_file(h.work.path().join("pending.json")).unwrap();
    let mut h = h.reopened(T0 + 70_000).await;
    h.core.pull("startup", T0 + 70_000).await;
    h.core.pull("poll", T0 + 70_001).await;
    assert!(h.said().is_empty(), "關著的時候處理過的，打開後不再交一次");
}

#[tokio::test]
async fn _5162_群組第一次看到_從已讀或最新起算_不補播舊訊息() {
    let mut h = with_groups(true).await;
    let mut g = group(30, &BOTH, &[(10, "T-乙"), (30, "T-甲"), (30, "T-乙")]);
    g["mine"] = json!([{ "member": "T~T-甲", "read_seq": 0 }, { "member": "T~T-乙", "read_seq": 20 }]);
    h.group(g);
    h.core.pull("startup", T0 + 1).await;
    assert_eq!(h.said().len(), 1);
    assert!(h.said()[0].contains("群組第 30 則") && h.said()[0].contains("to=T-乙"), "{:?}", h.said());
}

#[tokio::test]
async fn _5162_群組一輪只交一則_前一則沒交完就先不推過去() {
    let mut h = with_groups(true).await;
    h.core.cfg.one_per_turn = true;
    h.group(group(6, &["T~T-乙"], &[(4, "T-乙"), (6, "T-乙")]));
    h.core.pull("startup", T0 + 1).await;
    assert_eq!(h.said().len(), 1);
    let first = super::super::rooms::room_uuid(GROUP, 4, "T~T-乙");
    worker_ok(&mut h.core, &first, T0 + 2).await;
    h.core.pull_rooms(T0 + 3).await;
    assert_eq!(h.said().len(), 2);
    assert!(h.said()[1].contains("群組第 6 則"));
}

#[tokio::test]
async fn _5162_被移出群組就停收_不留領到一半的() {
    let mut h = with_groups(true).await;
    h.group(group(6, &BOTH, &[(5, "T-乙")]));
    h.core.pull("startup", T0 + 1).await;
    h.fr.st.lock().unwrap().rooms.clear();
    h.core.pull("poll", T0 + 2).await;
    let state: Value = serde_json::from_str(&std::fs::read_to_string(h.ledger().join("rooms").join(format!("{GROUP}.state.json"))).unwrap()).unwrap();
    assert!(state["seats"].as_object().unwrap().values().all(|s| s["left_at_seq"].is_u64()), "{state}");
}

const HOUR: u64 = 3_600_000;

#[tokio::test]
async fn _5162_設備被撤銷_一直被拒滿一小時才清掉本機的信_鎖檔留著() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull_mail("bell-mail", T0 + 1).await;
    let hot = h.ledger().join("rooms").join(format!("{ROOM}.jsonl"));
    h.fr.st.lock().unwrap().dm.refuse = true;
    for i in 0..30 {
        h.core.pull("poll", T0 + 2 + i * 60_000).await;
    }
    assert!(hot.exists(), "半小時內不清");
    h.fr.st.lock().unwrap().dm.refuse = false;
    h.core.pull("poll", T0 + 31 * 60_000).await;
    h.fr.st.lock().unwrap().dm.refuse = true;
    for i in 32..90 {
        h.core.pull("poll", T0 + i * 60_000).await;
    }
    assert!(hot.exists(), "中間通過一次，重新算一小時");
    h.fr.st.lock().unwrap().dm.refuse = false;
    h.fr.st.lock().unwrap().fail_inbox = 200;
    for i in 90..200 {
        h.core.pull("poll", T0 + i * 60_000).await;
    }
    assert!(hot.exists(), "後台壞掉不算撤銷");
    h.fr.st.lock().unwrap().fail_inbox = 0;
    h.core.pull("poll", T0 + 200 * 60_000).await;
    h.fr.st.lock().unwrap().dm.refuse = true;
    for i in 201..263 {
        h.core.pull("poll", T0 + i * 60_000).await;
    }
    let left: Vec<String> = std::fs::read_dir(h.ledger().join("rooms")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert!(left.iter().all(|n| n.ends_with(".lock")), "{left:?}");
}

#[tokio::test]
async fn _5162_領了四次都沒做完_記終局_跟寄件人說一次() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull_mail("bell-mail", T0 + 1).await;
    let mut now = T0;
    for _ in 0..3 {
        now += 11 * 60_000;
        std::fs::remove_file(h.work.path().join("pending.json")).unwrap();
        h = h.reopened(now).await;
        h.core.pull("startup", now).await;
        assert_eq!(h.said().len(), 1);
    }
    now += 11 * 60_000;
    std::fs::remove_file(h.work.path().join("pending.json")).unwrap();
    h = h.reopened(now).await;
    h.core.pull("startup", now).await;
    assert!(h.said().is_empty(), "第五次不再交");
    let before = h.fr.sent().len();
    for i in 1..4 {
        h.core.ledger_tick_for_test(now + i * 16 * 60_000).await;
    }
    let told: Vec<Value> = h.fr.sent().split_off(before);
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(told[0]["body"].as_str().unwrap().contains("交出去四次都沒有做完") && told[0]["reply_to"] == json!(uid(1)) && told[0]["to_node"] == "W");
    assert_eq!(h.events().last().unwrap(), &("failed".to_string(), 1));
    assert_eq!(h.fr.seat(HER).done, [1], "水位越過它，後台不再送來");
}

#[tokio::test]
async fn _5162_每天切一次檔_舊的信進歸檔_九十天後清掉() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0).await;
    h.fr.say(1, letter(1, json!({ "expects_reply": false })));
    h.core.pull_mail("bell-mail", T0 + 1).await;
    worker_ok(&mut h.core, &uid(1), T0 + 2).await;
    let archive = h.ledger().join("archive").join(ROOM);
    let files = |dir: &std::path::Path| std::fs::read_dir(dir).map(|d| d.count()).unwrap_or(0);
    h.core.ledger_tick_for_test(T0 + 3).await;
    h.core.ledger_tick_for_test(T0 + 9 * 24 * HOUR).await;
    assert_eq!(files(&archive), 1);
    h.fr.say(2, letter(2, json!({ "created_at": "2023-11-23T22:00:00.000000+00:00" })));
    h.core.pull("poll", T0 + 9 * 24 * HOUR + 1).await;
    assert_eq!(h.said().len(), 2, "切過檔照樣收");
    h.core.ledger_tick_for_test(T0 + 95 * 24 * HOUR).await;
    assert!(!archive.join("2023-11-14.jsonl").exists());
}
