use crate::secret_remote::crypto::seal;
use crate::secret_remote::requester::{request_secret, Failure, Opts};
use crate::secret_remote::Backend;
use crate::askpass::server::BoxFut;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const ID: &str = "11111111-1111-1111-1111-111111111111";
const OFFLINE: &str = "secret_fetch 連線失敗：error sending request（逾時：operation timed out）";

struct Scripted {
    seconds_left: u64,
    pub_b64: Mutex<String>,
    fetches: Mutex<VecDeque<Result<&'static str, &'static str>>>,
    asked: Mutex<usize>,
}

impl Backend for Scripted {
    fn request(&self, body: Value) -> BoxFut<'_, Result<Value, String>> {
        *self.pub_b64.lock().unwrap() = body["pub"].as_str().unwrap().to_string();
        Box::pin(async { Ok(json!({ "id": ID, "seconds_left": self.seconds_left })) })
    }
    fn fetch(&self, _body: Value) -> BoxFut<'_, Result<Value, String>> {
        *self.asked.lock().unwrap() += 1;
        let mut left = self.fetches.lock().unwrap();
        let step = if left.len() > 1 { left.pop_front().unwrap() } else { *left.front().unwrap() };
        let answer = match step {
            Ok("answered") => Ok(json!({ "status": "answered", "cipher": seal(ID, &self.pub_b64.lock().unwrap(), "密碼1".as_bytes()).unwrap() })),
            Ok(status) => Ok(json!({ "status": status })),
            Err(e) => Err(e.to_string()),
        };
        Box::pin(async { answer })
    }
    fn pending<'a>(&'a self, _t: Option<&'a str>) -> BoxFut<'a, Result<Value, String>> {
        Box::pin(async { Err("x".to_string()) })
    }
    fn reply<'a>(&'a self, _body: Value, _t: Option<&'a str>) -> BoxFut<'a, Result<Value, String>> {
        Box::pin(async { Err("x".to_string()) })
    }
}

async fn ask(seconds_left: u64, fetches: &[Result<&'static str, &'static str>]) -> (Result<String, Failure>, usize) {
    let be = Scripted { seconds_left, pub_b64: Mutex::default(), fetches: Mutex::new(fetches.iter().copied().collect()), asked: Mutex::new(0) };
    let mut opts = Opts::new("git", "push");
    opts.poll = Duration::from_millis(5);
    let got = request_secret(&be, &opts, &mut |_| {}).await.map(|s| String::from_utf8(s.to_vec()).unwrap());
    let asked = *be.asked.lock().unwrap();
    (got, asked)
}

#[tokio::test]
async fn 等密碼時網路斷一下_連回來照樣拿得到() {
    for blip in [OFFLINE, "secret_fetch HTTP 503", "secret_fetch HTTP 500 server_error"] {
        let (got, asked) = ask(60, &[Ok("pending"), Err(blip), Err(blip), Ok("pending"), Ok("answered")]).await;
        assert_eq!((got, asked), (Ok("密碼1".to_string()), 5), "{blip}");
    }
}

#[tokio::test]
async fn 後台明確拒絕就停_不一直問() {
    for refused in ["secret_fetch HTTP 404 not_found", "secret_fetch HTTP 401 unauthorized"] {
        let (got, asked) = ask(60, &[Err(refused), Ok("answered")]).await;
        assert_eq!((got, asked), (Err(Failure::Backend(refused.to_string())), 1));
    }
}

#[tokio::test]
async fn 一直連不上_過了期限就放棄並說連不上() {
    let t = Instant::now();
    let (got, asked) = ask(1, &[Err(OFFLINE)]).await;
    assert_eq!(got, Err(Failure::Backend(OFFLINE.to_string())));
    assert!(asked > 1 && t.elapsed() >= Duration::from_secs(1), "{asked} 次，{:?}", t.elapsed());
}

#[tokio::test]
async fn 密碼送到一半斷線_請本人再要一次() {
    let (got, _) = ask(60, &[Err(OFFLINE), Ok("delivered")]).await;
    assert_eq!(got.unwrap_err().to_string(), "你已經送出，但剛好斷線沒收到，請再要一次");
}
