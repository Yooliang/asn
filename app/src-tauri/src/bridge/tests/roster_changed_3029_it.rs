use super::*;
use crate::bridge::engines::{BoxFut, Engine, EngineEvent, EngineSet};
use crate::bridge::roster::Window;
use std::sync::atomic::{AtomicUsize, Ordering};

struct StubEngine {
    id: &'static str,
    windows: Arc<Mutex<Vec<Window>>>,
    list_calls: Arc<AtomicUsize>,
    hang: bool,
}

impl Engine for StubEngine {
    fn id(&self) -> &'static str {
        self.id
    }
    fn list(&self) -> BoxFut<'_, Option<Vec<Window>>> {
        self.list_calls.fetch_add(1, Ordering::SeqCst);
        if self.hang {
            return Box::pin(std::future::pending());
        }
        let windows = self.windows.lock().unwrap().clone();
        Box::pin(async move { Some(windows) })
    }
    fn deliver(&self, _id: &str, _to: &str, _text: &str) -> Result<(), String> {
        Err("stub".into())
    }
    fn start(&self) {}
    fn stop(&self) {}
}

fn roster_names(fr: &FakeRelay) -> Vec<String> {
    fr.rosters().last().and_then(|r| r["agents"].as_array().cloned()).unwrap_or_default().iter().filter_map(|a| a["name"].as_str().map(String::from)).collect()
}

#[tokio::test]
async fn _3029_名單有變事件先重列引擎_新工作者立刻上名單不用等定時重列() {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let sink = Arc::new(FakeSink::default());
    let mut core = new_core(&fr, work.path(), sessions.path(), sink, T0);
    let windows: Arc<Mutex<Vec<Window>>> = Arc::new(Mutex::new(vec![]));
    let list_calls = Arc::new(AtomicUsize::new(0));
    let stub = Arc::new(StubEngine { id: "acp", windows: windows.clone(), list_calls: list_calls.clone(), hang: false });
    let slow_calls = Arc::new(AtomicUsize::new(0));
    let slow = Arc::new(StubEngine { id: "aegis", windows: Arc::new(Mutex::new(vec![])), list_calls: slow_calls.clone(), hang: true });
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let set = EngineSet::new(vec![stub, slow], tx);
    core.set_engines(set.clone());
    set.refresh_one("acp").await;
    core.refresh_roster(T0).await;
    assert!(!roster_names(&fr).contains(&"新工作者".to_string()), "{:?}", roster_names(&fr));
    let calls_before = list_calls.load(Ordering::SeqCst);

    let mut w = Window::claude("新工作者", Some("idle".into()), "", 0, T0, None);
    w.engine = "acp".into();
    windows.lock().unwrap().push(w);
    tokio::time::timeout(std::time::Duration::from_secs(2), core.on_engine_event(EngineEvent::RosterChanged("acp"), T0 + 1_000)).await.expect("別的引擎重列卡住時，名單有變事件不能被拖住");
    assert!(roster_names(&fr).contains(&"新工作者".to_string()), "事件那次上傳就要有新工作者：{:?}", roster_names(&fr));
    assert_eq!(list_calls.load(Ordering::SeqCst), calls_before + 1, "事件只重列送事件的引擎一次");
    assert_eq!(slow_calls.load(Ordering::SeqCst), 0, "事件不能重列其他引擎");

    core.on_engine_event(EngineEvent::RosterRefreshed, T0 + 2_000).await;
    assert_eq!(list_calls.load(Ordering::SeqCst), calls_before + 1, "定時重列已列過的事件不重列第二次");
    assert_eq!(slow_calls.load(Ordering::SeqCst), 0, "定時已重列的事件不重列任何引擎");
    assert!(roster_names(&fr).contains(&"新工作者".to_string()), "{:?}", roster_names(&fr));
}

#[tokio::test]
async fn 同名視窗換了一個_下一輪監看就認得新的_不用等定時名單() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    const SID: &str = "49249fe3-3362-45d9-bdc9-813424fadd75";
    let write = |pid: u32| {
        let v = json!({"pid": pid, "sessionId": SID, "name": "T-乙", "cwd": "D:\\x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 100});
        std::fs::write(h.sessions.path().join(format!("{pid}.json")), v.to_string()).unwrap();
    };
    write(5000);
    h.core.refresh_roster(T0 + 1_000).await;
    std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
    write(5009);
    let gap = h.core.cfg.watch_gap_ms;
    assert!(h.core.watch_local(T0 + 1_000 + gap).await, "換模型會關掉重開，名字和狀態都一樣");
    let now: Vec<u32> = h.core.roster.iter().filter(|w| w.session_id.as_deref() == Some(SID)).map(|w| w.pid).collect();
    assert_eq!(now, [5009]);
    assert!(!h.core.watch_local(T0 + 1_000 + gap * 3).await, "沒再換就不再報");
}
