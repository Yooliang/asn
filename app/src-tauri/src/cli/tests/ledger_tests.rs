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
