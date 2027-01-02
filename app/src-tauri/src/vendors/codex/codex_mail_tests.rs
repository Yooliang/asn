use super::*;
use crate::cli::codex_mail::{self, serve, Place};

const CODEX_PID: u32 = 9501;
const PAIR: &str = "dm-0123456789abcdef0123";
const THREAD: &str = "01a2b5d4-c0c5-7192-893f-f8e5443265ff";
const FIRST_LINES: &str = r#"{"jsonrpc":"2.0","id":0,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}}
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"codex-mcp-client","title":"Codex","version":"0.180.0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{"_meta":{"progressToken":0}}}"#;

struct Seat {
    f: Fx,
    place: Place,
}

fn seat(url: &str, parent: &str) -> Seat {
    let mut f = fx(url, None);
    let parent = parent.to_string();
    f.env.procs = Arc::new(move || Ok([(SELF_PID, (CODEX_PID, "asn-cli".to_string())), (CODEX_PID, (1, parent.clone()))].into_iter().collect()));
    let codex_home = f.home.join(".codex");
    let work = f.home.join("work");
    std::fs::create_dir_all(&codex_home).unwrap();
    std::fs::create_dir_all(work.join("out")).unwrap();
    std::fs::write(
        codex_home.join("session_index.jsonl"),
        format!("{{\"id\":\"{THREAD}\",\"thread_name\":\"小寇\",\"updated_at\":\"2026-12-27T04:49:08Z\"}}\n{{\"id\":\"{THREAD}\",\"thread_name\":\"新寇\",\"updated_at\":\"2026-12-27T04:49:30Z\"}}\n"),
    )
    .unwrap();
    std::fs::write(work.join("out").join("a.csv"), "x,y\n1,2\n").unwrap();
    std::fs::write(f.home.join("secret.txt"), "外面的檔案").unwrap();
    Seat { f, place: Place { codex_home, work, runs_talk: |_, id, pid| id == THREAD && pid == CODEX_PID } }
}

fn ask(s: &Seat, lines: &str) -> Vec<Value> {
    let (mut out, mut err, mut inp) = (Vec::new(), Vec::new(), std::io::Cursor::new(lines.as_bytes().to_vec()));
    let mut io = Io { out: &mut out, err: &mut err, stdin: &mut inp };
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    assert_eq!(rt.block_on(serve(&s.f.env, &mut io, &s.place)), Ok(0));
    String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
}

fn use_tool(s: &Seat, tool: &str, input: Value) -> (bool, String) {
    let call = json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {
        "_meta": { "callId": "c1", "x-codex-turn-metadata": { "thread_id": THREAD, "sandbox_mode": "workspace-write" }, "threadId": THREAD, "progressToken": 1 },
        "name": tool, "arguments": input } });
    let r = ask(s, &call.to_string()).remove(0);
    let said = r["result"]["content"][0]["text"].as_str().unwrap().to_string();
    (r["result"]["isError"] == false, said)
}

#[test]
fn _7814_codex_開場四句_不認得的方法回錯誤_通知不回() {
    let r = ask(&seat("http://127.0.0.1:9", "codex"), FIRST_LINES);
    assert_eq!(r.iter().map(|v| v["id"].as_i64().unwrap()).collect::<Vec<_>>(), [0, 1, 2]);
    assert_eq!(r[0]["error"]["code"], -32601);
    assert_eq!(r[1]["result"]["protocolVersion"], "2025-06-18");
    let names: Vec<&str> = r[2]["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["send_mail", "find_partner"]);
}

#[test]
fn _7814_寄檔案給來信的人_寄件人是視窗現在的名字() {
    let b = backend(200);
    let s = seat(&b.url(), "codex");
    let (ok, said) = use_tool(&s, "send_mail", json!({ "to": "w02/ASN", "files": ["out/a.csv"], "expects_reply": false }));
    assert!(ok, "{said}");
    assert_eq!(b.actions(), ["attach_init", "attach_commit", "send"]);
    let sent = no_cid(b.of("send")[0].json());
    assert_eq!(sent["from_agent"], "新寇");
    assert_eq!((sent["to_node"].as_str(), sent["to_agent"].as_str(), sent["expects_reply"].as_bool()), (Some("w02"), Some("ASN"), Some(false)));
    assert_eq!(sent["body"], "〔檔案〕a.csv");
    assert_eq!(sent["attachment_ids"].as_array().unwrap().len(), 1);
}

#[test]
fn _7814_主動寄信給別的夥伴_要等回信() {
    let b = backend(200);
    let s = seat(&b.url(), "codex");
    let (ok, said) = use_tool(&s, "send_mail", json!({ "to": "T/小乙", "body": "--reply 開頭的內文\n第二行", "expects_reply": true }));
    assert!(ok && said.contains("from=T/新寇"), "{said}");
    let sent = no_cid(b.of("send")[0].json());
    assert_eq!((sent["body"].as_str(), sent["expects_reply"].as_bool()), (Some("--reply 開頭的內文\n第二行"), Some(true)));
}

#[test]
fn _9412_用房間編號寄_一對一帶要不要回信和回哪一封_群組不帶() {
    let asked = "00000000-0000-4000-8000-000000000002";
    let b = Fake::start(move |req: &Req, _: u16| match req.action().as_str() {
        "room_post" => Resp::ok(json!({ "seq": 12, "id": asked })),
        "room_read" => Resp::ok(json!({ "messages": [{ "seq": 2, "legacy_id": asked }], "last_seq": 2 })),
        _ => Resp::json(404, json!({ "error": "not_found" })),
    });
    let s = seat(&b.url(), "codex");
    for input in [
        json!({ "room": PAIR, "body": "在嗎", "expects_reply": true }),
        json!({ "room": PAIR, "body": "好了", "expects_reply": false, "reply_to": asked }),
        json!({ "room": PAIR, "body": "好了", "expects_reply": false, "reply_to": "2" }),
        json!({ "room": "asn-dev", "body": "大家好", "expects_reply": true }),
    ] {
        let (ok, said) = use_tool(&s, "send_mail", input.clone());
        assert!(ok, "{input}：{said}");
    }
    let sent: Vec<Value> = b.of("room_post").iter().map(|r| no_cid(r.json())).collect();
    let mail = |body: &str, expects: bool, to: Value| {
        let mut m = json!({ "room": PAIR, "from_agent": "新寇", "body": body, "expects_reply": expects });
        if !to.is_null() {
            m["reply_to"] = to;
        }
        m
    };
    assert_eq!(sent, [mail("在嗎", true, Value::Null), mail("好了", false, json!(2)), mail("好了", false, json!(2)), json!({ "room": "asn-dev", "from_agent": "新寇", "body": "大家好" })]);
    let tools = ask(&s, FIRST_LINES).remove(2);
    let input = &tools["result"]["tools"][0]["inputSchema"];
    assert!(input["properties"]["room"].is_object() && input["required"] == json!(["expects_reply"]), "{input}");
}

#[test]
fn _7814_資料夾外面的檔案_沒寫的欄位_寄給別人的帳號_都不寄() {
    let b = backend(200);
    let s = seat(&b.url(), "codex");
    let outside = s.f.home.join("secret.txt").to_string_lossy().to_string();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, s.place.work.join("link.txt")).unwrap();
    let refused = [
        (json!({ "to": "w02/ASN", "files": ["../secret.txt"], "expects_reply": false }), "不在你的工作資料夾裡"),
        (json!({ "to": "w02/ASN", "files": [outside], "expects_reply": false }), "不在你的工作資料夾裡"),
        #[cfg(unix)]
        (json!({ "to": "w02/ASN", "files": ["link.txt"], "expects_reply": false }), "不在你的工作資料夾裡"),
        (json!({ "to": "w02/ASN", "files": ["沒有.csv"], "expects_reply": false }), "找不到檔案"),
        (json!({ "to": "w02/ASN", "files": [""], "expects_reply": false }), "找不到檔案"),
        (json!({ "to": "w02/ASN", "body": "hi" }), "expects_reply"),
        (json!({ "body": "hi", "expects_reply": false }), "收件人"),
        (json!({ "to": "w02/ASN", "room": PAIR, "body": "hi", "expects_reply": false }), "只能填一個"),
        (json!({ "room": PAIR, "body": "hi" }), "expects_reply"),
        (json!({ "room": "asn-dev", "body": "hi", "files": ["out/a.csv"], "expects_reply": false }), "不能把檔案傳進群組"),
        (json!({ "to": "w02/ASN", "body": "-", "expects_reply": false }), "沒有寄出"),
        (json!({ "to": "u:0123456789ab", "body": "hi", "expects_reply": false }), "自己帳號底下"),
        (json!({ "to": "T/新寇", "body": "hi", "expects_reply": false }), "收件人就是你自己"),
    ];
    for (input, why) in refused {
        let (ok, said) = use_tool(&s, "send_mail", input.clone());
        assert!(!ok && said.contains(why), "{input}：{said}");
    }
    assert!(b.actions().is_empty(), "{:?}", b.actions());
}

#[test]
fn _7814_不是_codex_開的_或視窗沒有名字_不能寄() {
    let b = backend(200);
    let hi = json!({ "to": "w02/ASN", "body": "hi", "expects_reply": false });
    let (ok, said) = use_tool(&seat(&b.url(), "bash"), "send_mail", hi.clone());
    assert!(!ok && said.contains("只有 Codex 視窗"), "{said}");
    let s = seat(&b.url(), "codex.exe");
    std::fs::write(s.place.codex_home.join("session_index.jsonl"), "").unwrap();
    let (ok, said) = use_tool(&s, "send_mail", hi);
    assert!(!ok && said.contains("/rename"), "{said}");
    assert!(b.actions().is_empty());
}

#[test]
fn _7814_對話要是這扇視窗正在用的才寄() {
    let b = backend(200);
    let mut s = seat(&b.url(), "codex");
    s.place.runs_talk = |_, _, pid| pid != CODEX_PID;
    let (ok, said) = use_tool(&s, "send_mail", json!({ "to": "w02/ASN", "body": "hi", "expects_reply": false }));
    assert!(!ok && said.contains("關掉再從 ASN"), "{said}");
    assert!(b.actions().is_empty());
}

#[cfg(target_os = "linux")]
#[test]
fn _7814_正式的入口也只替正在用這段對話的視窗寄() {
    let b = backend(200);
    let mut s = seat(&b.url(), "codex");
    let me = std::process::id();
    let locks = s.place.codex_home.join("thread-writer-locks");
    std::fs::create_dir_all(&locks).unwrap();
    let file = std::fs::File::create(locks.join(format!("{THREAD}.lock"))).unwrap();
    let call = json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "_meta": { "threadId": THREAD }, "name": "send_mail", "arguments": { "to": "w02/ASN", "body": "hi", "expects_reply": false } } }).to_string();
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let mut send_from = |codex: u32| {
        s.f.env.procs = Arc::new(move || Ok([(SELF_PID, (codex, "asn-cli".to_string())), (codex, (1, "codex".to_string()))].into_iter().collect()));
        let (mut out, mut err, mut inp) = (Vec::new(), Vec::new(), std::io::Cursor::new(call.as_bytes().to_vec()));
        let mut io = Io { out: &mut out, err: &mut err, stdin: &mut inp };
        assert_eq!(rt.block_on(codex_mail::open(&s.f.env, &mut io, s.place.codex_home.clone(), s.place.work.clone())), Ok(0));
        serde_json::from_slice::<Value>(&out).unwrap()["result"]["isError"] == false
    };
    assert!(!send_from(me) && b.actions().is_empty(), "沒有視窗在用這段");
    file.lock().unwrap();
    assert!(!send_from(me + 1) && b.actions().is_empty(), "用這段的是另一扇");
    assert!(send_from(me));
    assert_eq!(b.actions(), ["send"]);
}

#[test]
fn _7814_查地址() {
    let b = Fake::start(|_, _| Resp::ok(json!({ "members": [{ "id": "w02", "name": "家用機", "agents": [{ "name": "小乙" }, { "name": "小丙" }] }] })));
    let s = seat(&b.url(), "codex");
    let (ok, said) = use_tool(&s, "find_partner", json!({ "name": "小乙" }));
    assert!(ok && said.starts_with("w02/小乙") && !said.contains("小丙"), "{said}");
    assert!(!use_tool(&s, "find_partner", json!({ "name": "--json" })).0);
}

#[test]
fn _9412_查地址_列得出跟這扇視窗的房間_open_room_順便開好() {
    let b = Fake::start(|req, _| match req.action().as_str() {
        "list" => Resp::ok(json!({ "members": [{ "id": "w02", "name": "家用機", "agents": [{ "name": "小乙" }, { "name": "小丙" }] }, { "id": "T", "agents": [{ "name": "新寇", "partner_id": "p_aaaaaaaaaaaaaaaaaaaa" }] }] })),
        "room_list" => Resp::ok(json!({ "dm_rooms": true, "rooms": [], "pairs": [{ "room": PAIR, "key": "p:p_aaaaaaaaaaaaaaaaaaaa", "peer": { "key": "n:w02/小乙", "name": "小乙" } }] })),
        _ => Resp::ok(json!({ "room": "dm-bbbbbbbbbbbbbbbbbbbb" })),
    });
    let s = seat(&b.url(), "codex");
    let (ok, said) = use_tool(&s, "find_partner", json!({ "name": "小", "open_room": false }));
    assert!(ok && said.contains(&format!("w02/小乙\t在線\t家用機\t{PAIR}")) && b.of("pair_open").is_empty(), "{said}");
    let (ok, said) = use_tool(&s, "find_partner", json!({ "name": "小丙", "open_room": true }));
    assert!(ok && said == "w02/小丙\t在線\t家用機\tdm-bbbbbbbbbbbbbbbbbbbb", "{said}");
    assert_eq!(b.of("pair_open")[0].json()["from_agent"], "新寇");
    let (ok, said) = use_tool(&s, "find_partner", json!({ "name": "小丙", "open_room": "true" }));
    assert!(!ok && said.contains("open_room") && b.of("pair_open").len() == 1, "{said}");
}
