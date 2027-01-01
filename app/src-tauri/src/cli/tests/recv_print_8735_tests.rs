use super::*;
use crate::bridge::tests::ledger_it::world::{events, letter_id, said, World, PAIR};
use crate::bridge::tests::ledger_it::fake::{DmRoom, DmSeat};
use crate::ledger_cloud::{ledger_accept, ledger_sync};
use crate::ledger_files::{Ledger, Writer};
use std::io::{Error, ErrorKind, Write};

const ME: &str = "n:T/T-視窗甲";
const PLAIN: &str = "收信停下來了：信印不出去";

struct Full {
    room: usize,
    kept: Vec<u8>,
}

impl Write for Full {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        if self.kept.iter().filter(|c| **c == b'\n').count() >= self.room {
            return Err(Error::from(ErrorKind::StorageFull));
        }
        self.kept.extend_from_slice(b);
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn recv_to(f: &Fx, how: &str, out: &mut dyn Write) -> (i32, String) {
    let (mut err, mut inp) = (Vec::new(), std::io::empty());
    let code = run(&["recv".to_string(), how.to_string()], &f.env, &mut Io { out, err: &mut err, stdin: &mut inp });
    (code, String::from_utf8(err).unwrap())
}

fn recv_with_room(f: &Fx, room: usize) -> (i32, Vec<String>, String) {
    let mut out = Full { room, kept: Vec::new() };
    let (code, err) = recv_to(f, "--once", &mut out);
    (code, bodies(&String::from_utf8(out.kept).unwrap()), err)
}

fn bodies(out: &str) -> Vec<String> {
    out.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()["body"].as_str().unwrap().to_string()).collect()
}

fn recv_all(f: &Fx) -> Vec<String> {
    let (c, out, err) = go(&f.env, &["recv", "--once"], "");
    assert_eq!(c, 0, "{err}");
    bodies(&out)
}

fn written(w: &Writer, last: u64) {
    let book = json!({ "room": PAIR });
    assert_eq!(ledger_sync(w, &book, &json!({ "kind": "pair", "members": [{ "id": ME, "visible_from_seq": 0 }] }), 1)["ok"], true);
    let views: Vec<_> = (1..=last).map(|n| {
        let l = said(n, "T-視窗甲");
        json!({ "seq": n, "at": l["created_at"], "from": "n:W/W-政策", "from_name": "W-政策", "from_node": "W", "trust": "member", "body": l["body"], "expects_reply": true, "legacy_id": l["id"], "for_me": true, "letter": { "from_node": "W", "from_agent": "W-政策", "to_agent": "T-視窗甲", "trust": "member", "reply_to": null } })
    }).collect();
    assert_eq!(ledger_accept(w, &book, &json!({ "views": { ME: views }, "since": 0, "seen_from": 0, "last_seq": last, "full": false }))["ok"], true);
}

#[test]
fn _8735_recv_once_印到一半寫不出去_只標印出來的_結束碼非零_下次接著收() {
    let w = World::start();
    w.loose.lock().unwrap().extend((1..=3).map(|n| said(n, "T-視窗甲")));
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let (code, got, err) = recv_with_room(&f, 1);
    assert_eq!((code, got), (4, vec!["第1封".to_string()]), "{err}");
    assert_eq!(w.bodies("ack"), [json!({ "ids": [letter_id(1)] })]);
    assert!(err.contains("print failed: ") && err.contains(PLAIN), "{err}");
    assert_eq!(recv_all(&f), ["第2封", "第3封"]);
}

fn watch_with_no_reader(w: &World) {
    let mut f = fx(&w.fake.url(), Some("T-視窗甲"));
    f.env.window_check_ms = 50;
    let (reader, mut out) = std::io::pipe().unwrap();
    drop(reader);
    let gone = f.window_alive.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(20));
        gone.store(false, Ordering::SeqCst);
    });
    let (code, err) = recv_to(&f, "--watch", &mut out);
    assert_eq!(code, 4, "{err}");
    assert!(err.contains(PLAIN) && !err.contains("window gone"), "{err}");
    assert!(w.fake.of("ack").is_empty());
    assert!(!f.work().join("self-recv").join("T-視窗甲.json").exists());
    assert_eq!(recv_all(&f), ["第1封"]);
}

#[test]
fn _8735_recv_watch_讀的那一端關掉_自己結束_信留著_心跳清掉() {
    let old = World::start();
    old.loose.lock().unwrap().push(said(1, "T-視窗甲"));
    watch_with_no_reader(&old);
    let book = World::start().on(&[(ME, "T-視窗甲")]);
    book.say(ME, 1);
    watch_with_no_reader(&book);
}

#[test]
fn _8735_recv_印不出去_前一封的確認也沒送到_兩個原因都寫() {
    let w = World::start();
    w.loose.lock().unwrap().extend((1..=2).map(|n| said(n, "T-視窗甲")));
    w.down.lock().unwrap().push("ack".into());
    let (code, _, err) = recv_with_room(&fx(&w.fake.url(), Some("T-視窗甲")), 1);
    assert!(code == 4 && err.contains("pull failed: ack HTTP 503") && err.contains("print failed: "), "{err}");
}

#[test]
fn _8735_recv_收信帳本_印不出去的放回去_印好的照樣回報_下次馬上再印() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    (1..=3).for_each(|n| w.say(ME, n));
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let (code, got, err) = recv_with_room(&f, 1);
    assert_eq!((code, got), (4, vec!["第1封".to_string()]), "{err}");
    assert!(err.contains(PLAIN), "{err}");
    assert_eq!(w.seat(ME).done, [1]);
    let notes: Vec<_> = events(&f.env.person_home("ledger"), PAIR).iter().map(|e| json!([e[0], e[1]])).collect();
    assert_eq!(notes, [json!(["claimed", 1]), json!(["done", 1]), json!(["claimed", 2]), json!(["failed", 2])]);
    let asked = w.fake.of("inbox").len();
    assert_eq!(recv_with_room(&f, 0).0, 4);
    assert_eq!((w.fake.of("inbox").len(), w.fake.of("ack").len()), (asked, 0), "帳本那邊印不出去就停，不再去信箱拿同一封");
    assert_eq!(recv_all(&f), ["第2封", "第3封"]);
    let mut done = w.seat(ME).done;
    done.dedup();
    assert_eq!(done, [1, 2, 3]);
}

#[test]
fn _8735_recv_印不出去就停手_別的位子別段對話的信都不先領() {
    let w = World::start().on(&[(ME, "T-視窗甲"), ("p:p_00000000000000000001", "T-視窗甲")]);
    w.say(ME, 1);
    w.say("p:p_00000000000000000001", 2);
    let other = "dm-00000000000000000002";
    let mut far = said(3, "T-視窗甲");
    (far["seq"], far["seat"]) = (json!(1), json!(ME));
    let seats = [(ME.to_string(), DmSeat { label: "T-視窗甲".into(), ..Default::default() })].into_iter().collect();
    w.dm.lock().unwrap().rooms.insert(other.into(), DmRoom { last: 1, letters: vec![far], seats });
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    assert_eq!(recv_with_room(&f, 0).0, 4);
    let claimed = |room: &str| events(&f.env.person_home("ledger"), room).iter().filter(|e| e[0] == "claimed").count();
    assert_eq!(claimed(PAIR) + claimed(other), 1);
    assert!(recv_all(&f).contains(&"第3封".to_string()));
}

#[test]
fn _8735_recv_別的程式在寫帳本_印不出去的不替它確認() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let writer = Ledger::at(&f.env.person_home("ledger")).writer().unwrap();
    written(&writer, 2);
    (1..=2).for_each(|n| w.say(ME, n));
    let (code, got, err) = recv_with_room(&f, 1);
    assert_eq!((code, got), (4, vec!["第1封".to_string()]), "{err}");
    assert_eq!(w.bodies("ack"), [json!({ "ids": [letter_id(1)] })]);
    assert_eq!(recv_all(&f), ["第2封"]);
}

#[test]
fn _8735_recv_同一封四次都印不出去_跟寄件人說一次() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    w.say(ME, 1);
    for n in 1..=4 {
        let (code, _, err) = recv_with_room(&f, 0);
        assert_eq!((code, err.contains("重新收信就會再出現"), err.contains("會通知寄件人")), (4, n < 4, n == 4), "{err}");
        assert_eq!(w.bodies("bridge_notice").len(), usize::from(n == 4), "第 {n} 次");
    }
    assert!(recv_all(&f).is_empty());
    assert_eq!(w.bodies("bridge_notice").len(), 1);
}
