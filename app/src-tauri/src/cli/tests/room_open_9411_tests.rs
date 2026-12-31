use super::*;
use crate::bridge::directory_snapshot::{self, Entry};
use crate::ledger_cloud::{ledger_accept, ledger_sync};
use crate::ledger_files::Ledger;

const ME: &str = "p_aaaaaaaaaaaaaaaaaaaa";
const POLICY: &str = "p_bbbbbbbbbbbbbbbbbbbb";
const STRANGER: &str = "p_cccccccccccccccccccc";
const ROOM: &str = "dm-0123456789abcdef0123";
const CLOUD_ROOM: &str = "dm-aaaaaaaaaaaaaaaaaaaa";
const OTHERS: &str = "dm-ffffffffffffffffffff";

fn members() -> Value {
    json!([
        { "id": "T", "name": "家用機", "agents": [{ "name": "T-視窗甲", "partner_id": ME }], "offline_agents": [] },
        { "id": "W", "name": "公司機", "agents": [{ "name": "W-政策", "partner_id": POLICY }, { "name": "剛開的" }], "offline_agents": [{ "name": "舊的", "partner_id": STRANGER }] },
        { "id": "C", "name": "雲端機", "kind": "cloud", "agents": [{ "name": "滷肉飯" }], "offline_agents": [] },
        { "id": "S", "name": "單人機", "agents": [{ "name": "獨行", "partner_id": STRANGER }] }
    ])
}

fn pair(room: &str, key: &str, peer: Value, more: Value) -> Value {
    let mut p = json!({ "room": room, "key": key, "peer": peer, "last_seq": 0, "unread": 0, "pending": null });
    p.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    p
}

fn room_list(on: bool) -> Value {
    if !on {
        return json!({ "rooms": [] });
    }
    let me = format!("p:{ME}");
    let policy = json!({ "key": format!("p:{POLICY}"), "name": "W-政策", "partner_id": POLICY, "node": "W", "node_name": "公司機" });
    json!({ "dm_rooms": true, "rooms": [{ "id": "g1", "name": "Proj群", "last_seq": 1, "mine": [{ "member": "T~T-視窗甲", "read_seq": 1 }] }], "pairs": [
        pair(ROOM, &me, policy.clone(), json!({ "last_seq": 6, "last_from": format!("p:{POLICY}"), "last_from_kind": "ai", "last_body": "最後一句", "pending": 2, "unread": 5 })),
        pair(CLOUD_ROOM, &me, json!({ "key": "n:C/滷肉飯", "name": "滷肉飯", "node": "C" }), json!({ "last_seq": 1, "last_from": me, "last_from_kind": "ai", "last_body": "我說的", "unread": 0 })),
        pair(OTHERS, &format!("p:{STRANGER}"), policy, json!({ "last_seq": 9, "last_body": "別人的話" }))
    ] })
}

fn pair_open(ask: &Value) -> Resp {
    let person = json!({ "key": "u:x", "name": "本人", "kind": "human" });
    match (ask["person"] == true, ask["partner_id"].as_str(), ask["node"].as_str(), ask["agent"].as_str()) {
        (true, None, None, None) => Resp::ok(json!({ "room": ROOM, "key": "p:me", "peer": person })),
        (false, Some(ME), None, None) => Resp::json(409, json!({ "error": "same_identity" })),
        (false, Some(POLICY), None, None) => Resp::ok(json!({ "room": ROOM, "key": "p:me", "peer": { "key": format!("p:{POLICY}") } })),
        (false, None, Some("C"), Some("滷肉飯")) => Resp::ok(json!({ "room": CLOUD_ROOM, "key": "p:me", "peer": { "key": "n:C/滷肉飯" } })),
        _ => Resp::json(404, json!({ "error": "not_found" })),
    }
}

fn server(on: bool) -> Fake {
    Fake::start(move |req: &Req, _| match req.action().as_str() {
        "list" => Resp::ok(json!({ "members": members() })),
        "room_list" => Resp::ok(room_list(on)),
        "pair_open" if on => pair_open(&req.json()),
        "room_read" if on => {
            let ask = req.json();
            let (since, limit) = (ask["since"].as_u64().unwrap_or(0), ask["limit"].as_u64().unwrap() as usize);
            let all: Vec<u64> = [1, 2, 4, 5, 6].into_iter().filter(|s| *s > since).collect();
            let kept = if ask["tail"] == true { all[all.len().saturating_sub(limit)..].to_vec() } else { all };
            let msgs: Vec<Value> = kept.iter().map(|s| json!({ "seq": s, "from": format!("p:{POLICY}"), "from_name": "W-政策", "from_kind": "ai", "trust": "ai", "at": "2026-10-21T10:30:05.000Z", "mentions": [], "body": format!("後台{s}") })).collect();
            Resp::ok(json!({ "kind": "pair", "room": ROOM, "messages": msgs, "last_seq": 6 }))
        }
        _ => Resp::json(404, json!({ "error": "not_found" })),
    })
}

fn window(url: &str) -> Fx {
    let f = fx(url, Some("T-視窗甲"));
    let e = Entry { pid: CLAUDE_PID, partner_id: ME.parse().unwrap(), bridge_pid: BRIDGE_PID, bridge_started: BRIDGE_ST, window_started: WIN_ST, acp_sender: None, own_only: false };
    directory_snapshot::sync(&f.work(), &[e]).unwrap();
    f
}

fn keep(f: &Fx, upto: u64) {
    keep_only(f, upto, |_| true)
}

fn keep_only(f: &Fx, upto: u64, has: fn(&u64) -> bool) {
    let seat = format!("p:{ME}");
    let w = Ledger::at(&f.env.person_home("ledger")).writer().unwrap();
    let book = json!({ "room": ROOM });
    let ok = |v: Value| assert_eq!(v["ok"], true, "{v}");
    ok(ledger_sync(&w, &book, &json!({ "kind": "pair", "members": [{ "id": seat, "visible_from_seq": 0 }], "cursors": { &seat: { "read_seq": 5, "acked_seq": 5 } } }), 1));
    let views: Vec<Value> = (1..=upto).filter(has).map(|s| json!({ "seq": s, "at": "2026-10-21T10:30:05.000Z", "from": format!("p:{POLICY}"), "from_name": "W-政策", "trust": "ai", "mentions": [], "body": format!("帳本{s}"), "for_me": true })).collect();
    ok(ledger_accept(&w, &book, &json!({ "views": { seat: views }, "since": 0, "seen_from": 0, "last_seq": upto, "full": false })));
}

#[test]
fn _9411_查人_列夥伴編號與已有的房間_舊欄位不動_只列自己的房間() {
    let b = server(true);
    let f = window(&b.url());
    let (c, out, err) = go(&f.env, &["who"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    let lines: Vec<&str> = out.lines().collect();
    assert_eq!(lines, [
        format!("T/T-視窗甲\t在線\t家用機（本機）\t編號 {ME}"),
        format!("C/滷肉飯\t在線\t雲端機\t編號 C\t房間 {CLOUD_ROOM}"),
        format!("S/獨行\t在線\t單人機\t編號 {STRANGER}"),
        format!("W/W-政策\t在線\t公司機\t編號 {POLICY}\t房間 {ROOM}"),
        "W/剛開的\t在線\t公司機".to_string(),
        format!("W/舊的\t離線\t公司機\t編號 {STRANGER}"),
    ]);
    let (_, out, _) = go(&f.env, &["who", "政策", "--json"], "");
    let v: Value = serde_json::from_str(out.trim()).unwrap();
    assert_eq!((&v[0]["partner_id"], &v[0]["open"], &v[0]["room"], &v[0]["address"]), (&json!(POLICY), &json!(POLICY), &json!(ROOM), &json!("W/W-政策")));
    let (_, out, _) = go(&f.env, &["who", "剛開", "--json"], "");
    let v: Value = serde_json::from_str(out.trim()).unwrap();
    assert_eq!((&v[0]["partner_id"], &v[0]["open"], &v[0]["room"]), (&Value::Null, &Value::Null, &Value::Null), "同一台有好幾位時，節點編號開不到他");
}

#[test]
fn _9411_查人_認不出視窗也能查_查不到房間時講明_其他照列() {
    let b = server(true);
    let mut f = window(&b.url());
    f.env.procs = Arc::new(|| Ok(Default::default()));
    let (c, out, err) = go(&f.env, &["who", "政策"], "");
    assert_eq!((c, out.trim(), err.as_str()), (0, format!("W/W-政策\t在線\t公司機\t編號 {POLICY}").as_str(), "認不出你是哪個視窗，所以沒有列一對一房間；其他照常\n"));
    let b = Fake::start(|req: &Req, _| if req.action() == "list" { Resp::ok(json!({ "members": members() })) } else { Resp::json(500, json!({ "error": "internal" })) });
    let f = window(&b.url());
    let (c, out, err) = go(&f.env, &["who", "政策"], "");
    assert_eq!((c, out.trim()), (0, format!("W/W-政策\t在線\t公司機\t編號 {POLICY}").as_str()));
    assert!(err.contains("這次查不到一對一房間編號"), "{err}");
}

#[test]
fn _9411_查人_房間那一次查詢卡住_不跟著卡_其他照列() {
    let b = Fake::start(|req: &Req, _| {
        if req.action() == "room_list" {
            std::thread::sleep(std::time::Duration::from_secs(8));
        }
        Resp::ok(json!({ "members": members() }))
    });
    let f = window(&b.url());
    let at = std::time::Instant::now();
    let (c, out, err) = go(&f.env, &["who", "政策"], "");
    assert!(c == 0 && out.starts_with("W/W-政策\t") && err.contains("這次查不到一對一房間編號"), "{out} {err}");
    assert!(at.elapsed().as_secs() < 6, "{:?}", at.elapsed());
}

#[test]
fn _9411_查人到寄出第一封_全程不用節點加夥伴名_重複開送一樣的請求() {
    let b = Fake::start(|req: &Req, _| match req.action().as_str() {
        "list" => Resp::ok(json!({ "members": members() })),
        "room_list" => Resp::ok(json!({ "dm_rooms": true, "rooms": [], "pairs": [] })),
        "pair_open" => pair_open(&req.json()),
        "room_post" => Resp::ok(json!({ "room": ROOM, "seq": 1, "id": NEW_ID })),
        _ => Resp::json(404, json!({ "error": "not_found" })),
    });
    let f = window(&b.url());
    let (_, out, _) = go(&f.env, &["who", "政策"], "");
    let id = out.trim().rsplit('\t').next().unwrap().strip_prefix("編號 ").unwrap().to_string();
    let opened: Vec<_> = (0..2).map(|_| go(&f.env, &["room", "open", &id], "")).collect();
    assert_eq!(opened, vec![(0, format!("{ROOM}\n"), String::new()); 2]);
    assert_eq!(b.of("pair_open").iter().map(Req::json).collect::<Vec<_>>(), vec![json!({ "partner_id": POLICY, "from_agent": "T-視窗甲" }); 2]);
    assert_eq!(go(&f.env, &["send", "--room", opened[0].1.trim(), "--body", "你好", "--reply"], "").0, 0);
    assert_eq!(b.of("room_post")[0].json()["room"], ROOM);
    assert!(b.of("send").is_empty());
}

#[test]
fn _9411_開房間_本人用_me_雲端代理給節點編號_工具補上名字() {
    let b = server(true);
    let f = window(&b.url());
    for (given, sent, room) in [
        ("me", json!({ "person": true, "from_agent": "T-視窗甲" }), ROOM),
        ("C", json!({ "node": "C", "agent": "滷肉飯", "from_agent": "T-視窗甲" }), CLOUD_ROOM),
    ] {
        let (c, out, err) = go(&f.env, &["room", "open", given], "");
        assert_eq!((c, out.trim(), err.as_str()), (0, room, ""), "{given}");
        assert_eq!(b.of("pair_open").last().unwrap().json(), sent);
    }
    assert_eq!(go(&f.env, &["room", "open", "S"], "").0, 3);
    assert_eq!(b.of("pair_open").last().unwrap().json(), json!({ "partner_id": STRANGER, "from_agent": "T-視窗甲" }), "那一台唯一的一位有夥伴編號就用編號");
}

#[test]
fn _9411_開不起來_說得出為什麼與下一步() {
    let b = server(true);
    let f = window(&b.url());
    for (given, code, want) in [
        ("W-政策", 1, "先用 asn who <名字> 查編號"),
        ("W/W-政策", 1, "不是夥伴編號"),
        ("W", 1, "還是沒有就用 asn send --to 寄，收件人照 asn who 的第一欄寫"),
        (ROOM, 1, "asn send --room dm-0123456789abcdef0123 --body"),
        (ME, 3, "你自己的編號"),
        (STRANGER, 3, "不在你的帳號底下"),
        ("", 1, "用法"),
        ("--x", 1, "用法"),
    ] {
        let (c, out, err) = go(&f.env, &["room", "open", given], "");
        assert!(c == code && out.is_empty() && err.contains(want), "{given}: {c} {out} {err}");
        assert!(!err.contains("HTTP"), "{err}");
    }
    assert_eq!(go(&f.env, &["room", "open"], "").0, 1);
    assert!(go(&f.env, &["room", "open", "--help"], "").1.contains("asn room open me"));
    assert!(go(&f.env, &["room", "--help"], "").1.contains("\n  asn room open <夥伴編號 | me>"));
    assert!(go(&f.env, &["who", "--help"], "").1.contains("貼給 asn room open"));
    assert_eq!(b.of("pair_open").len(), 2, "看得出不對的不打後台");
    let odd = |status: u16, v: Value| {
        let b = Fake::start(move |req: &Req, _| if req.action() == "list" { Resp::ok(json!({ "members": members() })) } else { if req.action() == "room_list" { Resp::ok(room_list(true)) } else { Resp::json(status, v.clone()) } });
        go(&window(&b.url()).env, &["room", "open", "C"], "")
    };
    let (c, out, err) = odd(200, json!({ "room": ROOM, "peer": { "key": "u:x" } }));
    assert!(c == 3 && out.is_empty() && err.contains("對到的是本人"), "剛開的視窗會對到本人，不能當成夥伴的房間：{err}");
    assert!(odd(403, json!({ "error": "forbidden" })).2.contains("還不認得這個視窗"));
    let (c, _, err) = odd(200, json!({ "room": "奇怪" }));
    assert!(c == 4 && err.contains("房間沒有開成，等一下再試"), "{err}");
    assert_eq!(odd(500, json!({ "error": "internal" })).0, 4);
}

#[test]
fn _9411_帳號還沒開對話帳本_講明先用原本的寫法_查人照舊() {
    let b = server(false);
    let f = window(&b.url());
    for args in [["room", "open", POLICY], ["room", "--room-read", ROOM]] {
        let (c, out, err) = go(&f.env, &args, "");
        assert!(c == 3 && out.is_empty() && err.contains("還不能用一對一房間") && err.contains("asn send --to"), "{args:?} {err}");
    }
    let (c, out, err) = go(&f.env, &["who", "政策"], "");
    assert_eq!((c, out.trim(), err.as_str()), (0, format!("W/W-政策\t在線\t公司機\t編號 {POLICY}").as_str(), ""));
    assert!(go(&f.env, &["room", "--rooms"], "").1.contains("目前不在任何群組"));
    let b = Fake::start(|req: &Req, _| if req.action() == "pair_open" { Resp::json(403, json!({ "error": "forbidden" })) } else { Resp::ok(room_list(false)) });
    let (c, _, err) = go(&window(&b.url()).env, &["room", "open", POLICY], "");
    assert!(c == 3 && err.contains("還不能用一對一房間") && !err.contains("一分鐘"), "還沒登記的視窗也先講帳號沒開：{err}");
}

#[test]
fn _9411_無人值守的雲端代理_查得到自己的房間_開得起來() {
    let b = Fake::start(|req: &Req, _| match req.action().as_str() {
        "list" => Resp::ok(json!({ "members": members() })),
        "room_list" => Resp::ok(json!({ "dm_rooms": true, "rooms": [], "pairs": [pair(CLOUD_ROOM, "n:T/滷肉飯", json!({ "key": format!("p:{POLICY}"), "name": "W-政策" }), json!({}))] })),
        "pair_open" => pair_open(&req.json()),
        _ => Resp::json(404, json!({ "error": "not_found" })),
    });
    let mut f = fx(&b.url(), None);
    f.env.procs = Arc::new(|| Ok(Default::default()));
    (f.env.unattended, f.env.inbox_name) = (true, Some("滷肉飯".into()));
    let (c, out, err) = go(&f.env, &["room", "--rooms"], "");
    assert_eq!((c, err.as_str(), out.lines().next().unwrap()), (0, "", format!("{CLOUD_ROOM}　與 W-政策 的對話　共 0 則，新訊息 0 則").as_str()));
    assert!(out.contains("--room-read <最前面那個編號>"), "{out}");
    assert!(go(&f.env, &["who", "政策"], "").1.trim().ends_with(&format!("房間 {CLOUD_ROOM}")));
    assert_eq!(go(&f.env, &["room", "open", POLICY], "").1.trim(), ROOM);
    assert_eq!(b.of("pair_open")[0].json()["from_agent"], "滷肉飯");
}

#[test]
fn _9411_一對一只能用編號讀_群組取一樣的名字照舊讀得到() {
    let title = "與 W-政策（公司機）的對話";
    let b = Fake::start(move |req: &Req, _| match req.action().as_str() {
        "room_list" => {
            let mut l = room_list(true);
            l["rooms"][0]["name"] = json!(title);
            Resp::ok(l)
        }
        _ => Resp::ok(json!({ "messages": [], "last_seq": 1 })),
    });
    let f = window(&b.url());
    let (c, out, err) = go(&f.env, &["room", "--room-read", title], "");
    assert_eq!((c, err.as_str(), out.lines().next().unwrap()), (0, "", format!("[群組 {title}]（g1）第 1～0 則，共 1 則").as_str()));
    let (c, out, err) = go(&window(&server(true).url()).env, &["room", "--room-read", title], "");
    assert!(c == 3 && out.is_empty() && err.contains("找不到"), "{out} {err}");
}

#[test]
fn _9411_列房間_一對一跟群組一起列_別的夥伴的不列_新訊息數先看帳本() {
    let b = server(true);
    let f = window(&b.url());
    let rows = |f: &Fx| go(&f.env, &["room", "--rooms"], "").1.lines().map(String::from).collect::<Vec<_>>();
    let ls = rows(&f);
    assert_eq!(ls[..3], [
        "g1　Proj群　共 1 則，新訊息 0 則".to_string(),
        format!("{ROOM}　與 W-政策（公司機）的對話　共 6 則，新訊息 2 則　最後：W-政策：最後一句"),
        format!("{CLOUD_ROOM}　與 滷肉飯 的對話　共 1 則，新訊息 0 則　最後：T-視窗甲：我說的"),
    ]);
    assert!(ls.len() == 4 && !ls.join("\n").contains(OTHERS), "{ls:?}");
    keep(&f, 6);
    assert!(rows(&f)[1].contains("新訊息 1 則"), "{:?}", rows(&f));
}

#[test]
fn _9411_還認不出是哪一位夥伴_說沒列出一對一_讀得到就照讀() {
    let b = server(true);
    let f = fx(&b.url(), Some("T-視窗甲"));
    for args in [&["room", "--rooms"][..], &["who"][..]] {
        let (c, out, err) = go(&f.env, args, "");
        assert!(c == 0 && !out.contains("dm-") && err.contains("還認不出你是哪一位夥伴"), "{args:?} {out} {err}");
    }
    let (c, out, err) = go(&f.env, &["room", "--room-read", ROOM, "--last", "2"], "");
    assert_eq!((c, err.as_str(), out.lines().next().unwrap()), (0, "", format!("[一對一房間]（{ROOM}）第 5～6 則，共 6 則").as_str()));
}

#[test]
fn _9411_讀一對一房間_最近幾則照實際則數_帳本有就不問後台_不算已讀() {
    let b = server(true);
    let f = window(&b.url());
    let (c, out, err) = go(&f.env, &["room", "--room-read", ROOM, "--last", "4"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    let ls: Vec<&str> = out.lines().collect();
    assert_eq!(ls[0], format!("[與 W-政策（公司機）的對話]（{ROOM}）第 2～6 則，共 6 則"), "序號跳號時照樣拿滿 4 則");
    assert_eq!((ls[1], ls[2], ls.len()), ("#2 2026/10/21 18:30:05 W-政策（ai）：", "    後台2", 9));
    let (_, out, _) = go(&f.env, &["room", "--room-read", ROOM, "--since", "5", "--json"], "");
    assert!(out.lines().count() == 1 && out.starts_with("{\"seq\":6,"), "{out}");
    let asked: Vec<Value> = b.of("room_read").iter().map(Req::json).collect();
    assert_eq!(asked, [
        json!({ "room": ROOM, "from_agent": "T-視窗甲", "limit": 4, "mark": false, "tail": true }),
        json!({ "room": ROOM, "from_agent": "T-視窗甲", "limit": 200, "mark": false, "since": 5 }),
    ]);
    keep(&f, 6);
    let (_, out, _) = go(&f.env, &["room", "--room-read", ROOM, "--last", "2"], "");
    assert!(out.contains("帳本5") && out.contains("帳本6") && !out.contains("帳本4"), "{out}");
    assert_eq!(b.of("room_read").len(), 2);
    let (_, out, _) = go(&f.env, &["room", "--room-read", ROOM, "--since", "6"], "");
    assert_eq!(out, format!("[與 W-政策（公司機）的對話]（{ROOM}）共 6 則\n（沒有訊息）\n"));
    assert!(!f.work().join("room-seen.json").exists());
    let gaps = window(&b.url());
    keep_only(&gaps, 6, |s| *s != 3);
    let (_, out, _) = go(&gaps.env, &["room", "--room-read", ROOM, "--last", "4"], "");
    assert!(out.contains("第 2～6 則"), "帳本少了跳號的那一則，照樣拿滿 4 則：{out}");
}

#[test]
fn _9411_讀一對一房間_不是成員或換了編號_不說成群組() {
    let b = Fake::start(|req: &Req, _| match req.action().as_str() {
        "room_list" => Resp::ok(room_list(true)),
        _ => Resp::json(403, json!({ "error": "not_member" })),
    });
    let f = window(&b.url());
    let (c, _, err) = go(&f.env, &["room", "--room-read", OTHERS], "");
    assert!(c == 3 && err.contains("換了編號") && !err.contains("群組") && !err.contains("HTTP"), "{err}");
}
