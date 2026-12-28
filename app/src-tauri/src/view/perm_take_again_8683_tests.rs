use super::*;
use crate::handed::UNSURE;
use crate::view_poll::tests::FakeBackend;
use serde_json::json;
use std::sync::Arc;

const NOW: u64 = 1_000_000_000;
const ID: &str = "86830001-2222-4333-8444-000000000001";

struct Pc {
    dir: tempfile::TempDir,
    relay: crate::relay::Relay,
    terms: Arc<crate::launch::term::LiveTerms>,
    tracker: Tracker,
    slot: String,
}

fn relay_at(url: &str) -> crate::relay::Relay {
    crate::relay::Relay::new(url.into(), "k".into(), "W".into(), "W".into())
}

fn pc(url: &str) -> Pc {
    let dir = tempfile::tempdir().unwrap();
    let terms = Arc::new(crate::launch::term::live_for_test(dir.path()));
    let slot = window_key("小乙");
    let mut tracker = Tracker::default();
    tracker.plan(&[(slot.clone(), "a".repeat(64))], NOW);
    tracker.created(&slot, ID, NOW);
    Pc { relay: relay_at(url), dir, terms, tracker, slot }
}

impl Pc {
    async fn take(&mut self) -> bool {
        live::take_step(&self.relay, &self.terms, self.dir.path(), &mut self.tracker).await
    }
}

fn row(taken: u64, hash: &str) -> Value {
    json!({ "id": ID, "choice_n": 1, "body_hash": hash.repeat(64), "again": true, "taken_sec": taken })
}

fn told(b: &FakeBackend) -> Vec<(String, String)> {
    b.bodies("perm_req_result").iter().map(|r| (r["status"].as_str().unwrap().to_string(), r["detail"].as_str().unwrap().to_string())).collect()
}

#[tokio::test]
async fn _8683_跟後台說沒收到的要再給_同一個答案再給一次_只補原本的結果_不說沒有這個提示() {
    let b = FakeBackend::answering("perm_req_take", vec![vec![row(5, "b")], vec![row(9, "b")], vec![]]);
    let mut p = pc(&b.url);
    for _ in 0..3 {
        assert!(p.take().await);
    }
    assert_eq!(told(&b), vec![("failed".to_string(), CHANGED_TEXT.to_string()); 2]);
    assert!(b.bodies("perm_req_take").iter().all(|x| x["again"] == true));
}

#[tokio::test]
async fn _8683_按好了但結果沒送到_下次領取補送_送到就停_不再按一次() {
    let mut p = pc("http://127.0.0.1:1/relay");
    p.tracker.take(ID);
    live::result(&p.relay, p.dir.path(), &mut p.tracker.told, ID, "done", "a", "").await;
    assert!(!p.tracker.has_active() && p.tracker.waiting(), "沒有在等答案的框，但還有結果要補");
    assert!(!p.take().await);
    let b = FakeBackend::answering("perm_req_take", vec![vec![], vec![row(30, "a")], vec![]]);
    p.relay = relay_at(&b.url);
    assert!(p.take().await);
    assert_eq!(told(&b), [("done".to_string(), String::new())]);
    assert!(!p.tracker.waiting());
    assert!(p.take().await && p.take().await);
    assert_eq!(told(&b), vec![("done".to_string(), String::new()); 2], "後台又給一次就再說一次原本的結果");
}

#[tokio::test]
async fn _8683_後台說那筆結束了就不再補送_別的錯誤照補() {
    for (error, left) in [("perm_req_result HTTP 404 not_found", 0), ("perm_req_result HTTP 400 bad_request", 0), ("perm_req_result HTTP 502", 1), ("perm_req_result 連線失敗：timed out", 1)] {
        let mut t = told::Told::default();
        t.keep(ID, "done", "", NOW);
        t.answered(ID, Err(error.into()));
        assert_eq!(t.unsent().len(), left, "{error}");
        t.keep("later", "done", "", NOW + REQ_TTL_MS);
        assert!(!t.has(ID), "過期的不留");
    }
}

#[tokio::test]
async fn _8683_重開_asn_之前交出的答案不按_改成重新問一次() {
    let b = FakeBackend::answering("perm_req_take", vec![vec![row(9_000, "a")]]);
    let mut p = pc(&b.url);
    assert!(p.take().await);
    assert_eq!(told(&b), [("failed".to_string(), UNSURE.to_string())]);
    let offer = [(p.slot.clone(), "a".repeat(64))];
    assert_eq!(p.tracker.plan(&offer, NOW + 1), vec![Action::Create { name: p.slot.clone(), hash: "a".repeat(64), quiet: true }]);
}

#[tokio::test]
async fn _8683_手上沒有框但結果還沒送到_排程那層照樣領取補送() {
    // tick 是領取排程那層：take_due 時靠 waiting() 決定要不要領。只看 has_active() 的話，
    // 框都答完、只剩結果沒送到時永遠不會再領，補送就斷在這裡（take_step 本身會補也沒用）。
    let _lock = ASKED_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let b = FakeBackend::answering("perm_req_take", vec![vec![]]);
    let mut p = pc(&b.url);
    p.tracker.take(ID);
    p.tracker.told.keep(ID, "done", "", NOW);
    assert!(!p.tracker.has_active() && p.tracker.waiting(), "沒有在等答案的框，但還有結果要補");
    assert!(live::tick(&p.relay, &p.terms, p.dir.path(), &mut p.tracker, true).await, "排程那層要照樣領取");
    assert_eq!(told(&b), [("done".to_string(), String::new())], "原本的結果補送出去");
    assert_eq!(b.bodies("perm_req_take").len(), 1, "真的去領了");
    assert!(!p.tracker.waiting(), "送到就停");
}
