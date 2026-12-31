use super::ledger_cloud::{ledger_accept, ledger_sync};
use super::ledger_desk::ledger_read;
use super::ledger_files::Ledger;
use super::ledger_kit_tests::{ok, seqs, A, B, DAY, T0};
use super::ledger_screen::ScreenBook;
use super::ledger_screen_tests::*;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering::SeqCst};

fn unseen(seq: i64) -> bool {
    seq % 11 == 5
}

fn holed(mut page: Value) -> Value {
    let list = page["messages"].as_array().unwrap().clone();
    let seen: Vec<&Value> = list.iter().filter(|m| !unseen(m["seq"].as_i64().unwrap())).collect();
    page["messages"] = json!(seen);
    if let (true, Some(only)) = (seen.is_empty(), list.last()) {
        (page["full"], page["last_seq"]) = (json!(false), only["seq"].clone());
    }
    page
}

struct Bridge {
    ledger: Ledger,
    seats: Vec<(&'static str, i64)>,
}

fn bridge_for(home: &std::path::Path, seats: &[(&'static str, i64)]) -> Bridge {
    Bridge { ledger: Ledger::at(home), seats: seats.to_vec() }
}

fn theirs(c: &Cloud, seq: i64) -> Value {
    let mut row = c.row(seq);
    row["for_me"] = json!(seq % 3 == 0);
    row
}

impl Bridge {
    fn page(seats: &[(&'static str, i64)], c: &Cloud, since: i64) -> Value {
        let first = seats.iter().map(|s| s.1).min().unwrap();
        let upto = c.last().min(since.max(first) + 100);
        let views: serde_json::Map<String, Value> = seats.iter().map(|(m, from)| (m.to_string(), (since.max(*from) + 1..=upto).map(|s| theirs(c, s)).collect())).collect();
        json!({"since": since, "seen_from": first.min(since), "views": views, "last_seq": upto, "full": upto < c.last()})
    }

    fn sync(&self, now: i64) -> Value {
        let members: Vec<Value> = self.seats.iter().map(|(m, from)| json!({"id": m, "visible_from_seq": from})).collect();
        let w = self.ledger.shared_writer().ok().unwrap();
        ok(ledger_sync(&w, &json!({"room": ROOM}), &json!({"kind": "group", "members": members}), now))
    }

    fn pull(&self, c: &Cloud, now: i64) {
        let (w, book) = (self.ledger.shared_writer().ok().unwrap(), json!({"room": ROOM}));
        let mut got = self.sync(now);
        while got["written_seq"].as_i64().unwrap() < c.last() {
            got = ok(ledger_accept(&w, &book, &Bridge::page(&self.seats, c, got["written_seq"].as_i64().unwrap())));
        }
        while let Some((who, from)) = got["missing"].as_object().unwrap().iter().find_map(|(m, r)| Some((m.clone(), r[0][0].as_i64()?))) {
            let seat = self.seats.iter().find(|s| s.0 == who).unwrap();
            let mut page = Bridge::page(std::slice::from_ref(seat), c, from - 1);
            page["fill"] = json!(who);
            got = ok(ledger_accept(&w, &book, &page));
        }
    }

    fn check(&self, c: &Cloud, why: &str) {
        for (who, from) in &self.seats {
            let got = ok(ledger_read(&self.ledger, &json!({"room": ROOM}), who, &json!({"from": from + 1, "to": c.last()})));
            assert_eq!(got["missing"], json!([]), "{why} {who}");
            let want: Vec<(i64, bool, &str)> = (from + 1..=c.last()).map(|s| (s, s % 3 == 0, c.rows[s as usize - 1].0.as_str())).collect();
            let have: Vec<(i64, bool, &str)> = got["messages"].as_array().unwrap().iter().map(|m| (m["seq"].as_i64().unwrap(), m["own"]["for_me"] == true, m["msg"]["body"].as_str().unwrap())).collect();
            assert_eq!(have, want, "{why}：{who} 少了或多了");
        }
    }
}

fn nothing_hidden(book: &ScreenBook, c: &Cloud, why: &str) {
    let got = ok(book.read(ME, ROOM, &json!({"from": 1, "to": c.last()})));
    let told = |s: i64| got["messages"].as_array().unwrap().iter().any(|m| m["seq"] == s) || got["missing"].as_array().unwrap().iter().any(|r| (r[0].as_i64().unwrap()..=r[1].as_i64().unwrap()).contains(&s));
    let top = got["messages"].as_array().unwrap().last().map_or(0, |m| m["seq"].as_i64().unwrap());
    let lost: Vec<i64> = (1..=top).filter(|s| !unseen(*s) && !told(*s)).collect();
    assert_eq!(lost, Vec::<i64>::new(), "{why}：本人看得到的，帳本既沒有、也沒說缺");
}

#[test]
fn 亂數走一遍_橋和畫面寫同一份_夥伴的一則不少_畫面拿到的都對() {
    let (given, joined) = std::thread::scope(|s| {
        let parts: Vec<_> = (1..=4u64).map(|first| s.spawn(move || walk((first..=8).step_by(4)))).collect();
        parts.into_iter().map(|p| p.join().unwrap_or_else(|e| std::panic::resume_unwind(e))).fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1))
    });
    assert!(given > 200 && joined > 4, "{given} {joined}");
}

fn walk(seeds: impl Iterator<Item = u64>) -> (usize, usize) {
    let (mut given, mut joined) = (0, 0);
    for seed in seeds {
        let mut s = seed;
        let mut roll = |n: u64| {
            s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
            (s / 65_536) % n
        };
        let (home, book) = shelf();
        let mut c = cloud(roll(80) as usize);
        let mut bridge = bridge_for(home.path(), &[]);
        let (mut now, mut top, mut left_at) = (T0, 0, [(A, 0), (B, 0)]);
        for step in 0..60 {
            let why = format!("種子 {seed} 第 {step} 步");
            let mut read = |since: i64, limit: usize| {
                for (seq, body) in held(&book, ME, since, limit as i64) {
                    given += 1;
                    assert_eq!(body, c.rows[seq as usize - 1].0, "{why}，第 {seq} 則");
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
                8 if !bridge.seats.is_empty() && roll(3) == 0 => {
                    let (who, _) = bridge.seats.remove(0);
                    bridge.sync(now);
                    left_at.iter_mut().filter(|l| l.0 == who).for_each(|l| l.1 = c.last());
                }
                _ => {
                    let (who, since) = left_at[roll(2) as usize];
                    if bridge.seats.iter().all(|s| s.0 != who) {
                        bridge.seats.push((who, since + roll((c.last() - since) as u64 + 1) as i64));
                    }
                    bridge.pull(&c, now);
                }
            }
            nothing_hidden(&book, &c, &why);
        }
        if !bridge.seats.is_empty() {
            joined += 1;
            bridge.pull(&c, now);
            bridge.check(&c, &format!("種子 {seed}"));
        }
    }
    (given, joined)
}

#[test]
fn 橋和畫面真的同時寫_橋寫好的不會被蓋回去() {
    let (home, book) = shelf();
    let bridge = bridge_for(home.path(), &[(A, 0)]);
    let (all, busy, wrote) = (cloud(180), AtomicBool::new(true), AtomicI64::new(0));
    ok(book.take(&IN, ME, ROOM, &cloud(3).page(ME, 0, 0, 50)));
    std::thread::scope(|s| {
        let screens: Vec<_> = (0..3i64).map(|screen| {
            let (book, all, busy, wrote) = (&book, &all, &busy, &wrote);
            s.spawn(move || {
                let mut since = screen * 50;
                while busy.load(SeqCst) {
                    ok(book.take(&IN, ME, ROOM, &all.page(ME, 0, since, 50)));
                    ok(book.land(&IN, ME, ROOM, &json!([all.row(since + 1)])));
                    since = (since + 37) % 160;
                    wrote.fetch_add(1, SeqCst);
                }
            })
        }).collect();
        let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            for last in (3..=180).step_by(3) {
                bridge.pull(&cloud(last), T0);
                assert_eq!(state(home.path())["written_seq"], last, "橋收到第 {last} 號，被畫面蓋回去了");
                let before = wrote.load(SeqCst);
                while wrote.load(SeqCst) == before && !screens.iter().any(|t| t.is_finished()) {
                    std::thread::yield_now();
                }
            }
        }));
        busy.store(false, SeqCst);
        done.unwrap_or_else(|e| std::panic::resume_unwind(e));
    });
    bridge.check(&all, "同時寫完");
    ok(book.take(&IN, ME, ROOM, &all.page(ME, 0, 0, 200)));
    assert_eq!(numbers(&held(&book, ME, 0, 200)), (1..=180).collect::<Vec<i64>>());
}

#[test]
fn 畫面存的缺號已經搬進歸檔_夥伴才加入_缺的那幾則還是會去拿() {
    let (home, book) = shelf();
    let mut c = Cloud { rows: Vec::new() };
    c.say(30, T0 - 9 * DAY);
    ok(book.take(&IN, ME, ROOM, &holed(c.page(ME, 0, 0, 50))));
    book.tidy_daily(T0);
    let bridge = bridge_for(home.path(), &[(A, 4)]);
    bridge.pull(&c, T0);
    bridge.check(&c, "第 5 則");
}

#[test]
fn 第二位夥伴後來才加入_第一位看不到的那一段照樣去拿() {
    let (home, book) = shelf();
    let c = cloud(50);
    ok(book.take(&IN, ME, ROOM, &cloud(30).page(ME, 0, 0, 50)));
    bridge_for(home.path(), &[(A, 50)]).pull(&c, T0);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 50)));
    nothing_hidden(&book, &c, "夥伴從第 51 號起看得到");
    let both = bridge_for(home.path(), &[(A, 50), (B, 30)]);
    both.pull(&c, T0);
    both.check(&c, "第 31 到 50 則");
}

#[test]
fn 橋先收到的_本人還沒看過就不算看過_沒有新的就不碰檔案() {
    let (home, book) = shelf();
    let c = cloud(3);
    let bridge = bridge_for(home.path(), &[(A, 0)]);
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
    let bridge = bridge_for(home.path(), &[(A, 0)]);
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
    let bridge = bridge_for(home.path(), &[(A, 0)]);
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
    let bridge = bridge_for(home.path(), &[(A, 0)]);
    bridge.pull(&c, T0);
    let got = ok(ledger_read(&bridge.ledger, &json!({"room": ROOM}), A, &json!({"from": 1, "to": 7})));
    let names: Vec<&str> = got["messages"].as_array().unwrap().iter().filter_map(|m| m["msg"]["from_name"].as_str()).collect();
    assert_eq!(names, ["小美"; 7]);
}

#[test]
fn 本人隔很久才再開_中間沒看過的不拖累之後每一次() {
    let (home, book) = shelf();
    let c = cloud(60);
    let bridge = bridge_for(home.path(), &[(A, 0)]);
    bridge.pull(&c, T0);
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 0, 5)));
    ok(book.take(&IN, ME, ROOM, &c.page(ME, 0, 40, 50)));
    assert_eq!(state(home.path())["seats"][ME]["cursor"]["acked_seq"], 60);
}

#[test]
fn 熱檔掉了幾行_橋還沒補回來_畫面那一頁缺號不能說成本來就沒有() {
    let (home, book) = shelf();
    let c = cloud(5);
    let bridge = bridge_for(home.path(), &[(A, 0)]);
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
