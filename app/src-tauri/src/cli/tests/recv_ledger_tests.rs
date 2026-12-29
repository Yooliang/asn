use super::*;
use crate::bridge::tests::ledger_it::world::{events, letter_id, said, World, PAIR};
use crate::ledger_cloud::{ledger_accept, ledger_sync};
use crate::ledger_desk::ledger_claim;
use crate::ledger_files::{Ledger, Writer};

const ME: &str = "n:T/T-視窗甲";
const HER: &str = "n:T/T-視窗乙";
const BOTH: [(&str, &str); 2] = [(ME, "T-視窗甲"), (HER, "T-視窗乙")];

fn recv(f: &Fx, how: &[&str]) -> (Vec<serde_json::Value>, String) {
    let args: Vec<&str> = std::iter::once("recv").chain(how.iter().copied()).collect();
    let (c, out, err) = go(&f.env, &args, "");
    assert_eq!(c, 0, "{err}");
    (out.lines().map(|l| serde_json::from_str(l).unwrap()).collect(), err)
}

fn bodies(lines: &[serde_json::Value]) -> Vec<&str> {
    lines.iter().map(|l| l["body"].as_str().unwrap()).collect()
}

fn written(w: &Writer, seqs: std::ops::RangeInclusive<u64>) {
    let book = json!({ "room": PAIR });
    let ok = |v: serde_json::Value| assert_eq!(v["ok"], true, "{v}");
    ok(ledger_sync(w, &book, &json!({ "kind": "pair", "members": [{ "id": ME, "visible_from_seq": 0 }] }), 1));
    let views: Vec<_> = seqs.clone().map(|n| {
        let l = said(n, "T-視窗甲");
        json!({ "seq": n, "at": l["created_at"], "from": "n:W/W-政策", "from_name": "W-政策", "from_node": "W", "trust": "member", "body": l["body"], "expects_reply": true, "legacy_id": l["id"], "for_me": true, "letter": { "from_node": "W", "from_agent": "W-政策", "to_agent": "T-視窗甲", "trust": "member", "reply_to": null } })
    }).collect();
    ok(ledger_accept(w, &book, &json!({ "views": { ME: views }, "since": seqs.start() - 1, "seen_from": 0, "last_seq": seqs.end(), "full": false })));
}

#[test]
fn _5162_recv_開關關著_問的事照舊_不建帳本() {
    let w = World::start();
    w.loose.lock().unwrap().push(said(1, "T-視窗甲"));
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    assert_eq!(bodies(&recv(&f, &["--once"]).0), ["第1封"]);
    recv(&f, &["--once"]);
    assert_eq!(w.fake.actions(), ["inbox", "ack", "inbox"]);
    assert!(!f.env.relay_home.join("ledger").exists());
}

#[test]
fn _5162_recv_開關打開_印的那一行和舊路逐字相同_只收自己的_收完放掉寫的鎖() {
    let old = World::start();
    old.loose.lock().unwrap().extend([said(1, "T-視窗甲"), said(3, "T-視窗甲")]);
    let before = fx(&old.fake.url(), Some("T-視窗甲"));
    let w = World::start().on(&BOTH);
    [(ME, 1), (HER, 2), (ME, 3)].iter().for_each(|(seat, n)| w.say(seat, *n));
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let (_, was, _) = go(&before.env, &["recv", "--once"], "");
    let (c, now, err) = go(&f.env, &["recv", "--once"], "");
    assert_eq!((c, now.as_str()), (0, was.as_str()), "{err}");
    assert_eq!((w.seat(ME).done, w.seat(HER).done, w.seat(HER).delivered), (vec![1, 2, 3], vec![1], 3), "別人的信只算送達");
    assert!(w.fake.of("ack").is_empty(), "照帳本回報，不走舊的確認");
    let notes: Vec<_> = events(&f.env.relay_home, PAIR).iter().map(|e| json!([e[0], e[1]])).collect();
    assert_eq!(notes, [json!(["claimed", 1]), json!(["done", 1]), json!(["claimed", 3]), json!(["done", 3])]);
    assert!(Ledger::at(&f.env.relay_home).writer().is_ok(), "別的收信程式接得上");
    w.say(ME, 4);
    assert_eq!(bodies(&recv(&f, &["--once"]).0), ["第4封"]);
    let her = fx_same(&f, "T-視窗乙");
    assert_eq!(bodies(&recv(&her, &["--once"]).0), ["第2封"], "另一個視窗從同一份帳本接著收");
}

fn fx_same(f: &Fx, window: &str) -> Fx {
    let mut other = fx(f.env.relay_url.as_deref().unwrap(), Some(window));
    other.env.relay_home = f.env.relay_home.clone();
    other
}

#[test]
fn _5162_recv_收信程式開著_從它寫好的帳本收_別人領走的不印() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let writer = Ledger::at(&f.env.relay_home).writer().unwrap();
    written(&writer, 1..=1);
    let now = crate::heartbeat::now_ms() as i64;
    assert_eq!(ledger_claim(&writer.ledger, &json!({ "room": PAIR }), ME, "cli-1", now)["claimed"], json!([1]));
    written(&writer, 2..=2);
    (1..=2).for_each(|n| w.say(ME, n));
    assert_eq!(bodies(&recv(&f, &["--once"]).0), ["第2封"]);
    assert_eq!(w.bodies("ack"), [json!({ "ids": [letter_id(2)] })], "寫帳本的那支還沒回報，先讓寄件人看到");
    assert!(recv(&f, &["--once"]).0.is_empty());
}

#[test]
fn _5162_recv_寫帳本的那支還沒收到_等不到就照舊從信箱收() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let writer = Ledger::at(&f.env.relay_home).writer().unwrap();
    written(&writer, 1..=1);
    (1..=2).for_each(|n| w.say(ME, n));
    let (got, err) = recv(&f, &["--once"]);
    assert_eq!(bodies(&got), ["第1封", "第2封"]);
    assert!(err.contains("has not got there yet"), "{err}");
}

#[test]
fn _5162_recv_問不到有哪些對話_帳本做完的只補確認_不重印() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    w.say(ME, 1);
    w.down.lock().unwrap().push("room_ack".into());
    assert_eq!(bodies(&recv(&f, &["--once"]).0), ["第1封"]);
    w.down.lock().unwrap().push("room_list".into());
    let (c, out, err) = go(&f.env, &["recv", "--once"], "");
    assert_eq!((c, out.as_str()), (4, ""), "{err}");
    assert_eq!(w.seat(ME).done, [1]);
}

#[test]
fn _5162_peek_做完還沒回報的不算未讀() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    w.say(ME, 1);
    w.down.lock().unwrap().push("room_ack".into());
    recv(&f, &["--once"]);
    w.say(ME, 2);
    let (got, _) = recv(&f, &["--peek"]);
    assert_eq!((got[0]["count"].clone(), got[0]["messages"][0]["id"].clone()), (json!(1), json!(letter_id(2))));
}

#[test]
fn _5162_inbox_帳本和舊信箱檔的一起列_標完成各記各的() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let dir = crate::inbox_mode::inbox_dir(&f.env.relay_home);
    crate::inbox_mode::ensure_dir(&dir).unwrap();
    crate::inbox_mode::append_line_durable(&dir.join("inbox.jsonl"), &crate::inbox_mode::record_of(&said(9, "T-視窗甲"), "x").to_string()).unwrap();
    written(&Ledger::at(&f.env.relay_home).writer().unwrap(), 1..=2);
    let list = |how: &[&str]| {
        let args: Vec<&str> = ["inbox", "--json"].iter().chain(how).copied().collect();
        let (c, out, err) = go(&f.env, &args, "");
        assert_eq!(c, 0, "{err}");
        out.lines().map(|l| serde_json::from_str(l).unwrap()).map(|m: serde_json::Value| (m["body"].as_str().unwrap().to_string(), m["done"] == true)).collect::<Vec<_>>()
    };
    let row = |n: u64, done: bool| (format!("第{n}封"), done);
    assert_eq!(list(&[]), [row(1, false), row(2, false), row(9, false)]);
    let (c, out, _) = go(&f.env, &["inbox", "--done", &letter_id(1), &letter_id(9)], "");
    assert_eq!((c, out), (0, format!("done {}\ndone {}\n", letter_id(1), letter_id(9))));
    assert_eq!(list(&["--all"]), [row(1, true), row(2, false), row(9, true)]);
    assert_eq!(events(&f.env.relay_home, PAIR), [json!(["claimed", 1, "inbox"]), json!(["done", 1, "inbox"])]);
    let (c, out, _) = go(&f.env, &["inbox", "--done", &letter_id(1)], "");
    assert_eq!((c, out), (0, format!("早就標過了：{}\n", letter_id(1))));
    let (c, out, _) = go(&f.env, &["inbox", "--done", "00000000"], "");
    assert_eq!((c, out.as_str()), (1, "前綴不唯一：00000000\n"));
}

#[test]
fn _1917_帳本裡的信帶著提示_recv_和_inbox_都另外放_內文只有對方說的() {
    let w = World::start().on(&BOTH);
    [(ME, 1), (HER, 2)].iter().for_each(|(seat, n)| w.say(seat, *n));
    for l in &mut w.dm.lock().unwrap().rooms.get_mut(PAIR).unwrap().letters {
        l["tips"] = json!({ "v": 1, "at": "2026-12-24T00:00:00Z", "vendor": "claude", "acts": [], "status": [{ "who": "self", "quota": { "state": "ok" } }] });
    }
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let (got, _) = recv(&f, &["--once"]);
    assert_eq!(bodies(&got), ["第1封"]);
    assert!(got[0]["tips"].as_str().unwrap().contains("你自己：額度還夠"), "{got:?}");
    crate::inbox_mode::ensure_dir(&crate::inbox_mode::inbox_dir(&f.env.relay_home)).unwrap();
    let (_, text, _) = go(&f.env, &["inbox"], "");
    assert!(text.contains("你自己：額度還夠") && text.contains("第2封") && !text.contains("第1封"), "{text}");
    let (_, row, _) = go(&f.env, &["inbox", "--json"], "");
    let row: serde_json::Value = serde_json::from_str(&row).unwrap();
    assert_eq!((row["body"].as_str(), row["tips"].as_str().is_some_and(|t| t.contains("你自己：額度還夠"))), (Some("第2封"), true));
}
