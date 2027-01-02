use super::*;
use crate::bridge::core::BridgeLog;
use crate::cli::testsupport::{Fake, Req, Resp};
use crate::inbox_mode::{read_jsonl, run_loop, InboxCfg, InboxStore, INBOX_FILE};
use std::sync::Arc;

const PAGE: &str = "<!doctype html>\n<html><title>Attention Required</title></html>";
const MAIL: &str = "aaaaaaaa-0000-0000-0000-000000000001";
static FAST: [u64; 3] = [5, 5, 5];

fn page(text: &str) -> Resp {
    Resp { status: 200, ctype: "text/html", body: text.as_bytes().to_vec() }
}

fn relay(b: &Fake) -> Relay {
    Relay::new(b.url(), "k".into(), "T".into(), "T".into()).with_connect_retry(&FAST).with_gateway_retry(&FAST)
}

fn page_first(times: usize, then: impl Fn(&Req) -> Value + Send + Sync + 'static) -> Fake {
    let n = AtomicU64::new(0);
    Fake::start(move |req, _| if n.fetch_add(1, Ordering::SeqCst) < times as u64 { page(PAGE) } else { Resp::ok(then(req)) })
}

#[tokio::test]
async fn 記錄只留網頁的開頭_讀不懂的其他內容不寫進記錄() {
    for (body, kept) in [(PAGE, true), ("{\"messages\":[{\"body\":\"Attention", false)] {
        let b = Fake::start(move |_, _| page(body));
        let r = relay(&b);
        let lines = Arc::new(Mutex::new(Vec::<String>::new()));
        let l2 = lines.clone();
        r.set_log_sink(Arc::new(move |s: &str| l2.lock().unwrap().push(s.to_string())));
        assert!(r.api("inbox", None).await.is_err() && r.api_status("bridge_notice", json!({})).await.is_err());
        let lines = lines.lock().unwrap();
        assert_eq!(lines.len(), 2, "{lines:?}");
        assert!(lines.iter().all(|l| l.contains("HTTP 200") && l.contains("Attention") == kept), "{lines:?}");
    }
}

async fn until(what: &str, ok: impl Fn() -> bool) {
    for _ in 0..500 {
        if ok() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("等不到：{what}");
}

#[tokio::test]
async fn 回的不是_json_就算代碼是_200_也不當成功_歸成可以再試_不自己重打() {
    for text in [PAGE, "", "OK", "{\"id\":\"m"] {
        let s = text.to_string();
        let b = Fake::start(move |_, _| page(&s));
        let r = relay(&b);
        for action in ["ack", "inbox", "room_post"] {
            let e = r.api(action, Some(json!({}))).await.unwrap_err();
            assert_eq!(e, format!("{action} 連線失敗：收到的不是 ASN 的回應"));
            assert!(is_transient_api_err(&e), "{e}");
        }
        let e = r.api_status("bridge_notice", json!({})).await.unwrap_err();
        assert!(is_transient_api_err(&e), "{e}");
        assert!(r.call_with_key("k", "node_rotate_key", Some(json!({}))).await.is_err());
        assert_eq!(b.actions(), ["ack", "inbox", "room_post", "bridge_notice", "node_rotate_key"], "各只打一次");
    }
}

#[tokio::test]
async fn 後台回的_json_照收_拒絕的代碼照舊帶出來() {
    for v in [json!({}), json!({"ok": true}), json!([1]), Value::Null] {
        let sent = v.clone();
        let b = Fake::start(move |_, _| Resp::ok(sent.clone()));
        let r = relay(&b);
        assert_eq!(r.api("ack", Some(json!({}))).await, Ok(v.clone()));
        assert_eq!(r.api_status("bridge_notice", json!({})).await, Ok((200, v)));
    }
    let b = Fake::start(|_, _| Resp { status: 403, ctype: "text/html", body: PAGE.into() });
    let r = relay(&b);
    assert_eq!(r.api("send", Some(json!({"body": "x"}))).await, Err("send HTTP 403".into()));
    assert_eq!(r.api_status("bridge_notice", json!({})).await, Ok((403, Value::Null)));
}

#[tokio::test]
async fn 寄信碰到擋下來的網頁_用同一個編號再試_一直被擋才說失敗() {
    let ids = |b: &Fake| b.of("send").iter().map(|r| r.json()["client_id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    let b = page_first(2, |_| json!({"id": "m1"}));
    assert_eq!(relay(&b).api("send", Some(json!({"to_node": "x", "body": "y"}))).await, Ok(json!({"id": "m1"})));
    let got = ids(&b);
    assert_eq!(got.len(), 3);
    assert!(got.iter().all(|i| *i == got[0]), "{got:?}");

    let b = page_first(usize::MAX, |_| json!({}));
    let e = relay(&b).api("send", Some(json!({"to_node": "x", "body": "y"}))).await.unwrap_err();
    assert!(is_transient_api_err(&e), "寄件匣要收得下來再寄：{e}");
    let got = ids(&b);
    assert_eq!(got.len(), 4, "第一次加三次重試就停");
    assert!(got.iter().all(|i| *i == got[0]), "{got:?}");
}

#[tokio::test]
async fn 心跳碰到擋下來的網頁_不算回報成功_照原本間隔再試_恢復就接回() {
    let b = page_first(3, |_| json!({"ok": true}));
    let r = Arc::new(relay(&b));
    let r2 = r.clone();
    let began = std::time::Instant::now();
    let h = tokio::spawn(async move { presence_loop(&r2, "0.0.0", Duration::from_millis(1), Duration::from_millis(100), || async {}).await });
    until("三次回報", || b.count() >= 3).await;
    assert!(began.elapsed() >= Duration::from_millis(200), "每次隔 100 毫秒，不連打：{:?}", began.elapsed());
    assert!(!r.presence_reported());
    until("恢復後的回報", || r.presence_reported()).await;
    assert_eq!(b.count(), 4);
    assert!(!h.is_finished());
    h.abort();
}

#[tokio::test]
async fn 無畫面主機收信碰到擋下來的網頁_退避再試_恢復後收到信且只存一封() {
    let d = tempfile::tempdir().unwrap();
    let blocked = Arc::new(AtomicBool::new(true));
    let (b2, acked) = (blocked.clone(), AtomicBool::new(false));
    let b = Fake::start(move |req, _| {
        if b2.load(Ordering::SeqCst) {
            return page(PAGE);
        }
        match req.action().as_str() {
            "inbox" if acked.load(Ordering::SeqCst) => Resp::ok(json!({"messages": []})),
            "inbox" => Resp::ok(json!({"messages": [{"id": MAIL, "from_node": "W", "from_agent": "甲", "to_node": "T", "to_agent": "T", "body": "x"}]})),
            "ack" => {
                acked.store(true, Ordering::SeqCst);
                Resp::ok(json!({"acked": 1}))
            }
            "room_list" => Resp::ok(json!({"rooms": []})),
            _ => Resp::ok(json!({"ok": true})),
        }
    });
    let cfg = InboxCfg {
        name: "T".into(),
        engine: "inbox".into(),
        dir: d.path().to_path_buf(),
        sessions_dir: d.path().join("s").into(),
        status_dir: d.path().join("t"),
        ledger_home: d.path().join("ledger-home"),
        inflow: Default::default(),
        poll_ms: 60_000,
        roster_ms: 60_000,
        backoff_ms: vec![300],
        roster_403_retry_ms: 60_000,
        legacy_env: Vec::new,
        scan: |_| vec![],
        ops: None,
    };
    let r = Arc::new(Relay::new(b.url(), "k".into(), "T".into(), "T".into()));
    let (wake, stop) = (Arc::new(tokio::sync::Notify::new()), Arc::new(tokio::sync::Notify::new()));
    let h = tokio::spawn(run_loop(r, InboxStore::open(d.path()).unwrap(), cfg, Arc::new(BridgeLog::new(None)), wake, stop.clone()));
    let began = std::time::Instant::now();
    until("三次收信", || b.of("inbox").len() >= 3).await;
    assert!(began.elapsed() >= Duration::from_millis(500), "兩次之間至少隔 300 毫秒：{:?}", began.elapsed());
    blocked.store(false, Ordering::SeqCst);
    until("信確認收下", || !b.of("ack").is_empty()).await;
    let mails = read_jsonl(&d.path().join(INBOX_FILE));
    assert_eq!(mails.iter().map(|m| m["id"].as_str().unwrap()).collect::<Vec<_>>(), [MAIL]);
    stop.notify_one();
    h.await.unwrap();
}

const LOOKS_FINE: [&str; 7] = ["{\"blocked\":true}", "{}", "[]", "\"ok\"", "{\"id\":null,\"seq\":null}", "{\"id\":7,\"seq\":\"1\"}", "{\"members\":{},\"rooms\":\"x\",\"messages\":\"blocked\"}"];

fn json_page(text: &'static str) -> Fake {
    Fake::start(move |_, _| Resp { status: 200, ctype: "application/json", body: text.as_bytes().to_vec() })
}

#[tokio::test]
async fn 回的是_json_卻缺了該有的欄位_寄信_群組_名單_收信都不當成功() {
    for text in LOOKS_FINE {
        let b = json_page(text);
        let r = relay(&b);
        for (action, body) in [("send", Some(json!({"to_node": "x", "body": "y"}))), ("room_post", Some(json!({"room": "r1", "body": "y"}))), ("list", None), ("room_list", None), ("room_read&room=r1&since=0", None), ("inbox", None), ("inbox_peek&agent=x", None)] {
            let name = action.split('&').next().unwrap_or(action);
            let e = r.api(action, body).await.unwrap_err();
            assert_eq!(e, format!("{name} 連線失敗：收到的不是 ASN 的回應"), "{text} {action}");
            assert!(is_transient_api_err(&e), "{e}");
        }
        let ids = b.of("send").iter().map(|q| q.json()["client_id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(ids.len(), 4, "{text}：寄信用同一個編號再試三次就停");
        assert!(ids.iter().all(|i| *i == ids[0]), "{ids:?}");
        assert_eq!(["room_post", "list", "room_list", "room_read", "inbox", "inbox_peek"].map(|a| b.of(a).len()), [1, 1, 1, 1, 1, 1], "{text}：沒帶編號的群組發言和讀的都只打一次");
    }
}

#[tokio::test]
async fn 後台正常的回應都有該有的欄位_照收() {
    let b = Fake::start(|req, _| {
        Resp::ok(match req.action().as_str() {
            "send" => json!({"id": "m1", "bell_topic": "t"}),
            "room_post" => json!({"seq": 3}),
            "list" => json!({"members": []}),
            "room_list" => json!({"rooms": []}),
            "room_read" => json!({"messages": [], "last_seq": 0}),
            "inbox" => json!({"messages": []}),
            "inbox_peek" => json!({"count": 0, "messages": []}),
            _ => json!({}),
        })
    });
    let r = relay(&b);
    assert_eq!(r.api("send", Some(json!({"to_node": "x", "body": "y"}))).await, Ok(json!({"id": "m1", "bell_topic": "t"})));
    assert_eq!(r.api("room_post", Some(json!({"room": "r1", "body": "y"}))).await, Ok(json!({"seq": 3})));
    assert_eq!(r.api("list", None).await, Ok(json!({"members": []})));
    assert_eq!(r.api("room_list", None).await, Ok(json!({"rooms": []})));
    assert_eq!(r.api("room_read&room=r1&since=0", None).await, Ok(json!({"messages": [], "last_seq": 0})));
    assert_eq!(r.api("inbox", None).await, Ok(json!({"messages": []})));
    assert_eq!(r.api("inbox_peek&agent=x", None).await, Ok(json!({"count": 0, "messages": []})));
    assert_eq!(r.api("ack", Some(json!({}))).await, Ok(json!({})));
    assert_eq!(b.count(), 8, "都只打一次");
}
