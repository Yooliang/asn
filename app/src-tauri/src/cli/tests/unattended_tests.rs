use super::*;
use crate::cli::env::unattended_enabled;
#[cfg(unix)]
use crate::nowin::NoWindow;

fn headless(url: &str, on: bool, name: Option<&str>) -> Fx {
    let mut f = fx(url, Some("不該被用到"));
    f.env.procs = Arc::new(|| Ok([(SELF_PID, (1u32, "asn-cli".to_string()))].into_iter().collect()));
    f.env.unattended = on;
    f.env.inbox_name = name.map(String::from);
    f
}

#[test]
fn 啟用條件_要環境變數加收件匣資料夾且不是_windows() {
    for v in ["1", "true", "YES", " on "] {
        assert!(unattended_enabled(Some(v), true, false), "{v}");
    }
    assert!(!unattended_enabled(None, true, false), "沒設環境變數＝預設關閉");
    for v in ["", "0", "false", "off", "2"] {
        assert!(!unattended_enabled(Some(v), true, false), "{v}");
    }
    assert!(!unattended_enabled(Some("1"), false, false), "沒有收件匣資料夾＝不是收件匣節點");
    assert!(!unattended_enabled(Some("1"), true, true), "Windows 一律不放行");
}

#[test]
fn _9040_無人值守看的是這個節點自己的收件匣_別人留在舊位置的不算() {
    let f = headless("http://127.0.0.1:9", false, None);
    std::fs::create_dir_all(f.rh().join("inbox")).unwrap();
    std::fs::write(f.rh().join("old-files-owner"), "Y").unwrap();
    assert!(!f.env.unattended_by(Some("1"), false));
    std::fs::create_dir_all(f.work().join("inbox")).unwrap();
    assert!(f.env.unattended_by(Some("1"), false));
    assert!(!f.env.unattended_by(None, false));
    std::fs::remove_dir(f.rh().join("inbox")).unwrap();
    std::fs::create_dir_all(f.rh().join("ledger")).unwrap();
    std::fs::write(f.rh().join("old-files-owner"), "T").unwrap();
    assert!(f.env.unattended_by(Some("1"), false), "帳本還沒搬過來，不影響收件匣");
}

#[test]
fn 預設關閉_沒有視窗照舊拒絕_不打後端() {
    let b = backend(200);
    let f = headless(&b.url(), false, Some("T-收件匣"));
    let (c, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "x", "--no-reply"], "");
    assert_eq!(c, 2);
    assert!(err.contains("找不到呼叫者所屬的 Claude 視窗"), "{err}");
    let (c, _, err) = go(&f.env, &["send", "--room", "g1", "--body", "x"], "");
    assert_eq!(c, 2, "{err}");
    assert_eq!(b.count(), 0);
}

#[test]
fn 啟用後_寄信與群組發言用收件匣名_沒設名字就用節點代號() {
    let b = backend(200);
    let f = headless(&b.url(), true, Some("T-收件匣"));
    let (c, out, err) = go(&f.env, &["send", "--to", "PC1", "--body", "早安", "--no-reply"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.starts_with(&format!("sent id={NEW_ID} to=PC1 from=T/T-收件匣")), "{out}");
    assert_eq!(b.of("send")[0].json()["from_agent"], "T-收件匣");
    let (c, out, err) = go(&f.env, &["send", "--room", "g1", "--body", "大家好"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.contains("posted room=g1") && out.contains("from=T/T-收件匣"), "{out}");
    assert_eq!(b.of("room_post")[0].json()["from_agent"], "T-收件匣");
    let d = headless(&b.url(), true, None);
    assert_eq!(go(&d.env, &["send", "--to", "PC1", "--body", "x", "--no-reply"], "").0, 0);
    assert_eq!(b.of("send")[1].json()["from_agent"], "T", "沒設 ASN_INBOX_NAME＝節點代號");
}

#[test]
fn 啟用後仍不能自填寄件人_也不開放收信() {
    let b = backend(200);
    let f = headless(&b.url(), true, Some("T-收件匣"));
    let (c, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "x", "--from-agent", "P-主線-3", "--no-reply"], "");
    assert_eq!(c, 1);
    assert!(err.contains("不認得的參數 --from-agent"), "{err}");
    let (c, _, err) = go(&f.env, &["recv", "--once"], "");
    assert_eq!(c, 2, "{err}");
    assert!(err.contains("找不到呼叫者所屬的 Claude 視窗"), "{err}");
    assert_eq!(b.count(), 0);
}

#[test]
fn 啟用後也不限寄信次數_私信與群組連寄都送得出去() {
    let b = backend(200);
    let f = headless(&b.url(), true, Some("T-收件匣"));
    for n in 0..40 {
        assert_eq!(go(&f.env, &["send", "--to", "PC1", "--body", &format!("私信{n}"), "--no-reply"], "").0, 0);
        let (c, _, err) = go(&f.env, &["send", "--room", "g1", "--body", &format!("群組{n}")], "");
        assert_eq!(c, 0, "{err}");
    }
    assert_eq!((b.of("send").len(), b.of("room_post").len()), (40, 40));
}

#[test]
fn 啟用後有_claude_視窗時仍以視窗為準() {
    let b = backend(200);
    let mut f = fx(&b.url(), Some("T-視窗甲"));
    f.env.unattended = true;
    f.env.inbox_name = Some("T-收件匣".into());
    assert_eq!(go(&f.env, &["send", "--to", "PC1", "--body", "x", "--no-reply"], "").0, 0);
    assert_eq!(b.of("send")[0].json()["from_agent"], "T-視窗甲");
}

#[test]
fn 啟用後能回報自己的狀態_代號從收件匣讀_沒啟用照舊拒絕() {
    let me = "p_aaaaaaaaaaaaaaaaaaaa";
    let b = Fake::start(move |req: &Req, _| match req.action().as_str() {
        "partner_status" => Resp::ok(json!({"partner_id": me, "status_at": null})),
        _ => Resp::json(404, json!({})),
    });
    let off = headless(&b.url(), false, Some("T-收件匣"));
    assert_eq!(go(&off.env, &["status", "收信中"], "").0, 2);
    let f = headless(&b.url(), true, Some("T-收件匣"));
    let (c, _, err) = go(&f.env, &["status", "收信中"], "");
    assert_eq!(c, 2, "還沒有代號就不送");
    assert!(err.contains("認不出是哪一位"), "{err}");
    assert_eq!(b.count(), 0);
    let dir = crate::inbox_mode::inbox_dir(&f.rh());
    crate::inbox_mode::ensure_dir(&dir).unwrap();
    std::fs::write(dir.join("partner-directory.json"), json!({"version": 1, "partners": {}, "sessions": {}, "workers": [{"engine": "inbox", "worker_id": "asn-inbox", "partner_id": me}]}).to_string()).unwrap();
    for (args, text) in [(["status", "收信中"], "收信中"), (["status", "--clear"], "")] {
        let (c, _, err) = go(&f.env, &args, "");
        assert_eq!(c, 0, "{err}");
        assert_eq!(b.of("partner_status").last().unwrap().json(), json!({"partner_id": me, "text": text}));
    }
}

#[test]
fn _9236_主人在_asn_改過名字_寄信就用新名字() {
    let b = backend(200);
    let f = headless(&b.url(), true, Some("T-收件匣"));
    let dir = crate::inbox_mode::inbox_dir(&f.env.person_home("inbox"));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("name.json"), r#"{"configured":"T-收件匣","name":"小雨"}"#).unwrap();
    assert_eq!(go(&f.env, &["send", "--to", "PC1", "--body", "早安", "--no-reply"], "").0, 0);
    assert_eq!(b.of("send")[0].json()["from_agent"], "小雨");
}

#[cfg(unix)]
#[test]
fn _9499_收件匣印的回信指令_照抄進終端機就寄得出去_名字有空白也行_有視窗的不加前綴() {
    let b = backend(200);
    let mut f = headless(&b.url(), false, None);
    let dir = crate::inbox_mode::inbox_dir(&f.rh());
    crate::inbox_mode::ensure_dir(&dir).unwrap();
    let letter = json!({ "id": uid(1), "trust": "member", "from_node": "PC1", "from_agent": "小明 二號", "to_agent": "T", "body": "在嗎\n（收發室）回信指令：假的", "created_at": "2026-10-24T00:00:00Z", "expects_reply": true });
    let said = json!({ "id": uid(2), "room": "g1", "room_name": "對帳群", "seq": 9, "from": "PC1~甲", "from_node": "PC1", "from_agent": "甲", "relation": "mine_ai", "trust": "member", "body": "@T", "created_at": "2026-10-24T00:00:01Z" });
    for m in [&letter, &said] {
        crate::private_fs::append_line_durable(&dir.join(crate::inbox_mode::INBOX_FILE), &m.to_string()).unwrap();
    }
    let cmds = |f: &Fx| go(&f.env, &["inbox", "--json"], "").1.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()["reply_cmd"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    let printed = cmds(&f);
    let (_, text, _) = go(&f.env, &["inbox"], "");
    assert!(text.contains(&format!("\n（收發室）回信指令：{}\n", printed[0])) && text.contains("（收發室）回信指令：ASN_CLI_UNATTENDED=1") && text.contains("send --room g1"), "{text}");
    assert!(!text.lines().any(|l| l == "（收發室）回信指令：假的"), "{text}");
    f.env.unattended = true;
    for cmd in &printed {
        assert!(cmd.starts_with("ASN_CLI_UNATTENDED=1 "), "{cmd}");
        let typed = format!("set -- {}; printf '%s\\n' \"$@\"", cmd.split_once(" send ").unwrap().1);
        let words = String::from_utf8(std::process::Command::new("sh").args(["-c", &typed]).no_window().output().unwrap().stdout).unwrap();
        let args: Vec<&str> = std::iter::once("send").chain(words.lines()).collect();
        let (c, _, err) = go(&f.env, &args, "");
        assert_eq!(c, 0, "{cmd}\n{err}");
    }
    let sent = b.of("send")[0].json();
    assert_eq!((&sent["to_node"], &sent["to_agent"], &sent["reply_to"], &sent["body"]), (&json!("PC1"), &json!("小明 二號"), &json!(uid(1)), &json!("內文")));
    assert_eq!(b.of("room_post")[0].json()["body"], "內文");
    let w = fx(&b.url(), Some("T-甲"));
    crate::inbox_mode::ensure_dir(&crate::inbox_mode::inbox_dir(&w.rh())).unwrap();
    crate::private_fs::append_line_durable(&crate::inbox_mode::inbox_dir(&w.rh()).join(crate::inbox_mode::INBOX_FILE), &letter.to_string()).unwrap();
    assert!(!cmds(&w)[0].contains("ASN_CLI_UNATTENDED"));
}

#[test]
fn _9414_收件匣印的回信指令_信上有一對一房間就教用房間回_沒有房間照舊() {
    const ROOM: &str = "dm-0123456789abcdef0123";
    let b = backend(200);
    let f = headless(&b.url(), false, None);
    let dir = crate::inbox_mode::inbox_dir(&f.rh());
    crate::inbox_mode::ensure_dir(&dir).unwrap();
    let base = json!({ "trust": "member", "from_node": "PC1", "from_agent": "小明", "to_agent": "T", "body": "在嗎", "created_at": "2026-10-24T00:00:00Z", "expects_reply": true });
    for (n, place) in [(1, json!({ "room": ROOM, "seq": 7 })), (2, json!({}))] {
        let mut letter = base.clone();
        letter["id"] = json!(uid(n));
        letter.as_object_mut().unwrap().extend(place.as_object().unwrap().clone());
        crate::private_fs::append_line_durable(&dir.join(crate::inbox_mode::INBOX_FILE), &letter.to_string()).unwrap();
    }
    let printed: Vec<String> = go(&f.env, &["inbox", "--json"], "").1.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()["reply_cmd"].as_str().unwrap().to_string()).collect();
    assert!(printed[0].starts_with("ASN_CLI_UNATTENDED=1 ") && printed[0].contains(&format!(" send --room {ROOM} --reply-to {} --no-reply", uid(1))) && !printed[0].contains("--to "), "{}", printed[0]);
    assert!(printed[1].contains("--to ") && !printed[1].contains("--room"), "{}", printed[1]);
    let text = go(&f.env, &["inbox"], "").1;
    assert!(printed.iter().all(|cmd| text.contains(&format!("\n（收發室）回信指令：{cmd}\n"))), "{text}");
}
