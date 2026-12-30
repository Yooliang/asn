use super::confirm::{run_round, Round, Seen, AGAIN_AFTER_AWAY, AGAIN_AFTER_UNSENT, DIALOG_MAX};
use super::crypto::RequestKey;
use super::wire::{Backend, TTL_DEFAULT};
use crate::askpass::server::{BoxFut, ConfirmRequest, Confirmer, Verdict};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

const ID: &str = "11111111-1111-1111-1111-111111111111";
const TYPED: &str = "假的-0123";
const UNSENT_GAP: Duration = Duration::from_millis(300);
const AWAY_GAP: Duration = Duration::from_millis(600);

#[derive(Clone, Copy, PartialEq)]
enum Net {
    Good,
    Down,
    ReplyLost,
}

struct Desk {
    public: String,
    left: u64,
    net: Mutex<Net>,
    answered: Mutex<Option<Value>>,
    tries: Mutex<usize>,
}
impl Desk {
    fn new(public: String, left: u64, net: Net) -> Desk {
        Desk { public, left, net: Mutex::new(net), answered: Mutex::new(None), tries: Mutex::new(0) }
    }
    fn turn(&self, net: Net) {
        *self.net.lock().unwrap() = net;
    }
}
impl Backend for Desk {
    fn request(&self, _b: Value) -> BoxFut<'_, Result<Value, String>> {
        Box::pin(async { Err("x".to_string()) })
    }
    fn fetch(&self, _b: Value) -> BoxFut<'_, Result<Value, String>> {
        Box::pin(async { Err("x".to_string()) })
    }
    fn pending<'a>(&'a self, _t: Option<&'a str>) -> BoxFut<'a, Result<Value, String>> {
        Box::pin(async move {
            let row = json!({ "id": ID, "node": "CLOUD", "node_name": "雲端代理", "program": "git", "purpose": "x", "pub": self.public, "seconds_left": self.left });
            Ok(if self.answered.lock().unwrap().is_none() { json!({ "requests": [row] }) } else { json!({ "requests": [] }) })
        })
    }
    fn reply<'a>(&'a self, b: Value, _t: Option<&'a str>) -> BoxFut<'a, Result<Value, String>> {
        Box::pin(async move {
            *self.tries.lock().unwrap() += 1;
            let net = *self.net.lock().unwrap();
            if net != Net::Down {
                *self.answered.lock().unwrap() = Some(b);
            }
            if net != Net::Good {
                return Err("secret_reply 連線失敗：讀回應中斷".to_string());
            }
            Ok(json!({ "ok": true }))
        })
    }
}

#[derive(Default)]
struct Person {
    does: Mutex<VecDeque<Verdict>>,
    told: Mutex<Vec<bool>>,
}
impl Person {
    fn who(does: Vec<Verdict>) -> Person {
        Person { does: Mutex::new(does.into()), told: Mutex::default() }
    }
    fn told(&self) -> Vec<bool> {
        self.told.lock().unwrap().clone()
    }
}
impl Confirmer for Person {
    fn ask(&self, r: ConfirmRequest) -> BoxFut<'_, Verdict> {
        Box::pin(async move {
            self.told.lock().unwrap().push(r.again);
            self.does.lock().unwrap().pop_front().expect("多問了一次")
        })
    }
}

fn typed() -> Verdict {
    Verdict::Secret(Zeroizing::new(TYPED.to_string()))
}
fn seen() -> Seen {
    Seen::with_gaps(UNSENT_GAP, AWAY_GAP)
}
async fn round(be: &Desk, who: &Person, seen: &Seen) -> Round {
    run_round(be, Some("T"), who, seen).await.unwrap()
}

#[tokio::test]
async fn _8527_按確定時斷線_隔一段再問一次並說剛才沒送出去_這次原樣送到() {
    let key = RequestKey::generate().unwrap();
    let be = Desk::new(key.public_b64(), 180, Net::Down);
    let who = Person::who(vec![typed(), typed()]);
    let seen = seen();
    assert_eq!(round(&be, &who, &seen).await.failed, 1);
    be.turn(Net::Good);
    assert_eq!(round(&be, &who, &seen).await.shown, 0, "剛關掉不能馬上又跳");
    tokio::time::sleep(UNSENT_GAP).await;
    assert_eq!(round(&be, &who, &seen).await.sent, 1);
    assert_eq!(who.told(), [false, true]);
    let body = be.answered.lock().unwrap().clone().unwrap();
    assert_eq!(&**key.open(ID, body["cipher"].as_str().unwrap()).unwrap(), TYPED.as_bytes());
    tokio::time::sleep(UNSENT_GAP).await;
    let last = round(&be, &who, &seen).await;
    assert_eq!((last.shown, last.none), (0, true), "送到了就不再問，後台也沒有待辦了");
}

#[tokio::test]
async fn _8527_後台收到了只是回應斷掉_不再問() {
    let be = Desk::new(RequestKey::generate().unwrap().public_b64(), 180, Net::ReplyLost);
    let who = Person::who(vec![typed()]);
    let seen = seen();
    round(&be, &who, &seen).await;
    tokio::time::sleep(AWAY_GAP).await;
    assert_eq!(round(&be, &who, &seen).await.shown, 0);
    assert!(tokio::time::timeout(AWAY_GAP, seen.until_again()).await.is_err(), "沒有要再問的就不用叫醒");
}

#[tokio::test]
async fn _8527_人不在視窗自己關掉_還在等就再問_字照平常() {
    let be = Desk::new("B".repeat(43), 180, Net::Good);
    let who = Person::who(vec![Verdict::TimedOut, Verdict::TimedOut, Verdict::Cancelled]);
    let seen = seen();
    round(&be, &who, &seen).await;
    tokio::time::sleep(UNSENT_GAP).await;
    assert_eq!(round(&be, &who, &seen).await.shown, 0, "人不在的隔久一點");
    for _ in 0..2 {
        tokio::time::sleep(AWAY_GAP).await;
        assert_eq!(round(&be, &who, &seen).await.shown, 1);
    }
    assert_eq!(who.told(), [false, false, false]);
}

#[tokio::test]
async fn _8527_按取消或拒絕的不再問_沒送到也一樣() {
    for net in [Net::Down, Net::ReplyLost] {
        for no in [Verdict::Cancelled, Verdict::Deny] {
            let be = Desk::new("B".repeat(43), 180, net);
            let who = Person::who(vec![no]);
            let seen = seen();
            round(&be, &who, &seen).await;
            tokio::time::sleep(AWAY_GAP).await;
            assert_eq!(round(&be, &who, &seen).await.shown, 0);
        }
    }
}

#[tokio::test]
async fn _8527_空的就按確定_沒送出去_也會再問() {
    let be = Desk::new("B".repeat(43), 180, Net::Good);
    let who = Person::who(vec![Verdict::Secret(Zeroizing::new(String::new())), Verdict::Cancelled]);
    let seen = seen();
    round(&be, &who, &seen).await;
    assert_eq!(*be.tries.lock().unwrap(), 0);
    tokio::time::sleep(UNSENT_GAP).await;
    round(&be, &who, &seen).await;
    assert_eq!(who.told(), [false, true]);
}

#[tokio::test]
async fn _8527_後台期限快到了就不再問() {
    let be = Desk::new("B".repeat(43), 1, Net::Good);
    let who = Person::who(vec![Verdict::TimedOut]);
    let seen = Seen::with_gaps(Duration::from_millis(500), Duration::from_millis(600));
    round(&be, &who, &seen).await;
    tokio::time::sleep(Duration::from_millis(650)).await;
    assert_eq!(round(&be, &who, &seen).await.shown, 0);
}

#[tokio::test]
async fn _8527_時間到自己醒來再查_一直查不到也不連打_過了期限就停() {
    let be = Desk::new("B".repeat(43), 3, Net::Good);
    let who = Person::who(vec![Verdict::TimedOut]);
    let seen = seen();
    let start = Instant::now();
    round(&be, &who, &seen).await;
    tokio::time::timeout(Duration::from_millis(2500), seen.until_again()).await.expect("到了再問的時間要自己醒來");
    let first = start.elapsed();
    assert!(first >= UNSENT_GAP && first < Duration::from_millis(2500), "{first:?}");
    let mut woke = 0;
    while tokio::time::timeout(Duration::from_millis(1200), seen.until_again()).await.is_ok() {
        woke += 1;
        assert!(woke <= 3000 / UNSENT_GAP.as_millis(), "斷線時不能連打後台，期限到了要停");
    }
    assert!(woke > 0);
}

#[test]
fn _8527_預設三分鐘的請求_人不在的那次關掉後還來得及再問一次() {
    let closes = DIALOG_MAX + Duration::from_secs(5);
    assert!(closes + AGAIN_AFTER_AWAY + AGAIN_AFTER_UNSENT <= Duration::from_secs(TTL_DEFAULT));
    assert!(AGAIN_AFTER_UNSENT >= Duration::from_secs(5) && AGAIN_AFTER_AWAY > AGAIN_AFTER_UNSENT);
}
