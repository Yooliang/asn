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
fn _8823_後台七樣都認得才算_第一次全部重抓一次_之後只說變的_名字轉成畫面的字() {
    let mut m = Marks::default();
    assert_eq!(m.take(&json!({ "v": 1 })), Taken { full: false, caught: false, changed: vec![], pending: vec![] }, "舊後台不回版本");
    let five = json!({ "changed": { "roster": "r", "rooms": "g", "launchers": "l", "device_prefs": "d", "chat_pins": "c" } });
    let t = m.take(&five);
    assert!(!t.full && !t.caught, "少專案、帳號名單不算認得");
    assert_eq!(m.sent(), five["changed"]);
    let t = m.take(&json!({ "changed": { "projects": "p", "accounts": "a", "device_prefs": "d2" }, "pending": { "launch": true, "term_req": false } }));
    assert_eq!(t, Taken { full: true, caught: true, changed: vec!["projects".into(), "accounts".into(), "device_order".into()], pending: vec!["launch".into()] });
    let t = m.take(&json!({ "changed": { "chat_pins": "c2" }, "unsure": ["roster"] }));
    assert_eq!(t, Taken { full: true, caught: false, changed: vec!["pins".into(), "roster".into()], pending: vec![] }, "不確定就不算接得住，也叫畫面重抓");
    let mut fresh = Marks::default();
    assert_eq!(fresh.take(&json!({ "changed": seven() })).changed, all(), "第一次：放慢前畫面最後一次抓到現在之間可能有變，全部重抓一次");
}

type Calls = Arc<Mutex<Vec<(String, Option<Value>)>>>;

fn backend(state: Arc<Mutex<Value>>, pages: usize) -> (Calls, impl Fn(&'static str, Option<Value>) -> std::future::Ready<Result<Value, String>> + Clone) {
    let calls: Calls = Arc::new(Mutex::new(vec![]));
    let seen = calls.clone();
    let left = Arc::new(Mutex::new(pages));
    let f = move |action: &'static str, body: Option<Value>| {
        seen.lock().unwrap().push((action.to_string(), body.clone()));
        let out = match action {
            "room_list" => json!({ "rooms": [{ "id": "g_1", "last_seq": 7 }, { "id": "g_2" }] }),
            _ => {
                let body = body.unwrap();
                let mut more = left.lock().unwrap();
                let has_more = *more > 1;
                *more = more.saturating_sub(1);
                let mut got = json!({ "v": 1, "mail": [], "rooms": [], "cursor": { "v": 1, "mail": null, "rooms": body["cursor"]["rooms"] }, "has_more": has_more });
                if let Some(marks) = body.get("marks").and_then(Value::as_object) {
                    let now = state.lock().unwrap().clone();
                    let changed: serde_json::Map<String, Value> = now.as_object().unwrap().iter().filter(|(k, v)| marks.get(*k) != Some(v)).map(|(k, v)| (k.clone(), v.clone())).collect();
                    got["changed"] = Value::Object(changed);
                }
                got
            }
        };
        std::future::ready(Ok(out))
    };
    (calls, f)
}

#[tokio::test]
async fn _8823_補漏先用群組清單定游標_只在第一頁帶版本_有下一頁就接著拉_之後沿用游標() {
    let (calls, call) = backend(Arc::new(Mutex::new(seven())), 2);
    let mut c = CatchUp::new();
    let t = c.once(&call).await.unwrap();
    assert!(t.caught);
    let log = calls.lock().unwrap().clone();
    assert_eq!(log.iter().map(|(a, _)| a.as_str()).collect::<Vec<_>>(), ["room_list", "resume", "resume"]);
    assert_eq!(log[1].1.as_ref().unwrap()["cursor"], json!({ "v": 1, "mail": null, "rooms": { "g_1": 7 } }));
    assert_eq!(log[1].1.as_ref().unwrap()["marks"], json!({}));
    assert!(log[2].1.as_ref().unwrap().get("marks").is_none(), "第二頁不帶版本");
    calls.lock().unwrap().clear();
    let t = c.once(&call).await.unwrap();
    assert_eq!(t.changed, Vec::<String>::new());
    let log = calls.lock().unwrap().clone();
    assert_eq!(log.iter().map(|(a, _)| a.as_str()).collect::<Vec<_>>(), ["resume"], "游標沿用，不再問群組清單");
    assert_eq!(log[0].1.as_ref().unwrap()["marks"], seven());
}

async fn told(state: Arc<Mutex<Value>>) -> (Arc<PollPace>, Arc<Mutex<Vec<Value>>>, Calls, Vec<tokio::task::JoinHandle<()>>) {
    let pace = Arc::new(PollPace::default());
    let shown = Arc::new(Mutex::new(vec![]));
    let s = shown.clone();
    let t = tokio::spawn(pace.watch().tell(move |v| s.lock().unwrap().push(v)));
    let (calls, call) = backend(state, 1);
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
    assert!(shown.lock().unwrap().iter().any(|v| v.get("changed") == Some(&json!(all()))), "接得住的第一次全部重抓一次");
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
        let (calls, call) = backend(state, 1);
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
