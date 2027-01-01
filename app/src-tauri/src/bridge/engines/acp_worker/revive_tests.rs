//! #2462：已停止（stop）、已被遠端管理關閉（admin_stop）的工作者，列名單時的「試著喚回」不能再把它暖機起來；
//! 另補「啟動中被停止、又馬上啟動」：第一支要被停掉、不留下，第二支正常完成並成為目前的驅動
use super::{Driver, Health, TurnResult, Worker, WorkerHandle, WorkerInit};
use crate::bridge::engines::acp_approvals::Approvals;
use crate::bridge::engines::acp_config::normalize_worker;
use crate::bridge::engines::acp_policy::WorkerError;
use crate::bridge::engines::{BoxFut, EngineEvent, PidBook};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

/// 假驅動：start 可以先卡住（release 沒開就不返回）、可以回「起不來」；stop 記下來
struct Fake {
    id: String,
    alive: AtomicBool,
    stopped: AtomicBool,
    release: AtomicBool,
    fail_spawn: bool,
}

impl Driver for Fake {
    fn session_id(&self) -> String {
        self.id.clone()
    }
    fn resume_lost(&self) -> bool {
        false
    }
    fn alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }
    fn touch(&self) {}
    fn start(&self) -> BoxFut<'_, Result<(), WorkerError>> {
        Box::pin(async move {
            while !self.release.load(Ordering::SeqCst) {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
            if self.fail_spawn {
                let mut e = WorkerError::new("crash", "測試：起不來");
                e.spawn_failed = true;
                return Err(e);
            }
            Ok(())
        })
    }
    fn turn(&self, _text: String, _t: u64, _m: u64) -> BoxFut<'_, Result<TurnResult, WorkerError>> {
        Box::pin(async { Err(WorkerError::new("stopped", "測試")) })
    }
    fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.alive.store(false, Ordering::SeqCst);
    }
}

struct Rig {
    w: WorkerHandle,
    made: Arc<Mutex<Vec<Arc<Fake>>>>,
    hold: Arc<AtomicBool>,
    fail: Arc<AtomicBool>,
    making: Arc<Mutex<Option<Box<dyn FnOnce() + Send>>>>,
    on_log: Arc<Mutex<Option<Arc<dyn Fn(&str) + Send + Sync>>>>,
    notices: Arc<AtomicUsize>,
    rx: tokio::sync::mpsc::UnboundedReceiver<EngineEvent>,
    _dir: tempfile::TempDir,
}

impl Rig {
    fn count(&self) -> usize {
        self.made.lock().unwrap().len()
    }
    /// 把「上次試的時間」撥回很久以前＝已超過重試間隔
    fn age(&self) {
        self.w.st.lock().unwrap().last_try_at = 0;
    }
    fn settled(&self) -> bool {
        !self.w.st.lock().unwrap().starting
    }
    fn failed_events(&mut self) -> usize {
        let mut n = 0;
        while let Ok(e) = self.rx.try_recv() {
            if matches!(e, EngineEvent::Fail(..) | EngineEvent::UpstreamFail { .. }) {
                n += 1;
            }
        }
        n
    }
}

fn rig(fail: bool, hold: bool) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let cfg = normalize_worker(&serde_json::json!({"name": "A", "engine": "acp", "command": "x", "protocol": "acp"}), std::path::Path::new("/wd"), 0).unwrap().0;
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let made: Arc<Mutex<Vec<Arc<Fake>>>> = Arc::new(Mutex::new(vec![]));
    let (fail, hold) = (Arc::new(AtomicBool::new(fail)), Arc::new(AtomicBool::new(hold)));
    let notices = Arc::new(AtomicUsize::new(0));
    let making: Arc<Mutex<Option<Box<dyn FnOnce() + Send>>>> = Arc::new(Mutex::new(None));
    let on_log: Arc<Mutex<Option<Arc<dyn Fn(&str) + Send + Sync>>>> = Arc::new(Mutex::new(None));
    let (m2, h2, k2, f2) = (made.clone(), hold.clone(), making.clone(), fail.clone());
    let make_driver: super::MakeDriver = Arc::new(move |_a| {
        let mut g = m2.lock().unwrap();
        let f = Arc::new(Fake { id: format!("d{}", g.len() + 1), alive: AtomicBool::new(true), stopped: AtomicBool::new(false), release: AtomicBool::new(!h2.load(Ordering::SeqCst)), fail_spawn: f2.load(Ordering::SeqCst) });
        g.push(f.clone());
        drop(g);
        if let Some(run) = k2.lock().unwrap().take() {
            run();
        }
        f
    });
    let (n2, l2) = (notices.clone(), on_log.clone());
    let w = Worker::new(WorkerInit {
        cfg: Arc::new(cfg),
        env: Arc::new(crate::bridge::engines::acp_sensitive::env_without_homes()),
        log: Arc::new(move |line: String| {
            let hear = l2.lock().unwrap().clone();
            if let Some(hear) = hear {
                hear(&line);
            }
        }),
        approvals: Approvals::new(),
        notify: Arc::new(move |_| {
            n2.fetch_add(1, Ordering::SeqCst);
        }),
        store: super::Store::open(dir.path().join(super::SESSIONS_FILE), Arc::new(|_| {})),
        make_driver,
        events: tx,
        pids: PidBook::new(dir.path()),
        handoff_dir: None,
        work_dir: dir.path().to_path_buf(),
        real_home: dir.path().to_path_buf(),
        record_model_on_start: None,
    });
    Rig { w, made, hold, fail, making, on_log, notices, rx, _dir: dir }
}

async fn wait(f: impl Fn() -> bool) -> bool {
    for _ in 0..100 {
        if f() {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    false
}

/// 讓工作者進入「起不來（不可用）」並確認「超過重試間隔且沒停止」時喚回照常會再試（對照組），回到安靜的狀態
async fn unavailable_and_revivable(r: &Rig) {
    r.w.start();
    assert!(wait(|| r.w.st.lock().unwrap().health == Health::Unavailable && r.settled()).await, "起不來之後要變成不可用");
    assert_eq!(r.count(), 1);
    r.age();
    r.w.maybe_revive();
    assert!(wait(|| r.count() == 2).await, "對照：沒停止時超過重試間隔，喚回要再試一次");
    assert!(wait(|| r.settled()).await);
}

#[tokio::test]
async fn admin_stop_之後列名單不會再把它喚回() {
    let r = rig(true, false);
    unavailable_and_revivable(&r).await;
    r.w.admin_stop().unwrap();
    r.age();
    r.w.maybe_revive();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(r.count(), 2, "已被遠端管理關閉：不能再建新的驅動");
    assert!(r.w.admin_stopped());
}

#[tokio::test]
async fn _8809_過了重試間隔_電腦時鐘往回撥也照樣喚回() {
    if !crate::clock_set_back_tests::alone(module_path!(), "_8809_過了重試間隔_電腦時鐘往回撥也照樣喚回") {
        return;
    }
    let r = rig(true, false);
    r.w.start();
    assert!(wait(|| r.w.st.lock().unwrap().health == Health::Unavailable && r.settled()).await);
    r.w.st.lock().unwrap().last_try_at -= 60_000;
    crate::clock_set_back_tests::set_back();
    r.w.maybe_revive();
    assert!(wait(|| r.count() == 2 && r.settled()).await);
    r.w.maybe_revive();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(r.count(), 2, "剛試過，要再等一分鐘");
}

#[tokio::test]
async fn stop_之後列名單不會再把它喚回() {
    let r = rig(true, false);
    unavailable_and_revivable(&r).await;
    r.w.stop();
    r.age();
    r.w.maybe_revive();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(r.count(), 2, "已停止：不能再建新的驅動");
}

#[tokio::test]
async fn 啟動中被停止又馬上啟動_第一支被停掉不留下_第二支正常成為目前的驅動() {
    let mut r = rig(false, true);
    r.w.start();
    assert!(wait(|| r.count() == 1).await, "第一支驅動開始啟動（卡住）");
    r.w.stop();
    r.hold.store(false, Ordering::SeqCst); // 之後建的驅動不卡
    r.w.start(); // 新的暖機要等前一次啟動
    r.made.lock().unwrap()[0].release.store(true, Ordering::SeqCst);
    assert!(wait(|| r.count() == 2).await, "第二支驅動要建出來（第一支啟動完成時回「被停止」，新的暖機照常啟動）");
    assert!(wait(|| r.settled() && r.w.st.lock().unwrap().driver.is_some()).await);
    let (d1, d2) = {
        let m = r.made.lock().unwrap();
        (m[0].clone(), m[1].clone())
    };
    assert!(d1.stopped.load(Ordering::SeqCst), "第一支要被停掉");
    assert!(!d2.stopped.load(Ordering::SeqCst), "第二支沒被停");
    let cur = r.w.st.lock().unwrap().driver.clone().map(|d| d.session_id());
    assert_eq!(cur.as_deref(), Some("d2"), "目前的驅動是第二支");
    let s = r.w.st.lock().unwrap();
    assert_eq!(s.health, Health::Ok, "健康狀態不變");
    assert!(s.start_error.is_empty(), "不留啟動失敗的原因");
    drop(s);
    assert_eq!(r.failed_events(), 0, "沒有失敗通知");
    assert_eq!(r.notices.load(Ordering::SeqCst), 0, "沒有寄出任何通知");
}

#[tokio::test]
async fn _8305_第一支驅動還在建立時停止又馬上啟動_第一支照樣被停掉_第二支成為目前的驅動() {
    let mut r = rig(false, false);
    let w = r.w.clone();
    *r.making.lock().unwrap() = Some(Box::new(move || {
        w.stop();
        w.start();
    }));
    r.w.start();
    assert!(wait(|| r.count() == 2).await, "第二支驅動要建出來");
    assert!(wait(|| r.settled() && r.w.st.lock().unwrap().driver.is_some()).await);
    let (d1, d2) = {
        let m = r.made.lock().unwrap();
        (m[0].clone(), m[1].clone())
    };
    assert!(d1.stopped.load(Ordering::SeqCst), "第一支要被停掉");
    assert!(!d2.stopped.load(Ordering::SeqCst), "第二支沒被停");
    let cur = r.w.st.lock().unwrap().driver.clone().map(|d| d.session_id());
    assert_eq!(cur.as_deref(), Some("d2"), "目前的驅動是第二支");
    assert_eq!(r.failed_events(), 0, "沒有失敗通知");
}

#[tokio::test]
async fn 起不來時先標成不可用_才交出原因_等結果的人不會看到還可用() {
    let r = rig(true, false);
    let (w, early) = (Arc::downgrade(&r.w), Arc::new(Mutex::new(vec![])));
    let seen = early.clone();
    *r.on_log.lock().unwrap() = Some(Arc::new(move |line| {
        if line.contains("unavailable") {
            seen.lock().unwrap().push(w.upgrade().unwrap().st.lock().unwrap().start_error.clone());
        }
    }));
    r.w.start();
    assert!(wait(|| !r.w.st.lock().unwrap().start_error.is_empty()).await);
    assert_eq!(*early.lock().unwrap(), [""], "還沒標成不可用，原因就先交出去了");
    assert!(r.w.down_reply().is_some_and(|t| t.contains("目前沒有在跑")));
}

#[tokio::test]
async fn 重新起來時_驅動一交出去狀態就是可用() {
    let r = rig(false, false);
    r.w.set_health(Health::Unavailable, "上次起不來");
    r.w.ensure_driver(false).await.unwrap();
    let s = r.w.st.lock().unwrap();
    assert_eq!((s.health, s.health_reason.as_str()), (Health::Ok, ""));
}

#[tokio::test]
async fn _9300_上一次的失敗還沒收尾就重開_不會把上一次的原因交給這一次() {
    let r = rig(true, false);
    let (w, hold, again) = (Arc::downgrade(&r.w), r.hold.clone(), AtomicBool::new(true));
    *r.on_log.lock().unwrap() = Some(Arc::new(move |line| {
        if line.contains("unavailable") && again.swap(false, Ordering::SeqCst) {
            hold.store(true, Ordering::SeqCst);
            w.upgrade().unwrap().admin_restart().unwrap();
        }
    }));
    r.w.start();
    assert!(wait(|| r.count() == 2).await, "重開的那一次要開始啟動");
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(r.w.st.lock().unwrap().start_error, "", "這一次還在啟動，不該已經有失敗原因");
    r.made.lock().unwrap()[1].release.store(true, Ordering::SeqCst);
    assert!(wait(|| !r.w.st.lock().unwrap().start_error.is_empty()).await, "這一次自己起不來，要交出自己的原因");
}

#[tokio::test]
async fn _9300_按下重開的當下_上一次的失敗原因就清掉() {
    let r = rig(true, false);
    r.w.start();
    assert!(wait(|| !r.w.st.lock().unwrap().start_error.is_empty()).await);
    r.hold.store(true, Ordering::SeqCst);
    r.w.admin_restart().unwrap();
    assert_eq!(r.w.st.lock().unwrap().start_error, "");
}

#[tokio::test]
async fn _9300_重開已經成功_上一次晚到的收尾不會把它標成不可用() {
    let r = rig(true, false);
    let (w, fail, again) = (Arc::downgrade(&r.w), r.fail.clone(), AtomicBool::new(true));
    *r.on_log.lock().unwrap() = Some(Arc::new(move |line| {
        if line.contains("unavailable") && again.swap(false, Ordering::SeqCst) {
            fail.store(false, Ordering::SeqCst);
            let w = w.upgrade().unwrap();
            std::thread::spawn(move || {
                w.admin_restart().unwrap();
                w.wait_started(std::time::Duration::from_secs(5)).unwrap();
            })
            .join()
            .unwrap();
        }
    }));
    r.w.start();
    assert!(wait(|| r.w.st.lock().unwrap().driver.is_some()).await);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(r.w.down_reply(), None, "已經開起來了，寄給它的信不該被退");
    assert_eq!(r.w.st.lock().unwrap().start_error, "");
}

#[tokio::test]
async fn _9368_上一次還沒收尾就來信把它開起來_不會被標成不可用() {
    let r = rig(true, false);
    let (w, fail, again) = (Arc::downgrade(&r.w), r.fail.clone(), AtomicBool::new(true));
    *r.on_log.lock().unwrap() = Some(Arc::new(move |line| {
        if line.contains("unavailable") && again.swap(false, Ordering::SeqCst) {
            fail.store(false, Ordering::SeqCst);
            let w = w.upgrade().unwrap();
            assert!(std::thread::spawn(move || crate::rt::block_on(w.driver_for_turn(false)).is_ok()).join().unwrap());
        }
    }));
    r.w.start();
    assert!(wait(|| r.w.st.lock().unwrap().driver.is_some()).await);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    let s = r.w.st.lock().unwrap();
    assert_eq!((s.health, s.health_reason.as_str(), s.start_error.as_str()), (Health::Ok, "", ""));
}

#[tokio::test]
async fn _9455_上一次開成功的收尾晚到_不會把這一次的不可用蓋掉() {
    let r = rig(false, false);
    r.w.start();
    assert!(wait(|| r.w.st.lock().unwrap().driver.is_some()).await);
    r.fail.store(true, Ordering::SeqCst);
    r.w.admin_restart().unwrap();
    assert!(wait(|| !r.w.st.lock().unwrap().start_error.is_empty()).await, "這一次要起不來");
    r.w.settle_start(None);
    assert_eq!(r.w.st.lock().unwrap().health, Health::Unavailable);
    assert!(r.w.down_reply().is_some(), "沒有在跑，寄給它的信要當場說");
}

#[tokio::test]
async fn _9455_程式活著時_收尾照舊把不可用改回正常() {
    let r = rig(false, false);
    r.w.start();
    assert!(wait(|| r.w.st.lock().unwrap().driver.is_some()).await);
    r.w.set_health(Health::Unavailable, "上次起不來");
    r.w.settle_start(None);
    let s = r.w.st.lock().unwrap();
    assert_eq!((s.health, s.health_reason.as_str()), (Health::Ok, ""));
}
