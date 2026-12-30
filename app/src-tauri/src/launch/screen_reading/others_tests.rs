use super::others::{answer_with, ask_with, asked_screen, sent, Backend, CAP, WAIT};
use super::{Reading, Screen};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::VecDeque;

fn screen() -> Screen {
    Screen { hash: "h1".into(), text: "Enter password: hunter2\nDo you want to proceed?".into(), options: vec![(1, "Yes".into()), (2, "No, token=abc123".into())], lang: "zh-Hant".into() }
}

fn reading() -> Value {
    json!({ "plain": "它問要不要繼續", "options": [{ "n": 1, "plain": "繼續" }, { "n": 2, "plain": "不要" }] })
}

#[derive(Default)]
struct Far {
    said: RefCell<Vec<(&'static str, Value)>>,
    says: RefCell<VecDeque<Result<Value, String>>>,
}

impl Far {
    fn with(says: Vec<Result<Value, String>>) -> Self {
        Far { said: RefCell::default(), says: RefCell::new(says.into()) }
    }
    async fn call(&self, action: &'static str, body: Value) -> Result<Value, String> {
        self.said.borrow_mut().push((action, body));
        self.says.borrow_mut().pop_front().unwrap_or_else(|| Ok(json!({ "ok": true, "status": "waiting" })))
    }
    fn actions(&self) -> Vec<&'static str> {
        self.said.borrow().iter().map(|(a, _)| *a).collect()
    }
}

impl Backend for Far {
    async fn ask(&self, body: Value) -> Result<Value, String> {
        self.call("ask", body).await
    }
    async fn get(&self, body: Value) -> Result<Value, String> {
        self.call("get", body).await
    }
    async fn take(&self) -> Result<Value, String> {
        self.call("take", json!({})).await
    }
    async fn answer(&self, body: Value) -> Result<Value, String> {
        self.call("answer", body).await
    }
}

async fn ask(says: Vec<Result<Value, String>>) -> (Option<Reading>, Far) {
    let far = Far::with(says);
    let got = ask_with(&far, &screen()).await;
    (got, far)
}

#[test]
fn _8930_送給別台的畫面先遮過_雜湊不是原文的() {
    let body = sent(&screen()).unwrap();
    let all = body.to_string();
    assert!(!all.contains("hunter2") && !all.contains("abc123") && !all.contains("h1"), "{all}");
    assert_eq!((body["screen"]["options"][1]["n"].as_u64(), body["screen"]["lang"].as_str()), (Some(2), Some("zh-Hant")));
    assert_eq!(body["hash"].as_str().unwrap().len(), 64);
}

#[tokio::test(start_paused = true)]
async fn _8930_別台讀好了就用它的_還沒好就再看() {
    let hash = sent(&screen()).unwrap()["hash"].clone();
    let (got, far) = ask(vec![Ok(json!({ "id": "a1" })), Ok(json!({ "status": "waiting" })), Err("HTTP 500".into()), Ok(json!({ "status": "ready", "hash": hash, "reading": reading() }))]).await;
    let got = got.unwrap();
    assert_eq!((got.plain.as_str(), got.options.len()), ("它問要不要繼續", 2));
    assert_eq!(far.actions(), ["ask", "get", "get", "get"]);
    assert_eq!(far.said.borrow()[1].1, json!({ "id": "a1" }));
}

#[tokio::test(start_paused = true)]
async fn _8930_沒有別台_問不到_讀不出來_對不上_等太久_都改用這一台() {
    for says in [
        vec![Ok(json!({ "ok": true, "nobody": true }))],
        vec![Err("HTTP 404 unknown_action".into())],
        vec![Ok(json!({ "id": "a1" })), Ok(json!({ "status": "failed" }))],
        vec![Ok(json!({ "id": "a1" })), Ok(json!({ "status": "ready", "hash": "別的", "reading": reading() }))],
        vec![Ok(json!({ "id": "a1" })), Ok(json!({ "status": "ready", "hash": sent(&screen()).unwrap()["hash"], "reading": { "plain": "" } }))],
    ] {
        assert_eq!(ask(says).await.0, None);
    }
    let start = tokio::time::Instant::now();
    assert_eq!(ask(vec![Ok(json!({ "id": "a1" }))]).await.0, None);
    assert!(start.elapsed() >= WAIT && start.elapsed() < WAIT * 2, "{:?}", start.elapsed());
}

#[tokio::test]
async fn _8930_幫別台讀_一件一件答_讀不出來也講_一件答不回去不影響下一件() {
    let one = |id: &str| json!({ "id": id, "screen": sent(&screen()).unwrap()["screen"] });
    let far = Far::with(vec![Ok(json!({ "asks": [one("a1"), { "id": "壞的" }, one("a2"), one("a3")] })), Err("HTTP 404".into())]);
    let read = |s: Screen| async move { (s.hash != "asked-a2").then(|| Reading { plain: s.lang, options: vec![(1, "繼續".into())] }) };
    assert_eq!(answer_with(&far, read).await, 2);
    let told: Vec<Value> = far.said.borrow().iter().skip(1).map(|(a, b)| json!([a, b["id"], b["reading"]["plain"]])).collect();
    assert_eq!(told, [json!(["answer", "a1", "zh-Hant"]), json!(["answer", "a2", null]), json!(["answer", "a3", "zh-Hant"])]);
    assert_eq!(answer_with(&far, read).await, 0, "沒有人問");
}

#[test]
fn _8930_領回來的畫面_編號和字都要有() {
    let (id, s) = asked_screen(&json!({ "id": "a1", "screen": sent(&screen()).unwrap()["screen"] })).unwrap();
    assert_eq!((id.as_str(), s.options.iter().map(|(n, _)| *n).collect::<Vec<_>>()), ("a1", vec![1, 2]));
    for bad in [json!({}), json!({ "id": "a1", "screen": { "text": "x", "lang": "en" } }), json!({ "id": "a1", "screen": { "text": "x", "lang": "en", "options": [{ "n": 1 }] } })] {
        assert!(asked_screen(&bad).is_none(), "{bad}");
    }
}

#[test]
fn _8930_會讀的能力名稱跟後台同一個() {
    let edge = include_str!("../../../../../supabase/functions/_shared/asn_presence.ts");
    assert!(edge.lines().any(|l| l.contains("CAPS_KEYS =") && l.contains(&format!("\"{CAP}\""))));
}

#[test]
fn _8930_可能還有密碼的畫面_也不送到別台() {
    let mut s = screen();
    s.text = "Password\nhunter2".into();
    assert_eq!(sent(&s), None);
}
