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
    assert!(!f.env.person_home("ledger").join("ledger").exists());
}

#[test]
fn _5162_recv_開關打開_印的那一行和舊路逐字相同_只收自己的_收完放掉寫的鎖() {
    let old = World::start();
    old.loose.lock().unwrap().extend([1, 3].map(|n| {
        let mut l = said(n, "T-視窗甲");
        (l["room"], l["seq"]) = (json!(PAIR), json!(n));
        l
    }));
    let before = fx(&old.fake.url(), Some("T-視窗甲"));
    let w = World::start().on(&BOTH);
    [(ME, 1), (HER, 2), (ME, 3)].iter().for_each(|(seat, n)| w.say(seat, *n));
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let (_, was, _) = go(&before.env, &["recv", "--once"], "");
    let (c, now, err) = go(&f.env, &["recv", "--once"], "");
    assert_eq!((c, now.as_str()), (0, was.as_str()), "{err}");
    let places: Vec<serde_json::Value> = now.lines().map(|l| serde_json::from_str::<serde_json::Value>(l).unwrap()).map(|m| json!([m["room"], m["seq"]])).collect();
    assert_eq!(places, [json!([PAIR, 1]), json!([PAIR, 3])], "#9408 印得出房間編號和序號");
    assert_eq!((w.seat(ME).done, w.seat(HER).done, w.seat(HER).delivered), (vec![1, 2, 3], vec![1], 3), "別人的信只算送達");
    assert!(w.fake.of("ack").is_empty(), "照帳本回報，不走舊的確認");
    let notes: Vec<_> = events(&f.env.person_home("ledger"), PAIR).iter().map(|e| json!([e[0], e[1]])).collect();
    assert_eq!(notes, [json!(["claimed", 1]), json!(["done", 1]), json!(["claimed", 3]), json!(["done", 3])]);
    assert!(Ledger::at(&f.env.person_home("ledger")).writer().is_ok(), "別的收信程式接得上");
    w.say(ME, 4);
    assert_eq!(bodies(&recv(&f, &["--once"]).0), ["第4封"]);
    let her = beside(&f, fx(&w.fake.url(), Some("T-視窗乙")));
    assert_eq!(bodies(&recv(&her, &["--once"]).0), ["第2封"], "另一個視窗從同一份帳本接著收");
}

fn beside(f: &Fx, mut other: Fx) -> Fx {
    other.env.relay_home = f.env.relay_home.clone();
    other
}

#[test]
fn _5162_recv_收信程式開著_從它寫好的帳本收_別人領走的不印() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let writer = Ledger::at(&f.env.person_home("ledger")).writer().unwrap();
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
    let writer = Ledger::at(&f.env.person_home("ledger")).writer().unwrap();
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
fn _9040_inbox_個人的檔案分開放之後認不出是哪個節點_直說_不拿舊位置的信來列() {
    let w = World::start().on(&[]);
    let mut f = fx(&w.fake.url(), Some("T-視窗甲"));
    f.env.relay_id = None;
    let old = crate::inbox_mode::inbox_dir(&f.env.relay_home);
    crate::inbox_mode::ensure_dir(&old).unwrap();
    crate::private_fs::append_line_durable(&old.join("inbox.jsonl"), &crate::inbox_mode::record_of(&said(9, "T-視窗甲"), "x").to_string()).unwrap();
    let list = |f: &Fx| go(&f.env, &["inbox", "--json"], "");
    assert_eq!((list(&f).0, list(&f).1.lines().count()), (0, 1), "還沒分開放：不用節點也列得出來");
    std::fs::write(f.env.relay_home.join(crate::person::OLD_FILES_OWNER), "w01").unwrap();
    let (code, out, err) = list(&f);
    assert_eq!((code, out.as_str()), (1, ""), "{err}");
    assert!(!err.is_empty());
}

#[test]
fn _5162_inbox_帳本和舊信箱檔的一起列_標完成各記各的() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let dir = crate::inbox_mode::inbox_dir(&f.env.person_home("inbox"));
    crate::inbox_mode::ensure_dir(&dir).unwrap();
    crate::private_fs::append_line_durable(&dir.join("inbox.jsonl"), &crate::inbox_mode::record_of(&said(9, "T-視窗甲"), "x").to_string()).unwrap();
    written(&Ledger::at(&f.env.person_home("ledger")).writer().unwrap(), 1..=2);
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
    assert_eq!(events(&f.env.person_home("ledger"), PAIR), [json!(["claimed", 1, "inbox"]), json!(["done", 1, "inbox"])]);
    let (c, out, _) = go(&f.env, &["inbox", "--done", &letter_id(1)], "");
    assert_eq!((c, out), (0, format!("早就標過了：{}\n", letter_id(1))));
    let (c, out, _) = go(&f.env, &["inbox", "--done", "00000000"], "");
    assert_eq!((c, out.as_str()), (1, "前綴不唯一：00000000\n"));
    std::fs::write(Ledger::at(&f.env.person_home("ledger")).file("dm-broken", "state.json"), "{").unwrap();
    let (c, out, err) = go(&f.env, &["inbox", "--done", "ffffffff"], "");
    assert_eq!((c, out.as_str()), (1, "找不到這封信：ffffffff\n"));
    assert!(err.contains("對話 dm-broken 的收信帳本讀不到"), "{err}");
}

#[test]
fn _1917_帳本裡的信帶著提示_recv_和_inbox_都另外放_內文只有對方說的() {
    let w = World::start().on(&BOTH);
    [(ME, 1), (HER, 2)].iter().for_each(|(seat, n)| w.say(seat, *n));
    for l in &mut w.dm.lock().unwrap().rooms.get_mut(PAIR).unwrap().letters {
        l["tips"] = json!({ "v": crate::bridge::mail::tips::now_v(), "at": "2026-12-24T00:00:00Z", "vendor": "claude", "acts": [], "status": [{ "who": "self", "quota": { "state": "ok" } }] });
    }
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let (got, _) = recv(&f, &["--once"]);
    assert_eq!(bodies(&got), ["第1封"]);
    assert!(got[0]["tips"].as_str().unwrap().contains("你自己：額度還夠"), "{got:?}");
    crate::inbox_mode::ensure_dir(&crate::inbox_mode::inbox_dir(&f.env.person_home("inbox"))).unwrap();
    let (_, text, _) = go(&f.env, &["inbox"], "");
    assert!(text.contains("你自己：額度還夠") && text.contains("第2封") && !text.contains("第1封"), "{text}");
    let (_, row, _) = go(&f.env, &["inbox", "--json"], "");
    let row: serde_json::Value = serde_json::from_str(&row).unwrap();
    assert_eq!((row["body"].as_str(), row["tips"].as_str().is_some_and(|t| t.contains("你自己：額度還夠"))), (Some("第2封"), true));
}

#[test]
fn _9408_inbox_一對一的信帶房間編號和序號_不當成群組() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let dir = crate::inbox_mode::inbox_dir(&f.env.person_home("inbox"));
    crate::inbox_mode::ensure_dir(&dir).unwrap();
    let mut stored = said(9, "T-視窗甲");
    (stored["room"], stored["seq"]) = (json!(PAIR), json!(5));
    for l in [stored, said(8, "T-視窗甲")] {
        crate::private_fs::append_line_durable(&dir.join("inbox.jsonl"), &crate::inbox_mode::record_of(&l, "x").to_string()).unwrap();
    }
    written(&Ledger::at(&f.env.person_home("ledger")).writer().unwrap(), 2..=2);
    let (_, out, _) = go(&f.env, &["inbox", "--json"], "");
    let rows: Vec<serde_json::Value> = out.lines().map(|l| serde_json::from_str::<serde_json::Value>(l).unwrap()).map(|m| json!([m["body"], m.get("room"), m.get("seq"), m.get("room_name")])).collect();
    assert_eq!(rows, [json!(["第2封", PAIR, 2, null]), json!(["第8封", null, null, null]), json!(["第9封", PAIR, 5, null])]);
    let replies: Vec<String> = out.lines().map(|l| serde_json::from_str::<serde_json::Value>(l).unwrap()["reply_cmd"].as_str().unwrap().split_once(" send ").unwrap().1.to_string()).collect();
    let how = |to: String, n| format!("{to} --reply-to {} --no-reply --body \"內文\"", letter_id(n));
    assert_eq!(replies, [how(format!("--room {PAIR}"), 2), how("--to W/W-政策".into(), 8), how(format!("--room {PAIR}"), 9)], "有一對一房間的信教用房間編號回，沒有的照舊");
    let (_, out, _) = go(&f.env, &["inbox"], "");
    assert!(out.contains(&format!(" from=W/W-政策 (要回信) room={PAIR} seq=2\n")) && out.contains(&format!(" (要回信) room={PAIR} seq=5\n")) && out.contains(" (要回信)\n"), "{out}");
    assert!(!out.contains("群組"), "{out}");
}

#[test]
fn _9499_收件匣印出來的提示_叫他自己用指令回信_不說會自動寄回() {
    let w = World::start().on(&BOTH);
    w.say(HER, 2);
    w.dm.lock().unwrap().rooms.get_mut(PAIR).unwrap().letters[0]["tips"] = json!({ "v": crate::bridge::mail::tips::now_v(), "at": "2026-12-24T00:00:00Z", "vendor": "auto", "acts": [], "status": [] });
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    recv(&f, &["--once"]);
    crate::inbox_mode::ensure_dir(&crate::inbox_mode::inbox_dir(&f.env.person_home("inbox"))).unwrap();
    let (_, text, _) = go(&f.env, &["inbox"], "");
    assert!(text.contains("第2封") && text.contains("沒有人替你把回答寄回去") && text.contains(&format!("--reply-to {} --no-reply", letter_id(2))), "{text}");
    assert!(!text.contains("原樣寄回") && !text.contains("[ASN_ASK]"), "{text}");
}

fn hosted(f: &Fx, state: &str) {
    let dir = crate::inbox_mode::inbox_dir(&f.env.person_home("inbox"));
    crate::inbox_mode::ensure_dir(&dir).unwrap();
    std::fs::write(dir.join(crate::inbox_mode::host_state::HOST_FILE), state).unwrap();
}

fn says_reply_yourself(row: &serde_json::Value, n: u64) -> bool {
    let tips = row["tips"].as_str().unwrap();
    let own = tips.contains("沒有人替你把回答寄回去") && !tips.contains("原樣寄回");
    let asked = row["reply_cmd"].as_str().is_some_and(|c| c.contains(" send --room dm-") && c.contains(&format!("--reply-to {} --no-reply", letter_id(n))));
    assert_eq!(own, asked, "{row}");
    assert!(own || tips.contains("原樣寄回") && row["reply_cmd"].is_null(), "{row}");
    own
}

#[test]
fn _9500_收件匣模式的電腦_recv_和_ledger_的提示叫他自己回信_換回一般模式就照原本的() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    for (n, state, own) in [(1, None, false), (2, Some("0 ok 0 once pid=1"), true), (3, Some("0 ok 0 pid=1"), false)] {
        w.say(ME, n);
        w.dm.lock().unwrap().rooms.get_mut(PAIR).unwrap().letters.last_mut().unwrap()["tips"] = json!({ "v": crate::bridge::mail::tips::now_v(), "at": "2026-12-24T00:00:00Z", "vendor": "auto", "acts": [], "status": [] });
        if let Some(state) = state {
            hosted(&f, state);
        }
        let (got, _) = recv(&f, &["--once"]);
        assert_eq!((bodies(&got).len(), says_reply_yourself(&got[0], n)), (1, own), "{state:?}");
        let (c, out, err) = go(&f.env, &["ledger", "read", "--room", PAIR, "--from", &n.to_string(), "--to", &n.to_string()], "");
        assert_eq!((c, says_reply_yourself(&serde_json::from_str(out.trim()).unwrap(), n)), (0, own), "{state:?} {err}");
    }
}

#[test]
fn _9500_ledger_讀群組_回信指令寄回那個群組_不當成一對一() {
    let f = fx("http://127.0.0.1:9", Some("T-視窗甲"));
    hosted(&f, "0 ok 0 once pid=1");
    let w = Ledger::at(&f.env.person_home("ledger")).writer().unwrap();
    let book = json!({ "room": "g1" });
    let ok = |v: serde_json::Value| assert_eq!(v["ok"], true, "{v}");
    ok(ledger_sync(&w, &book, &json!({ "kind": "group", "members": [{ "id": ME, "visible_from_seq": 0 }] }), 1));
    let said = json!({ "seq": 1, "at": "2026-12-24T00:00:00Z", "from": "n:W/W-政策", "from_name": "政策", "trust": "member", "body": "群組第1則", "for_me": true });
    ok(ledger_accept(&w, &book, &json!({ "views": { ME: [said] }, "since": 0, "seen_from": 0, "last_seq": 1, "full": false })));
    let (c, out, err) = go(&f.env, &["ledger", "read", "--room", "g1", "--from", "1", "--to", "1"], "");
    assert_eq!(c, 0, "{err}");
    let row: serde_json::Value = serde_json::from_str(out.trim()).unwrap();
    assert!(row["reply_cmd"].as_str().is_some_and(|cmd| cmd.contains(" send --room g1 ") && !cmd.contains("--to")), "{row}");
}

#[cfg(target_os = "linux")]
#[test]
fn _9500_收信的程式正在跑_是收件匣那種才算_別的程式接手了就不算() {
    use {crate::nowin::NoWindow, std::os::unix::process::CommandExt};
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    written(&Ledger::at(&f.env.person_home("ledger")).writer().unwrap(), 1..=1);
    let exe = f.home.join("asn-bridge");
    std::os::unix::fs::symlink("/bin/sleep", &exe).unwrap();
    let mut child = std::process::Command::new(&exe).arg0("sleep").arg("60").no_window().spawn().unwrap();
    std::fs::create_dir_all(f.work()).unwrap();
    std::fs::write(crate::bridge::lock::pid_file(&f.work()), child.id().to_string()).unwrap();
    let asked = |state: String| {
        hosted(&f, &state);
        let (_, out, _) = go(&f.env, &["ledger", "read", "--room", PAIR, "--from", "1", "--to", "1"], "");
        serde_json::from_str::<serde_json::Value>(out.trim()).unwrap()["reply_cmd"].is_string()
    };
    let got = [format!("0 ok 0 pid={}", child.id()), "0 ok 0 pid=1".into(), "0 ok 0 once pid=1".into(), "0 ok 0".into()].map(asked);
    child.kill().unwrap();
    child.wait().unwrap();
    assert_eq!(got, [true, false, false, false]);
}

const AI: &str = "p:p_00000000000000000001";

#[test]
fn _5162_recv_後台只給夥伴編號_第一封就印_重開也認得() {
    let w = World::start().on(&[(AI, "T-視窗甲"), (HER, "T-視窗乙")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    w.say(HER, 1);
    w.say(AI, 2);
    assert_eq!(bodies(&recv(&f, &["--once"]).0), ["第2封"]);
    assert_eq!((w.seat(AI).done.contains(&2), w.seat(HER).done.contains(&1)), (true, false));
    w.say(AI, 3);
    assert_eq!(bodies(&recv(&f, &["--once"]).0), ["第3封"]);
}

#[test]
fn _5162_recv_別的程式在寫_帳本也沒說這個位子是誰的_從信箱收不漏() {
    let w = World::start().on(&[(AI, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let writer = Ledger::at(&f.env.person_home("ledger")).writer().unwrap();
    let seat = |label: serde_json::Value| json!({ "kind": "pair", "members": [{ "id": AI, "visible_from_seq": 0, "label": label }] });
    let row = |n: u64| {
        let l = said(n, "T-視窗甲");
        json!({ "seq": n, "at": l["created_at"], "from": "n:W/W-政策", "from_name": "W-政策", "trust": "member", "body": l["body"], "expects_reply": true, "legacy_id": l["id"], "for_me": true, "letter": { "from_node": "W", "from_agent": "W-政策", "to_agent": "T-視窗甲", "trust": "member" } })
    };
    let write = |n: u64, label: serde_json::Value| {
        assert_eq!(ledger_sync(&writer, &json!({ "room": PAIR }), &seat(label), 1)["ok"], true);
        assert_eq!(ledger_accept(&writer, &json!({ "room": PAIR }), &json!({ "views": { AI: [row(n)] }, "since": n - 1, "seen_from": 0, "last_seq": n, "full": false }))["ok"], true);
        w.say(AI, n);
    };
    write(1, json!(null));
    let (got, err) = recv(&f, &["--once"]);
    assert_eq!(bodies(&got), ["第1封"], "{err}");
    assert!(err.contains("cannot tell whose seat this is"), "{err}");
    write(2, json!("T-視窗甲"));
    let (got, err) = recv(&f, &["--once"]);
    assert_eq!((bodies(&got), err.as_str()), (vec!["第2封"], ""), "名字寫進帳本就認得");
}

#[cfg(unix)]
#[test]
fn _5162_recv_領的時候寫不進帳本_改從信箱收_不當成別人拿走() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let writer = Ledger::at(&f.env.person_home("ledger")).writer().unwrap();
    written(&writer, 1..=1);
    w.say(ME, 1);
    let log = writer.ledger.file(PAIR, "ledger.jsonl");
    std::fs::remove_file(&log).ok();
    std::os::unix::fs::symlink("/nonexistent/asn/ledger", &log).unwrap();
    let (got, err) = recv(&f, &["--once"]);
    assert_eq!(bodies(&got), ["第1封"], "{err}");
}

#[test]
fn _5162_recv_開關關掉_印過還沒回報的不重印_別人領著的不印() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    w.say(ME, 1);
    w.down.lock().unwrap().push("room_ack".into());
    assert_eq!(bodies(&recv(&f, &["--once"]).0), ["第1封"]);
    let writer = Ledger::at(&f.env.person_home("ledger")).writer().unwrap();
    written(&writer, 2..=2);
    assert_eq!(ledger_claim(&writer.ledger, &json!({ "room": PAIR }), ME, "cli-1", crate::heartbeat::now_ms() as i64)["claimed"], json!([2]));
    drop(writer);
    w.dm.lock().unwrap().on = false;
    w.loose.lock().unwrap().extend((1..=3).map(|n| said(n, "T-視窗甲")));
    assert_eq!(bodies(&recv(&f, &["--once"]).0), ["第3封"]);
    assert_eq!(w.bodies("ack").last().unwrap(), &json!({ "ids": [letter_id(1), letter_id(3)] }), "領著的那封不替別人確認");
}

#[test]
fn _5162_recv_說這台被移除就清掉帳本_不認得金鑰不清() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    w.say(ME, 1);
    recv(&f, &["--once"]);
    let kept = || !events(&f.env.person_home("ledger"), PAIR).is_empty();
    for why in [Some("unknown"), None, Some("revoked")] {
        let mut dm = w.dm.lock().unwrap();
        (dm.refuse, dm.refuse_reason) = (true, why);
        drop(dm);
        assert_eq!(go(&f.env, &["recv", "--once"], "").0, 4);
        assert_eq!(kept(), why != Some("revoked"), "{why:?}");
    }
}

#[test]
fn _5162_recv_只用一次的也會跟寄件人說四次沒做完() {
    let w = World::start().on(&[(ME, "T-視窗甲")]);
    let f = fx(&w.fake.url(), Some("T-視窗甲"));
    let writer = Ledger::at(&f.env.person_home("ledger")).writer().unwrap();
    written(&writer, 1..=1);
    w.say(ME, 1);
    for n in (1..=4).rev() {
        let at = crate::heartbeat::now_ms() as i64 - n * 3_600_000;
        assert_eq!(crate::ledger_hand::ledger_take(&writer.ledger, &json!({ "room": PAIR }), ME, 1, "cli-1", at)["ok"], true);
    }
    drop(writer);
    let (got, err) = recv(&f, &["--once"]);
    assert!(got.is_empty() && !err.contains("daily trim"), "{err}");
    recv(&f, &["--once"]);
    assert_eq!(w.bodies("bridge_notice").len(), 1);
    assert_eq!(w.seat(ME).done, [1]);
}
