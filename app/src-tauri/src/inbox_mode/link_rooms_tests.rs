use super::*;
use crate::bell::{BellKind, Ring};
use crate::cli::testsupport::{Fake, Req, Resp};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::time::Duration;

const A: &str = "aaaaaaaa-0000-0000-0000-000000000001";
const LONG: u64 = 600_000;

fn ring(kind: &str) -> Ring {
    Ring::Bell(BellKind::Scoped(kind.into()))
}

fn mail_frame() -> Value {
    json!({"v": 1, "t": "msg", "seq": 1, "kind": "mail", "fmt": 1, "a": "inbox", "b": {"messages": [{"id": A, "from_node": "W", "from_agent": "W-甲", "body": "直接來的信"}]}})
}

struct Down {
    mail: AtomicBool,
    list: AtomicBool,
    first_room: AtomicBool,
}

struct Rig {
    fake: Fake,
    down: Arc<Down>,
    said: Arc<AtomicBool>,
    dir: tempfile::TempDir,
    inflow: Arc<link::Inflow>,
    task: crate::rt::JoinHandle<()>,
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Rig {
    fn start(backoff_ms: u64, set: impl FnOnce(&Down)) -> Rig {
        let down = Arc::new(Down { mail: AtomicBool::new(false), list: AtomicBool::new(false), first_room: AtomicBool::new(false) });
        set(&down);
        let said = Arc::new(AtomicBool::new(false));
        let (d, s) = (down.clone(), said.clone());
        let fake = Fake::start(move |req: &Req, _| {
            let broken = || Resp::json(500, json!({"error": "internal"}));
            let last = 1 + u64::from(s.load(SeqCst));
            let room = |id: &str| json!({"id": id, "name": id, "last_seq": last, "created_at": "2026-01-01T00:00:00Z", "mine": [{"member": "T~T-收件匣", "read_seq": 1}]});
            match req.action().as_str() {
                "inbox" if d.mail.load(SeqCst) => broken(),
                "room_list" if d.list.load(SeqCst) => broken(),
                "room_read" if d.first_room.load(SeqCst) && req.param("room").as_deref() == Some("g1") => broken(),
                "inbox" => Resp::ok(json!({"messages": []})),
                "ack" => Resp::ok(json!({"acked": 1})),
                "room_list" => Resp::ok(json!({"rooms": [room("g1"), room("g2")]})),
                "room_read" => Resp::ok(json!({"messages": [{"seq": 2, "from": "~u:x", "from_name": "訪客", "at": "2026-12-24T00:00:00Z", "body": format!("{} 的點名", req.param("room").unwrap()), "for_me": true}], "last_seq": last})),
                _ => Resp::ok(json!({"ok": true})),
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let mut cfg = InboxCfg::from_env("T", dir.path(), &crate::bridge::core::Config::from_env("T", dir.path().to_path_buf()));
        cfg.dir = dir.path().to_path_buf();
        cfg.poll_ms = LONG;
        cfg.roster_ms = LONG;
        cfg.backoff_ms = vec![backoff_ms];
        cfg.scan = |_| vec![];
        let inflow = cfg.inflow.clone();
        let api = Arc::new(Relay::new(fake.url(), "k".into(), "T".into(), "T".into()));
        let task = crate::rt::spawn(run_loop(api, InboxStore::open(dir.path()).unwrap(), cfg, Arc::new(BridgeLog::new(None)), Arc::new(Notify::new()), Arc::new(Notify::new())));
        Rig { fake, down, said, dir, inflow, task }
    }

    async fn started(&self) {
        assert!(tests::wait_until(|| self.asked("room_list") == 1).await, "啟動先收一次");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    fn asked(&self, action: &str) -> usize {
        self.fake.of(action).len()
    }

    fn stored(&self) -> Vec<String> {
        all_mails(self.dir.path()).iter().map(|m| m["body"].as_str().unwrap_or("").to_string()).collect()
    }

    async fn host_is(&self, want: &str) -> bool {
        tests::wait_until(|| std::fs::read_to_string(self.dir.path().join(host_state::HOST_FILE)).is_ok_and(|s| s.split(' ').nth(1) == Some(want))).await
    }

    async fn stores(&self, want: &[&str]) -> bool {
        tests::wait_until(|| self.stored() == want).await
    }
}

#[tokio::test]
async fn 連線說群組有新訊息_馬上去收_不等輪詢() {
    let r = Rig::start(LONG, |_| {});
    r.started().await;
    r.said.store(true, SeqCst);
    r.inflow.arrive(&ring("room"), &json!({"v": 1, "t": "bell", "kind": "room"}));
    assert!(r.stores(&["g1 的點名", "g2 的點名"]).await, "{:?}", r.stored());
}

#[tokio::test]
async fn 群組讀不到_連線帶來的信照樣馬上存() {
    let r = Rig::start(LONG, |d| d.list.store(true, SeqCst));
    r.started().await;
    r.inflow.arrive(&ring("mail"), &mail_frame());
    assert!(r.stores(&["直接來的信"]).await, "群組還在等重試，信不必一起等");
    assert!(tests::wait_until(|| r.asked("ack") == 1).await, "存好才回收據");
    assert_eq!(r.asked("inbox"), 1, "沒有多拉一次");
}

#[tokio::test]
async fn 群組讀不到_中間信存好了_群組仍會自己再試_不連信一起重拉() {
    let r = Rig::start(900, |d| d.list.store(true, SeqCst));
    r.started().await;
    r.inflow.arrive(&ring("mail"), &mail_frame());
    r.said.store(true, SeqCst);
    r.down.list.store(false, SeqCst);
    assert!(r.stores(&["直接來的信", "g1 的點名", "g2 的點名"]).await, "{:?}", r.stored());
    assert_eq!(r.asked("inbox"), 1, "只有群組要重試");
}

#[tokio::test]
async fn 信拉不到_只重試信_不連群組一起重問() {
    let r = Rig::start(300, |d| d.mail.store(true, SeqCst));
    r.started().await;
    assert!(tests::wait_until(|| r.asked("inbox") >= 3).await, "信會自己再試");
    assert_eq!(r.asked("room_list"), 1);
}

#[tokio::test]
async fn 一個群組讀不到_後面的群組照收_壞的那個稍後補收() {
    let r = Rig::start(900, |d| d.first_room.store(true, SeqCst));
    r.started().await;
    r.said.store(true, SeqCst);
    r.inflow.arrive(&ring("room"), &json!({"v": 1, "t": "bell", "kind": "room"}));
    assert!(r.stores(&["g2 的點名"]).await, "{:?}", r.stored());
    r.down.first_room.store(false, SeqCst);
    assert!(r.stores(&["g2 的點名", "g1 的點名"]).await, "{:?}", r.stored());
}

#[tokio::test]
async fn 主機狀況只看信收不收得到_群組讀不到不算_連線叫去收和自己重試都會記() {
    let r = Rig::start(LONG, |d| d.list.store(true, SeqCst));
    r.started().await;
    assert!(r.host_is("ok").await, "群組讀不到不算");
    r.down.mail.store(true, SeqCst);
    r.inflow.arrive(&ring("mail"), &json!({"v": 1, "t": "bell", "kind": "mail"}));
    assert!(r.host_is("other").await, "連線叫去收也要記");
    let r = Rig::start(300, |d| d.mail.store(true, SeqCst));
    assert!(r.host_is("other").await);
    r.down.mail.store(false, SeqCst);
    assert!(r.host_is("ok").await, "自己重試收到就清掉");
}
