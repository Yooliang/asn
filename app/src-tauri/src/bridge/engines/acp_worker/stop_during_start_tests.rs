use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

/// 啟動由測試控制何時完成的假驅動：記下是否開始啟動、被停了幾次
struct GatedDriver {
    gate: Arc<tokio::sync::Notify>,
    started: Arc<AtomicBool>,
    stops: Arc<AtomicUsize>,
    fail_on_start: Arc<AtomicBool>,
    alive: AtomicBool,
    lazy_stop: bool,
    up: AtomicBool,
    said: Said,
}
type Said = Arc<std::sync::Mutex<(Vec<String>, usize)>>;
impl Driver for GatedDriver {
    fn session_id(&self) -> String {
        "gated".into()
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
            self.started.store(true, Ordering::SeqCst);
            self.gate.notified().await;
            if self.fail_on_start.load(Ordering::SeqCst) {
                let mut e = WorkerError::new("crash", "測試：啟動中行程被砍");
                e.spawn_failed = true;
                return Err(e);
            }
            self.up.store(true, Ordering::SeqCst);
            self.alive.store(true, Ordering::SeqCst);
            Ok(())
        })
    }
    fn turn(&self, t: String, _a: u64, _b: u64) -> BoxFut<'_, Result<TurnResult, WorkerError>> {
        let mut said = self.said.lock().unwrap();
        said.0.push(t);
        let logged_out = said.0.len() <= said.1;
        Box::pin(async move { if logged_out { Err(WorkerError::new("auth", "401")) } else { Ok(TurnResult { text: String::new(), denied: vec![] }) } })
    }
    fn stop(&self) {
        if !(self.lazy_stop && !self.up.load(Ordering::SeqCst)) {
            self.alive.store(false, Ordering::SeqCst);
        }
        self.stops.fetch_add(1, Ordering::SeqCst);
    }
}

struct Rig {
    w: WorkerHandle,
    gate: Arc<tokio::sync::Notify>,
    started: Arc<AtomicBool>,
    stops: Arc<AtomicUsize>,
    fail_on_start: Arc<AtomicBool>,
    notices: Arc<AtomicUsize>,
    rx: tokio::sync::mpsc::UnboundedReceiver<EngineEvent>,
    _dir: tempfile::TempDir,
    last: Arc<std::sync::Mutex<Option<Arc<GatedDriver>>>>,
    said: Said,
}

fn rig() -> Rig {
    rig_with(false)
}

fn rig_with(lazy_stop: bool) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let (cfg, _) = super::super::acp_config::normalize_worker(
        &serde_json::json!({"name": "停止測試", "worker_id": "wid-stop", "engine": "acp", "command": "x", "protocol": "acp"}),
        dir.path(),
        0,
    )
    .unwrap();
    let (gate, started, stops, fail_on_start, notices) = (
        Arc::new(tokio::sync::Notify::new()),
        Arc::new(AtomicBool::new(false)),
        Arc::new(AtomicUsize::new(0)),
        Arc::new(AtomicBool::new(false)),
        Arc::new(AtomicUsize::new(0)),
    );
    let (g, s, t, f) = (gate.clone(), started.clone(), stops.clone(), fail_on_start.clone());
    let last: Arc<std::sync::Mutex<Option<Arc<GatedDriver>>>> = Arc::new(std::sync::Mutex::new(None));
    let l = last.clone();
    let said = Said::default();
    let heard = said.clone();
    let make_driver: MakeDriver = Arc::new(move |_a: DriverArgs| {
        let d = Arc::new(GatedDriver {
            gate: g.clone(),
            started: s.clone(),
            stops: t.clone(),
            fail_on_start: f.clone(),
            alive: AtomicBool::new(true),
            lazy_stop,
            up: AtomicBool::new(false),
            said: heard.clone(),
        });
        *l.lock().unwrap() = Some(d.clone());
        d as Arc<dyn Driver>
    });
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let n = notices.clone();
    let w = Worker::new(WorkerInit {
        cfg: Arc::new(cfg),
        env: Arc::new(vec![]),
        log: Arc::new(|_| {}),
        approvals: Approvals::new(),
        notify: Arc::new(move |_| {
            n.fetch_add(1, Ordering::SeqCst);
        }),
        store: Store::open(dir.path().join(SESSIONS_FILE), Arc::new(|_| {})),
        make_driver,
        events: tx,
        pids: PidBook::new(dir.path()),
        handoff_dir: None,
        work_dir: dir.path().to_path_buf(),
        real_home: dir.path().to_path_buf(),
        record_model_on_start: None,
    });
    Rig { w, gate, started, stops, fail_on_start, notices, rx, _dir: dir, last, said }
}

async fn wait_until(what: &str, f: impl Fn() -> bool) {
    for _ in 0..200 {
        if f() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("等不到：{what}");
}

#[tokio::test]
async fn 啟動中被停止_停止當下就停掉啟動中的驅動_且不改健康狀態不發通知() {
    let mut r = rig();
    r.w.start();
    wait_until("驅動開始啟動", || r.started.load(Ordering::SeqCst)).await;
    r.fail_on_start.store(true, Ordering::SeqCst); // 行程被砍時 start 會回「起不來」，也不能當成故障
    r.w.stop();
    assert_eq!(r.stops.load(Ordering::SeqCst), 1, "停止當下就要停掉啟動中的那支");
    r.gate.notify_one();
    wait_until("暖機收尾", || !r.w.st.lock().unwrap().starting).await;
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    let s = r.w.st.lock().unwrap();
    assert!(s.driver.is_none() && s.pending.is_none(), "不能留下任何驅動");
    assert_eq!(s.health, Health::Ok, "停止中的失敗不改健康狀態");
    assert!(s.start_error.is_empty(), "停止中的失敗不記成啟動錯誤");
    drop(s);
    assert_eq!(r.notices.load(Ordering::SeqCst), 0, "不發通知");
    assert!(r.rx.try_recv().is_err(), "不送失敗事件");
    assert!(r.stops.load(Ordering::SeqCst) >= 1, "停止當下至少停過一次（啟動完成後可能再停一次）");
}

#[tokio::test]
async fn 開出程序前被停是空動作_啟動完成後一律再停一次讓程序真的被停掉() {
    let mut r = rig_with(true);
    r.w.start();
    wait_until("驅動開始啟動", || r.started.load(Ordering::SeqCst)).await;
    r.w.stop(); // 走真的 stop()，不只立旗標；此時程序還沒開出來，停了等於沒停
    let d = r.last.lock().unwrap().clone().expect("驅動已建立");
    assert!(d.alive(), "程序開出來之前被停是空動作，這時還不會變成不活著");
    r.gate.notify_one();
    wait_until("暖機收尾", || !r.w.st.lock().unwrap().starting).await;
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(!d.alive(), "啟動完成後要再停一次，程序最後必須是停掉的");
    assert!(r.stops.load(Ordering::SeqCst) >= 2, "停止當下一次、啟動完成後再一次");
    let s = r.w.st.lock().unwrap();
    assert!(s.driver.is_none() && s.pending.is_none(), "不能留下任何驅動");
    assert_eq!(s.health, Health::Ok);
    assert!(s.start_error.is_empty());
    drop(s);
    assert_eq!(r.notices.load(Ordering::SeqCst), 0, "不發通知");
    assert!(r.rx.try_recv().is_err(), "不送失敗事件");
}

#[tokio::test]
async fn 停止當下沒停到_啟動完成後發現已停就停掉這支_不指給驅動() {
    let r = rig();
    let me = r.w.clone();
    let h = tokio::spawn(async move { me.ensure_driver(false).await });
    wait_until("驅動開始啟動", || r.started.load(Ordering::SeqCst)).await;
    // 只立停止旗標、不經 stop()：模擬停止當下沒拿到啟動中的那支
    r.w.st.lock().unwrap().stopping = true;
    assert_eq!(r.stops.load(Ordering::SeqCst), 0);
    r.gate.notify_one();
    let e = h.await.unwrap().err().expect("已被停止，不能回成功");
    assert_eq!(e.code, "stopped");
    assert_eq!(r.stops.load(Ordering::SeqCst), 1, "啟動完成後要把這支停掉");
    let s = r.w.st.lock().unwrap();
    assert!(s.driver.is_none() && s.pending.is_none());
    assert_eq!(s.health, Health::Ok);
    assert!(!s.starting);
}

#[tokio::test]
async fn 沒有停止時啟動完成照常留著() {
    let r = rig();
    let me = r.w.clone();
    let h = tokio::spawn(async move { me.ensure_driver(false).await });
    wait_until("驅動開始啟動", || r.started.load(Ordering::SeqCst)).await;
    r.gate.notify_one();
    let d = h.await.unwrap().ok().expect("正常啟動要成功");
    assert!(d.alive());
    assert_eq!(r.stops.load(Ordering::SeqCst), 0);
    let s = r.w.st.lock().unwrap();
    assert!(s.driver.is_some() && s.pending.is_none());
    assert_eq!(s.health, Health::Ok);
}

fn letter(id: &str) -> Job {
    Job { id: id.into(), text: "信".into(), sender_node: String::new(), sender_agent: String::new(), no_reply: true, room: false }
}

async fn started_with_old_talk() -> Rig {
    let r = rig();
    r.w.i.store.set(&r.w.i.cfg, "舊的那段");
    r.w.start();
    wait_until("驅動開始啟動", || r.started.load(Ordering::SeqCst)).await;
    r.gate.notify_one();
    wait_until("開好了", || r.w.st.lock().unwrap().driver.is_some()).await;
    r.started.store(false, Ordering::SeqCst);
    r
}

#[tokio::test]
async fn _1917_開新對話到一半進來的信先留著_新的開不起來就交給原本那一段() {
    let r = started_with_old_talk().await;
    let w = r.w.clone();
    let opening = tokio::task::spawn_blocking(move || w.admin_new_chat("", std::time::Duration::from_secs(20)));
    wait_until("開始開新的", || r.started.load(Ordering::SeqCst)).await;
    r.w.enqueue(letter("m1"));
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    {
        let s = r.w.st.lock().unwrap();
        assert_eq!((s.running, s.queue.len()), (false, 1), "還沒換好，信不能先開始");
    }
    r.fail_on_start.store(true, Ordering::SeqCst);
    r.gate.notify_one();
    assert!(opening.await.unwrap().is_err());
    assert_eq!(r.w.i.store.get(&r.w.i.cfg), "舊的那段");
    r.fail_on_start.store(false, Ordering::SeqCst);
    r.gate.notify_one();
    wait_until("信做完", || {
        let s = r.w.st.lock().unwrap();
        !s.running && s.queue.is_empty() && !s.held
    })
    .await;
}

#[tokio::test]
async fn _1917_信已經開始做_就不拿走它的程式_開新對話和換班都說等它做完() {
    let r = started_with_old_talk().await;
    r.w.st.lock().unwrap().running = true;
    let stops = r.stops.load(Ordering::SeqCst);
    let wait = std::time::Duration::from_millis(10);
    let want = Err("背景夥伴正在處理信件，等它做完再試".to_string());
    assert_eq!(r.w.fresh_talk("接班", wait, "開新對話", Worker::admin_busy), want);
    assert_eq!(r.w.take_over("接班", wait), want);
    let s = r.w.st.lock().unwrap();
    assert!(s.driver.is_some() && !s.held && r.stops.load(Ordering::SeqCst) == stops);
}

#[tokio::test]
async fn _7962_改開新對話到一半被停下_沒開完的那支不留著() {
    let r = rig();
    let me = r.w.clone();
    let opening = tokio::spawn(async move { me.ensure_driver(false).await });
    wait_until("驅動開始啟動", || r.started.load(Ordering::SeqCst)).await;
    r.w.drop_unfinished_start();
    r.gate.notify_one();
    assert_eq!(opening.await.unwrap().err().unwrap().code, "stopped");
    let s = r.w.st.lock().unwrap();
    assert!(s.driver.is_none() && s.pending.is_none() && !s.starting);
}

async fn turn_with_unsaid_handoff(logged_out_turns: usize) -> Rig {
    let r = started_with_old_talk().await;
    r.said.lock().unwrap().1 = logged_out_turns;
    r.w.i.store.set_intro(&r.w.i.cfg, "交接：做到第三步");
    r.w.st.lock().unwrap().handover = Some("交接：做到第三步".into());
    r.w.st.lock().unwrap().need_preamble = true;
    let gate = r.gate.clone();
    let opener = tokio::spawn(async move {
        loop {
            gate.notify_one();
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    });
    let got = r.w.run_turn(&letter("m1")).await;
    opener.abort();
    assert_eq!(got.is_ok(), logged_out_turns < 3);
    assert_eq!(r.said.lock().unwrap().0.len(), 3, "原本的試兩次，再用新對話試一次");
    r
}

#[tokio::test]
async fn _1917_登入失效改開新對話_還沒送出的交接跟著過去() {
    let r = turn_with_unsaid_handoff(2).await;
    let said = r.said.lock().unwrap().0.clone();
    assert!(said[2].contains("已改開新對話") && said[2].contains("交接：做到第三步"), "{}", said[2]);
    assert_eq!(r.w.i.store.intro(&r.w.i.cfg), "", "說過就不再說");
}

#[tokio::test]
async fn _1917_登入失效_新對話也不行就換回來_還沒送出的交接重開後還在() {
    let r = turn_with_unsaid_handoff(3).await;
    assert_eq!(r.w.i.store.intro(&r.w.i.cfg), "交接：做到第三步");
    assert_eq!(r.w.st.lock().unwrap().handover.as_deref(), Some("交接：做到第三步"));
}

#[tokio::test]
async fn _1917_新對話等太久沒開起來_換回原本那一段_遲到的那支不留著() {
    let r = started_with_old_talk().await;
    let w = r.w.clone();
    let got = tokio::task::spawn_blocking(move || w.admin_new_chat("", std::time::Duration::from_millis(300))).await.unwrap();
    assert_eq!(got, Err("等了很久還沒開起來".to_string()));
    assert_eq!((r.w.i.store.get(&r.w.i.cfg).as_str(), r.w.i.store.intro(&r.w.i.cfg).as_str()), ("舊的那段", ""));
    r.gate.notify_one();
    wait_until("遲到的那支收掉", || !r.w.st.lock().unwrap().starting).await;
    let s = r.w.st.lock().unwrap();
    assert!(s.driver.is_none() && s.handover.is_none() && !s.held);
}

#[tokio::test]
async fn _7962_程式還在開的時候按停下_馬上停_不等它開好() {
    let mut r = rig();
    r.w.enqueue(Job { id: "m1".into(), text: "做事".into(), sender_node: String::new(), sender_agent: String::new(), no_reply: false, room: false });
    wait_until("驅動開始啟動", || r.started.load(Ordering::SeqCst)).await;
    let w = r.w.clone();
    let got = tokio::task::spawn_blocking(move || w.halt_turn()).await.unwrap();
    assert_eq!(got, Ok(true));
    let told = std::iter::from_fn(|| r.rx.try_recv().ok()).any(|e| matches!(e, EngineEvent::Fail(id, why) if id == "m1" && why.contains("中途被停止")));
    assert!(told, "寄件人要知道沒有做完");
    r.gate.notify_one();
    wait_until("那支開好了", || !r.w.st.lock().unwrap().starting).await;
}
