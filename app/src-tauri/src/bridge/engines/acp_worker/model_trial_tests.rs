use super::model_trial::model_refused;
use super::{BoxFut, Driver, Job, MakeDriver, TurnResult, Worker, WorkerError, WorkerHandle, WorkerInit};
use crate::bridge::engines::acp_agy::AgyDriver;
use crate::bridge::engines::acp_approvals::Approvals;
use crate::bridge::engines::acp_config::{normalize_worker, WorkerKey};
use crate::bridge::engines::{acp_models, EngineEvent, PidBook};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, Weak};

struct Rig {
    w: WorkerHandle,
    rx: tokio::sync::mpsc::UnboundedReceiver<EngineEvent>,
    logs: Arc<Mutex<Vec<String>>>,
    file: PathBuf,
    when_recorded: Arc<Mutex<Vec<(bool, bool)>>>,
    _dir: tempfile::TempDir,
}

fn key() -> WorkerKey {
    WorkerKey::new("k1").unwrap()
}

fn rig(protocol: &str, reject: &str, before: Option<&str>) -> Rig {
    rig_with(protocol, reject, before, Arc::new(|a| Arc::new(AgyDriver::new(a))))
}

fn rig_with(protocol: &str, reject: &str, before: Option<&str>, make_driver: MakeDriver) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join(acp_models::MODELS_FILE);
    if let Some(m) = before {
        acp_models::set(&file, &key(), m).unwrap();
    }
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-agy.mjs");
    let cfg = normalize_worker(
        &serde_json::json!({"name": "型號試用", "worker_id": "k1", "engine": "acp", "cwd": dir.path(), "command": "node", "args": [script], "protocol": protocol, "model": "m-new", "env_pass": ["FAKE_AGY_REJECT_MODEL"]}),
        dir.path(),
        0,
    )
    .unwrap()
    .0;
    let mut env = crate::bridge::engines::acp_sensitive::env_without_homes();
    env.push(("FAKE_AGY_REJECT_MODEL".into(), reject.into()));
    let logs: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(vec![]));
    let sink = logs.clone();
    let (me, when_recorded) = (Arc::new(OnceLock::<Weak<Worker>>::new()), Arc::new(Mutex::new(vec![])));
    let (look, seen) = (me.clone(), when_recorded.clone());
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let w = Worker::new(WorkerInit {
        cfg: Arc::new(cfg),
        env: Arc::new(env),
        log: Arc::new(move |m| {
            if m.contains("啟動成功，已記下") {
                if let Some(w) = look.get().and_then(Weak::upgrade) {
                    let s = w.st.lock().unwrap();
                    seen.lock().unwrap().push((s.driver.is_some(), s.model_trial.is_some()));
                }
            }
            sink.lock().unwrap().push(m)
        }),
        approvals: Approvals::new(),
        notify: Arc::new(|_| {}),
        store: super::Store::open(dir.path().join(super::SESSIONS_FILE), Arc::new(|_| {})),
        make_driver,
        events: tx,
        pids: PidBook::new(dir.path()),
        handoff_dir: None,
        work_dir: dir.path().to_path_buf(),
        real_home: dir.path().to_path_buf(),
        record_model_on_start: Some(file.clone()),
    });
    me.set(Arc::downgrade(&w)).unwrap();
    Rig { w, rx, logs, file, when_recorded, _dir: dir }
}

impl Rig {
    fn recorded(&self) -> Option<String> {
        acp_models::read(&self.file).unwrap().get(&key()).cloned()
    }

    async fn wait_log(&self, what: &str) {
        for _ in 0..500 {
            if self.logs.lock().unwrap().iter().any(|l| l.contains(what)) {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        panic!("等不到「{what}」：{:?}", self.logs.lock().unwrap());
    }

    async fn mail(&mut self, id: &str, text: &str) -> bool {
        self.w.enqueue(Job { id: id.into(), text: format!("[RELAY 來信]\n{text}"), sender_node: String::new(), sender_agent: String::new(), no_reply: false, room: false });
        loop {
            match tokio::time::timeout(std::time::Duration::from_secs(20), self.rx.recv()).await.expect("等不到這一輪的結果").unwrap() {
                EngineEvent::Replied(_) => return true,
                EngineEvent::Fail(..) => return false,
                _ => {}
            }
        }
    }
}

#[tokio::test]
async fn _6640_啟動後馬上因型號被拒而結束_記錄回到原本的樣子() {
    for before in [None, Some("m-old")] {
        let r = rig("agy-stream", "m-new@start", before);
        r.w.start();
        r.wait_log("saved model taken back").await;
        assert_eq!(r.recorded().as_deref(), before);
    }
}

struct GoneAtOnce(Arc<dyn Fn(String) + Send + Sync>);

impl Driver for GoneAtOnce {
    fn session_id(&self) -> String {
        String::new()
    }
    fn resume_lost(&self) -> bool {
        false
    }
    fn alive(&self) -> bool {
        false
    }
    fn touch(&self) {}
    fn start(&self) -> BoxFut<'_, Result<(), WorkerError>> {
        Box::pin(async move {
            (self.0)("fatal: unknown model m-new".into());
            Ok(())
        })
    }
    fn turn(&self, _t: String, _a: u64, _b: u64) -> BoxFut<'_, Result<TurnResult, WorkerError>> {
        Box::pin(async { Err(WorkerError::new("crash", "沒在跑")) })
    }
    fn stop(&self) {}
}

#[tokio::test]
async fn _6640_型號先記好_試用先開始_才開始收信() {
    let r = rig("agy-stream", "", None);
    r.w.start();
    r.wait_log("啟動成功，已記下").await;
    assert_eq!(*r.when_recorded.lock().unwrap(), [(false, true)]);
}

#[tokio::test]
async fn _6640_還沒開始收信行程就先結束_型號一樣收回() {
    for before in [None, Some("m-old")] {
        let r = rig_with("agy-stream", "", before, Arc::new(|a| Arc::new(GoneAtOnce(a.on_exit))));
        r.w.start();
        r.wait_log("saved model taken back").await;
        assert_eq!(r.recorded().as_deref(), before);
        assert!(r.w.st.lock().unwrap().driver.is_none());
    }
}

#[tokio::test]
async fn _6640_開場後第一輪才說型號不對_一樣收回() {
    let mut r = rig("agy-stream", "m-new@turn", None);
    r.w.start();
    r.wait_log("啟動成功，已記下").await;
    assert_eq!(r.recorded().as_deref(), Some("m-new"));
    assert!(!r.mail("m1", "你好").await);
    assert_eq!(r.recorded(), None);
}

#[tokio::test]
async fn _6640_還沒寄信就重開_型號留著_自己關掉的也留著() {
    let r = rig("agy-stream", "", None);
    r.w.start();
    r.wait_log("啟動成功，已記下").await;
    r.w.stop();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(r.recorded().as_deref(), Some("m-new"));
}

#[cfg(unix)]
#[tokio::test]
async fn _6640_還沒寄信行程就被外面關掉_沒有留下原因_型號留著() {
    use crate::nowin::NoWindow;
    let r = rig("agy-stream", "", None);
    r.w.start();
    r.wait_log("啟動成功，已記下").await;
    assert!(std::process::Command::new("kill").no_window().args(["-9", &r.w.pid().to_string()]).status().unwrap().success());
    r.wait_log("驅動行程結束了").await;
    assert_eq!(r.recorded().as_deref(), Some("m-new"));
}

#[tokio::test]
async fn _6640_額度用完_斷線_登入失效不是型號的錯_型號留著() {
    for cue in ["@@QUOTA", "@@NET", "@@AUTH"] {
        let mut r = rig("agy-stream", "", None);
        super::test_hooks::net_wait_for("型號試用", 1);
        r.w.start();
        r.wait_log("啟動成功，已記下").await;
        assert!(!r.mail("m1", cue).await, "{cue}");
        assert_eq!(r.recorded().as_deref(), Some("m-new"), "{cue}");
    }
}

#[tokio::test]
async fn _6640_回過一次話就定案_之後當掉不收回() {
    let mut r = rig("agy-stream", "", None);
    r.w.start();
    assert!(r.mail("m1", "你好").await);
    assert!(r.w.st.lock().unwrap().model_trial.is_none());
    r.w.judge_model_trial(&WorkerError::new("crash", "unknown model"), "");
    assert_eq!(r.recorded().as_deref(), Some("m-new"));
}

#[tokio::test]
async fn _6640_標準通道的夥伴不受影響() {
    let r = rig("acp", "m-new@start", None);
    r.w.record_started_model();
    assert!(r.w.st.lock().unwrap().model_trial.is_none());
    r.w.judge_model_trial(&WorkerError::new("crash", "unknown model"), "");
    assert_eq!(r.recorded().as_deref(), Some("m-new"));
}

#[test]
fn _6640_哪些失敗算型號被拒() {
    let e = |code: &'static str, m: &str| WorkerError::new(code, m);
    for (err, sid, want) in [
        (e("crash", "fatal: boom"), "", true),
        (e("crash", "read tcp: connection reset"), "", false),
        (e("crash", "warning: a newer version is available"), "", false),
        (e("crash", "行程結束：[WARN] a newer version is available | info: checking for updates"), "", false),
        (e("crash", "warning: a newer version is available | fatal: boom"), "", true),
        (e("crash", "warning: unknown model m-new"), "", true),
        (e("agent", "Unknown model: m-new"), "c1", true),
        (e("agent", "model m-new not found"), "c1", true),
        (e("crash", "fatal: boom"), "c1", false),
        (e("agent", "Google 暫時連不上，稍後再試"), "", false),
        (e("agent", "The model is overloaded"), "c1", false),
        (e("agent", "file not found"), "c1", false),
        (e("agent", "read tcp: connection reset"), "", false),
        (e("agent", "API error (attempt 1): request failed (code 502): HTML response"), "", false),
        (e("quota", "quota exceeded for model"), "", false),
        (e("auth", "invalid credentials"), "", false),
        (e("stopped", "背景夥伴被停止"), "", false),
        (e("timeout", "unknown model"), "", false),
    ] {
        assert_eq!(model_refused(&err, sid), want, "{} {} sid={sid}", err.code, err.message);
    }
}

#[test]
fn _6640_收回只收回自己寫的那一筆_中途換過型號就不動() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join(acp_models::MODELS_FILE);
    let other = WorkerKey::new("k2").unwrap();
    acp_models::set(&file, &other, "m-other").unwrap();
    assert_eq!(acp_models::set(&file, &key(), "m-new").unwrap(), None);
    assert_eq!(acp_models::set(&file, &key(), "m-pick").unwrap().as_deref(), Some("m-new"));
    assert!(!acp_models::take_back(&file, &key(), "m-new", None).unwrap(), "使用者換過型號了");
    assert_eq!(acp_models::read(&file).unwrap().get(&key()).map(String::as_str), Some("m-pick"));
    assert!(acp_models::take_back(&file, &key(), "m-pick", None).unwrap());
    let left = acp_models::read(&file).unwrap();
    assert_eq!((left.len(), left.get(&other).map(String::as_str)), (1, Some("m-other")));
}

#[tokio::test]
async fn _9262_起來以後才說型號不對_也記下原本選的_自己換過型號就清掉() {
    use crate::bridge::engines::acp_missed::MISSED_FILE;
    for here in [true, false] {
        let mut r = rig("agy-stream", "m-new@turn", None);
        if here {
            r.w.model_chosen_here();
        }
        r.w.start();
        r.wait_log("啟動成功，已記下").await;
        assert!(!r.mail("m1", "你好").await);
        let noted = || std::fs::read_to_string(r._dir.path().join(MISSED_FILE)).is_ok_and(|t| t.contains("m-new"));
        assert_eq!(noted(), here);
        r.w.save_model(&r.file, "m-pick");
        assert!(!noted());
    }
}

#[tokio::test]
async fn _9262_沒起來以後同一個型號自己又起來了_不留記錄() {
    use crate::bridge::engines::acp_missed::{note, MISSED_FILE};
    let r = rig("agy-stream", "", None);
    r.w.model_chosen_here();
    note(r._dir.path(), &key(), "m-new").unwrap();
    r.w.start();
    r.wait_log("啟動成功，已記下").await;
    assert!(!std::fs::read_to_string(r._dir.path().join(MISSED_FILE)).unwrap().contains("m-new"));
}
