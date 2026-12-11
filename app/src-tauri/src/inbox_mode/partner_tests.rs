use super::*;
use crate::cli::testsupport::{Fake, Req, Resp};
use std::sync::Mutex;

const ME: &str = "T-收件匣";
const GONE: &str = "p_99999999999999999999";

struct Backend {
    fake: Fake,
    refuse: Arc<Mutex<Vec<String>>>,
    replace: Arc<Mutex<Vec<(String, String)>>>,
}

fn backend(with_claim: bool) -> Backend {
    let refuse: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(vec![]));
    let replace: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(vec![]));
    let (refuse_in, replace_in) = (refuse.clone(), replace.clone());
    let fake = Fake::start(move |req: &Req, _| match req.action().as_str() {
        "inbox" => Resp::ok(json!({"messages": []})),
        "ack" | "roster" => Resp::ok(json!({"ok": true})),
        "partner_claim" if with_claim => {
            let key = req.json()["claim_key"].as_str().unwrap_or("").to_string();
            Resp::ok(json!({"ok": true, "partner_id": format!("p_{}", &key[..20])}))
        }
        "partner_sync" => {
            let body = req.json();
            let mut partners = vec![];
            let mut refused = vec![];
            for w in body["windows"].as_array().cloned().unwrap_or_default() {
                let id = w["partner_id"].as_str().unwrap_or("").to_string();
                if id.is_empty() {
                    continue;
                }
                if refuse_in.lock().unwrap().contains(&id) {
                    refused.push(id);
                    continue;
                }
                let moved = replace_in.lock().unwrap().iter().find(|(from, _)| *from == id).map(|(_, to)| to.clone());
                match moved {
                    Some(to) => partners.push(json!({"name": w["name"], "partner_id": to, "replaced": id})),
                    None => partners.push(json!({"name": w["name"], "partner_id": id})),
                }
            }
            Resp::ok(json!({"ok": true, "partners": partners, "refused": refused, "dropped": []}))
        }
        _ => Resp::json(404, json!({})),
    });
    Backend { fake, refuse, replace }
}

fn relay(url: &str) -> Relay {
    Relay::new(url.to_string(), "fake-key".into(), "T".into(), "T".into())
}

fn me() -> Window {
    let mut w = Window::claude(ME, Some("idle".into()), "", 0, 1000, None);
    w.engine = "inbox".into();
    w
}

async fn round(api: &Relay, own: &mut InboxSelf) -> Option<String> {
    let mut w = me();
    let lg = |_: &str| {};
    own.sync_self(api, &mut w, 5_000, &lg).await;
    w.partner_id.map(|id| id.to_string())
}

fn sent_ids(b: &Backend) -> Vec<String> {
    b.fake.of("partner_sync").iter().map(|r| r.json()["windows"][0]["partner_id"].as_str().unwrap_or("").to_string()).collect()
}

fn claimed_id(b: &Backend, n: usize) -> String {
    let key = b.fake.of("partner_claim")[n].json()["claim_key"].as_str().unwrap().to_string();
    format!("p_{}", &key[..20])
}

fn cfg_for(dir: &Path) -> InboxCfg {
    InboxCfg {
        name: ME.into(),
        engine: "inbox".into(),
        dir: dir.to_path_buf(),
        sessions_dir: dir.join("沒有sessions").into(),
        status_dir: dir.join("沒有status"),
        poll_ms: 60_000,
        roster_ms: 10_000,
        backoff_ms: vec![30],
        roster_403_retry_ms: 3_600_000,
        legacy_env: Vec::new,
        scan: |_| vec![],
    }
}

async fn wait_until(mut f: impl FnMut() -> bool) -> bool {
    for _ in 0..200 {
        if f() {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    false
}

#[tokio::test]
async fn _2666_收件匣上傳名單後自己那列帶夥伴編號() {
    let d = tempfile::tempdir().unwrap();
    let b = backend(true);
    let store = InboxStore::open(d.path()).unwrap();
    let (wake, shutdown) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let h = tokio::spawn(run_loop(Arc::new(relay(&b.fake.url())), store, cfg_for(d.path()), Arc::new(BridgeLog::new(None)), wake, shutdown.clone()));
    assert!(wait_until(|| !b.fake.of("partner_sync").is_empty()).await, "名單上傳後沒有做夥伴同步");
    shutdown.notify_one();
    tokio::time::timeout(std::time::Duration::from_secs(3), h).await.unwrap().unwrap();
    let sync = b.fake.of("partner_sync")[0].json();
    assert_eq!(sync["windows"][0]["name"], ME, "{sync}");
    assert_eq!(sync["windows"][0]["engine"], "inbox", "{sync}");
    assert_eq!(sync["windows"][0]["partner_id"], claimed_id(&b, 0), "{sync}");
    assert!(crate::relay::valid_partner_id(sync["windows"][0]["partner_id"].as_str().unwrap()));
    assert_eq!(b.fake.of("partner_claim")[0].json()["engine"], "inbox");
}

#[tokio::test]
async fn _2666_重開後編號不變_不再向後台要號() {
    let d = tempfile::tempdir().unwrap();
    let b = backend(true);
    let api = relay(&b.fake.url());
    let first = round(&api, &mut InboxSelf::new(d.path())).await.unwrap();
    assert_eq!(first, claimed_id(&b, 0));
    let again = round(&api, &mut InboxSelf::new(d.path())).await.unwrap();
    assert_eq!(again, first, "重開後同一位換了號");
    assert_eq!(b.fake.of("partner_claim").len(), 1, "重開後又向後台要了一次號");
    assert_eq!(sent_ids(&b), vec![first.clone(), first]);
}

#[tokio::test]
async fn _2666_後台不收這個編號時換新編號_再向後台要正式編號() {
    let d = tempfile::tempdir().unwrap();
    let b = backend(true);
    let api = relay(&b.fake.url());
    let mut own = InboxSelf::new(d.path());
    let first = round(&api, &mut own).await.unwrap();
    b.refuse.lock().unwrap().push(first.clone());
    let during = round(&api, &mut own).await.unwrap();
    assert_ne!(during, first, "被拒絕後沒有換號");
    b.refuse.lock().unwrap().clear();
    let after = round(&api, &mut own).await.unwrap();
    assert_ne!(after, first);
    assert_eq!(after, claimed_id(&b, 1), "換號後要拿後台給的正式編號");
    assert_eq!(b.fake.of("partner_claim").len(), 2);
    assert_ne!(b.fake.of("partner_claim")[0].json()["claim_key"], b.fake.of("partner_claim")[1].json()["claim_key"], "換號要換一把新的要號鍵");
    assert_eq!(sent_ids(&b), vec![first.clone(), first, after]);
}

#[tokio::test]
async fn _2666_後台併號時改用接班的編號() {
    let d = tempfile::tempdir().unwrap();
    let b = backend(true);
    let api = relay(&b.fake.url());
    let mut own = InboxSelf::new(d.path());
    let first = round(&api, &mut own).await.unwrap();
    b.replace.lock().unwrap().push((first.clone(), GONE.to_string()));
    round(&api, &mut own).await.unwrap();
    let after = round(&api, &mut InboxSelf::new(d.path())).await.unwrap();
    assert_eq!(after, GONE, "重開後沒有用併號後的編號");
    assert_eq!(b.fake.of("partner_claim").len(), 1);
}

#[tokio::test]
async fn _2666_後台沒有要號動作時不報編號也不重打() {
    let d = tempfile::tempdir().unwrap();
    let b = backend(false);
    let api = relay(&b.fake.url());
    let mut own = InboxSelf::new(d.path());
    round(&api, &mut own).await.unwrap();
    round(&api, &mut own).await.unwrap();
    assert_eq!(b.fake.of("partner_claim").len(), 1, "404 之後不該一直打 partner_claim");
    assert!(b.fake.of("partner_sync").is_empty(), "還沒有正式編號不該上報");
}
