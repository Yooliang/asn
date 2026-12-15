use super::confirm::{run_round_every, Seen};
use super::wire::Backend;
use crate::askpass::server::{BoxFut, ConfirmRequest, Confirmer, Verdict};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

const ID: &str = "11111111-1111-1111-1111-111111111111";

struct Listed {
    shown_for: usize,
    asked: AtomicUsize,
    replies: AtomicUsize,
    broken: AtomicBool,
    odd: AtomicBool,
    torn: AtomicBool,
}
impl Listed {
    fn new(shown_for: usize) -> Listed {
        Listed { shown_for, asked: AtomicUsize::new(0), replies: AtomicUsize::new(0), broken: AtomicBool::new(false), odd: AtomicBool::new(false), torn: AtomicBool::new(false) }
    }
}
impl Backend for Listed {
    fn request(&self, _b: Value) -> BoxFut<'_, Result<Value, String>> {
        Box::pin(async { Err("x".to_string()) })
    }
    fn fetch(&self, _b: Value) -> BoxFut<'_, Result<Value, String>> {
        Box::pin(async { Err("x".to_string()) })
    }
    fn pending<'a>(&'a self, _t: Option<&'a str>) -> BoxFut<'a, Result<Value, String>> {
        Box::pin(async move {
            let n = self.asked.fetch_add(1, Ordering::SeqCst);
            if n > 0 && self.broken.load(Ordering::SeqCst) {
                return Err("HTTP 503".to_string());
            }
            if n > 0 && self.odd.load(Ordering::SeqCst) {
                return Ok(json!({ "error": "x" }));
            }
            if n > 0 && self.torn.load(Ordering::SeqCst) {
                return Ok(json!({ "requests": [{ "id": ID }] }));
            }
            let one = json!({ "id": ID, "node": "CLOUD", "node_name": "雲端代理", "program": "asn-cli", "purpose": "x", "pub": "B".repeat(43), "seconds_left": 600 });
            Ok(if n < self.shown_for { json!({ "requests": [one] }) } else { json!({ "requests": [] }) })
        })
    }
    fn reply<'a>(&'a self, _b: Value, _t: Option<&'a str>) -> BoxFut<'a, Result<Value, String>> {
        Box::pin(async move {
            self.replies.fetch_add(1, Ordering::SeqCst);
            Ok(json!({ "ok": true }))
        })
    }
}

struct Closed(Arc<AtomicBool>);
impl Drop for Closed {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

struct Hang(Arc<AtomicBool>);
impl Confirmer for Hang {
    fn ask(&self, _req: ConfirmRequest) -> BoxFut<'_, Verdict> {
        let guard = Closed(self.0.clone());
        Box::pin(async move {
            let _guard = guard;
            std::future::pending::<Verdict>().await
        })
    }
}

#[tokio::test]
async fn 確認窗開著時別台答了_關窗且不送任何東西() {
    let be = Listed::new(2);
    let closed = Arc::new(AtomicBool::new(false));
    let conf = Hang(closed.clone());
    let r = tokio::time::timeout(Duration::from_secs(10), run_round_every(&be, Some("T"), &conf, &Seen::default(), Duration::from_millis(20))).await;
    let r = r.expect("別台答了之後要馬上收掉確認窗，不能等到逾時").unwrap();
    assert_eq!((r.shown, r.gone, r.sent, r.denied, r.failed), (1, 1, 0, 0, 0));
    assert!(closed.load(Ordering::SeqCst), "確認窗要被收掉");
    assert_eq!(be.replies.load(Ordering::SeqCst), 0, "別台答過的不能再回覆一次");
}

#[tokio::test]
async fn 這筆還在清單上或查不到清單_確認窗不關() {
    for (broken, odd, torn) in [(false, false, false), (true, false, false), (false, true, false), (false, false, true)] {
        let be = Listed::new(usize::MAX);
        be.broken.store(broken, Ordering::SeqCst);
        be.odd.store(odd, Ordering::SeqCst);
        be.torn.store(torn, Ordering::SeqCst);
        let closed = Arc::new(AtomicBool::new(false));
        let conf = Hang(closed.clone());
        let r = tokio::time::timeout(Duration::from_millis(300), run_round_every(&be, Some("T"), &conf, &Seen::default(), Duration::from_millis(20))).await;
        assert!(r.is_err(), "清單上還有這筆（broken={broken}, odd={odd}, torn={torn}）時確認窗要一直開著");
        assert!(be.asked.load(Ordering::SeqCst) > 2, "確認窗開著時要一直回頭看清單");
        assert_eq!(be.replies.load(Ordering::SeqCst), 0);
    }
}

#[test]
fn 正式間隔不超過十秒() {
    assert!(super::confirm::GONE_POLL <= Duration::from_secs(10));
}
