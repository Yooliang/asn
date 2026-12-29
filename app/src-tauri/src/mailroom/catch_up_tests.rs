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

#[tokio::test]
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
    assert!((5..=7).contains(&(resumes() - before)), "每個間隔補漏一次：{}", resumes() - before);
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

#[tokio::test]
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

#[tokio::test]
async fn _8823_補漏回的待辦交給指令迴圈_說有的那一支才去領() {
    let pace = Arc::new(PollPace::default());
    let mut secret = pace.watch();
    let mut term = pace.watch();
    let call = |action: &'static str, _b: Option<Value>| {
        std::future::ready(Ok(match action {
            "room_list" => json!({ "rooms": [] }),
            _ => json!({ "v": 1, "cursor": { "v": 1 }, "changed": {}, "known": all(), "pending": { "secret_req": true, "term_req": false } }),
        }))
    };
    let p = pace.clone();
    let r = tokio::spawn(async move { run_every(&p, call, |_| {}, Duration::from_secs(600)).await });
    pace.set(Health::Well, || true);
    settle().await;
    assert!(secret.is_caught());
    let from = tokio::time::Instant::now();
    assert!(tokio::time::timeout(Duration::from_millis(200), secret.due_cmd("secret_req", Duration::from_millis(50), from)).await.is_ok(), "補漏說密碼有待辦就去領");
    assert!(tokio::time::timeout(Duration::from_millis(200), term.due_cmd("term_req", Duration::from_millis(50), from)).await.is_err(), "終端沒有待辦，原本 50 毫秒的節奏也不問");
    r.abort();
}
