use super::*;
use crate::bridge::engines::{BoxFut, Engine, EngineEvent, EngineSet};
use crate::bridge::roster::Window;
use std::sync::atomic::{AtomicUsize, Ordering};

struct StubEngine {
    windows: Arc<Mutex<Vec<Window>>>,
    list_calls: Arc<AtomicUsize>,
}

impl Engine for StubEngine {
    fn id(&self) -> &'static str {
        "acp"
    }
    fn list(&self) -> BoxFut<'_, Option<Vec<Window>>> {
        self.list_calls.fetch_add(1, Ordering::SeqCst);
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
    let stub = Arc::new(StubEngine { windows: windows.clone(), list_calls: list_calls.clone() });
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let set = EngineSet::new(vec![stub], tx);
    core.set_engines(set.clone());
    set.refresh_all().await;
    core.refresh_roster(T0).await;
    assert!(!roster_names(&fr).contains(&"新工作者".to_string()), "{:?}", roster_names(&fr));
    let calls_before = list_calls.load(Ordering::SeqCst);

    let mut w = Window::claude("新工作者", Some("idle".into()), "", 0, T0, None);
    w.engine = "acp".into();
    windows.lock().unwrap().push(w);
    core.on_engine_event(EngineEvent::RosterChanged, T0 + 1_000).await;
    assert!(roster_names(&fr).contains(&"新工作者".to_string()), "事件那次上傳就要有新工作者：{:?}", roster_names(&fr));
    assert_eq!(list_calls.load(Ordering::SeqCst), calls_before + 1, "事件只重列一次");

    core.on_engine_event(EngineEvent::RosterRefreshed, T0 + 2_000).await;
    assert_eq!(list_calls.load(Ordering::SeqCst), calls_before + 1, "定時重列已列過的事件不重列第二次");
    assert!(roster_names(&fr).contains(&"新工作者".to_string()), "{:?}", roster_names(&fr));
}
