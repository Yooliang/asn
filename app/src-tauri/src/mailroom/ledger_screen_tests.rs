use super::ledger_files::Ledger;
use super::ledger_cloud::{ledger_accept, ledger_sync};
use super::ledger_desk::ledger_read;
use super::ledger_kit_tests::{at_text, ok, seqs, A, DAY, T0};
use super::ledger_screen::{person_of, with_reader_key, ScreenBook};
use serde_json::{json, Value};
use std::path::Path;

const ME: &str = "u:11111111-1111-4111-8111-111111111111";
const OTHER: &str = "u:22222222-2222-4222-8222-222222222222";
const ROOM: &str = "r-0123456789ab";

const IN: fn() -> bool = || true;

struct Cloud {
    rows: Vec<(String, i64)>,
}

impl Cloud {
    fn say(&mut self, n: usize, ms: i64) {
        for _ in 0..n {
            self.rows.push((format!("第 {} 則", self.rows.len() + 1), ms));
        }
    }

    fn last(&self) -> i64 {
        self.rows.len() as i64
    }

    fn row(&self, seq: i64) -> Value {
        let (body, ms) = &self.rows[seq as usize - 1];
        json!({"seq": seq, "at": at_text(*ms), "from": "x:amei", "from_name": "小美", "from_kind": "human", "relation": "other", "trust": "member", "from_label": "小美", "body": body, "mentions": [], "is_seed": false, "wake_ok": true, "reply_to": null, "wake_info": null, "read_count": 1})
    }

    fn page(&self, me: &str, visible: i64, since: i64, limit: usize) -> Value {
        let messages: Vec<Value> = (since.max(visible) + 1..=self.last()).take(limit).map(|s| self.row(s)).collect();
        json!({"since": since, "full": messages.len() >= limit, "messages": messages, "last_seq": self.last(), "key": format!("~{me}"), "seen": true})
    }
}

fn cloud(n: usize) -> Cloud {
    let mut c = Cloud { rows: Vec::new() };
    c.say(n, T0);
    c
}

fn shelf() -> (tempfile::TempDir, ScreenBook) {
    let home = tempfile::tempdir().unwrap();
    let book = ScreenBook::at(home.path());
    (home, book)
}

fn held(book: &ScreenBook, me: &str, since: i64, limit: i64) -> Vec<(i64, String)> {
    let got = ok(book.read(me, ROOM, &json!({"from": since + 1, "to": since + limit})));
    let upto = got["missing"][0][0].as_i64().map_or(i64::MAX, |n| n - 1);
    got["messages"].as_array().unwrap().iter().filter(|m| m["seq"].as_i64().unwrap() <= upto).map(|m| (m["seq"].as_i64().unwrap(), m["msg"]["body"].as_str().unwrap().to_string())).collect()
}

fn numbers(list: &[(i64, String)]) -> Vec<i64> {
    list.iter().map(|m| m.0).collect()
}

fn state(home: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(home.join("ledger/rooms").join(format!("{ROOM}.state.json"))).unwrap()).unwrap()
}

#[test]
fn 存進手機的訊息_程式關掉重開還在() {
    let (home, book) = shelf();
    let c = cloud(60);
    assert_eq!(held(&book, ME, 10, 50), vec![], "還沒存過：什麼都沒有，不是錯誤");
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 10, 50)));
    drop(book);
    let again = ScreenBook::at(home.path());
    let got = held(&again, ME, 10, 50);
    assert_eq!(numbers(&got), (11..=60).collect::<Vec<_>>());
    assert_eq!(got[0].1, "第 11 則");
    assert_eq!(numbers(&held(&again, ME, 5, 50)), Vec::<i64>::new(), "第 6 到 10 號沒拿過，不能說有");
}

#[test]
fn 往上翻補上舊的_隔很久沒開中間缺一段_都不會說成有() {
    let (_home, book) = shelf();
    let mut c = cloud(60);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 10, 50)));
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 10)));
    assert_eq!(numbers(&held(&book, ME, 0, 60)), (1..=60).collect::<Vec<_>>());
    c.say(400, T0);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 260, 200)));
    assert_eq!(numbers(&held(&book, ME, 55, 200)), (56..=60).collect::<Vec<_>>());
    assert_eq!(numbers(&held(&book, ME, 260, 200)), (261..=460).collect::<Vec<_>>());
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 60, 200)));
    assert_eq!(held(&book, ME, 0, 460).len(), 460);
}

#[test]
fn 連線直接送來的_接得上才存_跳號不存() {
    let (_home, book) = shelf();
    let mut c = cloud(3);
    ok(book.land(&IN, ME, ROOM, &json!([c.row(3)])));
    assert_eq!(held(&book, ME, 0, 50), vec![], "沒開過的對話不存");
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    c.say(3, T0);
    ok(book.land(&IN, ME, ROOM, &json!([c.row(4)])));
    ok(book.land(&IN, ME, ROOM, &json!([c.row(6)])));
    assert_eq!(numbers(&held(&book, ME, 0, 50)), vec![1, 2, 3, 4]);
}

#[test]
fn 登出後換一個人登入_看不到前一個人存的_本人登回來拿一次就接得上() {
    let (home, book) = shelf();
    let c = cloud(20);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    super::ledger_upkeep::forget_on_login_change(home.path().to_path_buf())();
    assert_eq!(state(home.path())["seats"], json!({}), "登出：本人那一份記號拿掉");
    assert_eq!(numbers(&held(&book, OTHER, 0, 50)), Vec::<i64>::new());
    ok(book.take(&IN, OTHER, ROOM, &c.page(OTHER, 15, 0, 50)));
    let got = ok(book.read(OTHER, ROOM, &json!({"from": 1, "to": 50})));
    assert_eq!(seqs(&got["messages"]), (16..=20).collect::<Vec<_>>(), "他加入以前的那幾則，手機裡有也不給他");
    super::ledger_upkeep::forget_on_login_change(home.path().to_path_buf())();
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 10, 50)));
    assert_eq!(numbers(&held(&book, ME, 0, 50)), (1..=20).collect::<Vec<_>>());
}

#[test]
fn 登出時還在路上的回應_晚到了不存進下一個人那一份() {
    let (home, book) = shelf();
    let c = cloud(5);
    let late = c.page(ME, 0, 0, 50);
    assert_eq!(book.take(&IN, OTHER, ROOM, &late)["error"], "not_yours");
    assert!(!home.path().join("ledger/rooms").exists());
}

#[test]
fn 後台說已經不是成員_舊的也不再給_重新加入從新的開始接() {
    let (_home, book) = shelf();
    let mut c = cloud(5);
    ok(book.leave(ME, ROOM));
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    ok(book.leave(ME, ROOM));
    assert_eq!(held(&book, ME, 0, 50), vec![]);
    c.say(2, T0);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 5, 0, 50)));
    assert_eq!(numbers(&held(&book, ME, 5, 50)), vec![6, 7]);
}

#[test]
fn 每天整理一次_七天前讀過的搬走_滿九十天的刪掉_畫面要的還在() {
    let (home, book) = shelf();
    let mut c = Cloud { rows: Vec::new() };
    c.say(5, T0 - 95 * DAY);
    c.say(5, T0 - 9 * DAY);
    c.say(5, T0);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    book.tidy_daily(T0 - DAY + 60_000);
    let hot = || std::fs::read_to_string(home.path().join("ledger/rooms").join(format!("{ROOM}.jsonl"))).unwrap().lines().count();
    assert_eq!(hot(), 5, "只有最近七天的留在熱檔");
    book.tidy_daily(T0);
    let days: Vec<String> = std::fs::read_dir(home.path().join("ledger/archive").join(ROOM)).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(days.len(), 1, "{days:?}");
    assert_eq!(numbers(&held(&book, ME, 5, 50)), (6..=15).collect::<Vec<_>>());
}

#[tokio::test]
async fn 這台手機從帳號移除_後台說撤銷才整份清掉() {
    let (home, book) = shelf();
    let c = cloud(5);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    for (reason, left) in [("unknown", 5), ("revoked", 0)] {
        let r = crate::relay::Relay::new(refusing(reason), "k".into(), "P".into(), "P-ASN".into());
        r.report_presence("0.1", std::time::Duration::from_secs(5)).await;
        book.wipe_if_removed(&r);
        assert_eq!(held(&book, ME, 0, 50).len(), left, "{reason}");
    }
    assert!(!home.path().join("ledger/rooms").join(format!("{ROOM}.jsonl")).exists());
}

fn refusing(reason: &str) -> String {
    use std::io::{Read, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
    let body = json!({"error": "unauthorized", "reason": reason}).to_string();
    std::thread::spawn(move || {
        for c in l.incoming() {
            let Ok(mut c) = c else { break };
            let mut buf = [0u8; 8192];
            let got = c.read(&mut buf);
            let sent = write!(c, "HTTP/1.1 401 X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            assert!(got.is_ok() && sent.is_ok());
        }
    });
    url
}

#[test]
fn 別的程式正在寫_說沒存_放手後照常存() {
    let (home, book) = shelf();
    let c = cloud(2);
    let other = Ledger::at(home.path());
    let taken = other.writer().ok().unwrap();
    assert_eq!(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)), json!({"ok": true, "kept": false}));
    assert_eq!(held(&book, ME, 0, 50), vec![]);
    drop(taken);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    assert_eq!(numbers(&held(&book, ME, 0, 50)), vec![1, 2]);
}

#[test]
fn 狀態檔壞了要講出原因_下一次讀完自己修好() {
    let (home, book) = shelf();
    let c = cloud(2);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    std::fs::write(home.path().join("ledger/rooms").join(format!("{ROOM}.state.json")), "壞掉").unwrap();
    assert_eq!(book.read(ME, ROOM, &json!({"from": 1, "to": 9}))["error"], "broken_state");
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    assert_eq!(numbers(&held(&book, ME, 0, 50)), vec![1, 2]);
}

#[test]
fn 登入憑證裡的人才算數_讀不懂就沒有人() {
    use base64::Engine;
    let token = |body: Value| format!("e30.{}.x", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(body.to_string()));
    assert_eq!(person_of(Some(&token(json!({"sub": "11111111-1111-4111-8111-111111111111"})))).as_deref(), Some(ME));
    for bad in [token(json!({"sub": "me"})), token(json!({})), "x".into(), "a.b.c".into(), String::new()] {
        assert_eq!(person_of(Some(&bad)), None, "{bad}");
    }
}

#[test]
fn 亂數走一遍_帳本說有的那幾則_內文都和後台一樣() {
    for seed in 1..=40u64 {
        let mut s = seed;
        let mut roll = |n: u64| {
            s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
            (s / 65_536) % n
        };
        let (home, book) = shelf();
        let given = std::cell::Cell::new(0);
        let mut c = cloud(roll(80) as usize);
        let (mut now, mut me, mut top) = (T0, ME, 0);
        for step in 0..60 {
            let visible = if me == ME { 0 } else { 20.min(c.last()) };
            let read = |since: i64, limit: usize| {
                let page = c.page(me, visible, since, limit);
                let got = held(&book, me, since, limit as i64);
                given.set(given.get() + got.len());
                let to = got.last().map_or(0, |m| m.0);
                for m in page["messages"].as_array().unwrap().iter().filter(|m| m["seq"].as_i64().unwrap() <= to) {
                    let mine = got.iter().find(|(seq, _)| m["seq"] == *seq).map(|m| m.1.as_str());
                    assert_eq!(mine, m["body"].as_str(), "種子 {seed} 第 {step} 步，第 {} 則", m["seq"]);
                }
                ok(book.take(&IN, me, ROOM, &page));
            };
            match roll(8) {
                0 => c.say(roll(5) as usize, now),
                1 => c.say(roll(300) as usize, now),
                2 => { read((c.last() - 50).max(0), 50); top = c.last(); }
                3 => { read(top.max(c.last() - 200), 200); top = c.last(); }
                4 => read(roll(c.last() as u64 + 1) as i64, 1 + roll(60) as usize),
                5 => { c.say(1, now); ok(book.land(&IN, me, ROOM, &json!([c.row(c.last())]))); }
                6 => { super::ledger_upkeep::forget_on_login_change(home.path().to_path_buf())(); me = if me == ME { OTHER } else { ME }; top = 0; }
                _ => { now += roll(4) as i64 * DAY; book.tidy_daily(now); }
            }
        }
        assert!(given.get() > 0, "種子 {seed} 從頭到尾帳本都說沒有");
    }
}

#[test]
fn 好友對話那一頁_後台沒說是誰的_照這次用的憑證補上_沒登入不補() {
    use base64::Engine;
    let token = format!("e30.{}.x", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json!({"sub": &ME[2..]}).to_string()));
    assert_eq!(with_reader_key(json!({"messages": []}), Some(&token)), json!({"messages": [], "key": format!("~{ME}")}));
    assert_eq!(with_reader_key(json!({"messages": []}), None), json!({"messages": []}));
}

#[test]
fn 好友對話_跳號的地方不說有_一次最多給最近五百則_記成一對一() {
    const DM: &str = "dm-0123456789abcdef0123";
    let (home, book) = shelf();
    let said = |seq: i64| json!({"seq": seq, "legacy_id": format!("l{seq}"), "dir": if seq % 2 == 0 { "me" } else { "them" }, "from": if seq % 2 == 0 { "u:me" } else { "p:p_0123456789abcdef0123" }, "from_node": "W", "body": format!("第 {seq} 則"), "at": at_text(T0)});
    let page = |seqs: Vec<i64>| json!({"since": seqs[0] - 1, "messages": seqs.iter().map(|s| said(*s)).collect::<Vec<_>>(), "last_seq": seqs.last(), "full": false, "key": format!("~{ME}"), "seen": true});
    let all = |book: &ScreenBook| ok(book.read(ME, DM, &json!({"from": 1, "to": 9_007_199_254_740_991_i64})));
    ok(book.take(&IN, ME, DM, &page(vec![11, 12, 14])));
    let got = all(&book);
    assert_eq!(seqs(&got["messages"]), vec![11, 12, 14]);
    assert_eq!(got["messages"][0]["msg"]["body"], "第 11 則");
    ok(book.take(&IN, ME, DM, &page((9..=2500).collect())));
    let got = all(&book);
    assert_eq!((seqs(&got["messages"]), &got["missing"]), ((2001..=2500).collect::<Vec<_>>(), &json!([[1, 2000]])));
    ok(book.take(&IN, ME, DM, &page(vec![2600, 2601])));
    let got = all(&book);
    assert_eq!(got["missing"].as_array().unwrap().last(), Some(&json!([2501, 2599])), "隔很久沒開，中間那段要說沒有");
    let state: Value = serde_json::from_slice(&std::fs::read(home.path().join("ledger/rooms").join(format!("{DM}.state.json"))).unwrap()).unwrap();
    assert_eq!(state["kind"], "dm");
}

#[tokio::test]
async fn 撤銷時清到一半被關掉_下次開起來接著清完() {
    let (home, book) = shelf();
    let mut c = Cloud { rows: Vec::new() };
    c.say(5, T0 - 9 * DAY);
    c.say(5, T0);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    book.tidy_daily(T0);
    drop(book);
    let archive = home.path().join("ledger/archive").join(ROOM);
    assert!(archive.exists());
    for f in ["jsonl", "state.json"] {
        std::fs::remove_file(home.path().join("ledger/rooms").join(format!("{ROOM}.{f}"))).unwrap();
    }
    let r = crate::relay::Relay::new(refusing("revoked"), "k".into(), "P".into(), "P-ASN".into());
    r.report_presence("0.1", std::time::Duration::from_secs(5)).await;
    ScreenBook::at(home.path()).wipe_if_removed(&r);
    assert!(!archive.exists());
}

#[test]
fn 寫到一半被系統關掉的暫存檔_下次存檔時清掉() {
    let (home, book) = shelf();
    let c = cloud(2);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    drop(book);
    let half = home.path().join("ledger/rooms").join(format!("{ROOM}.jsonl.4242.tmp"));
    std::fs::write(&half, "一半的內文").unwrap();
    let again = ScreenBook::at(home.path());
    ok(again.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    assert!(!half.exists());
    assert_eq!(numbers(&held(&again, ME, 0, 50)), vec![1, 2]);
}

#[test]
fn 存檔時登出_不留下本人那一份記號() {
    let c = cloud(3);
    for allowed in [0, 1] {
        let (home, book) = shelf();
        let asked = std::cell::Cell::new(0);
        let left_midway = || asked.replace(asked.get() + 1) < allowed;
        assert_eq!(book.take(&left_midway, ME, ROOM, &c.page(ME, 0, 0, 50))["error"], "signed_out");
        assert_eq!(held(&book, ME, 0, 50), vec![], "第 {allowed} 次之後登出");
        if allowed == 1 {
            assert_eq!(state(home.path())["seats"], json!({}));
        }
        ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
        assert_eq!(numbers(&held(&book, ME, 0, 50)), vec![1, 2, 3], "再登入照樣接得上");
    }
}

fn unseen(seq: i64) -> bool {
    seq % 11 == 5
}

fn holed(mut page: Value) -> Value {
    if let Some(list) = page["messages"].as_array_mut() {
        list.retain(|m| !unseen(m["seq"].as_i64().unwrap()));
    }
    page
}

struct Bridge {
    ledger: Ledger,
    from: i64,
}

impl Bridge {
    fn page(&self, c: &Cloud, since: i64) -> Value {
        let upto = c.last().min(since.max(self.from) + 100);
        let rows: Vec<Value> = (since.max(self.from) + 1..=upto)
            .map(|s| {
                let mut row = c.row(s);
                row["for_me"] = json!(s % 3 == 0);
                row
            })
            .collect();
        json!({"since": since, "seen_from": self.from.min(since), "views": {A: rows}, "last_seq": upto, "full": upto < c.last()})
    }

    fn pull(&self, c: &Cloud, now: i64) {
        let (w, book) = (self.ledger.shared_writer().ok().unwrap(), json!({"room": ROOM}));
        let mut got = ok(ledger_sync(&w, &book, &json!({"kind": "group", "members": [{"id": A, "visible_from_seq": self.from}]}), now));
        while got["written_seq"].as_i64().unwrap() < c.last() {
            got = ok(ledger_accept(&w, &book, &self.page(c, got["written_seq"].as_i64().unwrap())));
        }
        while let Some(from) = got["missing"][A][0][0].as_i64() {
            let mut page = self.page(c, from - 1);
            page["fill"] = json!(A);
            got = ok(ledger_accept(&w, &book, &page));
        }
    }

    fn leave(&self, now: i64) {
        let w = self.ledger.shared_writer().ok().unwrap();
        ok(ledger_sync(&w, &json!({"room": ROOM}), &json!({"members": []}), now));
    }
}

#[test]
fn 亂數走一遍_橋和畫面寫同一份_夥伴的一則不少_畫面拿到的都對() {
    let (mut given, mut joined) = (0, 0);
    for seed in 1..=8u64 {
        let mut s = seed;
        let mut roll = |n: u64| {
            s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
            (s / 65_536) % n
        };
        let (home, book) = shelf();
        let mut c = cloud(roll(80) as usize);
        let (mut now, mut top, mut left_at, mut bridge) = (T0, 0, 0, None::<Bridge>);
        for step in 0..60 {
            let mut read = |since: i64, limit: usize| {
                for (seq, body) in held(&book, ME, since, limit as i64) {
                    given += 1;
                    assert_eq!(body, c.rows[seq as usize - 1].0, "種子 {seed} 第 {step} 步，第 {seq} 則");
                }
                ok(book.take(&IN, ME, ROOM, &holed(c.page(ME, 0, since, limit))));
            };
            match roll(10) {
                0 => c.say(roll(5) as usize, now),
                1 => c.say(roll(300) as usize, now),
                2 => { read((c.last() - 50).max(0), 50); top = c.last(); }
                3 => { read(top.max(c.last() - 200), 200); top = c.last(); }
                4 => read(roll(c.last() as u64 + 1) as i64, 1 + roll(60) as usize),
                5 => { c.say(1, now); if !unseen(c.last()) { ok(book.land(&IN, ME, ROOM, &json!([c.row(c.last())]))); } }
                6 => { super::ledger_upkeep::forget_on_login_change(home.path().to_path_buf())(); top = 0; }
                7 => { now += roll(4) as i64 * DAY; book.tidy_daily(now); }
                8 if roll(4) == 0 => { if let Some(b) = bridge.take() { b.leave(now); left_at = c.last(); } }
                _ => {
                    let b = bridge.get_or_insert_with(|| Bridge { ledger: Ledger::at(home.path()), from: left_at + roll((c.last() - left_at) as u64 + 1) as i64 });
                    b.pull(&c, now);
                }
            }
        }
        let Some(b) = bridge else { continue };
        joined += 1;
        b.pull(&c, now);
        let got = ok(ledger_read(&b.ledger, &json!({"room": ROOM}), A, &json!({"from": b.from + 1, "to": c.last()})));
        assert_eq!(got["missing"], json!([]), "種子 {seed}");
        let want: Vec<(i64, bool, &str)> = (b.from + 1..=c.last()).map(|s| (s, s % 3 == 0, c.rows[s as usize - 1].0.as_str())).collect();
        let have: Vec<(i64, bool, &str)> = got["messages"].as_array().unwrap().iter().map(|m| (m["seq"].as_i64().unwrap(), m["own"]["for_me"] == true, m["msg"]["body"].as_str().unwrap())).collect();
        assert_eq!(have, want, "種子 {seed}：夥伴少了或多了");
    }
    assert!(given > 200 && joined > 4, "{given} {joined}");
}

#[test]
fn 橋先收到的_本人還沒看過就不算看過_沒有新的就不碰檔案() {
    let (home, book) = shelf();
    let c = cloud(3);
    let bridge = Bridge { ledger: Ledger::at(home.path()), from: 0 };
    bridge.pull(&c, T0);
    let mut early = c.page(ME, 0, 0, 2);
    early["last_seq"] = json!(2);
    ok(book.take(&IN, ME, ROOM, &early));
    assert_eq!(state(home.path())["seats"][ME]["read_seq"], 2);
    let more = cloud(5);
    ok(book.take(&IN, ME, ROOM, &more.page(ME, 0, 0, 50)));
    assert_eq!((state(home.path())["written_seq"].clone(), numbers(&held(&book, ME, 0, 50))), (json!(3), vec![1, 2, 3]));
    ok(book.take(&IN, ME, ROOM, &cloud(9).page(ME, 0, 6, 50)));
    assert_eq!(state(home.path())["written_seq"], 3, "隔著一段沒收過的也不替橋往前寫");
    let file = home.path().join("ledger/rooms").join(format!("{ROOM}.state.json"));
    std::fs::write(&file, "壞掉").unwrap();
    ok(book.take(&IN, ME, ROOM, &cloud(9).page(ME, 0, 9, 50)));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "壞掉", "每幾秒問一次、沒有新的，不該每次都讀寫檔");
}

#[test]
fn 有夥伴的對話_連線直接送來的_橋收過才補_不替橋往前寫() {
    let (home, book) = shelf();
    let mut c = cloud(2);
    let bridge = Bridge { ledger: Ledger::at(home.path()), from: 0 };
    bridge.pull(&c, T0);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    c.say(2, T0);
    ok(book.land(&IN, ME, ROOM, &json!([c.row(3)])));
    assert_eq!(state(home.path())["written_seq"], 2);
    bridge.pull(&c, T0);
    ok(book.land(&IN, ME, ROOM, &json!([c.row(4)])));
    let got = ok(book.read(ME, ROOM, &json!({"from": 1, "to": 4})));
    assert_eq!((seqs(&got["messages"]), &got["missing"]), (vec![1, 2, 4], &json!([[3, 3]])));
}

#[test]
fn 橋寫的狀態檔壞了_畫面不搶著修_留給橋從後台補回夥伴的位置() {
    let (home, book) = shelf();
    let c = cloud(3);
    let bridge = Bridge { ledger: Ledger::at(home.path()), from: 0 };
    bridge.pull(&c, T0);
    let file = home.path().join("ledger/rooms").join(format!("{ROOM}.state.json"));
    std::fs::write(&file, "壞掉").unwrap();
    assert_eq!(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50))["error"], "broken_state");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "壞掉");
    bridge.pull(&c, T0);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    assert_eq!(numbers(&held(&book, ME, 0, 50)), vec![1, 2, 3]);
}

#[test]
fn 畫面存的已經搬進歸檔_夥伴才加入_共用的那一半換成橋拿到的() {
    let (home, book) = shelf();
    let mut c = Cloud { rows: Vec::new() };
    c.say(5, T0 - 9 * DAY);
    c.say(2, T0);
    let mut thin = c.page(ME, 0, 0, 50);
    for m in thin["messages"].as_array_mut().unwrap() {
        m.as_object_mut().unwrap().retain(|k, _| ["seq", "at", "from", "body", "relation"].contains(&k.as_str()));
    }
    ok(book.take(&IN, ME, ROOM, &thin));
    book.tidy_daily(T0);
    let bridge = Bridge { ledger: Ledger::at(home.path()), from: 0 };
    bridge.pull(&c, T0);
    let got = ok(ledger_read(&bridge.ledger, &json!({"room": ROOM}), A, &json!({"from": 1, "to": 7})));
    let names: Vec<&str> = got["messages"].as_array().unwrap().iter().filter_map(|m| m["msg"]["from_name"].as_str()).collect();
    assert_eq!(names, ["小美"; 7]);
}

#[test]
fn 本人隔很久才再開_中間沒看過的不拖累之後每一次() {
    let (home, book) = shelf();
    let c = cloud(60);
    let bridge = Bridge { ledger: Ledger::at(home.path()), from: 0 };
    bridge.pull(&c, T0);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 5)));
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 40, 50)));
    assert_eq!(state(home.path())["seats"][ME]["cursor"]["acked_seq"], 60);
}

#[test]
fn 熱檔掉了幾行_橋還沒補回來_畫面那一頁缺號不能說成本來就沒有() {
    let (home, book) = shelf();
    let c = cloud(5);
    let bridge = Bridge { ledger: Ledger::at(home.path()), from: 0 };
    bridge.pull(&c, T0);
    let hot = home.path().join("ledger/rooms").join(format!("{ROOM}.jsonl"));
    let text = std::fs::read_to_string(&hot).unwrap();
    std::fs::write(&hot, text.lines().filter(|l| !l.contains("第 3 則") && !l.contains("第 4 則")).map(|l| format!("{l}\n")).collect::<String>()).unwrap();
    let mut page = c.page(ME, 0, 0, 50);
    page["messages"].as_array_mut().unwrap().retain(|m| m["seq"] != 3 && m["seq"] != 4);
    ok(book.take(&IN, ME, ROOM, &page));
    bridge.pull(&c, T0);
    let got = ok(ledger_read(&bridge.ledger, &json!({"room": ROOM}), A, &json!({"from": 1, "to": 5})));
    assert_eq!(seqs(&got["messages"]), [1, 2, 3, 4, 5]);
}
