use super::{remember_context, ContextRead, Driver, TurnResult, Worker, WorkerHandle, WorkerInit};
use crate::bridge::engines::acp_approvals::Approvals;
use crate::bridge::engines::acp_config::normalize_worker;
use crate::bridge::engines::acp_policy::WorkerError;
use crate::bridge::engines::{BoxFut, PidBook};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

struct Probe {
    sid: String,
    alive: AtomicBool,
    read: Mutex<ContextRead>,
}

impl Driver for Probe {
    fn session_id(&self) -> String {
        self.sid.clone()
    }
    fn resume_lost(&self) -> bool {
        false
    }
    fn alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }
    fn context_read(&self) -> ContextRead {
        *self.read.lock().unwrap()
    }
    fn touch(&self) {}
    fn start(&self) -> BoxFut<'_, Result<(), WorkerError>> {
        Box::pin(async { Ok(()) })
    }
    fn turn(&self, _text: String, _t: u64, _m: u64) -> BoxFut<'_, Result<TurnResult, WorkerError>> {
        Box::pin(async { Err(WorkerError::new("stopped", "測試")) })
    }
    fn stop(&self) {
        self.alive.store(false, Ordering::SeqCst);
    }
}

pub(super) fn worker(dir: &std::path::Path) -> WorkerHandle {
    worker_of(dir, None, Arc::new(|_| {}))
}

fn worker_of(dir: &std::path::Path, handoff_dir: Option<std::path::PathBuf>, log: crate::bridge::engines::rpc::Log) -> WorkerHandle {
    let cfg = normalize_worker(&serde_json::json!({"name": "A", "worker_id": "k1", "engine": "acp", "command": "x", "protocol": "acp"}), std::path::Path::new("/wd"), 0).unwrap().0;
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    Worker::new(WorkerInit {
        cfg: Arc::new(cfg),
        env: Arc::new(crate::bridge::engines::acp_sensitive::env_without_homes()),
        log,
        approvals: Approvals::new(),
        notify: Arc::new(|_| {}),
        store: super::Store::open(dir.join(super::SESSIONS_FILE), Arc::new(|_| {})),
        make_driver: Arc::new(|_| Arc::new(Probe { sid: String::new(), alive: AtomicBool::new(true), read: Mutex::new(ContextRead::Unheard) })),
        events: tx,
        pids: PidBook::new(dir),
        handoff_dir,
        work_dir: dir.to_path_buf(),
        real_home: dir.to_path_buf(),
        record_model_on_start: None,
    })
}

fn put(w: &Worker, sid: &str, read: ContextRead) -> Arc<Probe> {
    let d = Arc::new(Probe { sid: sid.into(), alive: AtomicBool::new(true), read: Mutex::new(read) });
    w.st.lock().unwrap().driver = Some(d.clone());
    d
}

#[test]
fn 內容用量_2760_收過新值才記_說不合理就清_沒聽到時只給同一段對話() {
    let mut last = None;
    assert_eq!(remember_context(&mut last, "s1", ContextRead::Unheard), None);
    assert_eq!(remember_context(&mut last, "s1", ContextRead::Known(10, 100)), Some((10, Some(100))));
    assert_eq!(remember_context(&mut last, "s1", ContextRead::Unheard), Some((10, Some(100))));
    assert_eq!(remember_context(&mut last, "s2", ContextRead::Unheard), None, "換了對話不沿用");
    assert_eq!(remember_context(&mut last, "s1", ContextRead::Known(30, 100)), Some((30, Some(100))));
    assert_eq!(remember_context(&mut last, "s1", ContextRead::Unknown), None);
    assert_eq!(remember_context(&mut last, "s1", ContextRead::Unheard), None, "說過不合理之後不再拿舊值出來");
    assert_eq!(remember_context(&mut last, "", ContextRead::Known(5, 10)), Some((5, Some(10))));
    assert_eq!(remember_context(&mut last, "", ContextRead::Unheard), None, "還沒有對話編號時不記，免得換班後對上別段");
}

#[tokio::test]
async fn 內容用量_2760_驅動死了或換新驅動還沒送用量_名單保留同一段對話最後的值() {
    let dir = tempfile::tempdir().unwrap();
    let w = worker(dir.path());
    w.i.store.set(&w.i.cfg, "s1");
    assert_eq!(w.session_id(), "s1");
    assert_eq!(w.context_usage(), None);
    let d = put(&w, "s1", ContextRead::Known(1000, 4000));
    assert_eq!(w.context_usage(), Some((1000, Some(4000))));
    d.stop();
    assert_eq!(w.context_usage(), Some((1000, Some(4000))), "驅動死了保留最後已知值");
    w.st.lock().unwrap().driver = None;
    assert_eq!(w.context_usage(), Some((1000, Some(4000))), "沒有驅動也保留");
    put(&w, "s1", ContextRead::Unheard);
    assert_eq!(w.context_usage(), Some((1000, Some(4000))), "新驅動接回同一段對話、還沒送用量時沿用");
    put(&w, "s1", ContextRead::Known(2000, 4000));
    assert_eq!(w.context_usage(), Some((2000, Some(4000))));
    put(&w, "s1", ContextRead::Unknown);
    assert_eq!(w.context_usage(), None, "送來不合理的值：清掉，不繼續顯示舊數字");
    put(&w, "s1", ContextRead::Unheard);
    assert_eq!(w.context_usage(), None);
}

#[tokio::test]
async fn 內容用量_2760_接不回舊對話改開新的_帳本還沒更新也不顯示舊對話的值() {
    let dir = tempfile::tempdir().unwrap();
    let w = worker(dir.path());
    w.i.store.set(&w.i.cfg, "s1");
    put(&w, "s1", ContextRead::Known(3800, 4000));
    assert_eq!(w.context_usage(), Some((3800, Some(4000))));
    put(&w, "s2", ContextRead::Unheard);
    assert_eq!(w.context_usage(), None, "驅動已改開 s2，帳本還是 s1：不拿 s1 的值");
    w.st.lock().unwrap().driver = None;
    assert_eq!(w.context_usage(), Some((3800, Some(4000))), "驅動沒了才回到帳本的對話");
    w.i.store.set(&w.i.cfg, "s2");
    assert_eq!(w.context_usage(), None, "帳本換了對話不拿上一段的值");
}

#[tokio::test]
async fn _6492_沒有上限的已用_同一段對話沿用_換對話就沒有() {
    let dir = tempfile::tempdir().unwrap();
    let w = worker(dir.path());
    w.i.store.set(&w.i.cfg, "s1");
    let d = put(&w, "s1", ContextRead::UsedOnly(11_562));
    assert_eq!(w.context_usage(), Some((11_562, None)));
    d.stop();
    assert_eq!(w.context_usage(), Some((11_562, None)), "驅動停掉保留最後的值");
    put(&w, "s1", ContextRead::Unheard);
    assert_eq!(w.context_usage(), Some((11_562, None)), "重新起來、還沒回話時沿用");
    put(&w, "s2", ContextRead::Unheard);
    assert_eq!(w.context_usage(), None, "換了對話不沿用");
}

#[test]
fn _8734_查不到夥伴編號或記錄讀不到_換班的前情是空的_log_寫明() {
    let t = tempfile::tempdir().unwrap();
    let handoff = t.path().join("handoff");
    std::fs::create_dir_all(&handoff).unwrap();
    std::fs::write(handoff.join("A.md"), "▌ 舊\n別人的舊信\n").unwrap();
    let said = Arc::new(Mutex::new(Vec::<String>::new()));
    let sink = said.clone();
    let w = worker_of(t.path(), Some(handoff.clone()), Arc::new(move |m| sink.lock().unwrap().push(m)));
    assert_eq!(w.history(None), "");
    assert!(said.lock().unwrap().last().is_some_and(|m| m.contains("partner id not found")), "{said:?}");
    let id = "p_0123456789abcdef0123";
    let saved = serde_json::json!({"version": 1, "partners": {}, "sessions": {}, "workers": [{"engine": "acp", "worker_id": "k1", "partner_id": id}]});
    std::fs::write(t.path().join(crate::partner::store::PARTNER_DIRECTORY_FILE), saved.to_string()).unwrap();
    std::fs::create_dir_all(handoff.join(format!("{id}.md"))).unwrap();
    assert_eq!(w.history(None), "");
    assert!(said.lock().unwrap().last().is_some_and(|m| m.contains("log not attached: 讀不到")), "{said:?}");
}
