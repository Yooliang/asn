use super::*;
use crate::bridge::rooms::{room_uuid, Cursors};
use crate::cli::testsupport::{Fake, Req, Resp};
use std::sync::{atomic::Ordering::SeqCst, Mutex};

const ME: &str = "T~T-收件匣";
const NOW: u64 = 1_793_000_000_000;

struct Room {
    fake: Fake,
    msgs: Arc<Mutex<Vec<Value>>>,
    down: Arc<std::sync::atomic::AtomicUsize>,
}

fn say(seq: u64, body: &str, for_me: bool) -> Value {
    json!({"seq": seq, "from": "~u:x", "from_name": "訪客", "from_display_label": "訪客", "trust": "member", "relation": "other", "from_ask_cards": 5, "from_exec_cards": 2,
           "at": "2026-10-24T00:00:00Z", "body": body, "for_me": for_me})
}

fn room_with(read_seq: u64, created_at: &'static str) -> Room {
    room_of(ME, 0, read_seq, created_at)
}

fn room_of(member: &'static str, tail: u64, read_seq: u64, created_at: &'static str) -> Room {
    let msgs: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(vec![]));
    let m2 = msgs.clone();
    let down = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let d2 = down.clone();
    let fake = Fake::start(move |req: &Req, _| {
        if req.action() == "room_list" && d2.fetch_update(SeqCst, SeqCst, |n| n.checked_sub(1)).is_ok() {
            return Resp::json(500, json!({"error": "internal"}));
        }
        let all = m2.lock().unwrap();
        let last = tail.max(all.last().map(|m| m["seq"].as_u64().unwrap()).unwrap_or(0));
        match req.action().as_str() {
            "inbox" => Resp::ok(json!({"messages": []})),
            "room_list" => Resp::ok(json!({"rooms": [{"id": "g1", "name": "對帳群", "last_seq": last, "created_at": created_at, "mine": [{"member": member, "read_seq": read_seq}]}]})),
            "room_read" => {
                let n = |k: &str| req.param(k).unwrap().parse::<u64>().unwrap();
                let page: Vec<Value> = all.iter().filter(|m| m["seq"].as_u64().unwrap() > n("since")).take(n("limit") as usize).cloned().collect();
                Resp::ok(json!({"messages": page, "last_seq": last}))
            }
            _ => Resp::json(404, json!({"error": "not_found"})),
        }
    });
    Room { fake, msgs, down }
}

struct Box_ {
    _d: tempfile::TempDir,
    dir: PathBuf,
    store: InboxStore,
    read: rooms::Read,
}

fn open(d: tempfile::TempDir) -> Box_ {
    let dir = d.path().to_path_buf();
    Box_ { store: InboxStore::open(&dir).unwrap(), read: rooms::Read::load(&dir, &|_| {}), dir, _d: d }
}

async fn pull(r: &Room, b: &mut Box_) -> Result<usize, String> {
    let api = Relay::new(r.fake.url(), "k".into(), "T".into(), "T".into());
    rooms::pull(&api, &mut b.store, &mut b.read, &|_| None, NOW, &|| "2026-10-24T01:00:00.000Z".into(), &|_| {}).await
}

fn bodies(b: &Box_) -> Vec<String> {
    all_mails(&b.dir).iter().map(|m| m["body"].as_str().unwrap_or("").to_string()).collect()
}

#[tokio::test]
async fn 被點名的群組訊息存進收件匣_沒點名的不存_重開不重存() {
    let r = room_with(0, "2026-10-26T00:00:00Z");
    r.msgs.lock().unwrap().extend([say(1, "閒聊", false), say(2, "@T-收件匣 對一下帳", true)]);
    let mut b = open(tempfile::tempdir().unwrap());
    assert_eq!(pull(&r, &mut b).await, Ok(1));
    let m = &all_mails(&b.dir)[0];
    assert_eq!(m["id"], room_uuid("g1", 2, ME));
    assert_eq!((m["room"].as_str(), m["room_name"].as_str(), m["seq"].as_u64(), m["to_agent"].as_str()), (Some("g1"), Some("對帳群"), Some(2), Some("T-收件匣")));
    assert_eq!((m["relation"].as_str(), m["from_ask_cards"].as_u64(), m["created_at"].as_str()), (Some("other"), Some(5), Some("2026-10-24T00:00:00Z")));
    assert_eq!(r.fake.of("room_read")[0].param("as_agent").as_deref(), Some("T-收件匣"));
    assert_eq!(pull(&r, &mut b).await, Ok(0));
    assert_eq!(r.fake.of("room_read").len(), 1, "沒有新訊息就不讀");
    let mut again = open(b._d);
    std::fs::remove_file(again.dir.join("rooms-cursor.json")).unwrap();
    again.read.cursors = Cursors::load(&again.dir);
    assert_eq!(pull(&r, &mut again).await, Ok(0), "游標不見也不重存");
    assert_eq!(bodies(&again), ["@T-收件匣 對一下帳"]);
}

#[tokio::test]
async fn _7539_對方送出執行卡的那一則_存進收件匣時留著是哪一張卡() {
    let r = room_with(0, "2026-10-26T00:00:00Z");
    let card = json!({"id": "3a662400-0e32-490d-ae4d-0867a6161fb8", "short": "3a662400", "seq": 1, "status": "submitted"});
    let mut m = say(2, "@T-收件匣 做「存成 Excel」", true);
    m["card_request"] = card.clone();
    r.msgs.lock().unwrap().push(m);
    let mut b = open(tempfile::tempdir().unwrap());
    assert_eq!(pull(&r, &mut b).await, Ok(1));
    assert_eq!(all_mails(&b.dir)[0]["card_request"], card);
}

#[tokio::test]
async fn 離線很久_超過一頁_後面的點名也收得到() {
    let r = room_with(3, "2026-01-01T00:00:00Z");
    r.msgs.lock().unwrap().extend((1..=260).map(|n| say(n, &format!("第 {n} 則"), n == 2 || n == 4 || n == 260)));
    let mut b = open(tempfile::tempdir().unwrap());
    assert_eq!(pull(&r, &mut b).await, Ok(2));
    assert_eq!(bodies(&b), ["第 4 則", "第 260 則"], "看過的（第 2 則）不再收");
}

#[tokio::test]
async fn 第一次升級到這版_舊群組以前的點名不整批倒進來() {
    let r = room_with(0, "2026-01-01T00:00:00Z");
    r.msgs.lock().unwrap().extend((1..=40).map(|n| say(n, "舊的", true)));
    let mut b = open(tempfile::tempdir().unwrap());
    assert_eq!(pull(&r, &mut b).await, Ok(0));
    r.msgs.lock().unwrap().push(say(41, "新的", true));
    assert_eq!(pull(&r, &mut b).await, Ok(1));
    assert_eq!(bodies(&b), ["新的"]);
}

#[tokio::test]
async fn 寫不進去就停在那一則前面_修好後補收() {
    let r = room_with(0, "2026-10-26T00:00:00Z");
    r.msgs.lock().unwrap().extend([say(1, "一", false), say(2, "二", true), say(3, "三", true)]);
    let mut b = open(tempfile::tempdir().unwrap());
    std::fs::create_dir(b.dir.join(INBOX_FILE)).unwrap();
    assert!(pull(&r, &mut b).await.unwrap_err().contains("#2"));
    std::fs::remove_dir(b.dir.join(INBOX_FILE)).unwrap();
    assert_eq!(pull(&r, &mut b).await, Ok(2));
    assert_eq!(bodies(&b), ["二", "三"]);
}

#[tokio::test]
async fn 後台不給看群組時不當成收信失敗() {
    for status in [403, 404] {
        let fake = Fake::start(move |_: &Req, _| Resp::json(status, json!({"error": "forbidden"})));
        let mut b = open(tempfile::tempdir().unwrap());
        assert_eq!(pull(&Room { fake, msgs: Default::default(), down: Default::default() }, &mut b).await, Ok(0));
    }
}

#[tokio::test]
async fn 主迴圈_門鈴響就收群組_讀不到會自己再試() {
    let r = room_with(0, "2026-10-26T00:00:00Z");
    let d = tempfile::tempdir().unwrap();
    let mut cfg = InboxCfg::from_env("T", d.path(), &crate::bridge::core::Config::from_env("T", d.path().to_path_buf()));
    cfg.dir = d.path().to_path_buf();
    cfg.poll_ms = 600_000;
    cfg.backoff_ms = vec![30];
    cfg.scan = |_| vec![];
    let (wake, shutdown) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let api = Arc::new(Relay::new(r.fake.url(), "k".into(), "T".into(), "T".into()));
    let h = tokio::spawn(run_loop(api, InboxStore::open(d.path()).unwrap(), cfg, Arc::new(BridgeLog::new(None)), wake.clone(), shutdown.clone()));
    let until = |n: usize| {
        let (dir, fake) = (d.path().to_path_buf(), &r.fake);
        async move {
            for _ in 0..200 {
                if all_mails(&dir).len() == n && !fake.of("room_list").is_empty() {
                    return true;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            false
        }
    };
    assert!(until(0).await);
    r.msgs.lock().unwrap().push(say(1, "@T-收件匣 在嗎", true));
    wake.notify_one();
    assert!(until(1).await);
    r.down.store(2, SeqCst);
    r.msgs.lock().unwrap().push(say(2, "@T-收件匣 還在嗎", true));
    wake.notify_one();
    assert!(until(2).await, "後台一時讀不到，不等下一次門鈴");
    shutdown.notify_one();
    h.await.unwrap();
}

#[tokio::test]
async fn 即時連線順_收信放慢時_群組照原間隔查() {
    let r = room_with(0, "2026-10-26T00:00:00Z");
    let d = tempfile::tempdir().unwrap();
    let mut cfg = InboxCfg::from_env("T", d.path(), &crate::bridge::core::Config::from_env("T", d.path().to_path_buf()));
    cfg.dir = d.path().to_path_buf();
    cfg.poll_ms = 300;
    cfg.scan = |_| vec![];
    let shutdown = Arc::new(Notify::new());
    let api = Arc::new(Relay::new(r.fake.url(), "k".into(), "T".into(), "T".into()));
    let h = tokio::spawn(run_loop(api.clone(), InboxStore::open(d.path()).unwrap(), cfg, Arc::new(BridgeLog::new(None)), Arc::new(Notify::new()), shutdown.clone()));
    let asked = |action: &str| r.fake.of(action).len();
    assert!(tests::wait_until(|| asked("room_list") > 0).await);
    api.link.polls.set(crate::poll_pace::Health::Well, || true);
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    let mails = asked("inbox");
    r.msgs.lock().unwrap().push(say(1, "@T-收件匣 在嗎", true));
    assert!(tests::wait_until(|| all_mails(d.path()).len() == 1).await, "門鈴沒響也收得到群組點名");
    let lists = asked("room_list");
    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    assert!((1..=3).contains(&(asked("room_list") - lists)), "照原間隔查，沒有停也沒有查太密");
    assert_eq!(asked("inbox"), mails, "個人的信照舊放慢");
    shutdown.notify_one();
    h.await.unwrap();
}

#[test]
fn 自己是哪一位夥伴_從收件匣的名單讀() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(own_partner(d.path()), None);
    let id = "p_edcbbde933a1408789aa";
    let put = |workers: Value| std::fs::write(d.path().join("partner-directory.json"), json!({"version": 1, "partners": {}, "sessions": {}, "workers": workers}).to_string()).unwrap();
    put(json!([{"engine": "inbox", "worker_id": "別的", "partner_id": "p_00000000000000000000"}, {"engine": "inbox", "worker_id": "asn-inbox", "partner_id": id}]));
    assert_eq!(own_partner(d.path()).map(|p| p.to_string()).as_deref(), Some(id));
    put(json!([]));
    assert_eq!(own_partner(d.path()), None);
}

#[tokio::test]
async fn 沒有視窗名的成員_收件人留空_不滿一頁只問一次() {
    let r = room_of("T", 9, 1, "2026-10-26T00:00:00Z");
    r.msgs.lock().unwrap().extend([say(2, "@T 對一下帳", true), say(3, "閒聊", false)]);
    let mut b = open(tempfile::tempdir().unwrap());
    assert_eq!(pull(&r, &mut b).await, Ok(1));
    let m = &all_mails(&b.dir)[0];
    assert_eq!((m["id"].as_str(), &m["to_agent"]), (Some(room_uuid("g1", 2, "T").as_str()), &Value::Null));
    let reads = r.fake.of("room_read");
    assert_eq!((reads.len(), reads[0].param("as_agent")), (1, None));
    assert_eq!(pull(&r, &mut b).await, Ok(0));
    assert_eq!(r.fake.of("room_read").len(), 1);
}
