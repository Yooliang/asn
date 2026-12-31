use super::*;
use crate::bridge::directory_snapshot::{self, Entry};
use crate::ledger_cloud::{ledger_accept, ledger_sync};
use crate::ledger_files::Ledger;

const ME: &str = "p_aaaaaaaaaaaaaaaaaaaa";

fn backend(dm_rooms: bool) -> Fake {
    Fake::start(move |req: &Req, _| match req.action().as_str() {
        "room_list" => Resp::ok(json!({"dm_rooms": dm_rooms, "rooms": [
            {"id": "g1", "name": "Proj群", "last_seq": 6, "last_body": "最後一則", "last_from_name": "政策", "mine": [{"member": "T~T-視窗甲", "read_seq": 1}]},
            {"id": "g3", "name": "新群", "last_seq": 3, "mine": [{"member": "T~T-視窗甲", "read_seq": 1}]}
        ]})),
        "room_read" => {
            let since: u64 = req.param("since").unwrap().parse().unwrap();
            let msgs: Vec<Value> = (1..=6u64).filter(|s| *s > since).map(|s| json!({"seq": s, "from": "W~W-政策", "from_name": "政策", "trust": "member", "at": "2026-10-21T10:30:05.000Z", "mentions": [], "body": format!("後台{s}")})).collect();
            Resp::ok(json!({"messages": msgs, "last_seq": 6}))
        }
        _ => Resp::json(404, json!({})),
    })
}

fn view(s: u64) -> Value {
    json!({ "seq": s, "at": "2026-10-21T10:30:05.000Z", "from": "W~W-政策", "from_name": "政策", "trust": "member", "mentions": [], "body": format!("帳本{s}") })
}

fn put(f: &Fx, seats: &[&str], read_seq: u64, since: u64, views: Value) {
    put_in(f, "g1", seats, read_seq, since, views)
}

fn put_in(f: &Fx, room: &str, seats: &[&str], read_seq: u64, since: u64, views: Value) {
    let w = Ledger::at(&f.env.person_home("ledger")).writer().unwrap();
    let book = json!({ "room": room });
    let ok = |v: Value| assert_eq!(v["ok"], true, "{v}");
    let members: Vec<Value> = seats.iter().map(|s| json!({ "id": s, "visible_from_seq": 0 })).collect();
    let cursors: serde_json::Map<String, Value> = seats.iter().map(|s| (s.to_string(), json!({ "read_seq": read_seq, "acked_seq": read_seq }))).collect();
    ok(ledger_sync(&w, &book, &json!({ "kind": "group", "members": members, "cursors": cursors }), 1));
    let last = views.as_object().unwrap().values().flat_map(|v| v.as_array().unwrap().iter().map(|m| m["seq"].as_u64().unwrap())).max().unwrap_or(0);
    ok(ledger_accept(&w, &book, &json!({ "views": views, "since": since, "seen_from": since, "last_seq": last, "full": false })));
}

fn partner_fx(url: &str) -> Fx {
    let f = fx(url, Some("T-視窗甲"));
    let e = Entry { pid: CLAUDE_PID, partner_id: ME.parse().unwrap(), bridge_pid: BRIDGE_PID, bridge_started: BRIDGE_ST, window_started: WIN_ST, acp_sender: None, term_sender: None, own_only: false };
    directory_snapshot::sync(&f.work(), &[e]).unwrap();
    f
}

fn desk(url: &str, kept: u64, read_seq: u64) -> Fx {
    let f = partner_fx(url);
    let seat = format!("p:{ME}");
    put(&f, &[&seat], read_seq, 0, json!({ &seat: (1..=kept).map(view).collect::<Vec<_>>() }));
    f
}

fn seen_file(f: &Fx) -> bool {
    f.work().join("room-seen.json").exists()
}

#[test]
fn l13_開關開著_新訊息數看帳本_讀內容從帳本來_不另存已讀位置() {
    let b = backend(true);
    let f = desk(&b.url(), 6, 4);
    let (c, out, err) = go(&f.env, &["room", "--rooms"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    let ls: Vec<&str> = out.lines().collect();
    assert_eq!(ls[0], "g1　Proj群　共 6 則，新訊息 2 則　最後：政策：最後一則");
    assert_eq!(ls[1], "g3　新群　共 3 則，新訊息 2 則", "帳本還沒有的群組照後台的已讀位置算");
    let (c, out, err) = go(&f.env, &["room", "--room-read", "Proj群", "--last", "2"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    let ls: Vec<&str> = out.lines().collect();
    assert_eq!(ls[0], "[群組 Proj群]（g1）第 5～6 則，共 6 則");
    assert_eq!(ls[1], "#5 2026/10/21 18:30:05 政策（member）：");
    assert_eq!(ls[2], "    帳本5");
    assert_eq!(ls[4], "    帳本6");
    let (c, out, _) = go(&f.env, &["room", "--room-read", "g1", "--since", "5", "--json"], "");
    assert_eq!(c, 0);
    assert!(out.starts_with("{\"seq\":6,\"from\":\"W~W-政策\",\"from_name\":\"政策\",\"trust\":\"member\",\"at\":\"2026-10-21T10:30:05.000Z\",\"mentions\":[],\"body\":\"帳本6\""), "{out}");
    assert!(b.of("room_read").is_empty(), "帳本有就不問後台");
    assert!(!seen_file(&f), "開著時不另存一份已讀位置");
    let (_, out, _) = go(&f.env, &["room", "--rooms"], "");
    assert!(out.lines().next().unwrap().contains("新訊息 2 則"), "只看不算已讀：{out}");
}

#[test]
fn l13_開關開著_帳本缺最新幾則或沒有這個群組_改問後台_還是不存已讀位置() {
    let b = backend(true);
    let f = desk(&b.url(), 5, 0);
    let (c, out, err) = go(&f.env, &["room", "--room-read", "g1", "--last", "2"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    assert!(out.contains("後台5") && out.contains("後台6") && !out.contains("帳本"), "{out}");
    let (c, out, _) = go(&f.env, &["room", "--room-read", "g3", "--last", "1"], "");
    assert_eq!(c, 0);
    assert!(out.contains("後台3") && !out.contains("帳本"), "{out}");
    assert_eq!(b.of("room_read").len(), 2);
    assert!(b.of("room_read").iter().all(|r| r.param("since").is_some()));
    assert!(!seen_file(&f));
}

#[test]
fn l13_開關關著_照舊問後台_記在本機() {
    let b = backend(false);
    let f = desk(&b.url(), 6, 4);
    let (c, out, _) = go(&f.env, &["room", "--rooms"], "");
    assert_eq!(c, 0);
    assert!(out.lines().next().unwrap().contains("新訊息 5 則"), "{out}");
    let (c, out, _) = go(&f.env, &["room", "--room-read", "g1", "--last", "2"], "");
    assert_eq!(c, 0);
    assert!(out.contains("後台6") && !out.contains("帳本"), "{out}");
    assert!(seen_file(&f));
}

#[test]
fn l13_帳本壞掉_講一句改問後台() {
    let b = backend(true);
    let f = desk(&b.url(), 6, 4);
    let seat = format!("p:{ME}");
    put_in(&f, "g3", &[&seat], 1, 0, json!({ &seat: (1..=3).map(view).collect::<Vec<_>>() }));
    let rooms = f.env.person_home("ledger").join("ledger").join("rooms");
    for e in std::fs::read_dir(&rooms).unwrap().flatten() {
        if e.file_name().to_string_lossy().ends_with(".state.json") {
            std::fs::write(e.path(), "{壞").unwrap();
        }
    }
    let (c, out, err) = go(&f.env, &["room", "--room-read", "g1", "--last", "1"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.contains("後台6"), "{out}");
    assert!(err.contains("這台的收信帳本讀不到") && err.contains("改問後台"), "{err}");
    let (c, out, err) = go(&f.env, &["room", "--rooms"], "");
    assert_eq!(c, 0);
    assert!(out.lines().next().unwrap().contains("新訊息 5 則"), "{out}");
    assert_eq!(err.lines().filter(|l| l.contains("這台的收信帳本讀不到")).count(), 1, "{err}");
}

#[test]
fn l13_帳本還沒收到最新一則_新訊息數改照後台算() {
    let b = backend(true);
    let f = desk(&b.url(), 5, 4);
    let (c, out, err) = go(&f.env, &["room", "--rooms"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    assert_eq!(out.lines().next().unwrap(), "g1　Proj群　共 6 則，新訊息 5 則　最後：政策：最後一則");
}

#[test]
fn l13_帳本那幾則還沒有我的那一格_或中間有沒收到的_改問後台() {
    let b = backend(true);
    let f = partner_fx(&b.url());
    let seat = format!("p:{ME}");
    put(&f, &[&seat, "p:p_bbbbbbbbbbbbbbbbbbbb"], 4, 0, json!({ &seat: (1..=5).map(view).collect::<Vec<_>>(), "p:p_bbbbbbbbbbbbbbbbbbbb": (1..=6).map(view).collect::<Vec<_>>() }));
    let (c, out, err) = go(&f.env, &["room", "--room-read", "g1", "--last", "2"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    assert!(out.contains("後台5") && out.contains("後台6") && !out.contains("帳本"), "{out}");
    let g = partner_fx(&b.url());
    put(&g, &[&seat], 0, 3, json!({ &seat: (4..=6).map(view).collect::<Vec<_>>() }));
    let (c, out, _) = go(&g.env, &["room", "--room-read", "g1", "--since", "0"], "");
    assert_eq!(c, 0);
    assert!(out.contains("後台1") && !out.contains("帳本"), "{out}");
    let (c, out, _) = go(&g.env, &["room", "--room-read", "g1", "--since", "4"], "");
    assert_eq!(c, 0);
    assert!(out.contains("帳本5") && out.contains("帳本6"), "沒缺的那段照讀帳本：{out}");
}

#[test]
fn l13_開關開著_本機舊的已讀記錄不再算() {
    let b = backend(true);
    let f = desk(&b.url(), 6, 4);
    std::fs::write(f.work().join("room-seen.json"), r#"{"g3|T~T-視窗甲": 3}"#).unwrap();
    let (c, out, _) = go(&f.env, &["room", "--rooms"], "");
    assert_eq!(c, 0);
    assert_eq!(out.lines().nth(1).unwrap(), "g3　新群　共 3 則，新訊息 2 則");
}

#[test]
fn l13_認不出夥伴編號時_用節點加視窗名的座位讀帳本() {
    let b = backend(true);
    let f = fx(&b.url(), Some("T-視窗甲"));
    put(&f, &["n:T/T-視窗甲"], 4, 0, json!({ "n:T/T-視窗甲": (1..=6).map(view).collect::<Vec<_>>() }));
    let (c, out, err) = go(&f.env, &["room", "--room-read", "g1", "--last", "1"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    assert!(out.contains("帳本6"), "{out}");
    let (_, out, _) = go(&f.env, &["room", "--rooms"], "");
    assert!(out.lines().next().unwrap().contains("新訊息 2 則"), "{out}");
}

#[test]
fn l13_since_很大也不會出錯() {
    let b = backend(true);
    let f = desk(&b.url(), 6, 4);
    let (c, out, err) = go(&f.env, &["room", "--room-read", "g1", "--since", "999999999"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    assert!(out.contains("（沒有訊息）"), "{out}");
}
