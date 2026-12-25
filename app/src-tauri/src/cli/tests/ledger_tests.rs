use super::*;
use crate::bridge::directory_snapshot::{self, Entry};
use crate::ledger_cloud::{ledger_accept, ledger_sync};
use crate::ledger_files::Ledger;

const ME: &str = "p_aaaaaaaaaaaaaaaaaaaa";
const ROOM: &str = "dm-0123456789abcdef0123";

fn desk(seat: &str) -> Fx {
    let f = fx("http://127.0.0.1:9", Some("T-視窗甲"));
    let e = Entry { pid: CLAUDE_PID, partner_id: ME.parse().unwrap(), bridge_pid: BRIDGE_PID, bridge_started: BRIDGE_ST, window_started: WIN_ST, acp_sender: None };
    directory_snapshot::sync(&f.work(), &[e]).unwrap();
    let w = Ledger::at(&f.env.relay_home).writer().unwrap();
    let book = json!({ "room": ROOM });
    let ok = |v: serde_json::Value| assert_eq!(v["ok"], true, "{v}");
    ok(ledger_sync(&w, &book, &json!({ "kind": "pair", "members": [{ "id": seat, "visible_from_seq": 0 }] }), 1));
    let views: Vec<_> = (1..=2).map(|s| json!({ "seq": s, "at": "2026-12-24T00:00:00Z", "from": "u:1", "from_name": "小明", "body": format!("第{s}則"), "for_me": true })).collect();
    ok(ledger_accept(&w, &book, &json!({ "views": { seat: views }, "since": 0, "seen_from": 0, "last_seq": 2, "full": false })));
    f
}

fn lines(out: &str) -> Vec<serde_json::Value> {
    out.lines().map(|l| serde_json::from_str(l).unwrap()).collect()
}

#[test]
fn _5162_列出_領_標做完_一行一筆() {
    let f = desk(&format!("p:{ME}"));
    let run = |args: &[&str]| go(&f.env, args, "");
    let (c, out, err) = run(&["ledger", "list"]);
    assert_eq!(c, 0, "{err}");
    assert_eq!((lines(&out)[0]["room"].clone(), lines(&out)[0]["todo"].clone()), (json!(ROOM), json!(2)));
    let (c, out, err) = run(&["ledger", "claim", "--room", ROOM]);
    assert_eq!(c, 0, "{err}");
    let got = lines(&out);
    let by = got[0]["by"].as_str().unwrap().to_string();
    assert_eq!((got[0]["claimed"].clone(), got[1]["msg"]["body"].clone(), got.len()), (json!([1, 2]), json!("第1則"), 3));
    let (c, _, err) = run(&["ledger", "done", "--room", ROOM, "--by", "別人", "--seq", "9"]);
    assert_eq!((c, err.contains("第 9 則沒有標成功（no_message）")), (3, true), "{err}");
    let (c, out, err) = run(&["ledger", "done", "--room", ROOM, "--by", &by, "--seq", "1", "--seq", "2"]);
    assert_eq!((c, lines(&out)[0]["acked_seq"].clone()), (0, json!(2)), "{err}");
}

#[test]
fn _5162_只看不算已讀_沒做成可以馬上再領() {
    let f = desk(&format!("p:{ME}"));
    let run = |args: &[&str]| go(&f.env, args, "");
    let (c, out, _) = run(&["ledger", "read", "--room", ROOM, "--from", "2", "--to", "2"]);
    assert_eq!((c, lines(&out).len(), lines(&out)[0]["seq"].clone()), (0, 1, json!(2)));
    assert_eq!(lines(&run(&["ledger", "list"]).1)[0]["fresh"], 2);
    run(&["ledger", "claim", "--room", ROOM, "--by", "a"]);
    let (c, _, err) = run(&["ledger", "fail", "--room", ROOM, "--by", "a", "--seq", "1", "--why", "視窗關了", "--soon"]);
    assert_eq!(c, 0, "{err}");
    assert_eq!(lines(&run(&["ledger", "claim", "--room", ROOM, "--by", "b"]).1)[0]["claimed"], json!([1]));
}

#[test]
fn _5162_不是成員讀不到_也領不走() {
    let f = desk("p:p_bbbbbbbbbbbbbbbbbbbb");
    for args in [vec!["ledger", "read", "--room", ROOM, "--from", "1", "--to", "2"], vec!["ledger", "claim", "--room", ROOM], vec!["ledger", "done", "--room", ROOM, "--by", "x", "--seq", "1"]] {
        let (c, out, err) = go(&f.env, &args, "");
        assert_eq!((c, out.as_str()), (3, ""), "{args:?} {err}");
    }
    assert_eq!(go(&f.env, &["ledger", "list"], "").1, "");
}

#[test]
fn _5162_參數不對講出來() {
    let f = desk(&format!("p:{ME}"));
    for (args, why) in [
        (vec!["ledger"], "要做什麼"),
        (vec!["ledger", "claim"], "--room"),
        (vec!["ledger", "read", "--room", "r", "--from", "3", "--to", "1"], "序號範圍"),
        (vec!["ledger", "done", "--room", "r", "--seq", "1"], "--by"),
        (vec!["ledger", "done", "--room", "r", "--by", "a", "--seq", "0"], "大於 0"),
        (vec!["ledger", "list", "--who", "x"], "不認得的參數"),
    ] {
        let (c, _, err) = go(&f.env, &args, "");
        assert!(c == 1 && err.contains(why), "{args:?} {err}");
    }
    assert_eq!(go(&f.env, &["ledger", "--help"], "").0, 0);
}

fn answered(seat: &str, by: Option<&str>) -> (Fx, Vec<String>, serde_json::Value) {
    let mut f = desk(seat);
    let back = backend(200);
    f.env.relay_url = Some(back.url());
    let ledger = Ledger::at(&f.env.relay_home);
    let (w, book, now) = (ledger.writer().unwrap(), json!({ "room": ROOM }), crate::heartbeat::now_ms() as i64);
    let third = json!([{ "seq": 3, "at": "2026-12-24T00:00:00Z", "from": "u:1", "from_name": "小明", "body": "回我", "for_me": true, "legacy_id": LETTER }]);
    let got = ledger_accept(&w, &book, &json!({ "views": { seat: third }, "since": 2, "seen_from": 0, "last_seq": 3, "full": false }));
    assert_eq!(got["ok"], true, "{got}");
    if let Some(by) = by {
        assert_eq!(crate::ledger_hand::ledger_take(&ledger, &book, seat, 3, by, now)["ok"], true);
    }
    let (c, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "好了", "--reply-to", &LETTER.to_uppercase(), "--no-reply"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    let rooms = ledger.root.join("rooms");
    let log = std::fs::read_to_string(rooms.join(format!("{ROOM}.ledger.jsonl"))).unwrap_or_default();
    let events = lines(&log).iter().map(|e| e["e"].as_str().unwrap().to_string()).collect();
    let state = serde_json::from_str(&std::fs::read_to_string(rooms.join(format!("{ROOM}.state.json"))).unwrap()).unwrap();
    (f, events, state)
}

const LETTER: &str = "0000000a-0000-0000-0000-000000000003";

#[test]
fn _5162_自己領的信_用寄信指令回了就記做完_不用再下一次指令_先記做完再記回了() {
    let seat = format!("p:{ME}");
    let (_f, events, state) = answered(&seat, Some("cli-1"));
    assert_eq!(events, ["claimed", "done", "replied"]);
    assert_eq!(state["seats"][&seat]["cursor"]["acked_ahead"], json!([[3, 3]]));
    let (_f, events, _) = answered(&seat, None);
    assert_eq!(events, ["done", "replied"], "沒領就先回的也算");
}

#[test]
fn _5162_收發室正拿著的那封_回信時不搶著記做完_由收發室等那一輪() {
    let (_f, events, _) = answered(&format!("p:{ME}"), Some(crate::ledger_hand::BRIDGE));
    assert_eq!(events, ["claimed"]);
}

#[test]
fn _5162_不是自己的信_回信不會動到別人的帳() {
    let (_f, events, _) = answered("p:p_bbbbbbbbbbbbbbbbbbbb", Some("cli-1"));
    assert_eq!(events, ["claimed"]);
}

#[test]
fn _5162_這台沒有帳本_回信照舊_不會生出帳本資料夾() {
    let back = backend(200);
    let f = fx(&back.url(), Some("T-視窗甲"));
    let (c, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "好了", "--reply-to", LETTER, "--no-reply"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    assert!(!f.env.relay_home.join("ledger").exists());
}
