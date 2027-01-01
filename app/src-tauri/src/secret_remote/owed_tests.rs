use super::confirm::{rounds, Seen};
use super::wire::Backend;
use crate::askpass::server::{BoxFut, ConfirmRequest, Confirmer, Verdict};
use crate::link_asks::Ask;
use crate::poll_pace::Poll;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::Mutex;

const ID: &str = "11111111-1111-1111-1111-111111111111";

struct Desk(Mutex<VecDeque<Result<Value, String>>>);

impl Backend for Desk {
    fn request(&self, _b: Value) -> BoxFut<'_, Result<Value, String>> {
        Box::pin(async { Err("x".to_string()) })
    }
    fn fetch(&self, _b: Value) -> BoxFut<'_, Result<Value, String>> {
        Box::pin(async { Err("x".to_string()) })
    }
    fn pending<'a>(&'a self, _t: Option<&'a str>) -> BoxFut<'a, Result<Value, String>> {
        Box::pin(async move { self.0.lock().unwrap().pop_front().expect("多問了一次") })
    }
    fn reply<'a>(&'a self, _b: Value, _t: Option<&'a str>) -> BoxFut<'a, Result<Value, String>> {
        Box::pin(async { Ok(json!({ "ok": true })) })
    }
}

struct Busy;

impl Confirmer for Busy {
    fn ask(&self, _r: ConfirmRequest) -> BoxFut<'_, Verdict> {
        Box::pin(async { Verdict::Cancelled })
    }
}

#[tokio::test]
async fn _8860_密碼請求_去領剛好失敗照原節奏再問_後台回答沒有了才等通知() {
    let public = super::crypto::RequestKey::generate().unwrap().public_b64();
    let row = json!({ "id": ID, "node": "CLOUD", "node_name": "雲端代理", "program": "git", "purpose": "x", "pub": public, "seconds_left": 120 });
    let (empty, listed) = (json!({ "requests": [] }), json!({ "requests": [row] }));
    let down = || Err("HTTP 503".to_string());
    for (why, answers, want, told) in [
        ("去領就失敗", vec![down()], Poll::Command, 1),
        ("問完一筆以後那次失敗", vec![Ok(listed.clone()), down()], Poll::Command, 1),
        ("後台還列著同一筆", vec![Ok(listed.clone()), Ok(listed.clone())], Poll::Command, 0),
        ("問完一筆又問到空的", vec![Ok(listed.clone()), Ok(empty.clone())], Poll::Asked(Ask::Secret), 0),
        ("本來就是空的", vec![Ok(empty.clone())], Poll::Asked(Ask::Secret), 0),
    ] {
        let (be, failed) = (Desk(Mutex::new(answers.into())), Mutex::new(vec![]));
        let got = rounds(&be, "T", &Busy, &Seen::default(), |e| failed.lock().unwrap().push(e)).await;
        assert_eq!((got, failed.lock().unwrap().len(), be.0.lock().unwrap().len()), (want, told, 0), "{why}");
    }
}
