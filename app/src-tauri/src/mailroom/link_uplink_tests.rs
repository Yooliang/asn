use super::*;
use crate::link_uplink::{can_resend, Answer, Desk, Door};

fn both() -> Option<Value> {
    Some(json!({"version": 1, "link_enabled": true, "link_uplink": true}))
}

fn req_of(heard: Option<&str>) -> Option<Value> {
    serde_json::from_str::<Value>(heard?).ok().filter(|v| v["t"] == "req")
}

fn done(req: &Value, status: u16, b: Value) -> Vec<Do> {
    let ok = status == 200;
    let mut res = json!({"v": 1, "t": "res", "id": req["id"], "ok": ok, "status": status, "b": b});
    if !ok {
        res["err"] = b["error"].clone();
    }
    vec![Do::Say(res)]
}

async fn uplink(say: impl Fn(&Value) -> Vec<Do> + Send + Sync + 'static) -> Server {
    server(vec![token("tok-1"), token("tok-2")], move |_, heard| match req_of(heard) {
        Some(r) if r["a"] == "whoami" => done(&r, 200, json!({"id": "node-a"})),
        Some(r) => say(&r),
        None => vec![],
    })
    .await
}

fn quick() -> Pace {
    Pace { core: LinkConfig { timeout_ms: 150, ..pace().core }, ..pace() }
}

async fn ready(rig: &Rig) {
    let t0 = std::time::Instant::now();
    while !rig.relay.link.door.is_open() {
        assert!(t0.elapsed() < Duration::from_secs(5), "上行沒有接通");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[derive(Debug, Default)]
struct Sent {
    link: Vec<Value>,
    https: Vec<String>,
}

fn sent(s: &mut Server) -> Sent {
    let mut out = Sent::default();
    while let Ok(seen) = s.seen.try_recv() {
        match seen {
            Seen::Http(head) => out.https.push(head),
            Seen::Text(t) => out.link.extend(req_of(Some(&t)).filter(|r| r["a"] != "whoami")),
            _ => {}
        }
    }
    out
}

fn action_of(head: &str) -> &str {
    head.split_once("?action=").unwrap().1.split([' ', '&']).next().unwrap()
}

fn body_of(head: &str) -> Value {
    serde_json::from_str(head.split_once("\r\n\r\n").unwrap().1).unwrap()
}

#[tokio::test]
async fn _6205_電腦與手機_連線接通後同一個出口改走連線_欄位跟網址一樣() {
    for is_phone in [false, true] {
        let mut s = uplink(|r| done(r, 200, json!({"echo": r["a"]}))).await;
        let rig = if is_phone { phone(&s.base, both(), pace()) } else { rig(&s.base, both(), pace()) };
        rig.relay.set_foreground(true);
        ready(&rig).await;
        assert_eq!(rig.relay.api("inbox&agent=%E8%A6%96%E7%AA%97&after=3", None).await.unwrap(), json!({"echo": "inbox"}));
        assert_eq!(rig.relay.api_signed("group_rename", Some(json!({"name": "新名"})), Some("login-token")).await.unwrap(), json!({"echo": "group_rename"}));
        assert_eq!(rig.relay.api_status("system_alert", json!({"k": 1})).await.unwrap(), (200, json!({"echo": "system_alert"})));
        let got = sent(&mut s);
        assert!(got.https.is_empty(), "{got:?}");
        let ids: Vec<&Value> = got.link.iter().map(|r| &r["id"]).collect();
        assert_eq!(
            got.link,
            vec![
                json!({"v": 1, "t": "req", "id": ids[0], "a": "inbox", "q": {"agent": "視窗", "after": "3"}, "b": null}),
                json!({"v": 1, "t": "req", "id": ids[1], "a": "group_rename", "q": {}, "b": {"name": "新名"}, "s": "login-token"}),
                json!({"v": 1, "t": "req", "id": ids[2], "a": "system_alert", "q": {}, "b": {"k": 1}}),
            ],
            "手機={is_phone}"
        );
        assert!(!rig.logs.lock().unwrap().iter().any(|l| l.contains("login-token")));
    }
}

#[tokio::test]
async fn _6205_旗標沒開_連線接著也一個請求都不送_群組發言不多帶欄位() {
    for settings in [on(), Some(json!({"link_enabled": false, "link_uplink": true})), Some(json!({"link_enabled": true, "link_uplink": "true"}))] {
        let mut s = uplink(|r| done(r, 200, json!({}))).await;
        let rig = rig(&s.base, settings.clone(), pace());
        if rig.task.is_some() {
            assert_eq!(next(&mut listen(&rig)).await, Ring::Joined);
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(!rig.relay.link.door.is_open());
        rig.relay.api("room_post", Some(json!({"room": "r", "body": "嗨"}))).await.unwrap();
        rig.relay.api_status("system_alert", json!({})).await.unwrap();
        let mut asked = vec![];
        while let Ok(seen) = s.seen.try_recv() {
            match seen {
                Seen::Text(t) => assert!(!t.contains("req"), "{settings:?}：{t}"),
                Seen::Http(head) => asked.push(head),
                _ => {}
            }
        }
        assert_eq!(asked.iter().map(|h| action_of(h)).collect::<Vec<_>>(), ["room_post", "system_alert"]);
        assert_eq!(body_of(&asked[0]), json!({"room": "r", "body": "嗨"}), "跟原本一字不差");
    }
}

#[tokio::test]
async fn _6205_常駐層還沒開上行_問候沒回就照舊走原本的路() {
    let mut s = server(vec![token("tok-1")], |_, _| vec![]).await;
    let rig = rig(&s.base, both(), quick());
    let mut rings = listen(&rig);
    next(&mut rings).await;
    assert_eq!(rig.relay.api("partner_archive", Some(json!({}))).await.unwrap(), via_https());
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(rig.relay.api("partner_archive", Some(json!({}))).await.unwrap(), via_https());
    let got = sent(&mut s);
    assert_eq!((got.link.len(), got.https.len()), (0, 2));
    assert_eq!(rig.logs.lock().unwrap().iter().filter(|l| l.contains("還不能送請求")).count(), 1);
}

#[tokio::test]
async fn _6205_第一次問候被退回_續期後再問候一次_通了就改走連線() {
    let hellos = std::sync::atomic::AtomicU32::new(0);
    let mut s = server(vec![token("tok-1"), token("tok-2")], move |_, heard| match req_of(heard) {
        Some(r) if r["a"] != "whoami" => done(&r, 200, json!({"via": "link"})),
        Some(r) if hellos.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 => done(&r, 401, json!({"error": "unauthorized"})),
        Some(r) => done(&r, 200, json!({"id": "node-a"})),
        None => vec![],
    })
    .await;
    let rig = rig(&s.base, both(), Pace { life: Duration::from_millis(1200), jitter: || 10, ..quick() });
    ready(&rig).await;
    assert_eq!(rig.relay.api("list", None).await.unwrap(), json!({"via": "link"}));
    assert_eq!(sent(&mut s).link.len(), 1);
}

#[tokio::test]
async fn _6205_逾時_可重送的重送一次再改走原本的路_寄信與發言沿用同一個編號() {
    for (action, body) in [("send", json!({"to_node": "b", "body": "嗨"})), ("room_post", json!({"room": "r", "body": "嗨"})), ("ack", json!({"ids": ["1"]}))] {
        let mut s = uplink(|_| vec![]).await;
        let rig = rig(&s.base, both(), quick());
        ready(&rig).await;
        assert_eq!(rig.relay.api(action, Some(body.clone())).await.unwrap(), via_https());
        let got = sent(&mut s);
        assert_eq!((got.link.len(), got.https.len()), (2, 1), "{action}");
        assert_eq!(got.link[0], got.link[1], "同一個編號、同一份內容");
        assert_eq!(got.link[0]["b"], body_of(&got.https[0]));
        let key = &got.link[0]["b"]["client_id"];
        assert_eq!(key.as_str().is_some_and(|k| k.len() == 36), action != "ack", "{action}：{key}");
    }
}

#[tokio::test]
async fn _6205_逾時_不可重送的不重送也不改走_直接回報白話的失敗() {
    for (action, body) in [("launch", json!({})), ("room_read&room=r", Value::Null)] {
        let mut s = uplink(|_| vec![]).await;
        let rig = rig(&s.base, both(), quick());
        ready(&rig).await;
        let e = rig.relay.api(action, (!body.is_null()).then_some(body)).await.unwrap_err();
        assert_eq!(e, format!("{} 連線失敗：逾時", action.split('&').next().unwrap()));
        tokio::time::sleep(Duration::from_millis(200)).await;
        let got = sent(&mut s);
        assert_eq!((got.link.len(), got.https.len()), (1, 0), "{action}");
    }
}

#[tokio::test]
async fn _6205_常駐層說等不到後台_當成逾時處理() {
    for (status, why) in [(504, "timeout"), (502, "unreachable")] {
        let mut s = uplink(move |r| done(r, status, json!({"error": why}))).await;
        let rig = rig(&s.base, both(), pace());
        ready(&rig).await;
        assert_eq!(rig.relay.api("inbox", None).await.unwrap(), json!({"messages": []}), "可重送的改走原本的路");
        assert!(rig.relay.api("launch", Some(json!({}))).await.unwrap_err().contains("連線失敗：逾時"));
        let got = sent(&mut s);
        assert_eq!((got.link.len(), got.https.len()), (2, 0), "launch 沒有再送");
    }
}

#[tokio::test]
async fn _6205_逾時過後先停用_問候通了才再走連線() {
    let mut s = uplink(|r| if r["a"] == "launch" { vec![] } else { done(r, 200, json!({"via": "link"})) }).await;
    let rig = rig(&s.base, both(), quick());
    ready(&rig).await;
    rig.relay.api("launch", Some(json!({}))).await.unwrap_err();
    ready(&rig).await;
    assert_eq!(rig.relay.api("list", None).await.unwrap(), json!({"via": "link"}));
    let mut asked = vec![];
    while let Ok(seen) = s.seen.try_recv() {
        if let Seen::Text(t) = seen {
            asked.extend(req_of(Some(&t)).map(|r| r["a"].as_str().unwrap().to_string()));
        }
    }
    asked.dedup();
    assert_eq!(asked, ["whoami", "launch", "whoami", "list"], "接通先問候；逾時後問候通了才送下一件");
}

#[tokio::test]
async fn _6205_後台還沒做就退回的_任何動作都改走原本的路_只走原本的路的下次不再問() {
    for (status, why, asks) in [(403, "https_only", 1), (401, "unauthorized", 2), (429, "busy", 2), (413, "too_large", 2)] {
        let mut s = uplink(move |r| done(r, status, json!({"error": why}))).await;
        let rig = rig(&s.base, both(), pace());
        ready(&rig).await;
        for _ in 0..2 {
            assert_eq!(rig.relay.api("node_create", Some(json!({}))).await.unwrap(), via_https(), "{why}");
        }
        let got = sent(&mut s);
        assert_eq!((got.link.len(), got.https.len()), (asks, 2), "{why}");
    }
}

#[tokio::test]
async fn _6205_後台明確拒絕_錯誤字串跟原本一樣_不再送() {
    let mut s = uplink(|r| done(r, 429, json!({"error": "quota", "scope": "day"}))).await;
    let rig = rig(&s.base, both(), pace());
    ready(&rig).await;
    assert_eq!(rig.relay.api("send", Some(json!({}))).await.unwrap_err(), "send HTTP 429 quota:day");
    assert_eq!(rig.relay.api_status("system_alert", json!({})).await.unwrap(), (429, json!({"error": "quota", "scope": "day"})));
    let got = sent(&mut s);
    assert_eq!((got.link.len(), got.https.len()), (2, 0));
}

#[tokio::test]
async fn _6205_送出後連線斷掉_可重送的改走原本的路_不可重送的回報失敗() {
    for (action, resend) in [("list", true), ("launch", false)] {
        let mut s = uplink(|_| vec![Do::Close(1001)]).await;
        let rig = rig(&s.base, both(), Pace { rest: |_, _| Duration::from_secs(60), ..pace() });
        ready(&rig).await;
        let got = tokio::time::timeout(Duration::from_secs(3), rig.relay.api(action, Some(json!({})))).await.expect("斷線就要有結果，不等逾時");
        assert_eq!(got, if resend { Ok(via_https()) } else { Err(format!("{action} 連線失敗：逾時")) });
        let got = sent(&mut s);
        assert_eq!((got.link.len(), got.https.len()), (1, usize::from(resend)), "{action}");
        assert!(!rig.relay.link.door.is_open(), "斷了就關");
        assert_eq!(rig.relay.api("launch", Some(json!({}))).await.unwrap(), via_https(), "連線不在時照舊");
    }
}

#[tokio::test]
async fn _6205_太大_太急_太慢的與檔案類_不塞進連線() {
    let mut s = uplink(|r| done(r, 200, json!({"via": "link"}))).await;
    let rig = rig(&s.base, both(), pace());
    ready(&rig).await;
    let https = via_https();
    assert_eq!(rig.relay.api("report", Some(json!({"x": "a".repeat(250 * 1024)}))).await.unwrap(), https);
    for secs in [3, 60] {
        assert_eq!(rig.relay.api_with("asn_presence", Some(json!({})), Duration::from_secs(secs)).await.unwrap(), https, "{secs} 秒");
    }
    rig.relay.api_bytes("tts", json!({}), 1024, Duration::from_secs(20)).await.unwrap();
    let key = rig.relay.call_with_key("other-key", "whoami", None).await.unwrap();
    assert_eq!(key, (200, https.clone()), "驗另一把金鑰要用那一把，不能借連線");
    sent(&mut s);
    let mut by_link = 0;
    for _ in 0..205 {
        by_link += usize::from(rig.relay.api("list", None).await.unwrap() != https);
    }
    assert_eq!(by_link, 199, "一分鐘兩百個，問候算一個");
}

#[tokio::test]
async fn _6205_一次塞很多個_超過十二個的改走原本的路() {
    let mut s = uplink(|_| vec![]).await;
    let rig = rig(&s.base, both(), pace());
    ready(&rig).await;
    for _ in 0..15 {
        let relay = rig.relay.clone();
        tokio::spawn(async move { relay.api("partner_archive", Some(json!({}))).await });
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    let got = sent(&mut s);
    assert_eq!((got.link.len(), got.https.len()), (12, 3));
}

#[test]
fn _6205_能不能重送_吃後台那一份清單() {
    let table: Value = serde_json::from_str(include_str!("../../../../supabase/functions/_shared/action_retry.json")).unwrap();
    let none = serde_json::Map::new();
    for name in table["safe"].as_array().unwrap() {
        assert!(can_resend(name.as_str().unwrap(), &none, None), "{name}");
    }
    let of = |action: &str, body: Value| can_resend(action, &none, Some(&body));
    for (action, key) in table["keyed"].as_object().unwrap() {
        assert!(!of(action, json!({})), "{action} 沒帶鍵");
        let mut body = json!({});
        body[key.as_str().unwrap()] = json!("7");
        assert!(of(action, body.clone()), "{action} 帶了鍵");
        assert!(can_resend(action, body.as_object().unwrap(), None), "{action} 鍵在網址");
        body[key.as_str().unwrap()] = json!("");
        assert!(!of(action, body), "{action} 空的鍵不算");
    }
    for (action, keys) in table["unless"].as_object().unwrap() {
        for key in keys.as_array().unwrap() {
            let mut body = json!({ "marks": {} });
            body[key.as_str().unwrap()] = json!(null);
            assert!(of(action, body.clone()), "{action} {key} 沒帶");
            for sent in [json!([]), json!(false), json!(0)] {
                body[key.as_str().unwrap()] = sent;
                assert!(!of(action, body.clone()), "{action} 帶了 {key} 會寫東西");
            }
        }
    }
    for since in [json!("abc"), json!(" 0"), json!(-1), json!(1.5), json!("1234567890123456"), json!(null)] {
        assert!(!of("room_read", json!({ "since": since })), "{since}");
    }
    assert!(of("room_read", json!({"since": 0})));
    assert!(!of("launch", json!({"client_id": "x"})) && !of("沒登記的", json!({})));
}

#[tokio::test]
async fn _6205_逾時那一刻就先關門_下一個請求直接改走原本的路_不等連線() {
    let door = std::sync::Arc::new(Door::default());
    let mut desk = Desk::new(Some(door.clone()));
    desk.open();
    let first = tokio::spawn({
        let door = door.clone();
        async move { door.ask("inbox", None, None, Duration::from_secs(10)).await }
    });
    let call = desk.next().await;
    let event = desk.take(call).unwrap();
    desk.settle(&[json!({"t": "fail", "id": event["id"], "reason": "timeout"})], &Value::Null);
    assert!(matches!(first.await.unwrap(), Answer::Https));
    assert!(!door.is_open(), "回報逾時的時候門還開著");
    let next = tokio::time::timeout(Duration::from_millis(500), door.ask("inbox", None, None, Duration::from_secs(10))).await;
    assert!(matches!(next, Ok(Answer::Https)), "下一個請求還在等連線");
}

fn shown(a: Answer) -> Value {
    match a {
        Answer::Https => json!("https"),
        Answer::Lost => json!("lost"),
        Answer::Done(status, v) => json!([status, v]),
    }
}

fn lent(rig: &Rig, base: &str) -> crate::link_uplink::LentDoor {
    crate::link_uplink::LentDoor { door: rig.relay.link.door.clone(), base: base.to_string() }
}

#[tokio::test]
async fn 帳號層_連線接通時先走連線_帶本人簽章_回應原樣交回() {
    let mut s = uplink(|r| match r["a"].as_str() {
        Some("account_chat_pins") => done(r, 400, json!({"error": "rate_limited"})),
        _ => done(r, 200, json!({"prefs": r["b"]["prefs"]})),
    })
    .await;
    let rig = rig(&s.base, both(), pace());
    ready(&rig).await;
    assert!(crate::link_uplink::account_door().is_some(), "開了上行，帳號層要拿得到這條連線");
    let l = lent(&rig, &s.base);
    let got = crate::link_uplink::ask_as_owner(Some(&l), &s.base, "user-tok", "account_device_prefs", None, &json!({"prefs": {"order": ["a"]}})).await;
    assert_eq!(shown(got), json!([200, {"prefs": {"order": ["a"]}}]));
    let refused = crate::link_uplink::ask_as_owner(Some(&l), &format!("{}/", s.base), "user-tok", "account_chat_pins", None, &json!({"pins": []})).await;
    assert_eq!(shown(refused), json!([400, {"error": "rate_limited"}]));
    let got = sent(&mut s);
    assert!(got.https.is_empty(), "{got:?}");
    assert_eq!(got.link.iter().map(|r| (r["a"].clone(), r["s"].clone())).collect::<Vec<_>>(), [(json!("account_device_prefs"), json!("user-tok")), (json!("account_chat_pins"), json!("user-tok"))]);
}

#[tokio::test]
async fn 帳號層_後台說只准走一般請求_要帶節點金鑰_沒有憑證_連線沒接通_不是同一個後台_都照舊走一般請求() {
    let mut s = uplink(|r| match r["a"].as_str() {
        Some("cloud_node_create") => done(r, 403, json!({"error": "https_only"})),
        _ => done(r, 200, json!({"via": "link"})),
    })
    .await;
    let rig = rig(&s.base, both(), pace());
    ready(&rig).await;
    let l = lent(&rig, &s.base);
    let body = json!({});
    assert_eq!(shown(crate::link_uplink::ask_as_owner(Some(&l), &s.base, "user-tok", "cloud_node_create", None, &body).await), json!("https"));
    assert_eq!(sent(&mut s).link.len(), 1);
    let closed = crate::link_uplink::LentDoor { door: Arc::new(Door::default()), base: s.base.clone() };
    let other = "http://127.0.0.1:9/relay".to_string();
    for (who, url, token, key) in [(Some(&l), &s.base, "user-tok", Some("node-key")), (Some(&l), &s.base, "", None), (Some(&closed), &s.base, "user-tok", None), (None, &s.base, "user-tok", None), (Some(&l), &other, "user-tok", None)] {
        assert_eq!(shown(crate::link_uplink::ask_as_owner(who, url, token, "account_settings", key, &body).await), json!("https"), "{url} {token:?} {key:?}");
    }
    assert!(sent(&mut s).link.is_empty(), "這幾種都不該從連線送");
    assert_eq!(shown(crate::link_uplink::ask_as_owner(Some(&l), &s.base, "user-tok", "account_settings", None, &body).await), json!([200, {"via": "link"}]));
}

#[cfg(feature = "gui")]
#[tokio::test]
async fn 帳號層_正式出口_連線有回答照原本的對法_只准一般請求的改走一般請求() {
    let mut s = uplink(|r| match r["a"].as_str() {
        Some("cloud_node_create") => done(r, 403, json!({"error": "https_only"})),
        Some("account_chat_pins") => done(r, 400, json!({"error": "rate_limited"})),
        _ => done(r, 200, json!({"via": "link"})),
    })
    .await;
    let rig = rig(&s.base, both(), pace());
    ready(&rig).await;
    let l = lent(&rig, &s.base);
    let (e, client) = (crate::relay::entry_global(), reqwest::Client::new());
    let call = |action: &'static str| crate::account::call_via(e, Some(&l), &client, &s.base, "user-tok", action, None, json!({}));
    assert_eq!(call("account_settings").await.unwrap(), json!({"via": "link"}));
    let refused = call("account_chat_pins").await.unwrap_err();
    assert_eq!((refused.code.as_str(), refused.text.as_str()), ("rate_limited", "剛剛更新失敗，請稍候一分鐘再試"));
    assert_eq!(call("cloud_node_create").await.unwrap(), via_https());
    let got = sent(&mut s);
    assert_eq!(got.link.len(), 3);
    assert_eq!(got.https.iter().map(|h| action_of(h)).collect::<Vec<_>>(), ["cloud_node_create"]);
    assert!(got.https[0].to_lowercase().contains("authorization: bearer user-tok"), "{}", got.https[0]);
}

#[cfg(feature = "gui")]
#[tokio::test]
async fn 帳號層_正式出口_送出去沒回答_寫入回連不上不重送_能重送的讀改走一般請求() {
    let mut s = uplink(|_| vec![]).await;
    let rig = rig(&s.base, both(), quick());
    ready(&rig).await;
    let l = lent(&rig, &s.base);
    let (e, client) = (crate::relay::entry_global(), reqwest::Client::new());
    let lost = crate::account::call_via(e, Some(&l), &client, &s.base, "user-tok", "account_device_prefs", None, json!({"prefs": {}})).await.unwrap_err();
    assert_eq!(lost.text, "連不上後台，請檢查網路");
    assert!(sent(&mut s).https.is_empty(), "沒回答的寫入不改走一般請求重送");
    ready(&rig).await;
    let read = crate::account::call_via(e, Some(&crate::link_uplink::LentDoor { door: rig.relay.link.door.clone(), base: s.base.clone() }), &client, &s.base, "user-tok", "cloud_node_list", None, json!({})).await.unwrap();
    assert_eq!(read, via_https());
    assert_eq!(sent(&mut s).https.iter().map(|h| action_of(h)).collect::<Vec<_>>(), ["cloud_node_list"]);
}

#[test]
fn 帳號層_正式出口_呼叫時帶上借出的連線() {
    let src = include_str!("../accounts/account.rs").replace("\r\n", "\n");
    assert!(
        src.contains("pub async fn call(client: &reqwest::Client, relay_url: &str, token: &str, action: &str, node_key: Option<&str>, body: Value) -> Result<Value, CallErr> {\n    call_via(crate::relay::entry_global(), crate::link_uplink::account_door().as_ref(), client, relay_url, token, action, node_key, body).await\n}"),
        "帳號層的正式出口要把借出的連線交給 call_via，不然開了上行也全走一般請求"
    );
}

#[cfg(feature = "gui")]
#[test]
fn 帳號層_正式出口_沒回答與後台出錯時_記錄和錯誤字都不含本人憑證() {
    let token = "secret-owner-tok-8862";
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let (errors, lines) = crate::elog::capture(|| {
        rt.block_on(async {
            let s = uplink(|r| match r["a"].as_str() {
                Some("account_settings") => done(r, 500, json!({"error": "internal"})),
                _ => vec![],
            })
            .await;
            let rig = rig(&s.base, both(), quick());
            ready(&rig).await;
            let (e, client) = (crate::relay::entry_global(), reqwest::Client::new());
            let failed = crate::account::call_via(e, Some(&lent(&rig, &s.base)), &client, &s.base, token, "account_settings", None, json!({})).await.unwrap_err();
            let lost = crate::account::call_via(e, Some(&lent(&rig, &s.base)), &client, &s.base, token, "account_device_prefs", None, json!({"prefs": {}})).await.unwrap_err();
            [lost, failed].map(|e| format!("{} {}", e.code, e.text))
        })
    });
    assert!(lines.iter().any(|l| l.contains("account_settings") && l.contains("500")), "後台出錯記一行：{lines:?}");
    assert!(lines.iter().any(|l| l.contains("account_device_prefs") && l.contains("no answer")), "沒回答記一行：{lines:?}");
    assert!(lines.iter().chain(errors.iter()).all(|l| !l.contains(token)), "{lines:?} {errors:?}");
}
