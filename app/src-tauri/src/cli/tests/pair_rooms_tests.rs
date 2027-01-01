use super::*;
use crate::bridge::directory_snapshot::{self, Entry};

const ME: &str = "p_aaaaaaaaaaaaaaaaaaaa";
const AH: &str = "p_bbbbbbbbbbbbbbbbbbbb";
const BO: &str = "p_cccccccccccccccccccc";
const ROOM: &str = "dm-0123456789abcdef0123";
const OWNER: &str = "dm-aaaaaaaaaaaaaaaaaaaa";
const LOOSE: &str = "dm-bbbbbbbbbbbbbbbbbbbb";
const THEIRS: &str = "dm-cccccccccccccccccccc";

fn pair(room: &str, key: &str, peer: Value, last_seq: u64, last_from: &str, body: &str) -> Value {
    json!({ "room": room, "key": key, "peer": peer, "last_seq": last_seq, "read_seq": 1, "unread": last_seq.saturating_sub(2), "last_at": "2026-12-31T10:30:05Z", "last_from": last_from, "last_from_kind": "ai", "last_body": body })
}

fn lists() -> Value {
    let me = format!("p:{ME}");
    let ah = json!({ "key": format!("p:{AH}"), "name": "阿紅", "kind": "ai", "partner_id": AH, "node": "W", "node_name": "公司機" });
    json!({ "dm_rooms": true, "rooms": [{ "id": "g1", "name": "專案", "last_seq": 2, "last_body": "嗨", "last_from_name": "阿紅", "mine": [{ "member": "T~T-視窗甲", "read_seq": 2 }] }], "pairs": [
        pair(ROOM, &me, ah.clone(), 3, &format!("p:{AH}"), "收到"),
        pair(OWNER, &me, json!({ "key": "u:11111111-1111-1111-1111-111111111111", "name": "小明", "kind": "human" }), 2, &me, "做好了"),
        pair(LOOSE, &me, json!({ "key": "n:C/雲端", "name": "雲端", "kind": "ai", "node": "C", "node_name": "雲" }), 0, "", ""),
        pair(THEIRS, &format!("p:{BO}"), ah, 9, "", "同一台別位夥伴的"),
    ] })
}

fn members() -> Value {
    json!([
        { "id": "T", "name": "家用機", "agents": [{ "name": "T-視窗甲", "partner_id": ME }, { "name": "阿波", "partner_id": BO }] },
        { "id": "W", "name": "公司機", "agents": [{ "name": "阿紅", "partner_id": AH }] },
        { "id": "C", "name": "雲", "agents": [{ "name": "雲端" }, { "name": "另一位" }] },
    ])
}

fn server(open: fn(&Value) -> Resp) -> Fake {
    Fake::start(move |req: &Req, _| match req.action().as_str() {
        "list" => Resp::ok(json!({ "members": members() })),
        "room_list" => Resp::ok(lists()),
        "pair_open" => open(&req.json()),
        "room_read" => {
            let ask = req.json();
            if ask["room"] != ROOM {
                return Resp::json(403, json!({ "error": "not_member" }));
            }
            let since: u64 = ask["since"].as_u64().unwrap_or_else(|| 3 - ask["limit"].as_u64().unwrap().min(3));
            let msgs: Vec<Value> = (since + 1..=3).map(|n| json!({ "seq": n, "from": format!("p:{AH}"), "from_name": "阿紅", "trust": "member", "at": "2026-12-31T10:30:05Z", "mentions": [], "body": format!("第{n}則") })).collect();
            Resp::ok(json!({ "kind": "pair", "messages": msgs, "last_seq": 3, "key": format!("p:{ME}"), "peer": lists()["pairs"][0]["peer"] }))
        }
        _ => Resp::json(404, json!({ "error": "not_found" })),
    })
}

fn window(url: &str) -> Fx {
    let mut f = fx(url, Some("T-視窗甲"));
    f.env.started_confirm = false;
    let e = Entry { pid: CLAUDE_PID, partner_id: ME.parse().unwrap(), bridge_pid: BRIDGE_PID, bridge_started: BRIDGE_ST, window_started: WIN_ST, acp_sender: None, term_sender: None, own_only: false };
    directory_snapshot::sync(&f.work(), &[e]).unwrap();
    f
}

fn opened(_: &Value) -> Resp {
    Resp::ok(json!({ "room": ROOM, "key": format!("p:{ME}") }))
}

#[test]
fn _9411_who_後面多夥伴編號與我跟他的房間_別位夥伴的房間不算我的() {
    let b = server(opened);
    let f = window(&b.url());
    let (c, out, err) = go(&f.env, &["who"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    assert_eq!(out.lines().collect::<Vec<_>>(), [
        &format!("T/T-視窗甲\t在線\t家用機（本機）\t{ME}"),
        &format!("T/阿波\t在線\t家用機（本機）\t{BO}"),
        "C/另一位\t在線\t雲",
        &format!("C/雲端\t在線\t雲\t{LOOSE}"),
        &format!("W/阿紅\t在線\t公司機\t{AH}\t{ROOM}"),
    ]);
    let (_, out, _) = go(&f.env, &["who", "阿", "--json"], "");
    let rows: Value = serde_json::from_str(out.trim()).unwrap();
    let ids: Vec<Value> = rows.as_array().unwrap().iter().map(|r| json!([r["name"], r["partner_id"], r["room"]])).collect();
    assert_eq!(ids, [json!(["阿波", BO, null]), json!(["阿紅", AH, ROOM])]);
}

#[test]
fn _9411_who_認不出是哪個視窗就不查房間_查房間失敗講一句_名單照列() {
    let b = server(opened);
    let f = fx(&b.url(), None);
    let (c, out, err) = go(&f.env, &["who", "阿紅"], "");
    assert_eq!((c, out.trim(), err.as_str()), (0, format!("W/阿紅\t在線\t公司機\t{AH}").as_str(), ""));
    assert!(b.of("room_list").is_empty());
    let b = Fake::start(|req, _| if req.action() == "list" { Resp::ok(json!({ "members": members() })) } else { Resp::json(500, json!({})) });
    let f = window(&b.url());
    let (c, out, err) = go(&f.env, &["who", "阿紅"], "");
    assert!(c == 0 && out.starts_with("W/阿紅") && err.contains("房間編號這次查不到"), "{c} {out} {err}");
}

#[test]
fn _9411_開房間_夥伴編號_完整位址_主人都收_只印房間編號() {
    for (given, ask) in [(AH, json!({ "partner_id": AH })), ("C/雲端", json!({ "node": "C", "agent": "雲端" })), ("me", json!({ "person": true })), ("W", json!({ "partner_id": AH })), ("Z", json!({ "node": "Z" }))] {
        let b = server(opened);
        let f = window(&b.url());
        assert_eq!(go(&f.env, &["room", "open", given], ""), (0, format!("{ROOM}\n"), String::new()), "{given}");
        let mut sent = b.of("pair_open")[0].json();
        assert_eq!(sent.as_object_mut().unwrap().remove("from_agent"), Some(json!("T-視窗甲")));
        assert_eq!(sent, ask);
    }
    let b = server(opened);
    let f = window(&b.url());
    for bad in [vec!["room", "open"], vec!["room", "open", "阿紅"], vec!["room", "open", "家用機/阿紅"], vec!["room", "open", "C"], vec!["room", "open", "W/"], vec!["room", "open", "--x"], vec!["room", "open", AH, AH]] {
        let (c, _, err) = go(&f.env, &bad, "");
        assert!(c == 1 && err.contains("asn room open"), "{bad:?} {c} {err}");
    }
    assert!(b.of("pair_open").is_empty());
    let (c, out, _) = go(&f.env, &["room", "open", "--help"], "");
    assert!(c == 0 && out.contains("asn room open"), "{c} {out}");
}

#[test]
fn _9411_開不起來講得出原因_還沒開放_找不到人_自己() {
    fn missing(_: &Value) -> Resp {
        Resp::json(404, json!({ "error": "not_found" }))
    }
    let b = server(missing);
    let (c, _, err) = go(&window(&b.url()).env, &["room", "open", AH], "");
    assert!(c == 3 && err.contains("找不到這位夥伴"), "{c} {err}");
    let b = server(|_| Resp::json(409, json!({ "error": "same_identity" })));
    let (c, _, err) = go(&window(&b.url()).env, &["room", "open", ME], "");
    assert!(c == 3 && err.contains("這是你自己"), "{c} {err}");
    let b = Fake::start(|req, _| if req.action() == "room_list" { Resp::ok(json!({ "rooms": [] })) } else { missing(&Value::Null) });
    let (c, _, err) = go(&window(&b.url()).env, &["room", "open", AH], "");
    assert!(c == 3 && err.contains("目前還不能用房間編號寄信") && err.contains("--to"), "{c} {err}");
}

#[test]
fn _9411_給的位址其實是主人_不給房間編號_講清楚要用_me_查人順便開也一樣() {
    fn owner(_: &Value) -> Resp {
        Resp::ok(json!({ "room": OWNER, "key": format!("p:{ME}"), "peer": { "key": "u:11111111-1111-1111-1111-111111111111", "name": "小明", "kind": "human" } }))
    }
    let b = server(owner);
    let f = window(&b.url());
    for given in ["Z", "Z/小明"] {
        let (c, out, err) = go(&f.env, &["room", "open", given], "");
        assert!(c == 3 && out.is_empty() && err.contains("你的主人本人") && err.contains("asn room open me") && !err.contains(OWNER), "{given} {c} {out} {err}");
    }
    assert_eq!(go(&f.env, &["room", "open", "me"], ""), (0, format!("{OWNER}\n"), String::new()));
    let (c, out, _) = go(&f.env, &["who", "另一位", "--open-room"], "");
    assert!(c == 0 && out.starts_with("C/另一位\t在線\t雲\n") && out.contains("房間沒有開") && out.contains("你的主人本人") && !out.contains(OWNER), "{c} {out}");
}

#[test]
fn _9411_rooms_群組後面列一對一_只列我自己的() {
    let b = server(opened);
    let f = window(&b.url());
    let (c, out, err) = go(&f.env, &["room", "--rooms"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    let lines: Vec<&str> = out.lines().collect();
    assert_eq!(lines[..4], [
        "g1　專案　共 2 則，新訊息 0 則　最後：阿紅：嗨",
        &format!("{ROOM}　跟 阿紅（公司機）的一對一　共 3 則，新訊息 1 則　最後：阿紅：收到"),
        &format!("{OWNER}　跟 小明 的一對一　共 2 則，新訊息 0 則　最後：我：做好了"),
        &format!("{LOOSE}　跟 雲端（雲）的一對一　共 0 則，新訊息 0 則"),
    ]);
    assert_eq!(lines.len(), 5);
}

#[test]
fn _9411_讀一對一房間_不推進已讀_不是我的講一對一的話() {
    let b = server(opened);
    let f = window(&b.url());
    let (c, out, err) = go(&f.env, &["room", "--room-read", ROOM, "--last", "2"], "");
    assert_eq!((c, err.as_str()), (0, ""));
    assert!(out.starts_with(&format!("[跟 阿紅（公司機）的一對一]（{ROOM}）第 2～3 則，共 3 則\n#2 ")) && out.contains("第3則"), "{out}");
    assert_eq!(b.of("room_read")[0].json(), json!({ "room": ROOM, "as_agent": "T-視窗甲", "mark": false, "tail": true, "limit": 2 }));
    let (_, out, _) = go(&f.env, &["room", "--room-read", ROOM, "--since", "2", "--json"], "");
    assert_eq!(out.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()["seq"].clone()).collect::<Vec<_>>(), [json!(3)]);
    let (_, out, _) = go(&f.env, &["room", "--room-read", ROOM, "--since", "3"], "");
    assert!(out.contains("沒有訊息"), "{out}");
    assert!(b.of("room_list").is_empty(), "不先問群組名單");
    for gone in [THEIRS, "dm-dddddddddddddddddddd"] {
        let (c, _, err) = go(&f.env, &["room", "--room-read", gone], "");
        assert!(c == 3 && err.contains("一對一") && !err.contains("群組"), "{gone} {c} {err}");
    }
}

#[test]
fn _9411_這台還不知道自己的編號_就照名單認自己() {
    let b = server(opened);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let (_, out, _) = go(&f.env, &["who", "阿紅"], "");
    assert_eq!(out.trim(), format!("W/阿紅\t在線\t公司機\t{AH}\t{ROOM}"));
    let (_, out, _) = go(&f.env, &["room", "--rooms"], "");
    assert!(out.contains(ROOM) && out.contains(OWNER) && !out.contains(THEIRS), "{out}");
}

#[test]
fn _9412_查人順便開房間_只剩一位又還沒有房間才開_編號接在那一列後面() {
    for (who, row, ask) in [("阿波", format!("T/阿波\t在線\t家用機（本機）\t{BO}\t{ROOM}\n"), json!({ "partner_id": BO })), ("另一位", format!("C/另一位\t在線\t雲\t{ROOM}\n"), json!({ "node": "C", "agent": "另一位" }))] {
        let b = server(opened);
        assert_eq!(go(&window(&b.url()).env, &["who", who, "--open-room"], ""), (0, row, String::new()));
        let mut sent = b.of("pair_open")[0].json();
        assert_eq!(sent.as_object_mut().unwrap().remove("from_agent"), Some(json!("T-視窗甲")));
        assert_eq!(sent, ask);
    }
    let b = server(opened);
    let f = window(&b.url());
    let (_, out, _) = go(&f.env, &["who", "阿紅", "--open-room"], "");
    assert_eq!(out, format!("W/阿紅\t在線\t公司機\t{AH}\t{ROOM}\n"), "已經有房間就用那一間");
    let (_, out, _) = go(&f.env, &["who", "查無此人", "--open-room"], "");
    assert_eq!(out, "沒有符合的夥伴\n");
    let (c, out, _) = go(&f.env, &["who", "阿", "--open-room"], "");
    assert!(c == 0 && out.contains("T/阿波") && out.contains("W/阿紅") && out.contains("房間沒有開，上面的名單照用") && out.contains("符合的不只一位"), "{c} {out}");
    assert!(b.of("pair_open").is_empty());
}

#[test]
fn _9412_名字包在別人的名字裡_照完整位址_名字_夥伴編號認出是哪一位才開() {
    let b = Fake::start(|req, _| match req.action().as_str() {
        "list" => Resp::ok(json!({ "members": [{ "id": "T", "name": "家用機", "agents": [{ "name": "T-視窗甲", "partner_id": ME }] }, { "id": "W", "name": "公司機", "agents": [{ "name": "阿紅" }, { "name": "阿紅2", "partner_id": BO }] }, { "id": "C", "name": "雲", "agents": [{ "name": "阿紅2" }] }] })),
        "room_list" => Resp::ok(json!({ "dm_rooms": true, "rooms": [], "pairs": [] })),
        _ => Resp::ok(json!({ "room": ROOM })),
    });
    let f = window(&b.url());
    for (who, ask) in [("w/阿紅", json!({ "node": "W", "agent": "阿紅" })), ("阿紅", json!({ "node": "W", "agent": "阿紅" })), (BO, json!({ "partner_id": BO }))] {
        let before = b.of("pair_open").len();
        let (c, out, _) = go(&f.env, &["who", who, "--open-room"], "");
        assert!(c == 0 && out.matches(ROOM).count() == 1 && !out.contains("沒有開"), "{who} {out}");
        let mut sent = b.of("pair_open")[before].json();
        sent.as_object_mut().unwrap().remove("from_agent");
        assert_eq!(sent, ask, "{who}");
    }
    let before = b.of("pair_open").len();
    let (_, out, _) = go(&f.env, &["who", "阿紅2", "--open-room"], "");
    assert!(out.contains("符合的不只一位") && b.of("pair_open").len() == before, "同名的兩位不替人選：{out}");
}

#[test]
fn _9412_房間沒開成_那一列照列_說沒有開和原因_認不出是哪個視窗也一樣_json_不混進去() {
    let b = server(|_| Resp::json(409, json!({ "error": "same_identity" })));
    let f = window(&b.url());
    let (c, out, _) = go(&f.env, &["who", "阿波", "--open-room"], "");
    assert!(c == 0 && out.starts_with(&format!("T/阿波\t在線\t家用機（本機）\t{BO}\n")) && out.contains("房間沒有開，上面的名單照用；寄信先照第一欄的位址寄。原因：這是你自己"), "{c} {out}");
    let (_, out, err) = go(&f.env, &["who", "阿波", "--open-room", "--json"], "");
    assert_eq!(serde_json::from_str::<Value>(out.trim()).unwrap()[0]["room"], Value::Null);
    assert!(err.contains("這是你自己"), "{err}");
    let f = fx(&b.url(), None);
    let before = b.of("pair_open").len();
    let (c, out, _) = go(&f.env, &["who", "阿波", "--open-room"], "");
    assert!(c == 0 && out.starts_with("T/阿波") && out.contains("房間沒有開") && out.contains("它沒有名字") && b.of("pair_open").len() == before, "{c} {out}");
}
