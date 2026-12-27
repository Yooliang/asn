use super::*;
use crate::bridge::engines::{BoxFut, Engine, EngineSet};
use crate::bridge::known::{Known, KNOWN_FILE};
use crate::bridge::core::codex_known::{judge, Opened};
use crate::bridge::roster::Window;
use crate::launch::codex_open::desk::TEST_MANAGE;
use std::sync::atomic::{AtomicUsize, Ordering};

const S1: &str = "01a2b5d4-c0c5-7192-893f-f8e5443265ff";
const S2: &str = "01a2b5d4-c0c5-7192-893f-f8e544326500";

struct Codex(Vec<Window>, Arc<AtomicUsize>);

impl Engine for Codex {
    fn id(&self) -> &'static str { "codex" }
    fn list(&self) -> BoxFut<'_, Option<Vec<Window>>> {
        let w = self.0.clone();
        self.1.fetch_add(1, Ordering::SeqCst);
        Box::pin(async move { Some(w) })
    }
    fn deliver(&self, _id: &str, _to: &str, _text: &str) -> Result<(), String> { Err("stub".into()) }
    fn start(&self) {}
    fn stop(&self) {}
}

fn window(label: &str, session: &str) -> Window {
    let mut w = Window::claude(label, Some("idle".into()), "/w/p", 0, T0, Some(session.into()));
    w.engine = "codex".into();
    w
}

async fn saved(probe: bool) -> (Vec<(String, String, bool)>, Vec<String>) {
    let (fr, work, sessions) = (FakeRelay::start(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), T0);
    let asked: Arc<Mutex<Vec<String>>> = Arc::default();
    if probe {
        let seen = asked.clone();
        core.codex_probe = Some(Arc::new(move |s: &str, was: Option<Opened>| {
            judge(Some(7), was, || {
                seen.lock().unwrap().push(s.to_string());
                Some(s == S1)
            })
        }));
    }
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let set = EngineSet::new(vec![Arc::new(Codex(vec![window("小寇", S1), window("自己開的", S2)], Arc::default()))], tx);
    core.set_engines(set.clone());
    set.refresh_one("codex").await;
    core.refresh_roster(T0).await;
    core.refresh_roster(T0 + 1_000).await;
    let mut rows: Vec<_> = Known::load(&work.path().join(KNOWN_FILE), T0 + 1_000).entries().into_iter().filter(|e| e.engine == "codex").map(|e| (e.name, e.facts.session, e.facts.asn_opened)).collect();
    rows.sort();
    let mut asked = asked.lock().unwrap().clone();
    asked.sort();
    (rows, asked)
}

#[tokio::test]
async fn _1917_codex_視窗也記下重開機後接回要用的資料_同一段對話只查一次程序() {
    let (rows, asked) = saved(true).await;
    assert_eq!(rows, vec![("小寇".to_string(), S1.to_string(), true), ("自己開的".to_string(), S2.to_string(), false)]);
    assert_eq!(asked, [S2, S1], "第二輪名單不重查");
}

#[tokio::test]
async fn _1917_codex_開關沒開_不查程序也不記() {
    let (rows, _) = saved(false).await;
    assert!(rows.iter().all(|r| r.1.is_empty() && !r.2), "{rows:?}");
}

#[test]
fn _1917_codex_接手重開過的視窗要重新查是誰開的_查不到程序不記成不是() {
    let theirs = judge(Some(1), None, || Some(false));
    assert_eq!(theirs, Some(Opened { held_since: 1, by_asn: false }));
    assert_eq!(judge(Some(1), theirs, || panic!("同一個視窗不重查")), theirs);
    assert_eq!(judge(Some(2), theirs, || None), None, "還找不到程序：下一輪再查");
    assert_eq!(judge(Some(2), None, || Some(true)), Some(Opened { held_since: 2, by_asn: true }));
}

#[tokio::test]
async fn _1917_codex_從別台開好視窗_馬上重讀_codex_名單() {
    for (on, reads) in [(true, 1), (false, 0)] {
        TEST_MANAGE.set(Some(on));
        let (fr, work, sessions) = (FakeRelay::start(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), T0);
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let read: Arc<AtomicUsize> = Arc::default();
        core.set_engines(EngineSet::new(vec![Arc::new(Codex(vec![window("小寇", S1)], read.clone()))], tx));
        core.on_launched(crate::bridge::launcher::Launched { id: uid(9), requested_by: "PC1".into(), name: "小寇".into(), first_message: None, partner_id: None }, T0).await;
        assert_eq!(read.load(Ordering::SeqCst), reads);
    }
    TEST_MANAGE.set(None);
}
