use crate::catch_up::{run_every, CatchUp, Marks, Taken, CAUGHT_KINDS};
use crate::poll_pace::{Health, PollPace, RESUME_EVERY};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const EVERY: Duration = Duration::from_millis(60);

fn seven() -> Value {
    json!({ "roster": "r1", "rooms": "g1", "launchers": "l1", "device_prefs": "d1", "chat_pins": "c1", "projects": "p1", "accounts": "a1" })
}

fn all() -> Vec<String> {
    CAUGHT_KINDS.iter().map(|k| k.to_string()).collect()
}

#[test]
fn _8823_這一次回的認得清單有七樣而且沒有不確定才算_只說變的_名字照後台() {
    let mut m = Marks::default();
    assert_eq!(m.take(&json!({ "v": 1 })), Taken { full: false, caught: false, changed: vec![], pending: vec![] }, "舊後台不回版本");
    let five = json!(["roster", "rooms", "launchers", "device_prefs", "chat_pins"]);
    let seven_kinds = json!(["roster", "rooms", "launchers", "device_prefs", "chat_pins", "projects", "accounts"]);
    let t = m.take(&json!({ "changed": { "roster": "r", "rooms": "g", "launchers": "l", "device_prefs": "d", "chat_pins": "c" }, "known": five }));
    assert!(!t.full && !t.caught, "少專案、帳號名單不算認得");
    assert_eq!(m.sent(), json!({ "roster": "r", "rooms": "g", "launchers": "l", "device_prefs": "d", "chat_pins": "c" }));
    let t = m.take(&json!({ "changed": { "projects": "p", "accounts": "a", "device_prefs": "d2" }, "known": seven_kinds, "pending": { "launch": true, "term_req": false } }));
    assert_eq!(t, Taken { full: true, caught: true, changed: vec!["projects".into(), "accounts".into(), "device_prefs".into()], pending: vec!["launch".into()] });
    assert!(!m.take(&json!({ "changed": {}, "known": five })).full, "以前認得七樣，這次只回五樣，照這次算");
    let t = m.take(&json!({ "changed": { "chat_pins": "c2" }, "known": seven_kinds, "unsure": ["roster"] }));
    assert_eq!(t, Taken { full: true, caught: false, changed: vec!["chat_pins".into()], pending: vec!["roster".into()] }, "有不確定就不算接得住，那幾樣放進待辦叫畫面去問");
    assert!(!m.take(&json!({ "changed": {} })).full, "沒回認得清單就當不認得");
}

type Calls = Arc<Mutex<Vec<(String, Option<Value>)>>>;

fn backend(state: Arc<Mutex<Value>>, fail: Arc<Mutex<bool>>) -> (Calls, impl Fn(&'static str, Option<Value>) -> std::future::Ready<Result<Value, String>> + Clone) {
    let calls: Calls = Arc::new(Mutex::new(vec![]));
    let seen = calls.clone();
    let f = move |action: &'static str, body: Option<Value>| {
        seen.lock().unwrap().push((action.to_string(), body.clone()));
        if *fail.lock().unwrap() {
            return std::future::ready(Err("resume HTTP 500 internal".to_string()));
        }
        let out = match action {
            "room_list" => json!({ "rooms": [{ "id": "g_1", "last_seq": 7 }, { "id": "g_2" }] }),
            _ => {
                let body = body.unwrap();
                let mut rooms = body["cursor"]["rooms"].clone();
                rooms["g_1"] = json!(rooms["g_1"].as_u64().unwrap_or(0) + 1);
                let mut got = json!({ "v": 1, "mail": [], "rooms": [], "cursor": { "v": 1, "mail": null, "rooms": rooms }, "has_more": true });
                if let Some(marks) = body.get("marks").and_then(Value::as_object) {
                    let now = state.lock().unwrap().clone();
                    let changed: serde_json::Map<String, Value> = now.as_object().unwrap().iter().filter(|(k, v)| marks.get(*k) != Some(v)).map(|(k, v)| (k.clone(), v.clone())).collect();
                    got["changed"] = Value::Object(changed);
                    got["known"] = json!(now.as_object().unwrap().keys().collect::<Vec<_>>());
                }
                got
            }
        };
        std::future::ready(Ok(out))
    };
    (calls, f)
}

fn ok() -> Arc<Mutex<bool>> {
    Arc::new(Mutex::new(false))
}

#[tokio::test]
async fn _8823_補漏先用群組清單定游標_只問一頁而且只要版本_之後沿用游標_失敗也不丟游標() {
    let fail = ok();
    let (calls, call) = backend(Arc::new(Mutex::new(seven())), fail.clone());
    let mut c = CatchUp::new();
    assert!(c.once(&call).await.unwrap().caught);
    let log = calls.lock().unwrap().clone();
    assert_eq!(log.iter().map(|(a, _)| a.as_str()).collect::<Vec<_>>(), ["room_list", "resume"], "有下一頁也不接著拉");
    let first = log[1].1.clone().unwrap();
    assert_eq!(first["cursor"], json!({ "v": 1, "mail": null, "rooms": { "g_1": 7 } }));
    assert_eq!((first["marks"].clone(), first["only_marks"].clone()), (json!({}), json!(true)));
    calls.lock().unwrap().clear();
    *fail.lock().unwrap() = true;
    assert!(c.once(&call).await.is_err());
    *fail.lock().unwrap() = false;
    calls.lock().unwrap().clear();
    assert_eq!(c.once(&call).await.unwrap().changed, Vec::<String>::new());
    let log = calls.lock().unwrap().clone();
    assert_eq!(log.iter().map(|(a, _)| a.as_str()).collect::<Vec<_>>(), ["resume"], "游標沿用，失敗過也不重問群組清單");
    let body = log[0].1.clone().unwrap();
    assert_eq!(body["cursor"]["rooms"], json!({ "g_1": 8 }));
    assert_eq!(body["marks"], seven());
}

async fn told(state: Arc<Mutex<Value>>) -> (Arc<PollPace>, Arc<Mutex<Vec<Value>>>, Calls, Vec<tokio::task::JoinHandle<()>>) {
    let pace = Arc::new(PollPace::default());
    let shown = Arc::new(Mutex::new(vec![]));
    let s = shown.clone();
    let t = tokio::spawn(pace.watch().tell(move |v| s.lock().unwrap().push(v)));
    let (calls, call) = backend(state, ok());
    let p = pace.clone();
    let r = tokio::spawn(async move { run_every(&p, call, |_| {}, EVERY).await });
    tokio::task::yield_now().await;
    (pace, shown, calls, vec![t, r])
}

async fn settle() {
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
}

#[tokio::test(start_paused = true)]
async fn _8823_電腦手機_連線正常放慢後補漏接得住_畫面收到十分鐘補漏_別台改了只叫那一樣重抓_斷了就停() {
    let state = Arc::new(Mutex::new(seven()));
    let (pace, shown, calls, tasks) = told(state.clone()).await;
    pace.set(Health::Well, || true);
    settle().await;
    tokio::time::sleep(Duration::from_millis(10)).await;
    settle().await;
    let last_pace = |shown: &Arc<Mutex<Vec<Value>>>| shown.lock().unwrap().iter().rev().find(|v| v.get("for_ms").is_some()).cloned().unwrap();
    assert_eq!(last_pace(&shown)["resume_ms"], json!(RESUME_EVERY.as_millis() as u64));
    assert!(shown.lock().unwrap().iter().any(|v| v.get("changed") == Some(&json!(all()))), "改看補漏的那一刻，七樣各重抓一次當底");
    shown.lock().unwrap().clear();
    state.lock().unwrap()["roster"] = json!("r2");
    tokio::time::sleep(EVERY + Duration::from_millis(20)).await;
    settle().await;
    let news: Vec<Value> = shown.lock().unwrap().iter().filter(|v| v.get("changed").is_some()).cloned().collect();
    assert_eq!(news, vec![json!({ "changed": ["roster"], "pending": [] })]);
    assert!(shown.lock().unwrap().iter().filter(|v| v.get("for_ms").is_some()).all(|v| v.get("changed").is_none()), "每分鐘那則不帶變了哪幾樣");
    let resumes = || calls.lock().unwrap().iter().filter(|(a, _)| a == "resume").count();
    let before = resumes();
    tokio::time::sleep(EVERY * 6 + Duration::from_millis(20)).await;
    settle().await;
    assert_eq!(resumes() - before, 6, "每個間隔補漏一次");
    pace.set(Health::Lost, || true);
    settle().await;
    let before = resumes();
    tokio::time::sleep(EVERY * 3).await;
    settle().await;
    assert_eq!(resumes(), before, "斷線就不補漏");
    assert_eq!(shown.lock().unwrap().last().unwrap()["mail_ms"], Value::Null);
    for t in tasks {
        t.abort();
    }
}

#[tokio::test(start_paused = true)]
async fn _8823_電腦手機_後台只認得五樣或是舊後台_畫面照原節奏_不定時補漏() {
    for state in [json!({ "roster": "r", "rooms": "g", "launchers": "l", "device_prefs": "d", "chat_pins": "c" }), json!({})] {
        let old = state == json!({});
        let state = Arc::new(Mutex::new(state));
        let pace = Arc::new(PollPace::default());
        let shown = Arc::new(Mutex::new(vec![]));
        let s = shown.clone();
        let t = tokio::spawn(pace.watch().tell(move |v| s.lock().unwrap().push(v)));
        let (calls, call) = backend(state, ok());
        let call = move |a: &'static str, b: Option<Value>| {
            let b = if old { b.map(|mut b| { b.as_object_mut().unwrap().remove("marks"); b }) } else { b };
            call(a, b)
        };
        let p = pace.clone();
        let r = tokio::spawn(async move { run_every(&p, call, |_| {}, EVERY).await });
        settle().await;
        pace.set(Health::Well, || true);
        tokio::time::sleep(Duration::from_millis(10)).await;
        settle().await;
        tokio::time::sleep(EVERY * 6 + Duration::from_millis(20)).await;
        settle().await;
        assert!(shown.lock().unwrap().iter().all(|v| v.get("resume_ms").is_none() && v.get("changed").is_none()));
        assert_eq!(calls.lock().unwrap().iter().filter(|(a, _)| a == "resume").count(), 1, "只在放慢那一刻問一次");
        t.abort();
        r.abort();
    }
}

fn plain_backend(state: Arc<Mutex<(u16, Value)>>) -> (String, Arc<Mutex<Vec<String>>>) {
    use std::io::{Read, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
    let seen = Arc::new(Mutex::new(vec![]));
    let log = seen.clone();
    std::thread::spawn(move || {
        for c in l.incoming().flatten() {
            let mut c = c;
            let mut buf = [0u8; 8192];
            let n = c.read(&mut buf).unwrap_or(0);
            let ask = String::from_utf8_lossy(&buf[..n]).to_string();
            let (code, body) = state.lock().unwrap().clone();
            let body = if ask.contains("action=room_list") { json!({ "rooms": [] }) } else { body }.to_string();
            log.lock().unwrap().push(ask);
            let _ = write!(c, "HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
        }
    });
    (url, seen)
}

const NODE_WAITS: [&str; 5] = ["view_req", "acct_switch", "term_req", "launch", "partner_op"];

fn node_reply() -> Value {
    let mut got = crate::link_asks_tests::none_waiting();
    for kind in ["secret_req", "perm_req"] {
        got["pending"].as_object_mut().unwrap().remove(kind);
    }
    (got["v"], got["cursor"], got["changed"], got["known"]) = (json!(1), json!({ "v": 1, "mail": null, "rooms": {} }), json!({ "roster": "r1" }), json!(["roster", "rooms"]));
    got["roster_kept"] = json!(true);
    got
}

async fn until(what: &str, ok: impl Fn() -> bool) {
    for _ in 0..500 {
        tokio::time::sleep(Duration::from_millis(10)).await;
        if ok() {
            return;
        }
    }
    panic!("等不到：{what}");
}

#[tokio::test]
async fn _8823_沒畫面的主機_不帶本人簽章也接得住_待辦有才領_舊後台和補漏失敗照原節奏() {
    let state = Arc::new(Mutex::new((200, node_reply())));
    let (url, seen) = plain_backend(state.clone());
    let relay = Arc::new(crate::relay::Relay::new(url, "fake-test-key".into(), "L".into(), "L-ASN".into()));
    relay.note_roster_names(vec!["L-ASN".into()]);
    relay.live_for_test(600_000);
    let mut ear = relay.link.subscribe();
    let r = relay.clone();
    let task = tokio::spawn(async move { crate::catch_up::run_headless(r, |_| {}, EVERY).await });
    let waits = {
        let r = relay.clone();
        move || crate::link_asks_tests::waits(&r.link)
    };
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(seen.lock().unwrap().is_empty(), "連線還沒正常，不補漏");
    crate::link_asks_tests::settle(&relay.link);
    until("除了密碼都改成等通知", || waits() == NODE_WAITS).await;
    let asked = seen.lock().unwrap().join("\n");
    assert!(asked.contains("action=resume") && asked.contains(r#""only_marks":true"#), "{asked}");
    assert!(asked.contains(r#""roster_names":["L-ASN"]"#), "{asked}");
    assert!(!asked.to_lowercase().contains("x-asn-user"), "沒有登入的本人，不帶簽章");
    assert!(relay.roster_may_rest(), "後台說名單沒變，名單也有變才報");
    assert!(ear.try_recv().is_err(), "沒有待辦就不叫醒");
    relay.link.polls.bell(false);
    assert!(waits().is_empty(), "門鈴斷了，指令照原節奏");
    relay.link.polls.set(Health::Lost, || true);
    until("斷線馬上回原節奏", || waits().is_empty()).await;
    state.lock().unwrap().1["pending"]["launch"] = json!(true);
    crate::link_asks_tests::settle(&relay.link);
    until("接回來就先補一次", || waits() == NODE_WAITS).await;
    let rung = tokio::time::timeout(Duration::from_secs(5), ear.recv()).await.ok().and_then(Result::ok);
    assert_eq!(rung, Some(crate::bell::Ring::Bell(crate::bell::BellKind::Scoped("launch".into()))), "補漏說有在等的馬上去領");
    let mut half = node_reply();
    for gone in ["known", "roster_kept"] {
        half.as_object_mut().unwrap().remove(gone);
    }
    let old = json!({ "v": 1, "mail": [], "rooms": [], "cursor": { "v": 1, "mail": null, "rooms": {} }, "has_more": false });
    for (name, turn) in [("補漏失敗", (500, json!({ "error": "internal" }))), ("舊後台", (200, old)), ("有回待辦、沒回認得清單的後台", (200, half))] {
        *state.lock().unwrap() = turn;
        until(name, || waits().is_empty() && !relay.roster_may_rest()).await;
        tokio::time::sleep(EVERY * 3).await;
        assert!(waits().is_empty() && !relay.roster_may_rest(), "{name}：指令和名單都照原節奏");
        *state.lock().unwrap() = (200, node_reply());
        relay.link.polls.set(Health::Lost, || true);
        until("斷線", || waits().is_empty()).await;
        crate::link_asks_tests::settle(&relay.link);
        until("後台好了又接上，再改成等通知", || waits() == NODE_WAITS).await;
    }
    task.abort();
}

#[tokio::test(start_paused = true)]
async fn _8823_沒畫面的主機_不看名單等畫面資料_每個間隔都補漏_後台沒回認得清單就只問一次() {
    for (known, more) in [(true, true), (false, false)] {
        let state = Arc::new(Mutex::new(node_reply()));
        if !known {
            state.lock().unwrap().as_object_mut().unwrap().remove("known");
        }
        let pace = Arc::new(PollPace::default());
        let n = Arc::new(Mutex::new(0));
        let (p, hits) = (pace.clone(), n.clone());
        let call = move |action: &'static str, _: Option<Value>| {
            *hits.lock().unwrap() += usize::from(action == "resume");
            std::future::ready(Ok(if action == "resume" { state.lock().unwrap().clone() } else { json!({ "rooms": [] }) }))
        };
        let task = tokio::spawn(async move { crate::catch_up::run_with(CatchUp::wanting(&crate::catch_up::NO_SCREEN_KINDS), &p, call, |_| {}, EVERY).await });
        pace.set(Health::Well, || true);
        tokio::time::sleep(EVERY * 6).await;
        assert_eq!(*n.lock().unwrap() > 2, more, "{}", n.lock().unwrap());
        task.abort();
    }
}

#[test]
fn _8823_沒畫面的主機_橋跑起來就開始補漏_收件匣模式不接這支() {
    let src = include_str!("../headless.rs").replace("\r\n", "\n");
    let (run, inbox) = src.split_once("\nfn run_inbox(").unwrap();
    assert!(run.contains("let catch = link.is_some().then(|| {") && run.contains("crate::catch_up::run_headless(relay, |l| log.line(l), crate::poll_pace::RESUME_EVERY).await"));
    assert!(run.contains("link.into_iter().chain(catch).for_each(|t| t.abort());"), "停止時一起收掉");
    assert!(!inbox.contains("catch_up::"));
    let mut cfg = crate::bridge::core::Config::from_env("L", std::env::temp_dir());
    assert!(!cfg.acct_wake, "電腦的橋不說自己是這台唯一的門鈴");
    crate::headless::windowless(&Default::default(), &mut cfg);
    assert!(cfg.acct_wake, "沒畫面的主機只有橋這一條門鈴，要讓節奏知道通不通");
}

#[tokio::test(start_paused = true)]
async fn _8823_真入口_電腦手機十分鐘補漏一次_失敗寫進_log_畫面馬上回原節奏_好了再接住() {
    assert_eq!(RESUME_EVERY, Duration::from_secs(600), "電腦和手機的補漏是十分鐘一次");
    let pace = Arc::new(PollPace::default());
    let shown = Arc::new(Mutex::new(vec![]));
    let s = shown.clone();
    let t = tokio::spawn(pace.watch().tell(move |v| s.lock().unwrap().push(v)));
    let fail = ok();
    let (calls, call) = backend(Arc::new(Mutex::new(seven())), fail.clone());
    let logs = Arc::new(Mutex::new(Vec::<String>::new()));
    let l = logs.clone();
    let p = pace.clone();
    let r = tokio::spawn(async move { crate::catch_up::run(&p, call, move |line| l.lock().unwrap().push(line.to_string())).await });
    pace.set(Health::Well, || true);
    tokio::time::sleep(Duration::from_secs(1)).await;
    let last_pace = || shown.lock().unwrap().iter().rev().find(|v| v.get("for_ms").is_some()).cloned().unwrap();
    assert_eq!(last_pace()["resume_ms"], json!(600_000), "接住就叫畫面改看補漏");
    let resumes = || calls.lock().unwrap().iter().filter(|(a, _)| a == "resume").count();
    let before = resumes();
    tokio::time::sleep(Duration::from_secs(3600)).await;
    assert_eq!(resumes() - before, 6, "一小時補漏六次");
    *fail.lock().unwrap() = true;
    tokio::time::sleep(Duration::from_secs(601)).await;
    assert!(logs.lock().unwrap().iter().any(|l| l.contains("catch-up failed") && l.contains("resume HTTP 500 internal")), "補漏失敗把原文寫進 log：{:?}", logs.lock().unwrap());
    tokio::time::sleep(Duration::from_secs(61)).await;
    assert!(last_pace().get("resume_ms").is_none(), "補漏失敗，畫面馬上回原節奏");
    *fail.lock().unwrap() = false;
    tokio::time::sleep(Duration::from_secs(661)).await;
    assert_eq!(last_pace()["resume_ms"], json!(600_000), "補漏好了再接住");
    t.abort();
    r.abort();
}

fn catch_up_wired(setup: &str) -> Result<(), String> {
    let call = "catch_up::run(&rc.link.polls, call, |line| elog!(\"{line}\")).await";
    if setup.matches(call).count() != 1 {
        return Err("啟動要開補漏迴圈，失敗原文進 log".into());
    }
    let at = setup.find(call).unwrap();
    setup[..at].rfind("async_runtime::spawn(async move {").ok_or("補漏要另開一個工作跑")?;
    let gate = setup[..at].rfind("if handle.state::<App>().shot.is_none() {").ok_or("補漏要開在連線那一段裡")?;
    let from = setup[..gate].rfind(['{', '}', ';']).map_or(0, |i| i + 1);
    let stmt = &setup[from..at];
    if !stmt.contains("r.signed_optional(action, r.resume_asking(action, body), Some(&token)).await") {
        return Err("補漏用簽過名的請求打後台".into());
    }
    if !stmt.contains("r.resume_heard(action, &got);") {
        return Err("補漏的回應要交回去，名單沒變、在線那段才聽得到".into());
    }
    if stmt.contains("cfg(") {
        return Err(format!("手機也要開，補漏那一段和它前面不能限平台：{}", stmt.trim()));
    }
    Ok(())
}

#[test]
fn _8823_電腦手機的啟動真的開了十分鐘補漏_不只電腦() {
    let setup = include_str!("../lib/setup.rs");
    catch_up_wired(setup).unwrap();
    let spawn = "                let (rc, hc) = (r.clone(), handle.clone());\n";
    assert!(setup.contains(spawn), "前提：啟動補漏前一行");
    let before = setup.replacen(spawn, &format!("{spawn}                #[cfg(desktop)]\n"), 1);
    assert!(catch_up_wired(&before).is_err(), "補漏那一段前面加 cfg(desktop) 要擋");
    let inside = setup.replacen("                    catch_up::run(", "                    #[cfg(desktop)]\n                    catch_up::run(", 1);
    assert!(catch_up_wired(&inside).is_err(), "補漏那一段裡面加 cfg(desktop) 要擋");
    for attr in ["#[cfg(not(mobile))]", "#[cfg(target_os = \"linux\")]"] {
        let other = setup.replacen(spawn, &format!("{spawn}                {attr}\n"), 1);
        assert!(catch_up_wired(&other).is_err(), "補漏那一段前面加 {attr} 要擋");
    }
    let pair = setup.replacen(spawn, &format!("                #[cfg(desktop)]\n{spawn}"), 1);
    assert!(catch_up_wired(&pair).is_err(), "準備補漏那一句加 cfg(desktop) 要擋");
    let gate = "            if handle.state::<App>().shot.is_none() {\n";
    assert!(setup.contains(gate), "前提：連線那一段的開頭");
    let outer = setup.replacen(gate, &format!("            #[cfg(desktop)]\n{gate}"), 1);
    assert!(catch_up_wired(&outer).is_err(), "整個連線那一段加 cfg(desktop) 要擋");
    let gone = setup.replacen("catch_up::run(&rc.link.polls", "drop(&rc.link.polls", 1);
    assert!(catch_up_wired(&gone).is_err(), "拿掉補漏要擋");
    let ask = "r.signed_optional(action, r.resume_asking(action, body), Some(&token)).await";
    let bare = setup.replacen(ask, "r.signed_optional(action, body, Some(&token)).await", 1);
    assert!(catch_up_wired(&bare).is_err(), "補漏請求沒交給 resume_asking 帶名單名字要擋");
    let deaf = setup.replacen("r.resume_heard(action, &got);", "", 1);
    assert!(catch_up_wired(&deaf).is_err(), "補漏的回應沒交給 resume_heard 要擋");
}

#[tokio::test(start_paused = true)]
async fn _8918_補漏接住後斷線_馬上不算接住_重新接上補漏失敗也不叫畫面看補漏() {
    let pace = Arc::new(PollPace::default());
    let shown = Arc::new(Mutex::new(vec![]));
    let s = shown.clone();
    let t = tokio::spawn(pace.watch().tell(move |v| s.lock().unwrap().push(v)));
    let fail = ok();
    let (calls, answer) = backend(Arc::new(Mutex::new(seven())), fail.clone());
    let call = move |action: &'static str, body: Option<Value>| {
        let got = answer(action, body);
        async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            got.await
        }
    };
    let p = pace.clone();
    let r = tokio::spawn(async move { crate::catch_up::run(&p, call, |_| {}).await });
    pace.set(Health::Well, || true);
    tokio::time::sleep(Duration::from_secs(1)).await;
    let last = || shown.lock().unwrap().iter().rev().find(|v| v.get("for_ms").is_some()).cloned().unwrap();
    assert_eq!(last()["resume_ms"], json!(600_000), "前提：接住了");
    tokio::time::sleep(Duration::from_secs(120)).await;
    pace.set(Health::Lost, || true);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(last().get("resume_ms").is_none() && last()["mail_ms"].is_null(), "斷線那一刻畫面回原節奏：{:?}", last());
    let resumes = || calls.lock().unwrap().iter().filter(|(a, _)| a == "resume").count();
    let before = resumes();
    *fail.lock().unwrap() = true;
    pace.set(Health::Well, || true);
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(resumes(), before + 1, "重新接上不等滿十分鐘，馬上再補漏一次");
    assert!(shown.lock().unwrap().iter().rev().filter(|v| v.get("for_ms").is_some()).take_while(|v| v["mail_ms"].is_number()).all(|v| v.get("resume_ms").is_none()), "斷線前的接住不算數，這次補漏失敗就不看補漏：{:?}", shown.lock().unwrap());
    t.abort();
    r.abort();
}

#[tokio::test(start_paused = true)]
async fn _8918_沒放慢的時候別台改了什麼_不叫畫面只重抓那一樣_照原節奏就會抓到() {
    let pace = Arc::new(PollPace::default());
    let shown = Arc::new(Mutex::new(vec![]));
    let s = shown.clone();
    let t = tokio::spawn(pace.watch().tell(move |v| s.lock().unwrap().push(v)));
    pace.set(Health::Well, || true);
    pace.caught(true);
    tokio::time::sleep(Duration::from_secs(1)).await;
    pace.news(vec!["roster".into()], vec![]);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(shown.lock().unwrap().iter().any(|v| v.get("changed").is_some()), "前提：放慢又接住時會叫畫面重抓");
    shown.lock().unwrap().clear();
    pace.set(Health::Lost, || true);
    tokio::time::sleep(Duration::from_secs(1)).await;
    pace.news(vec!["roster".into()], vec![]);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(shown.lock().unwrap().iter().all(|v| v.get("changed").is_none()), "沒放慢就不送：{:?}", shown.lock().unwrap());
    t.abort();
}
