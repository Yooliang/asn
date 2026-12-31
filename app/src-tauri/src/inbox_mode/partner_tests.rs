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
    own.sync(api, std::slice::from_mut(&mut w), None, 5_000, &lg).await;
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
        ledger_home: dir.join("ledger-home"),
        inflow: Default::default(),
        poll_ms: 60_000,
        roster_ms: 10_000,
        backoff_ms: vec![30],
        roster_403_retry_ms: 3_600_000,
        legacy_env: Vec::new,
        scan: |_| vec![],
        ops: None,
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

const SID_A: &str = "aaaaaaaa-1111-2222-3333-444444444444";
const SID_B: &str = "bbbbbbbb-1111-2222-3333-444444444444";

fn sessions_with_two() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    let rows = [(201, json!({"pid": 201, "name": "家-甲", "cwd": "/home/u/proj", "status": "idle", "kind": "interactive", "entrypoint": "cli", "sessionId": SID_A})), (202, json!({"pid": 202, "name": "家-乙", "cwd": "/home/u/proj", "status": "idle", "kind": "interactive", "entrypoint": "cli", "sessionId": SID_B}))];
    for (pid, v) in rows {
        std::fs::write(d.path().join(format!("{pid}.json")), v.to_string()).unwrap();
    }
    d
}

async fn listed_round(api: &Relay, own: &mut InboxSelf, sessions: &Path) -> Vec<(String, Option<String>)> {
    let status = sessions.join("沒有status");
    let mut ws = roster_windows(ME, "inbox", sessions, &status, |_| true, 1000, None, &Default::default());
    let lg = |_: &str| {};
    own.sync(api, &mut ws, None, 5_000, &lg).await;
    ws.into_iter().map(|w| (w.name, w.partner_id.map(|id| id.to_string()))).collect()
}

fn last_sync(b: &Backend) -> Vec<(String, String)> {
    let all = b.fake.of("partner_sync");
    let last = all.last().expect("沒有做夥伴同步").json();
    last["windows"].as_array().unwrap().iter().map(|w| (w["name"].as_str().unwrap().to_string(), w["partner_id"].as_str().unwrap_or("").to_string())).collect()
}

#[tokio::test]
async fn _3447_合成的_claude_視窗列也要號_上報時每列都帶夥伴編號() {
    let d = tempfile::tempdir().unwrap();
    let sessions = sessions_with_two();
    let b = backend(true);
    let api = relay(&b.fake.url());
    let got = listed_round(&api, &mut InboxSelf::new(d.path()), sessions.path()).await;
    let names: Vec<&str> = got.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(names, vec![ME, "家-乙", "家-甲"]);
    assert!(got.iter().all(|(_, id)| id.as_deref().is_some_and(crate::relay::valid_partner_id)), "{got:?}");
    let claims = b.fake.of("partner_claim");
    assert_eq!(claims.len(), 3, "每一列都要向後台要一次正式編號");
    let mut engines: Vec<String> = claims.iter().map(|r| r.json()["engine"].as_str().unwrap_or("").to_string()).collect();
    engines.sort();
    assert_eq!(engines, vec!["claude", "claude", "inbox"]);
    let ids: Vec<String> = (0..3).map(|n| claimed_id(&b, n)).collect();
    let expect: Vec<(String, String)> = got.iter().map(|(n, id)| (n.clone(), id.clone().unwrap())).collect();
    assert_eq!(last_sync(&b), expect);
    let mut sent: Vec<String> = expect.iter().map(|(_, id)| id.clone()).collect();
    sent.sort();
    let mut want = ids;
    want.sort();
    assert_eq!(sent, want, "上報的要是後台給的正式編號");
}

#[tokio::test]
async fn _3447_重開後合成列同一位不換號_也不再要號() {
    let d = tempfile::tempdir().unwrap();
    let sessions = sessions_with_two();
    let b = backend(true);
    let api = relay(&b.fake.url());
    let first = listed_round(&api, &mut InboxSelf::new(d.path()), sessions.path()).await;
    let again = listed_round(&api, &mut InboxSelf::new(d.path()), sessions.path()).await;
    assert_eq!(again, first, "重開後同一位換了號");
    assert_eq!(b.fake.of("partner_claim").len(), 3, "重開後又向後台要了號");
}

#[tokio::test]
async fn _3447_後台不收某一列時只換那一列_併號照接班() {
    let d = tempfile::tempdir().unwrap();
    let sessions = sessions_with_two();
    let b = backend(true);
    let api = relay(&b.fake.url());
    let mut own = InboxSelf::new(d.path());
    let first = listed_round(&api, &mut own, sessions.path()).await;
    let id_of = |v: &[(String, Option<String>)], row: usize| v[row].1.clone().unwrap();
    b.refuse.lock().unwrap().push(id_of(&first, 2));
    b.replace.lock().unwrap().push((id_of(&first, 1), GONE.to_string()));
    let during = listed_round(&api, &mut own, sessions.path()).await;
    assert_ne!(id_of(&during, 2), id_of(&first, 2), "被拒絕的那一列沒有換號");
    assert_eq!(id_of(&during, 1), GONE, "併號後沒改用接班的編號");
    assert_eq!(id_of(&during, 0), id_of(&first, 0), "收件匣自己那一位不該跟著換");
    b.refuse.lock().unwrap().clear();
    let after = listed_round(&api, &mut InboxSelf::new(d.path()), sessions.path()).await;
    assert_eq!(id_of(&after, 1), GONE);
    assert_eq!(id_of(&after, 2), claimed_id(&b, 3), "換號後要拿後台給的正式編號");
    assert_eq!(id_of(&after, 0), id_of(&first, 0));
}

#[test]
fn _3447_名單上傳後整份名單都做夥伴同步_不是只有第一列() {
    let src = include_str!("../inbox_mode.rs").replace("\r\n", "\n");
    let at = src.find("async fn roster_once").unwrap();
    let body = &src[at..src[at..].find("\n}\n").map(|e| at + e).unwrap()];
    assert!(body.contains("own.sync(api, &mut listed"), "{body}");
    assert!(!body.contains("windows.first()"), "{body}");
}

fn session_row(dir: &Path, pid: u32, shown: &str, sid: Option<&str>) {
    let mut v = json!({"pid": pid, "name": shown, "cwd": "/home/u/proj", "status": "idle", "kind": "interactive", "entrypoint": "cli"});
    if let Some(sid) = sid {
        v["sessionId"] = json!(sid);
    }
    std::fs::write(dir.join(format!("{pid}.json")), v.to_string()).unwrap();
}

#[tokio::test]
async fn _3447_同一個程序換對話_編號不換() {
    let d = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let pid = std::process::id();
    let b = backend(true);
    let api = relay(&b.fake.url());
    let mut own = InboxSelf::new(d.path());
    session_row(sessions.path(), pid, "家-換對話", Some(SID_A));
    let before = listed_round(&api, &mut own, sessions.path()).await;
    session_row(sessions.path(), pid, "家-換對話", Some(SID_B));
    let after = listed_round(&api, &mut own, sessions.path()).await;
    assert_eq!(after, before, "同一個程序換了對話就換號");
    let again = listed_round(&api, &mut InboxSelf::new(d.path()), sessions.path()).await;
    assert_eq!(again, before, "重開後換過對話的同一個程序換了號");
}

#[tokio::test]
async fn _3447_沒有對話編號也查不到程序的列_這一輪不上報() {
    let d = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    session_row(sessions.path(), 99_999_999, "家-無號", None);
    let b = backend(true);
    let api = relay(&b.fake.url());
    let mut own = InboxSelf::new(d.path());
    for _ in 0..3 {
        listed_round(&api, &mut own, sessions.path()).await;
    }
    let syncs = b.fake.of("partner_sync");
    assert!(!syncs.is_empty(), "收件匣自己那一位要照常上報");
    for r in syncs {
        let names: Vec<String> = r.json()["windows"].as_array().unwrap().iter().map(|w| w["name"].as_str().unwrap_or("").to_string()).collect();
        assert_eq!(names, vec![ME.to_string()], "沒有可認鍵的列不該上報");
    }
    assert_eq!(b.fake.of("partner_claim").len(), 1, "沒有可認鍵的列不該要號");
}

fn many_rows(n: u32) -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    for i in 0..n {
        session_row(d.path(), 90_000_000 + i, &format!("家-{i:02}"), Some(&format!("{i:08x}-1111-2222-3333-444444444444")));
    }
    d
}

#[tokio::test]
async fn _3447_一輪最多要二十筆號_上報要到的那些_下一輪補完() {
    let d = tempfile::tempdir().unwrap();
    let sessions = many_rows(24);
    let b = backend(true);
    let api = relay(&b.fake.url());
    let mut own = InboxSelf::new(d.path());
    let first = listed_round(&api, &mut own, sessions.path()).await;
    assert_eq!(first.len(), 25);
    assert_eq!(b.fake.of("partner_claim").len(), 20, "一輪最多要二十筆");
    assert_eq!(last_sync(&b).len(), 20, "這一輪只上報要到正式編號的");
    listed_round(&api, &mut own, sessions.path()).await;
    assert_eq!(b.fake.of("partner_claim").len(), 25, "下一輪補完剩下的");
    assert_eq!(last_sync(&b).len(), 25);
    listed_round(&api, &mut own, sessions.path()).await;
    assert_eq!(b.fake.of("partner_claim").len(), 25, "都有號之後不再要");
}

#[tokio::test]
async fn _3447_要號第一筆失敗就停_下一輪用同一把鍵再要() {
    let d = tempfile::tempdir().unwrap();
    let sessions = sessions_with_two();
    let failed = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let once = failed.clone();
    let fake = Fake::start(move |req: &Req, _| match req.action().as_str() {
        "partner_claim" if !once.swap(true, std::sync::atomic::Ordering::SeqCst) => Resp::json(500, json!({"error": "boom"})),
        "partner_claim" => {
            let key = req.json()["claim_key"].as_str().unwrap_or("").to_string();
            Resp::ok(json!({"ok": true, "partner_id": format!("p_{}", &key[..20])}))
        }
        "partner_sync" => Resp::ok(json!({"ok": true, "partners": [], "refused": [], "dropped": []})),
        _ => Resp::json(404, json!({})),
    });
    let api = relay(&fake.url());
    let mut own = InboxSelf::new(d.path());
    listed_round(&api, &mut own, sessions.path()).await;
    let claims = fake.of("partner_claim");
    assert_eq!(claims.len(), 1, "第一筆失敗後這一輪不該再打");
    let failed_key = claims[0].json()["claim_key"].clone();
    listed_round(&api, &mut own, sessions.path()).await;
    let claims = fake.of("partner_claim");
    assert_eq!(claims.len(), 4, "下一輪三列都要");
    assert!(claims[1..].iter().any(|r| r.json()["claim_key"] == failed_key), "失敗的那筆下一輪用同一把鍵");
}

#[tokio::test]
async fn _3447_查不到啟動時間的程序換對話_算新的一位() {
    let d = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let b = backend(true);
    let api = relay(&b.fake.url());
    let mut own = InboxSelf::new(d.path());
    session_row(sessions.path(), 99_999_999, "家-查不到", Some(SID_A));
    let before = listed_round(&api, &mut own, sessions.path()).await;
    session_row(sessions.path(), 99_999_999, "家-查不到", Some(SID_B));
    let after = listed_round(&api, &mut own, sessions.path()).await;
    assert_ne!(after[1].1, before[1].1, "只有程序編號、沒有啟動時間，不能拿來認人");
    assert_eq!(b.fake.of("partner_claim").len(), 3, "新的一位要多要一次號");
}

#[tokio::test]
async fn _9240_回報的對話就是名單上那個視窗的_不寫兩次() {
    let d = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let b = backend(true);
    let api = relay(&b.fake.url());
    let mut own = InboxSelf::new(d.path());
    session_row(sessions.path(), 99_999_998, "家-同一段", Some(SID_A));
    let usage = |id: &str| Some(json!({ "session_id": id, "new_tokens": 1, "output_tokens": 1, "cache_read_tokens": 1, "sub_tokens": 0, "age_s": 0, "compact_none": true }));
    for id in [SID_A, SID_B] {
        let mut ws = roster_windows(ME, "inbox", sessions.path(), &sessions.path().join("沒有status"), |_| true, 1000, None, &Default::default());
        own.sync(&api, &mut ws, usage(id), 5_000, &|_: &str| {}).await;
    }
    let sent: Vec<serde_json::Value> = b.fake.of("partner_sync").iter().map(|r| r.json()).collect();
    let ids = |body: &serde_json::Value| body["windows"].as_array().unwrap().iter().map(|w| w["session_id"].as_str().map(str::to_string)).collect::<Vec<_>>();
    assert_eq!(ids(&sent[0]), [None, Some(SID_A.to_string())], "兩列同一段對話，後台會兩列都不收");
    assert_eq!(sent[0]["usage"][0]["session_id"], SID_A);
    assert_eq!(ids(&sent[1]), [Some(SID_B.to_string()), Some(SID_A.to_string())]);
}

#[test]
fn _9240_讀不懂回報檔只講一次_換了原因再講() {
    let d = tempfile::tempdir().unwrap();
    let mut own = InboxSelf::new(d.path());
    let told = Mutex::new(vec![]);
    let log = |l: &str| told.lock().unwrap().push(l.to_string());
    for why in [Some("壞了"), Some("壞了"), None, Some("壞了")] {
        own.unread(why.map(str::to_string), &log);
    }
    assert_eq!(told.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn _9236_別的視窗彼此同名不擋改名_跟自己撞名才擋() {
    use crate::bridge::core::Renamed;
    let d = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let b = backend(true);
    let api = relay(&b.fake.url());
    let mut own = InboxSelf::new(d.path());
    session_row(sessions.path(), 99_999_998, "撞名", Some(SID_A));
    session_row(sessions.path(), 99_999_997, "撞名", Some(SID_B));
    listed_round(&api, &mut own, sessions.path()).await;
    let asked = b.fake.of("partner_sync").len();
    assert_eq!(own.rename(&api, "撞名").await, Renamed::Taken);
    assert_eq!(b.fake.of("partner_sync").len(), asked, "後台會兩列都不收，不用問");
    assert_eq!(own.rename(&api, "小雨").await, Renamed::Done);
}
