use super::*;
use fake::{DmRoom, DmSeat};

mod burst;
mod clock_back_8809;
pub(crate) mod fake;
mod gaps;
mod groups;
mod mainline;
mod pi;
mod renamed;
mod report;
mod respond;
mod room_head;
mod rooms_back;
mod revoked;
mod screen;
mod tips;
mod into_terminal;
mod typed;
mod undone;
pub(crate) mod world;

pub(super) use fake::DmFake;

pub(super) fn answered(s: &mut FState, action: &str, body: &Value) -> Option<(u16, Value)> {
    let groups = s.rooms.clone();
    s.room_lists += usize::from(action == "room_list" && s.dm.on);
    s.dm.answer(action, body, &groups)
}

const ROOM: &str = "dm-00000000000000000001";
const HER: &str = "n:T/T-乙";
const HIM: &str = "n:T/T-甲";

pub(super) fn letter(n: u32, extra: Value) -> Value {
    let mut m = mail(n, json!({ "created_at": format!("2023-11-14T22:{:02}:{:02}.000000+00:00", n / 60 % 60, n % 60), "sender_device": "工作機", "sender_engine": "claude", "from_owner": true, "voice": false }));
    for (k, v) in extra.as_object().unwrap() {
        m[k] = v.clone();
    }
    m
}

pub(super) fn in_room(mut l: Value, seq: u64) -> Value {
    l["room"] = json!(ROOM);
    l["seq"] = json!(seq);
    l
}

impl FakeRelay {
    pub(super) fn pair(&self, seats: &[(&str, &str)]) {
        let mut s = self.st.lock().unwrap();
        s.dm.on = true;
        let seats = seats.iter().map(|(id, label)| (id.to_string(), DmSeat { label: label.to_string(), ..Default::default() })).collect();
        s.dm.rooms.insert(ROOM.into(), DmRoom { seats, ..Default::default() });
    }

    fn say(&self, seq: u64, l: Value) {
        self.say_to(HER, seq, l);
    }

    pub(super) fn say_to(&self, seat: &str, seq: u64, mut l: Value) {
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

pub(super) fn steps_in(work: &std::path::Path) -> Vec<(String, u64)> {
    let text = std::fs::read_to_string(work.join("ledger-home/ledger/rooms").join(format!("{ROOM}.ledger.jsonl"))).unwrap_or_default();
    text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).map(|e| (e["e"].as_str().unwrap().to_string(), e["seq"].as_u64().unwrap())).collect()
}

impl H {
    fn ledger(&self) -> std::path::PathBuf {
        self.work.path().join("ledger-home").join("ledger")
    }

    fn events(&self) -> Vec<(String, u64)> {
        steps_in(self.work.path())
    }

    fn state(&self) -> Value {
        serde_json::from_str(&std::fs::read_to_string(self.ledger().join("rooms").join(format!("{ROOM}.state.json"))).unwrap()).unwrap()
    }

    fn answered_directly(&self, n: u32) {
        let dir = self.work.path().join("replied");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(uid(n)), T0.to_string()).unwrap();
    }

    fn answered_in_ledger(&self, member: &str, n: u32, at: u64) {
        let got = crate::ledger_desk::ledger_answered(&crate::ledger_files::Ledger::at(&self.work.path().join("ledger-home")), member, &uid(n), at as i64);
        assert_eq!(got["error"], Value::Null, "{got}");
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
        json!({ "seq": s, "from": "W~W-政策", "from_name": "政策", "from_label": "政策（王小明）", "from_kind": "ai", "relation": "mine_ai", "trust": "member", "body": format!("群組第 {s} 則"), "mentions": [], "at": format!("2023-11-14T22:13:{:02}.000000+00:00", s % 60), "forMe": me })
    }).collect();
    json!({ "id": GROUP, "name": "專案群", "last_seq": last, "mine": mine.iter().map(|m| json!({ "member": m, "read_seq": 1 })).collect::<Vec<_>>(), "messages": msgs })
}

impl H {
    fn group(&self, g: Value) {
        self.fr.st.lock().unwrap().rooms = vec![g];
    }

    fn texts(&self) -> Vec<String> {
        self.said().iter().map(|t| t.lines().filter(|l| !["你與收發室的往來記錄在：", "ASN 的其他用法打 ", "查以前聊過什麼用 "].iter().any(|s| l.starts_with(s))).collect::<Vec<_>>().join("\n")).collect()
    }
}

const TWO: [(&str, &str); 2] = [("T-甲", "idle"), ("T-乙", "idle")];

#[tokio::test]
async fn _5162_開關打開_交給收發室的全文和舊路逐字相同() {
    let kinds = [json!({}), json!({ "expects_reply": false }), json!({ "voice": true }), json!({ "trust": "owner", "from_agent": "u:0123456789ab", "sender_display": "王小明" }), json!({ "attachments": [{ "id": uid(77), "name": "圖.png", "mime": "image/png", "bytes": 12 }] })];
    let (mut old, mut new) = (harness(&TWO).await, harness(&TWO).await);
    new.fr.pair(&[(HER, "T-乙")]);
    new.core.pull("startup", T0 + 1).await;
    for (i, extra) in kinds.into_iter().enumerate() {
        let l = letter(i as u32 + 1, extra);
        old.fr.put(in_room(l.clone(), i as u64 + 1));
        new.fr.say(i as u64 + 1, l);
    }
    old.core.pull_mail("bell-mail", T0 + 2).await;
    new.core.pull_mail("bell-mail", T0 + 2).await;
    assert_eq!(old.said().len(), 5);
    assert!(new.texts() == old.texts(), "走帳本的\n{}\n走信箱的\n{}", new.texts().join("\n"), old.texts().join("\n"));
    assert_eq!(new.events().len(), 5, "五封都是從帳本領的");
}

#[tokio::test]
async fn _9408_一對一的信_標頭有房間編號和序號_同一段對話同一個編號_通知和沒進房間的信沒有() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    for (n, seq) in [(1, 3), (2, 4), (3, 7)] {
        h.fr.say(seq, letter(n, json!({})));
    }
    h.fr.put(letter(4, json!({ "to_agent": "T-乙" })));
    h.fr.put(letter(5, json!({ "kind": "notice:bridge", "from_agent": "收發室", "expects_reply": false })));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    h.core.pull("poll", T0 + 3).await;
    let said = h.said();
    let of = |n: u32| {
        let text = said.iter().find(|t| t.contains(&format!("\n信件編號：{}\n", uid(n)))).unwrap_or_else(|| panic!("第 {n} 封沒交出去：{said:#?}"));
        text.lines().filter(|l| l.starts_with("房間")).map(String::from).collect::<Vec<_>>()
    };
    for (n, seq) in [(1, 3), (2, 4), (3, 7)] {
        assert_eq!(of(n), [format!("房間編號：{ROOM}"), format!("房間序號：{seq}")]);
    }
    assert_eq!((of(4), of(5)), (vec![], vec![]));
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
    assert!(h.said()[0].contains("\n收件人：T-乙\n") && h.said()[1].contains("\n收件人：T-甲\n"), "{:?}", h.said());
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

const HOUR: u64 = 3_600_000;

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
