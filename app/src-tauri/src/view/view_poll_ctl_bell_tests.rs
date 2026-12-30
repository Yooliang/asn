use super::*;
use crate::link_run_tests::cmd::{wake_by, Way};
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Default)]
struct Seen {
    logs: Mutex<Vec<String>>,
    ctls: AtomicUsize,
    frames: AtomicUsize,
}

impl Seen {
    fn ended(&self) -> Vec<String> {
        self.logs.lock().unwrap().iter().filter(|l| l.contains(": end ")).cloned().collect()
    }
}

struct StreamPort {
    relay: Arc<Relay>,
    rt: tokio::runtime::Handle,
    id: String,
    seen: Arc<Seen>,
}

impl view_stream::TPort for StreamPort {
    fn window_ok(&mut self) -> bool {
        true
    }
    fn window_gone(&mut self) -> bool {
        false
    }
    fn notify(&mut self) -> Result<(), String> {
        Ok(())
    }
    fn set_watching(&mut self, _on: bool) {}
    fn frame(&mut self) -> Result<view_stream::Frame, String> {
        self.seen.frames.fetch_add(1, Ordering::SeqCst);
        Ok(view_stream::Frame { text: "阿明的畫面".into(), cursor_x: 0, cursor_y: 0, cols: 80, rows: 24, ack: None, keys_dropped: None })
    }
    fn ctl(&mut self) -> Result<view_stream::Ctl, String> {
        self.seen.ctls.fetch_add(1, Ordering::SeqCst);
        let v = self.rt.block_on(self.relay.api("term_view_pending", Some(json!({}))))?;
        let active = v.get("active").and_then(Value::as_array).ok_or("後台回的資料不對")?;
        Ok(view_stream::ctl_from_active(active, &self.id))
    }
    fn send(&mut self, _wire: &str) -> Result<(), String> {
        Ok(())
    }
    fn stop_requested(&mut self) -> bool {
        false
    }
    fn allowed(&mut self) -> bool {
        true
    }
    fn now_ms(&mut self) -> u64 {
        auth::now_ms()
    }
    fn sleep_ms(&mut self, ms: u64) {
        std::thread::sleep(Duration::from_millis(ms.min(20)));
    }
    fn log(&mut self, line: &str) {
        self.seen.logs.lock().unwrap().push(line.to_string());
    }
}

struct StreamHost {
    relay: Arc<Relay>,
    rt: tokio::runtime::Handle,
    seen: Arc<Seen>,
}

impl ViewPollHost for StreamHost {
    type Port = StreamPort;
    fn log_line(&self, _line: &str) {}
    fn view_net_url(&self) -> Option<String> {
        None
    }
    fn who_label(&self, _known: &device_id::KnownPeers, d_node: &str, _dev_label: &str, _from_pub: &str, _tofu: device_id::Tofu) -> String {
        format!("誰-{d_node}")
    }
    fn make_port(&self, a: PortArgs) -> StreamPort {
        StreamPort { relay: self.relay.clone(), rt: self.rt.clone(), id: a.id, seen: self.seen.clone() }
    }
    fn load_key(&self, dir: &std::path::Path) -> Result<device_id::DeviceKey, String> {
        device_id::load_or_create(dir, &auth::PlainFile)
    }
}

struct Streaming {
    backend: FakeBackend,
    seen: Arc<Seen>,
    wake: Arc<tokio::sync::Notify>,
    task: tokio::task::JoinHandle<()>,
    _dirs: (tempfile::TempDir, tempfile::TempDir),
}

impl Streaming {
    fn ctls(&self) -> usize {
        self.seen.ctls.load(Ordering::SeqCst)
    }
    fn frames(&self) -> usize {
        self.seen.frames.load(Ordering::SeqCst)
    }
}

async fn streaming() -> Streaming {
    let (dd, d) = d_key();
    let backend = FakeBackend::start(vec![vec![request(&d, Scope::View)]]);
    backend.set_active(vec![json!({ "id": ID, "scope": "view", "status": "watching", "viewer_stale": false })]);
    let dir = tempfile::tempdir().unwrap();
    crate::settings::account_security::put(dir.path(), "remote_launch", true).unwrap();
    let relay = Arc::new(Relay::new(backend.url.clone(), "k".into(), "t".into(), "w".into()));
    let seen = Arc::new(Seen::default());
    let host = Arc::new(StreamHost { relay: relay.clone(), rt: tokio::runtime::Handle::current(), seen: seen.clone() });
    let wake = Arc::new(tokio::sync::Notify::new());
    let task = tokio::spawn(run_view_poller(host, relay, dir.path().to_path_buf(), "t".into(), wake.clone(), |_| Ok(())));
    let s = Streaming { backend, seen, wake, task, _dirs: (dd, dir) };
    s.wake.notify_one();
    until("接受並開始串流、第一次查控制狀態", || s.backend.count("term_view_accept") == 1 && s.ctls() == 1).await;
    s
}

async fn settle() {
    tokio::time::sleep(Duration::from_millis(300)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn _8672_看畫面門鈴到_這筆觀看還在就只多查一次照常串流_後台已結束就當輪停且不另外回報() {
    for way in Way::BOTH {
        let s = streaming().await;
        let _bell = wake_by(way, "view_req", s.wake.clone()).await;
        until("門鈴到就查一次控制狀態", || s.ctls() == 2).await;
        settle().await;
        assert_eq!(s.ctls(), 2, "{way:?} 一聲門鈴只多查一次");
        assert!(s.seen.ended().is_empty(), "{way:?} 觀看還在，不能停：{:?}", s.seen.ended());
        s.backend.set_active(vec![]);
        let _bell2 = wake_by(way, "view_req", s.wake.clone()).await;
        until("後台已結束，門鈴到當輪停", || !s.seen.ended().is_empty()).await;
        assert_eq!(s.ctls(), 3, "{way:?}");
        assert!(s.seen.ended().iter().all(|l| l.contains("end gone")), "{way:?} {:?}", s.seen.ended());
        settle().await;
        assert_eq!(s.backend.count("term_view_stop"), 0, "{way:?} 後台已經結束這筆，不再回報");
        s.task.abort();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn _8672_帳號停用後控制狀態被後台拒絕_門鈴到當輪停_連不上或不是後台的回應照常串流() {
    for refused in [r#"{"error":"unauthorized","reason":"unknown"}"#, r#"{"error":"unauthorized","reason":"unknown","code":"tenant_inactive"}"#] {
        stops_when_refused(refused).await;
    }
}

async fn stops_when_refused(refused: &'static str) {
    let s = streaming().await;
    for (code, body) in [("500 Internal Server Error", r#"{"error":"internal"}"#), ("401 Unauthorized", "<html>proxy</html>")] {
        s.backend.set_pending_reply(Some((code, body)));
        let before = s.ctls();
        s.wake.notify_one();
        until("門鈴到就查一次控制狀態", || s.ctls() == before + 1).await;
        settle().await;
        assert!(s.seen.ended().is_empty(), "{code} {body} 不能當成已結束：{:?}", s.seen.ended());
    }
    s.backend.set_pending_reply(Some(("401 Unauthorized", refused)));
    s.wake.notify_one();
    until("控制狀態被拒，當輪停", || !s.seen.ended().is_empty()).await;
    assert!(s.seen.ended().iter().all(|l| l.contains("end ctl_refused")), "{:?}", s.seen.ended());
    settle().await;
    assert_eq!(s.backend.count("term_view_stop"), 0, "後台不收這台的呼叫，不再回報");
    s.task.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn _8726_看的那方暫停_繼續_結束後門鈴到_被看的電腦當輪照新狀態停送_恢復_收掉() {
    let row = |status: &str| vec![json!({ "id": ID, "scope": "view", "status": status, "viewer_stale": false })];
    for way in Way::BOTH {
        let s = streaming().await;
        until("開始送畫面", || s.frames() > 0).await;
        s.backend.set_active(row("paused"));
        let _pause = wake_by(way, "view_req", s.wake.clone()).await;
        until("門鈴到就查一次控制狀態", || s.ctls() == 2).await;
        settle().await;
        let held = s.frames();
        settle().await;
        assert_eq!(s.frames(), held, "{way:?} 暫停後不再讀畫面、不送");
        s.backend.set_active(row("watching"));
        let _resume = wake_by(way, "view_req", s.wake.clone()).await;
        until("門鈴到就查一次控制狀態", || s.ctls() == 3).await;
        until("繼續後恢復送畫面", || s.frames() > held).await;
        s.backend.set_active(vec![]);
        let _end = wake_by(way, "view_req", s.wake.clone()).await;
        until("結束後門鈴到當輪收掉", || !s.seen.ended().is_empty()).await;
        assert_eq!(s.ctls(), 4, "{way:?} 每聲門鈴只多查一次，沒等定時查詢");
        assert!(s.seen.ended().iter().all(|l| l.contains("end gone")), "{way:?} {:?}", s.seen.ended());
        settle().await;
        assert_eq!(s.backend.count("term_view_stop"), 0, "{way:?}");
        s.task.abort();
    }
}
