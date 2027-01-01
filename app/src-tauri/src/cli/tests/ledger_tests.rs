use super::*;
use crate::bridge::directory_snapshot::{self, Entry};
use crate::ledger_cloud::{ledger_accept, ledger_sync};
use crate::ledger_files::Ledger;

const ME: &str = "p_aaaaaaaaaaaaaaaaaaaa";
const ROOM: &str = "dm-0123456789abcdef0123";

fn desk(seat: &str) -> Fx {
    desk_at("http://127.0.0.1:9", seat)
}

fn letter(n: u32) -> String {
    format!("00000000-0000-4000-8000-{n:012}")
}

fn desk_at(url: &str, seat: &str) -> Fx {
    let f = fx(url, Some("T-視窗甲"));
    let e = Entry { pid: CLAUDE_PID, partner_id: ME.parse().unwrap(), bridge_pid: BRIDGE_PID, bridge_started: BRIDGE_ST, window_started: WIN_ST, acp_sender: None, term_sender: None, own_only: false };
    directory_snapshot::sync(&f.work(), &[e]).unwrap();
    let w = Ledger::at(&f.env.person_home("ledger")).writer().unwrap();
    let book = json!({ "room": ROOM });
    let ok = |v: serde_json::Value| assert_eq!(v["ok"], true, "{v}");
    ok(ledger_sync(&w, &book, &json!({ "kind": "pair", "members": [{ "id": seat, "visible_from_seq": 0 }] }), 1));
    let views: Vec<_> = (1..=2).map(|s| json!({ "seq": s, "at": "2026-12-24T00:00:00Z", "from": "u:1", "from_name": "小明", "body": format!("第{s}則"), "legacy_id": letter(s), "for_me": true, "letter": { "from_node": "W", "from_agent": "W-政策" } })).collect();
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
fn _9240_沒有視窗的收件匣節點_啟用後能領信_標做完_說做不成_沒啟用照舊拒絕() {
    let mut f = desk(&format!("p:{ME}"));
    f.env.procs = Arc::new(|| Ok([(SELF_PID, (1u32, "asn-cli".to_string()))].into_iter().collect()));
    f.env.inbox_name = Some("T-收件匣".into());
    let dir = crate::inbox_mode::inbox_dir(&f.env.person_home("inbox"));
    crate::inbox_mode::ensure_dir(&dir).unwrap();
    std::fs::write(dir.join("partner-directory.json"), json!({ "version": 1, "partners": {}, "sessions": {}, "workers": [{ "engine": "inbox", "worker_id": "asn-inbox", "partner_id": ME }] }).to_string()).unwrap();
    let (c, _, err) = go(&f.env, &["ledger", "claim", "--room", ROOM, "--by", "a"], "");
    assert_eq!((c, err.contains("找不到呼叫者所屬的 Claude 視窗")), (2, true), "{err}");
    f.env.unattended = true;
    let run = |args: &[&str]| {
        let (c, out, err) = go(&f.env, args, "");
        assert_eq!(c, 0, "{args:?} {err}");
        lines(&out)
    };
    assert_eq!(run(&["ledger", "list"])[0]["room"], ROOM);
    assert_eq!(run(&["ledger", "claim", "--room", ROOM, "--by", "a"])[0]["claimed"], json!([1, 2]));
    assert_eq!(run(&["ledger", "done", "--room", ROOM, "--by", "a", "--seq", "1"])[0]["acked_seq"], 1);
    run(&["ledger", "fail", "--room", ROOM, "--by", "a", "--seq", "2", "--why", "做到一半被切斷", "--soon"]);
    let again = run(&["ledger", "claim", "--room", ROOM, "--by", "b"]);
    assert_eq!((&again[0]["claimed"], again.last().unwrap()["kind"].as_str()), (&json!([2]), Some("again")), "{again:?}");
}

#[test]
fn _9240_第四次說做不成就不再重試_告訴寄件人一次() {
    let b = Fake::start(|_, _| Resp::ok(json!({ "ok": true, "notify": "sent" })));
    let f = desk_at(&b.url(), &format!("p:{ME}"));
    for by in ["a", "b", "c", "d"] {
        assert_eq!(b.of("bridge_notice").len(), 0, "還會再重試，先不說");
        for args in [vec!["ledger", "claim", "--room", ROOM, "--by", by], vec!["ledger", "fail", "--room", ROOM, "--by", by, "--seq", "2", "--soon"]] {
            let (c, _, err) = go(&f.env, &args, "");
            assert_eq!(c, 0, "{args:?} {err}");
        }
    }
    let told: Vec<_> = b.of("bridge_notice").iter().map(|r| r.json()).collect();
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0]["reply_to"], letter(2));
    assert!(told[0]["body"].as_str().unwrap().contains("四次都沒有做完"), "{}", told[0]);
}

#[test]
fn _9240_幾則一起說做不成_有一則早就做完_放棄的那一則照樣告訴寄件人() {
    let b = Fake::start(|_, _| Resp::ok(json!({ "ok": true, "notify": "sent" })));
    let f = desk_at(&b.url(), &format!("p:{ME}"));
    let run = |args: &[&str]| go(&f.env, args, "");
    for by in ["a", "b", "c"] {
        run(&["ledger", "claim", "--room", ROOM, "--by", by]);
        assert_eq!(run(&["ledger", "fail", "--room", ROOM, "--by", by, "--seq", "2", "--soon"]).0, 0);
    }
    run(&["ledger", "claim", "--room", ROOM, "--by", "d"]);
    assert_eq!(run(&["ledger", "done", "--room", ROOM, "--by", "a", "--seq", "1"]).0, 0);
    let (c, out, err) = run(&["ledger", "fail", "--room", ROOM, "--by", "d", "--seq", "1", "--seq", "2"]);
    assert_eq!((c, out.as_str(), err.contains("第 1 則沒有標成功（settled）")), (3, "", true), "{err}");
    let told: Vec<_> = b.of("bridge_notice").iter().map(|r| r.json()["reply_to"].clone()).collect();
    assert_eq!(told, [json!(letter(2))]);
}

#[test]
fn _5162_程序建立時間不夠準的平台_照橋寫的對照認得出是哪一位_認不出就講出來() {
    let mut f = desk(&format!("p:{ME}"));
    f.env.started_confirm = false;
    let (c, out, err) = go(&f.env, &["ledger", "list"], "");
    assert_eq!((c, lines(&out).len()), (0, 1), "{err}");
    f.env.started = Arc::new(|_| None);
    for args in [vec!["ledger", "list"], vec!["ledger", "claim", "--room", ROOM]] {
        let (c, out, err) = go(&f.env, &args, "");
        assert_eq!((c, out.as_str(), err.contains("認不出你是哪一位夥伴")), (2, "", true), "{args:?} {err}");
    }
}

#[test]
fn _5162_回信寄成功_同一封在帳本記成做完並已回_沒寄成或不是帳本裡的不動() {
    let b = Fake::start(|r, _| match r.action().as_str() {
        "send" if r.json()["body"] == "寄不出去" => Resp::json(500, json!({ "error": "internal" })),
        "send" => Resp::json(200, json!({ "id": letter(9) })),
        _ => Resp::json(404, json!({ "error": "not_found" })),
    });
    let mut f = desk_at(&b.url(), &format!("p:{ME}"));
    f.env.started_confirm = false;
    let events = || std::fs::read_to_string(f.env.person_home("ledger").join("ledger").join("rooms").join(format!("{ROOM}.ledger.jsonl"))).unwrap_or_default();
    go(&f.env, &["ledger", "claim", "--room", ROOM, "--by", "a"], "");
    let before = events();
    assert_eq!(go(&f.env, &["send", "--to", "W/W-政策", "--body", "寄不出去", "--no-reply", "--reply-to", &letter(2)], "").0, 4);
    let (c, _, err) = go(&f.env, &["send", "--to", "W/W-政策", "--body", "別封", "--no-reply", "--reply-to", &letter(7)], "");
    assert_eq!((c, err.as_str()), (0, ""));
    assert_eq!(events(), before);
    let (c, _, err) = go(&f.env, &["send", "--to", "W/W-政策", "--body", "回", "--no-reply", "--reply-to", &letter(2)], "");
    assert_eq!((c, err.as_str()), (0, ""));
    let added: Vec<_> = lines(&events()[before.len()..]).iter().map(|e| json!([e["e"], e["seq"]])).collect();
    assert_eq!(added, [json!(["done", 2]), json!(["replied", 2])]);
}

#[test]
fn _9040_換人登入後_開著的視窗查帳本和回信記帳_動的還是開它的人的資料夾() {
    let b = Fake::start(|r, _| match r.action().as_str() {
        "send" => Resp::json(200, json!({ "id": letter(9) })),
        _ => Resp::json(404, json!({ "error": "not_found" })),
    });
    let mut f = desk_at(&b.url(), &format!("p:{ME}"));
    let mine = f.env.person_home("ledger");
    let e = Entry { own_only: true, ..directory_snapshot::read(&f.work(), CLAUDE_PID).unwrap() };
    directory_snapshot::sync(&f.work(), &[e]).unwrap();
    std::fs::write(f.rh().join("Y.key"), "fake-yi-key").unwrap();
    std::fs::write(f.rh().join("node"), "Y").unwrap();
    f.env.relay_id = None;
    f.env.owner.on = true;
    let (c, out, err) = go(&f.env, &["ledger", "list"], "");
    assert_eq!((c, lines(&out).len()), (0, 1), "{err}");
    let events = || std::fs::read_to_string(mine.join("ledger").join("rooms").join(format!("{ROOM}.ledger.jsonl"))).unwrap_or_default();
    let before = events();
    let (c, _, err) = go(&f.env, &["send", "--to", "W/W-政策", "--body", "回", "--no-reply", "--reply-to", &letter(2)], "");
    assert_eq!((c, err.as_str()), (0, ""));
    assert_eq!(lines(&events()[before.len()..]).iter().map(|e| e["e"].clone()).collect::<Vec<_>>(), [json!("done"), json!("replied")]);
    assert_eq!((mine, f.rh().join("machine-Y").join("ledger").exists()), (f.work(), false));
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
    let ledger = Ledger::at(&f.env.person_home("ledger"));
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
fn _5162_收發室正拿著的那封_回信時不搶著記做完_由收發室等那一輪_但記下回過了() {
    let seat = format!("p:{ME}");
    let (f, events, _) = answered(&seat, Some(crate::ledger_hand::BRIDGE));
    assert_eq!(events, ["claimed", "replied"]);
    let letter = Ledger::at(&f.env.person_home("ledger")).room(&json!({ "room": ROOM }), crate::ledger_files::Access::Look).unwrap().letters(&seat)["3"].take();
    assert_eq!((&letter["replied"], &letter["by"], &letter["end"]), (&json!(true), &json!(crate::ledger_hand::BRIDGE), &json!(null)), "{letter}");
    let ledger = Ledger::at(&f.env.person_home("ledger"));
    let done = crate::ledger_desk::ledger_mark(&ledger, &json!({ "room": ROOM }), &seat, &json!({ "step": "done", "by": crate::ledger_hand::BRIDGE, "seqs": [3] }), crate::heartbeat::now_ms() as i64);
    assert_eq!(done["marked"], json!([[3, "done"]]), "收發室之後照常記做完：{done}");
    let (c, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "再補一句", "--reply-to", LETTER, "--no-reply"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    let log = std::fs::read_to_string(ledger.root.join("rooms").join(format!("{ROOM}.ledger.jsonl"))).unwrap();
    let events: Vec<String> = lines(&log).iter().map(|e| e["e"].as_str().unwrap().to_string()).collect();
    assert_eq!(events, ["claimed", "replied", "done"], "回第二次不再多記一筆");
}

#[test]
fn _5162_收發室已經記做完才回信_照樣記下回過了_命令列不報錯() {
    let seat = format!("p:{ME}");
    let mut f = desk(&seat);
    let back = backend(200);
    f.env.relay_url = Some(back.url());
    let ledger = Ledger::at(&f.env.person_home("ledger"));
    let (w, book, now) = (ledger.writer().unwrap(), json!({ "room": ROOM }), crate::heartbeat::now_ms() as i64);
    let third = json!([{ "seq": 3, "at": "2026-12-24T00:00:00Z", "from": "u:1", "from_name": "小明", "body": "回我", "for_me": true, "legacy_id": LETTER }]);
    assert_eq!(ledger_accept(&w, &book, &json!({ "views": { &seat: third }, "since": 2, "seen_from": 0, "last_seq": 3, "full": false }))["ok"], true);
    assert_eq!(crate::ledger_hand::ledger_take(&ledger, &book, &seat, 3, crate::ledger_hand::BRIDGE, now)["ok"], true);
    assert_eq!(crate::ledger_desk::ledger_mark(&ledger, &book, &seat, &json!({ "step": "done", "by": crate::ledger_hand::BRIDGE, "seqs": [3] }), now)["ok"], true);
    let (c, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "好了", "--reply-to", LETTER, "--no-reply"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    let log = std::fs::read_to_string(ledger.root.join("rooms").join(format!("{ROOM}.ledger.jsonl"))).unwrap();
    let events: Vec<String> = lines(&log).iter().map(|e| e["e"].as_str().unwrap().to_string()).collect();
    assert_eq!(events, ["claimed", "done", "replied"]);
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
    assert!(!f.env.person_home("ledger").join("ledger").exists());
}

#[test]
fn _1917_讀和領_提示另外一欄_內文只有對方說的() {
    let seat = format!("p:{ME}");
    let f = desk(&seat);
    let w = Ledger::at(&f.env.person_home("ledger")).writer().unwrap();
    let tips = json!({ "v": crate::bridge::mail::tips::now_v(), "at": "2026-12-24T00:00:00Z", "vendor": "claude", "acts": [], "status": [{ "who": "self", "quota": { "state": "ok" } }] });
    let view = json!([{ "seq": 3, "at": "2026-12-24T00:00:01Z", "from": "u:1", "body": "第3則", "legacy_id": letter(3), "for_me": true, "tips": tips }]);
    assert_eq!(ledger_accept(&w, &json!({ "room": ROOM }), &json!({ "views": { seat: view }, "since": 2, "seen_from": 0, "last_seq": 3, "full": false }))["ok"], true);
    let run = |args: &[&str]| lines(&go(&f.env, args, "").1);
    for rows in [run(&["ledger", "read", "--room", ROOM, "--from", "2", "--to", "3"]), run(&["ledger", "claim", "--room", ROOM])] {
        let of = |seq: u64| rows.iter().find(|r| r["seq"] == json!(seq)).unwrap().clone();
        assert!(of(3)["tips"].as_str().unwrap().contains("你自己：額度還夠"), "{rows:?}");
        assert_eq!((of(3)["msg"]["body"].clone(), of(2).get("tips").cloned()), (json!("第3則"), None));
    }
}
