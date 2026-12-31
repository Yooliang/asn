use crate::inbox_mode::MailApi;
use crate::letter_post::{post_letter, LetterSeat, Way};
use serde_json::{json, Value};
use std::future::Future;
use std::sync::Mutex;

const ROOM: &str = "dm-00000000000000000001";

struct Desk {
    answers: Mutex<Vec<Result<Value, String>>>,
    calls: Mutex<Vec<(String, Value)>>,
}

impl MailApi for Desk {
    fn call(&self, action: &str, body: Option<Value>) -> impl Future<Output = Result<Value, String>> + Send {
        self.calls.lock().unwrap().push((action.to_string(), body.unwrap_or_default()));
        let answer = self.answers.lock().unwrap().remove(0);
        async move { answer }
    }
}

fn old() -> Value {
    json!({ "to_node": "W", "to_agent": "W-政策", "body": "早安", "reply_to": "m1", "from_agent": "T-收發室", "client_id": "c1", "expects_reply": false, "attachment_ids": ["a1"] })
}

fn seat() -> LetterSeat {
    LetterSeat::of(&json!({ "room": ROOM, "seq": 7, "from_node": "W", "from_agent": "W-政策" })).unwrap()
}

async fn sent(way: Way, letter: Value, answers: Vec<Result<Value, String>>) -> (Result<Value, String>, Vec<(String, Value)>, usize) {
    let desk = Desk { answers: Mutex::new(answers), calls: Default::default() };
    let said = Mutex::new(0);
    let got = post_letter(&desk, way, letter, &|_: &str| *said.lock().unwrap() += 1).await;
    (got, desk.calls.into_inner().unwrap(), said.into_inner().unwrap())
}

#[tokio::test]
async fn _9413_有座位_照房間的寫法寄_附件和要不要回都帶著() {
    let (got, calls, said) = sent(Way::Back(seat(), "T-乙".into()), old(), vec![Ok(json!({ "id": "x" }))]).await;
    assert_eq!((got.unwrap()["id"].as_str(), said), (Some("x"), 0));
    assert_eq!(calls, vec![("room_post".to_string(), json!({ "room": ROOM, "from_agent": "T-乙", "body": "早安", "client_id": "c1", "expects_reply": false, "attachment_ids": ["a1"], "reply_to": 7 }))]);
}

#[tokio::test]
async fn _9413_第一次寄_先開房間_寄給擁有者的說是本人() {
    for (to, peer) in [
        (json!({ "to_node": "W", "to_agent": "W-政策" }), json!({ "node": "W", "agent": "W-政策", "from_agent": "小格" })),
        (json!({ "to_node": "W", "to_agent": "" }), json!({ "node": "W", "from_agent": "小格" })),
        (json!({ "to_node": "XISU" }), json!({ "person": true, "from_agent": "小格" })),
    ] {
        let mut letter = to;
        letter["body"] = json!("可以嗎");
        let (got, calls, _) = sent(Way::First("小格".into()), letter, vec![Ok(json!({ "room": ROOM })), Ok(json!({ "id": "x" }))]).await;
        assert!(got.is_ok());
        assert_eq!(calls[0], ("pair_open".to_string(), peer));
        assert_eq!((calls[1].0.as_str(), &calls[1].1["room"], calls[1].1.get("reply_to")), ("room_post", &json!(ROOM), None));
        assert!(calls[1].1["client_id"].is_string(), "沒帶編號的補一個");
    }
}

#[tokio::test]
async fn _9413_房間不收才走舊的_舊的那封一字不改() {
    for e in ["room_post HTTP 403 not_member", "room_post HTTP 403 unknown_agent", "room_post HTTP 404 not_found", "room_post HTTP 400 bad_agent"] {
        let (got, calls, said) = sent(Way::Back(seat(), "T-乙".into()), old(), vec![Err(e.into()), Ok(json!({ "id": "x" }))]).await;
        assert!(got.is_ok() && said == 1, "{e}");
        assert_eq!(calls[1], ("send".to_string(), old()), "{e}");
    }
    let net = crate::err_code::connect_failed("pair_open", "逾時");
    for e in ["pair_open HTTP 404 not_found", "pair_open HTTP 403 forbidden", "pair_open HTTP 400 bad_agent", "pair_open HTTP 409 same_identity", "pair_open HTTP 503 gateway", "pair_open HTTP 429 rate_limited", net.as_str()] {
        let (got, calls, said) = sent(Way::First("T-乙".into()), old(), vec![Err(e.into()), Ok(json!({ "id": "x" }))]).await;
        assert!(got.is_ok() && said == 1 && calls[1].0 == "send", "{e}");
    }
    let (got, calls, said) = sent(Way::First("T-乙".into()), old(), vec![Ok(json!({ "room": ROOM })), Err("room_post HTTP 403 unknown_agent".into()), Ok(json!({ "id": "x" }))]).await;
    assert!(got.is_ok() && said == 1 && calls[2] == ("send".to_string(), old()), "房間開了、寄件的視窗還沒上名單：{calls:?}");
    let (_, calls, said) = sent(Way::First("T-乙".into()), old(), vec![Ok(json!({ "room": "g-1" })), Ok(json!({}))]).await;
    assert_eq!((calls[1].0.as_str(), said), ("send", 1), "回來的不是兩人房間");
}

#[tokio::test]
async fn _9413_別種失敗照樣往外說_不偷偷改走舊的() {
    let net = crate::err_code::connect_failed("room_post", "逾時");
    for e in [net.as_str(), "room_post HTTP 503 gateway", "room_post HTTP 429 rate_limited", "room_post HTTP 409 not_receivable", "room_post HTTP 400 bad_body", "room_post HTTP 401 unauthorized"] {
        let (got, calls, said) = sent(Way::Back(seat(), "T-乙".into()), old(), vec![Err(e.into())]).await;
        assert_eq!((got.unwrap_err().as_str(), calls.len(), said), (e, 1, 0));
    }
}

#[test]
fn _9413_座位只認兩人房間和真的序號() {
    let raw = |more: Value| {
        let mut m = json!({ "room": ROOM, "seq": 3 });
        more.as_object().unwrap().iter().for_each(|(k, v)| m[k] = v.clone());
        LetterSeat::of(&m).map(|s| s.seq)
    };
    assert_eq!(raw(json!({})), Some(3));
    for bad in [json!({ "room": "g-1" }), json!({ "room": null }), json!({ "seq": 0 }), json!({ "seq": null })] {
        assert_eq!(raw(bad.clone()), None, "{bad}");
    }
}

#[test]
fn _9413_座位認得是誰寄來的_代號大小寫不同也算_沒寫夥伴的不算() {
    for (to, ok) in [(("W", "W-政策"), true), (("w", "W-政策"), true), (("W", ""), false), (("W", "小明"), false), (("甲", "W-政策"), false)] {
        assert_eq!(seat().came_from(to), ok, "{to:?}");
    }
}

fn sources(dir: &std::path::Path, out: &mut Vec<(String, String)>) {
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let path = e.path();
        let name = path.to_string_lossy().replace('\\', "/");
        if path.is_dir() {
            if !name.contains("test") {
                sources(&path, out);
            }
        } else if name.ends_with(".rs") && !name.contains("test") && !name.contains("_it") {
            out.push((name, std::fs::read_to_string(&path).unwrap()));
        }
    }
}

#[test]
fn _9413_橋和收信那幾包寄一對一的信_只有這一個出口() {
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut all = vec![];
    ["bridge", "mailroom"].iter().for_each(|d| sources(&src.join(d), &mut all));
    assert!(all.len() > 100, "掃到 {} 個檔", all.len());
    let calls = |text: &str| {
        let other = ["\"t\": \"send\"", "is(action, \"send\")", "cmd_prefix(\"send\")"].iter().map(|c| text.matches(c).count()).sum::<usize>();
        text.matches("\"send\"").count() - other + ["relay.send(", "send_signed("].iter().map(|c| text.matches(c).count()).sum::<usize>()
    };
    let found: Vec<&str> = all.iter().filter(|(_, text)| calls(text) > 0).map(|(name, _)| name.rsplit("/src/").next().unwrap()).collect();
    assert_eq!(found, ["mailroom/letter_post.rs"], "要寄信請走 post_letter");
}
