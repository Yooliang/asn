use super::*;
use crate::bridge::directory_snapshot::{self, Entry};
use crate::ledger_cloud::{ledger_accept, ledger_sync};
use crate::ledger_files::Ledger;

const ME: &str = "p_aaaaaaaaaaaaaaaaaaaa";
const ROOM: &str = "dm-0123456789abcdef0123";
const FILE_ID: &str = "00000000-0000-0000-0000-000000000001";

fn letter(n: u64) -> String {
    format!("00000000-0000-4000-8000-{n:012}")
}

fn server() -> Fake {
    Fake::start(|req: &Req, port: u16| {
        if req.method == "PUT" {
            return Resp::bytes(200, vec![]);
        }
        match req.action().as_str() {
            "room_post" => Resp::ok(json!({ "room": ROOM, "seq": 9, "id": letter(9) })),
            "room_read" => {
                let ask = req.json();
                let since = ask["since"].as_u64().unwrap_or(0);
                let msgs: Vec<Value> = (since + 1..=4).map(|n| json!({ "seq": n, "legacy_id": letter(n), "from": "p:x", "body": "內文" })).collect();
                Resp::ok(json!({ "kind": "pair", "messages": msgs, "last_seq": 4 }))
            }
            "attach_init" => Resp::ok(json!({ "id": FILE_ID, "upload_url": format!("http://127.0.0.1:{port}/upload/1?token=t") })),
            "attach_commit" => Resp::ok(json!({ "ok": true })),
            _ => Resp::json(404, json!({ "error": "not_found" })),
        }
    })
}

fn window(url: &str) -> Fx {
    let mut f = fx(url, Some("T-視窗甲"));
    f.env.started_confirm = false;
    let e = Entry { pid: CLAUDE_PID, partner_id: ME.parse().unwrap(), bridge_pid: BRIDGE_PID, bridge_started: BRIDGE_ST, window_started: WIN_ST, acp_sender: None, term_sender: None, own_only: false };
    directory_snapshot::sync(&f.work(), &[e]).unwrap();
    f
}

fn with_ledger(url: &str) -> Fx {
    let same = json!({ "from_node": "W", "from_agent": "W-政策" });
    ledger_from(url, [same.clone(), same])
}

fn ledger_from(url: &str, from: [Value; 2]) -> Fx {
    let f = window(url);
    let seat = format!("p:{ME}");
    let w = Ledger::at(&f.env.person_home("ledger")).writer().unwrap();
    let book = json!({ "room": ROOM });
    let ok = |v: Value| assert_eq!(v["ok"], true, "{v}");
    ok(ledger_sync(&w, &book, &json!({ "kind": "pair", "members": [{ "id": seat, "visible_from_seq": 0 }] }), 1));
    let views: Vec<Value> = (1..=2).map(|n| json!({ "seq": n, "at": "2026-12-24T00:00:00Z", "from": "p:x", "from_name": "W-政策", "body": "內文", "legacy_id": letter(n), "for_me": true, "letter": from[n as usize - 1] })).collect();
    ok(ledger_accept(&w, &book, &json!({ "views": { seat: views }, "since": 0, "seen_from": 0, "last_seq": 2, "full": false })));
    f
}

fn events(f: &Fx) -> Vec<Value> {
    let text = std::fs::read_to_string(f.env.person_home("ledger").join("ledger").join("rooms").join(format!("{ROOM}.ledger.jsonl"))).unwrap_or_default();
    text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).map(|e| json!([e["e"], e["seq"]])).collect()
}

fn deliver(f: &Fx, n: u64) {
    deliver_from(f, n, ("W", "W-政策"));
}

fn deliver_from(f: &Fx, n: u64, from: (&str, &str)) {
    use crate::bridge::core::marks::{write_delivered, Delivered};
    let d = Delivered { target: "T-視窗甲".into(), target_id: Some(ME.parse().unwrap()), from_node: from.0.into(), from_agent: from.1.into(), t0: 1000 };
    write_delivered(&f.work(), &letter(n), &d).unwrap();
}

fn answers(f: &Fx) -> Vec<String> {
    let (_, out, _) = go(&f.env, &["replied", &letter(1), &letter(2)], "");
    out.lines().map(|l| l.split(' ').next_back().unwrap().to_string()).collect()
}

#[test]
fn _9410_一對一房間_要不要回信必選一個_送得出去_印出信件編號與房間() {
    let b = server();
    let f = window(&b.url());
    let (c, _, err) = go(&f.env, &["send", "--room", ROOM, "--body", "好了"], "");
    assert!(c == 1 && err.contains("--reply") && err.contains("--no-reply"), "{c} {err}");
    assert!(b.of("room_post").is_empty());
    for (flag, want) in [("--reply", true), ("--no-reply", false)] {
        let (c, out, err) = go(&f.env, &["send", "--room", &format!(" {ROOM} "), "--body", "好了", flag], "");
        assert_eq!((c, err.as_str()), (0, ""), "{out}");
        assert_eq!(out.trim(), format!("sent id={} room={ROOM} seq=9 from=T/T-視窗甲", letter(9)));
        let sent = b.of("room_post").last().unwrap().json();
        assert_eq!(no_cid(sent), json!({ "room": ROOM, "body": "好了", "from_agent": "T-視窗甲", "expects_reply": want }));
    }
    assert!(b.of("send").is_empty() && b.of("room_list").is_empty() && b.of("room_read").is_empty(), "不另外多問後台");
}

#[test]
fn _9410_回某一封_序號與信件編號都收_送出去的是序號_帳本與記號都算回過() {
    for given in ["2", "#2", &letter(2), &letter(2).to_uppercase()] {
        let b = server();
        let f = with_ledger(&b.url());
        deliver(&f, 2);
        let (c, _, err) = go(&f.env, &["send", "--room", ROOM, "--body", "回你", "--no-reply", "--reply-to", given], "");
        assert_eq!((c, err.as_str()), (0, ""), "{given}");
        assert_eq!(b.of("room_post")[0].json()["reply_to"], 2, "{given}");
        assert!(b.of("room_read").is_empty(), "帳本有就不問後台");
        assert_eq!(events(&f), [json!(["done", 2]), json!(["replied", 2])], "{given}");
        assert_eq!(read_dir_names(&f.work().join("replied")), vec![letter(2)], "{given}");
        assert_eq!(answers(&f), ["查無", "已回"]);
    }
}

#[test]
fn _9410_沒說回哪一封_同一位寄來的信也算回過_跟_to_一樣() {
    let b = server();
    let f = with_ledger(&b.url());
    deliver(&f, 1);
    deliver(&f, 2);
    assert_eq!(answers(&f), ["未回", "未回"]);
    assert_eq!(go(&f.env, &["send", "--room", ROOM, "--body", "都收到", "--no-reply"], "").0, 0);
    assert_eq!(answers(&f), ["已回", "已回"]);
    assert!(events(&f).is_empty() && !f.work().join("replied").exists());
    let to = with_ledger(&b.url());
    crate::cli::send::mark_sent(&to.work(), "T-視窗甲", "W", "W-政策", 1);
    assert_eq!(read_dir_names(&f.work().join("sent")), read_dir_names(&to.work().join("sent")), "記號檔名跟 --to 寄的同一個");
}

#[test]
fn _9410_本人從兩台設備各寄一封_回一次兩封都算回過() {
    const PERSON: &str = "u:0123456789ab";
    let b = server();
    let f = ledger_from(&b.url(), [json!({ "from_node": "PHN", "from_agent": PERSON }), json!({ "from_node": "PC", "from_agent": PERSON })]);
    deliver_from(&f, 1, ("PHN", PERSON));
    deliver_from(&f, 2, ("PC", PERSON));
    assert_eq!(go(&f.env, &["send", "--room", ROOM, "--body", "都收到", "--no-reply"], "").0, 0);
    assert_eq!(answers(&f), ["已回", "已回"]);
}

#[test]
fn _9410_帳本壞掉_照樣寄出但講明之前的信可能還會催_有說回哪一封就不講() {
    let b = server();
    let f = with_ledger(&b.url());
    std::fs::write(f.env.person_home("ledger").join("ledger").join("rooms").join(format!("{ROOM}.state.json")), "{壞掉").unwrap();
    let (c, out, err) = go(&f.env, &["send", "--room", ROOM, "--body", "都收到", "--no-reply"], "");
    assert!(c == 0 && out.starts_with("sent id=") && err.contains("可能還會提醒你回"), "{c} {out} {err}");
    let (c, _, err) = go(&f.env, &["send", "--room", ROOM, "--body", "回你", "--no-reply", "--reply-to", "2"], "");
    assert!(c == 0 && !err.contains("可能還會提醒你回"), "{c} {err}");
    assert_eq!((b.of("room_read").len(), read_dir_names(&f.work().join("replied"))), (1, vec![letter(2)]));
}

#[test]
fn _9410_查要回的那一封時後台沒回應_講明沒有寄出() {
    let b = Fake::start(|req, _| if req.action() == "room_read" { Resp::json(500, json!({})) } else { Resp::ok(json!({ "seq": 9 })) });
    let f = with_ledger(&b.url());
    let (c, _, err) = go(&f.env, &["send", "--room", ROOM, "--body", "回你", "--no-reply", "--reply-to", "3"], "");
    assert!(c != 0 && err.contains("還沒查到要回的那一封，信沒有寄出"), "{c} {err}");
    assert!(b.of("room_post").is_empty() && !f.work().join("replied").exists() && read_dir_names(&f.work().join("unsure")).is_empty());
}

#[test]
fn _9410_帳本沒有那一封就問後台_兩種編號都對得到() {
    for (given, ask) in [("3", json!({ "room": ROOM, "from_agent": "T-視窗甲", "mark": false, "since": 2, "limit": 1 })), (letter(3).as_str(), json!({ "room": ROOM, "from_agent": "T-視窗甲", "mark": false, "tail": true, "limit": 200 }))] {
        let b = server();
        let f = with_ledger(&b.url());
        let (c, _, err) = go(&f.env, &["send", "--room", ROOM, "--body", "回你", "--reply", "--reply-to", given], "");
        assert_eq!((c, err.as_str()), (0, ""), "{given}");
        assert_eq!(b.of("room_read")[0].json(), ask);
        assert_eq!(b.of("room_post")[0].json()["reply_to"], 3);
        assert_eq!(read_dir_names(&f.work().join("replied")), vec![letter(3)]);
    }
}

#[test]
fn _9410_要回的那封不在這個房間_格式不對_都不寄出也不留記號() {
    let b = server();
    let f = with_ledger(&b.url());
    for (given, code, why) in [("7", 3, "找不到要回的那一封"), (letter(8).as_str(), 3, "找不到要回的那一封"), ("0", 1, "序號"), ("第三封", 1, "序號"), ("-1", 1, "序號")] {
        let (c, _, err) = go(&f.env, &["send", "--room", ROOM, "--body", "回你", "--no-reply", "--reply-to", given], "");
        assert!(c == code && err.contains(why), "{given}: {c} {err}");
    }
    assert!(b.of("room_post").is_empty());
    assert!(!f.work().join("replied").exists() && !f.work().join("sent").exists() && !f.work().join("unsure").exists());
}

#[test]
fn _9410_不是成員講一對一的話_不拿去當群組名找() {
    let b = Fake::start(|_, _| Resp::json(403, json!({ "error": "not_member" })));
    let f = with_ledger(&b.url());
    let (c, _, err) = go(&f.env, &["send", "--room", ROOM, "--body", "回你", "--no-reply", "--reply-to", "2"], "");
    assert!(c == 3 && err.contains("一對一") && !err.contains("群組"), "{c} {err}");
    assert_eq!((b.of("room_post").len(), b.of("room_list").len()), (1, 0));
    assert!(events(&f).is_empty() && !f.work().join("replied").exists() && !f.work().join("sent").exists());
    assert!(read_dir_names(&f.work().join("unsure")).is_empty(), "明確被拒絕，下次是新的一封");
}

#[test]
fn _9410_沒等到回應說可能送到了_照原樣再寄用同一個編號_成功才算回過() {
    let seen = AtomicUsize::new(0);
    let b = Fake::start(move |req: &Req, _| match req.action().as_str() {
        "room_post" if seen.fetch_add(1, Ordering::SeqCst) == 0 => Resp::json(500, json!({})),
        _ => Resp::ok(json!({ "room": ROOM, "seq": 9, "id": letter(9), "duplicate": true })),
    });
    let f = with_ledger(&b.url());
    let args = ["send", "--room", ROOM, "--body", "回你", "--no-reply", "--reply-to", "2"];
    let (c, _, err) = go(&f.env, &args, "");
    assert!(c == 4 && err.contains("這封信可能已經送到了"), "{c} {err}");
    assert!(events(&f).is_empty() && !f.work().join("replied").exists());
    assert_eq!(go(&f.env, &args, "").0, 0);
    let sent: Vec<Value> = b.of("room_post").iter().map(|r| r.json()["client_id"].clone()).collect();
    assert_eq!((sent.len(), &sent[0]), (2, &sent[1]));
    assert_eq!(events(&f), [json!(["done", 2]), json!(["replied", 2])]);
}

#[test]
fn _9410_附件帶得上去_沒附上時講的是信() {
    let b = server();
    let f = window(&b.url());
    let p = f.home.join("a.txt");
    std::fs::write(&p, "內容").unwrap();
    let args = ["send", "--room", ROOM, "--body", "看檔", "--no-reply", "--file", p.to_str().unwrap()];
    assert_eq!(go(&f.env, &args, "").0, 0);
    assert_eq!(b.of("room_post")[0].json()["attachment_ids"], json!([FILE_ID]));
    let b = Fake::start(|req: &Req, port: u16| match req.action().as_str() {
        _ if req.method == "PUT" => Resp::bytes(200, vec![]),
        "attach_init" => Resp::ok(json!({ "id": FILE_ID, "upload_url": format!("http://127.0.0.1:{port}/upload/1?token=t") })),
        "room_post" => Resp::ok(json!({ "room": ROOM, "seq": 9, "id": letter(9), "attachments_missing": [FILE_ID], "recipient_quota": { "state": "exhausted" } })),
        _ => Resp::ok(json!({ "ok": true })),
    });
    let f = window(&b.url());
    let p = f.home.join("a.txt");
    std::fs::write(&p, "內容").unwrap();
    let (c, out, err) = go(&f.env, &["send", "--room", ROOM, "--body", "看檔", "--no-reply", "--file", p.to_str().unwrap()], "");
    assert!(c == 5 && err.contains("信已寄出") && err.contains("a.txt"), "{c} {err}");
    assert!(out.contains("對方額度可能不夠"), "{out}");
}

#[test]
fn _9410_群組照舊_不計時也不必選() {
    let b = Fake::start(|_, _| Resp::ok(json!({ "seq": 7 })));
    let f = with_ledger(&b.url());
    let (c, out, err) = go(&f.env, &["send", "--room", "g1", "--body", "好了", "--reply"], "");
    assert_eq!((c, out.trim()), (0, "posted room=g1 seq=7 from=T/T-視窗甲"));
    assert!(err.contains("已忽略"));
    assert_eq!(no_cid(b.of("room_post")[0].json()), json!({ "room": "g1", "body": "好了", "from_agent": "T-視窗甲" }));
    assert!(!f.work().join("sent").exists());
}

#[test]
fn _9412_外掛用的那個參數_和給房間編號寄出去的一樣_不是一對一房間就不寄() {
    let b = server();
    let f = window(&b.url());
    for flag in ["--room", "--pair"] {
        let (c, out, err) = go(&f.env, &["send", flag, ROOM, "--body", flag, "--reply"], "");
        assert!(c == 0 && out.contains(&format!("room={ROOM} seq=9")), "{flag}：{out}{err}");
    }
    let sent: Vec<Value> = b.of("room_post").iter().map(|r| no_cid(r.json())).collect();
    let mail = |body: &str| json!({ "room": ROOM, "from_agent": "T-視窗甲", "body": body, "expects_reply": true });
    assert_eq!(sent, [mail("--room"), mail("--pair")]);
    for bad in ["asn-dev", "dm-0123", "DM-0123456789ABCDEF0123"] {
        let (c, _, err) = go(&f.env, &["send", "--pair", bad, "--body", "x", "--reply"], "");
        assert!(c == 1 && err.contains("不是一對一的房間"), "{bad}：{err}");
    }
    let (c, _, err) = go(&f.env, &["send", "--room", "asn-dev", "--pair", ROOM, "--body", "x", "--reply"], "");
    assert!(c == 1 && err.contains("二選一"), "{c} {err}");
    assert_eq!(b.of("room_post").len(), 2, "不對的編號、兩個都給，都沒有打後台");
}

#[test]
fn _9412_房間那條確定沒寄出就回三_外掛才敢改寄位址_可能寄到了的回四() {
    for (action, status, code, want) in [
        ("room_read", 500, "x", 3),
        ("room_read", 403, "not_member", 3),
        ("room_post", 403, "unknown_agent", 3),
        ("room_post", 403, "not_member", 3),
        ("room_post", 429, "rate_limited", 4),
        ("room_post", 500, "x", 4),
    ] {
        let b = Fake::start(move |req, _| match req.action() {
            a if a == action => Resp::json(status, json!({ "error": code })),
            a if a == "room_read" => Resp::ok(json!({ "messages": [{ "seq": 3, "legacy_id": letter(3) }] })),
            _ => Resp::ok(json!({ "seq": 9 })),
        });
        let f = window(&b.url());
        let (c, _, err) = go(&f.env, &["send", "--pair", ROOM, "--body", "回你", "--no-reply", "--reply-to", "3"], "");
        assert_eq!(c, want, "{action} {status} {code}：{err}");
    }
}

#[test]
fn _9416_用舊寫法寄出後_順便告訴他這段對話的房間編號_和後台給的停收提醒() {
    const TOLD: &str = "dm-0a1b2c3d4e5f60718293";
    let say = |extra: Value| {
        let b = Fake::start(move |_: &Req, _: u16| {
            let mut r = json!({ "id": NEW_ID });
            r.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            Resp::ok(r)
        });
        let f = fx(&b.url(), Some("T-視窗甲"));
        let (c, out, err) = go(&f.env, &["send", "--to", "PC1", "--body", "x", "--no-reply"], "");
        assert_eq!((c, b.of("send").len()), (0, 1), "{err}");
        out.lines().map(String::from).collect::<Vec<_>>()
    };
    let told = say(json!({ "room": TOLD, "seq": 3 }));
    assert!(told.len() == 2 && told[0].starts_with(&format!("sent id={NEW_ID} to=PC1")) && told[1].contains(&format!(" --room {TOLD} --body ")) && told[1].contains("填 room"), "{told:?}");
    let warned = say(json!({ "room": TOLD, "seq": 3, "retire_note": "這種寫法\n 2 月停收 " }));
    assert_eq!(warned[2..], ["這種寫法 2 月停收"], "{warned:?}");
    assert_eq!(say(json!({ "retire_note": "停收" })).len(), 2);
    for none in [json!({}), json!({ "room": null }), json!({ "room": "g65d16de046da" }), json!({ "room": 3, "retire_note": " " })] {
        assert_eq!(say(none.clone()).len(), 1, "{none}");
    }
}
