use super::told::no_use_again;
use super::*;
use crate::launch::screen_reading::{Reading, Screen, READINGS};
use crate::partner::id::PartnerId;
use crate::view_poll::tests::FakeBackend;
use serde_json::json;
use std::cell::Cell;

const NOW: u64 = 1_000_000_000;
const ID: &str = "89300001-2222-4333-8444-000000000001";
const AGAIN: &str = "89300001-2222-4333-8444-000000000002";

fn relay_at(url: &str) -> crate::relay::Relay {
    crate::relay::Relay::new(url.into(), "k".into(), "W".into(), "W".into())
}

fn entry(hash: &str) -> Entry {
    let options = vec![crate::launch::claude_screen::ClaudeOption { n: 1, label: "Yes".into() }];
    let offer = PhoneOffer { name: "小乙".into(), text: "Do you want?".into(), complete: true, options, options_full: Vec::new(), options_typed: Vec::new(), tells_after: Vec::new(), risk: Default::default(), full_len: 0, hash: hash.into() };
    Entry { origin: Origin::Partner(format!("p_{}", "1".repeat(20)).parse::<PartnerId>().unwrap()), offer }
}

fn asked(e: &Entry, id: &str, now: u64) -> Tracker {
    let mut t = Tracker::default();
    t.plan(&[(e.key(), e.offer.hash.clone())], now);
    t.created(&e.key(), id, now);
    t
}

#[tokio::test]
async fn _8930_手機的框先建好_解讀好了才補_同一筆只送一次_重發的新一筆再送() {
    let b = FakeBackend::answering("perm_req_reading", vec![vec![]]);
    let (relay, e) = (relay_at(&b.url), entry("h1"));
    let mut t = asked(&e, ID, NOW);
    let entries = [e.clone()];
    reading::send(&relay, &mut t, &entries, |_| None).await;
    assert_eq!(b.count("perm_req_reading"), 0, "還沒解讀好就不送");
    let ready = json!({ "plain": "要不要", "options": [{ "n": 1, "plain": "要" }] });
    for _ in 0..3 {
        reading::send(&relay, &mut t, &entries, |_| Some(ready.clone())).await;
    }
    assert_eq!(b.bodies("perm_req_reading").iter().map(|x| json!([x["id"], x["hash"], x["reading"]])).collect::<Vec<_>>(), [json!([ID, "h1", ready])]);
    t.created(&e.key(), AGAIN, NOW);
    reading::send(&relay, &mut t, &[entry("h2")], |_| panic!("畫面已經換了，不拿舊的那筆來補")).await;
    reading::send(&relay, &mut t, &entries, |_| Some(ready.clone())).await;
    assert_eq!(b.bodies("perm_req_reading").last().unwrap()["id"], AGAIN);
}

#[tokio::test]
async fn _8930_送不到最多試三次_還沒建成的框不解讀() {
    let (relay, e) = (relay_at("http://127.0.0.1:1/relay"), entry("h1"));
    let mut t = asked(&e, ID, NOW);
    let asks = Cell::new(0);
    for _ in 0..6 {
        reading::send(&relay, &mut t, &[e.clone()], |_| { asks.set(asks.get() + 1); Some(json!({ "plain": "要不要", "options": [] })) }).await;
    }
    assert_eq!(asks.get(), 3);
    let mut none = Tracker::default();
    none.plan(&[(e.key(), "h1".into())], NOW);
    reading::send(&relay, &mut none, &[e], |_| panic!("手機沒有這個框")).await;
}

#[tokio::test]
async fn _8930_每輪掃完就把解讀好的補到手機_關掉就不送_後台一時出錯也試三次() {
    let _lock = ASKED_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (d, now) = (tempfile::tempdir().unwrap(), crate::auth::now_ms());
    let terms = std::sync::Arc::new(crate::launch::term::live_for_test(d.path()));
    let (b, down) = (FakeBackend::answering("perm_req_reading", vec![]), FakeBackend::answering("perm_req_take", vec![]));
    down.break_down("perm_req_reading");
    let e = entry(&"89".repeat(32));
    let screen = Screen { hash: e.offer.hash.clone(), text: e.offer.text.clone(), options: vec![(1, "Yes".into())], lang: "zh-Hant".into() };
    {
        let mut all = READINGS.lock().unwrap_or_else(|e| e.into_inner());
        assert!(all.reserve(&screen, now));
        all.finish(&screen, Some(Reading { plain: "要不要".into(), options: vec![(1, "要".into())] }));
    }
    for (on, backend, times) in [(false, &b, 0), (true, &b, 1), (true, &down, 3)] {
        crate::settings::account_security::put(d.path(), "screen_reading", on).unwrap();
        let (relay, mut t) = (relay_at(&backend.url), asked(&e, ID, now));
        for _ in 0..5 {
            live::tick(&relay, &terms, d.path(), &mut t, vec![e.clone()], false).await;
        }
        assert_eq!(backend.count("perm_req_reading"), times);
    }
    assert_eq!(b.bodies("perm_req_reading")[0], json!({ "id": ID, "hash": e.offer.hash, "reading": { "plain": "要不要", "options": [{ "n": 1, "plain": "要" }] } }));
}

#[test]
fn _8930_只有框不在了或內容不收才不再送_後台出錯和太頻繁算沒送到() {
    for (why, no_use) in [("404 not_found", true), ("400 bad_request", true), ("400 unknown_action", true), ("500 internal", false), ("503 busy", false), ("429 rate_limited", false), ("502", false)] {
        assert_eq!(no_use_again(&format!("perm_req_reading HTTP {why}")), no_use, "{why}");
    }
    assert!(!no_use_again("perm_req_reading 連線失敗：timed out"));
}
