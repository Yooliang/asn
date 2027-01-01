use super::*;
use crate::letter_post::{post_letter, Way};

pub(super) struct NoWorker;

impl WorkerSink for NoWorker {
    fn say(&self, _text: String) -> Result<(), String> {
        Err("沒有啟用收發室 worker（只有引擎模式）".into())
    }
    fn kill(&self) {}
}

pub(super) fn engine_notifier(relay: Arc<Relay>, log: Arc<BridgeLog>) -> engines::Notifier {
    Arc::new(move |n: Notice| {
        let (r, l) = (relay.clone(), log.clone());
        crate::rt::spawn(async move {
            let mut b = json!({ "to_node": n.to_node, "body": n.body, "from_agent": n.from_agent });
            if let Some(a) = &n.to_agent {
                b["to_agent"] = json!(a);
            }
            let way = if r.pairs_on() { Way::First(n.from_agent.clone()) } else { Way::Old };
            if let Err(e) = post_letter(&*r, way, b, &|said: &str| l.line(said)).await {
                l.line(&format!("engine notice to {} failed: {e}", n.to_node));
                n.lost.notify_one();
            }
        });
    })
}

pub struct Running {
    pub(super) shutdown: Arc<Notify>,
    pub(super) worker: Option<ProcWorker>,
    pub(super) lock: lock::BridgeLock,
    pub(super) tasks: Vec<crate::rt::JoinHandle<()>>,
    pub(super) engines: Option<Arc<EngineSet>>,
    #[cfg_attr(not(test), allow(dead_code))]
    pub log: Arc<BridgeLog>,
    pub(super) loop_done: Arc<std::sync::atomic::AtomicBool>,
    pub(super) roster_health: Arc<roster_health::RosterHealth>,
    pub(super) sys_alert_health: Arc<roster_health::SysAlertHealth>,
    pub(super) partner_health: Arc<roster_health::PartnerSyncHealth>,
    pub(super) directory_health: Arc<roster_health::DirectoryHealth>,
    pub(super) keyless: Arc<keyless::KeylessState>,
    pub(super) directory: Option<crate::partner::directory::PartnerDirectory>,
    pub(super) ops: Option<Arc<super::PartnerOps>>,
    pub(crate) window_busy: Arc<dyn Fn() -> bool + Send + Sync>,
}

/// 主迴圈任務結束時（不管怎麼結束）把旗標設起來，給 [`Running::drain`] 等
pub(super) struct LoopDone(pub(super) Arc<std::sync::atomic::AtomicBool>);

impl Drop for LoopDone {
    fn drop(&mut self) {
        self.0.store(true, std::sync::atomic::Ordering::SeqCst);
    }
}

/// 等旗標變 true，最多 `timeout`（每 `step` 看一次）。回傳旗標是否在時限內變 true。
/// 重新啟動前等「進行中的送出／ack 做完」用：主迴圈一次只處理一個動作，旗標變 true＝手上的動作做完、迴圈已離開
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) async fn wait_flag(flag: &std::sync::atomic::AtomicBool, timeout: std::time::Duration, step: std::time::Duration) -> bool {
    let end = tokio::time::Instant::now() + timeout;
    loop {
        if flag.load(std::sync::atomic::Ordering::SeqCst) {
            return true;
        }
        if tokio::time::Instant::now() >= end {
            return false;
        }
        tokio::time::sleep(step).await;
    }
}

impl Running {
    /// 停止收新信並等進行中的動作做完（重新啟動用）：通知主迴圈離開，迴圈會先把手上的送出／ack 處理完才檢查離開訊號，
    /// 所以等到迴圈結束＝進行中的送出都有結果了。回傳是否在 `timeout` 內做完；逾時的由之後的 [`Running::stop`] 照舊 abort。
    /// 不改 `stop` 的語意：一般結束仍然直接 abort
    #[cfg_attr(not(feature = "gui"), allow(dead_code))]
    pub async fn drain(&self, timeout: std::time::Duration) -> bool {
        self.shutdown.notify_one();
        wait_flag(&self.loop_done, timeout, std::time::Duration::from_millis(50)).await
    }

    /// 結束：停掉迴圈與門鈴，關掉自己啟動的 worker（只關記下的 PID），刪 mailbox.pid，釋放鎖（只刪自己的 bridge.pid）
    pub fn stop(&self) {
        // 終端服務手上那份目錄把手先收回（要在釋放收信鎖之前，下一個橋才不會被這一步清掉它剛交進去的）
        crate::launch::term::hand_directory(None);
        self.shutdown.notify_one();
        for t in &self.tasks {
            t.abort();
        }
        if let Some(e) = &self.engines {
            e.stop(); // 只關自己啟動並記下 PID 的引擎子程序
        }
        if let Some(w) = &self.worker {
            w.stop();
        }
        self.lock.release();
    }
}

#[derive(Debug)]
pub enum StartError {
    /// 另一個收信者（舊橋）的 pid
    #[allow(dead_code)]
    HeldBy(u32),
    Other(String),
}

/// 啟動內建橋（要在 tokio 執行環境裡呼叫）。anon_url＝門鈴的 WebSocket 網址（沒有就只剩輪詢）。不接遠端開視窗
#[cfg_attr(not(test), allow(dead_code))]
pub fn start(cfg: Config, relay: Arc<Relay>, anon_url: Option<String>) -> Result<Running, StartError> {
    start_with(cfg, relay, anon_url, None)
}

pub fn start_with(cfg: Config, relay: Arc<Relay>, anon_url: Option<String>, launch_env: Option<Arc<dyn LaunchEnv>>) -> Result<Running, StartError> {
    for service in engines::service::configured(&cfg.engine_env, cfg.engines.as_deref()) {
        service.check().map_err(StartError::Other)?;
    }
    let lock = lock::BridgeLock::acquire(&cfg.work_dir, std::process::id(), lock::holder_alive(&cfg.work_dir)).map_err(|e| match e {
        lock::LockError::HeldBy(p) => StartError::HeldBy(p),
        lock::LockError::Io(m) => StartError::Other(format!("拿不到收信鎖：{m}")),
    })?;
    let log = Arc::new(BridgeLog::new(Some(cfg.work_dir.join("bridge.log"))));
    // 上一個橋（被硬砍的 ASN）留下的收發室 worker 與引擎子程序先收掉，免得兩組同時收信；然後把自己的 pid 記進 bridge.last
    for l in engines::cleanup_orphans(&cfg.work_dir, std::process::id(), &orphans::process_table(), orphans::kill_tree) {
        log.line(&l);
    }
    for l in orphans::cleanup_and_mark(&cfg.work_dir, std::process::id(), orphans::process_table, orphans::kill_tree) {
        log.line(&l);
    }
    let nonce = worker::new_nonce();
    let spec = WorkerSpec {
        bin: cfg.claude_bin.clone(),
        pre_args: cfg.claude_pre.clone(),
        mailbox_name: cfg.mailbox_name.clone(),
        model: cfg.model.clone(),
        work_dir: cfg.work_dir.clone(),
        nonce: nonce.clone(),
        extra_env: cfg.extra_env.clone(),
        respond: cfg.respond.as_ref().map(|name| worker::RespondSpec {
            name: name.clone(),
            node: cfg.node.clone(),
            tools: crate::envc::get("ASN_RESPOND_TOOLS").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| worker::RESPOND_TOOLS_DEFAULT.to_string()),
        }),
    };
    let wlog = log.clone();
    // 只有引擎（無視窗橋）：不啟動 claude -p 的自動回信 worker；核心拿到不會做事的空殼，通道的送端不留，等於永遠沒有 worker 輸出
    let (w, sink, lines): (Option<ProcWorker>, Arc<dyn WorkerSink>, mpsc::UnboundedReceiver<WorkerLine>) = if cfg.engine_only {
        log.line("engine-only mode: no claude mailbox worker");
        (None, Arc::new(NoWorker), mpsc::unbounded_channel().1)
    } else {
        let (w, lines) = ProcWorker::spawn(spec, move |l| wlog.line(&l));
        let sink: Arc<dyn WorkerSink> = Arc::new(w.clone());
        (Some(w), sink, lines)
    };
    log.line(&format!("bridge starting node={} mailbox={} (ASN built-in)", cfg.node, cfg.mailbox_name));
    if let Some(n) = &cfg.respond {
        log.line(&format!("auto-reply mode: the mailbox worker answers as window {n}"));
    }
    let alive: Arc<dyn Fn(u32) -> bool + Send + Sync> = Arc::new(crate::heartbeat::pid_alive);
    let wake = Arc::new(Notify::new());
    let mail_wake = Arc::new(Notify::new());
    let room_wake = Arc::new(Notify::new());
    let shutdown = Arc::new(Notify::new());
    let mut core = Core::new(cfg.clone(), relay.clone(), sink, &nonce, log.clone(), alive.clone(), crate::heartbeat::now_ms());
    let mut window_work: Vec<Arc<dyn Fn() -> bool + Send + Sync>> = vec![];
    let launched_rx = launch_env.map(|env| {
        let (sessions, mailbox, r2, sink2, alive2, claude2) = (cfg.sessions_dir.clone(), cfg.mailbox_name.clone(), relay.clone(), core.sink(), alive.clone(), core.claude_check());
        let pi_home = engines::want_pi(cfg.engines.as_deref()).then(|| cfg.home.clone());
        let names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync> = Arc::new(move || {
            let ws = roster::read_every_session_with(&sessions, |p, _| alive2(p) && claude2(p)).map(|all| roster::without_excluded(&all, sink2.pid(), &mailbox));
            launcher::open_titles(ws, r2.active_names(), pi_home.as_deref(), launcher::codex_titles())
        });
        let (l, rx) = Launcher::new(relay.clone(), log.clone(), cfg.work_dir.clone(), env, names);
        core.set_launcher(l.clone());
        let l3 = l.clone();
        window_work.push(Arc::new(move || l3.busy()));
        if let Some(dd) = cfg.data_dir.clone() {
            let sink3 = core.sink();
            let ops = PartnerOps::system(relay.clone(), log.clone(), dd, cfg.handoff_dir.clone(), cfg.sessions_dir.clone(), cfg.status_dir.clone(), &cfg.home, cfg.mailbox_name.clone(), Arc::new(move || sink3.pid()));
            // 手機開新夥伴預留了編號（#2903）：遠端開窗在開視窗之前經這個入口登記「新對話是預留的編號」；沒有夥伴遠端操作就沒有這個入口，開窗照舊
            let ops2 = ops.clone();
            l.set_inherit(Arc::new(move |session, id| ops2.note_launch_inherit(session, &id)));
            let ops4 = ops.clone();
            l.set_paired(Arc::new(move |session| ops4.session_paired(session)));
            let ops3 = ops.clone();
            window_work.push(Arc::new(move || ops3.busy()));
            core.set_partner_ops(ops);
        }
        l.resume_late();
        rx
    });
    let (ev_tx, ev_rx) = mpsc::unbounded_channel::<EngineEvent>();
    let notify = engine_notifier(relay.clone(), log.clone());
    let ectx = EngineCtx {
        log: {
            let l = log.clone();
            Arc::new(move |m: String| l.line(&m))
        },
        work_dir: cfg.work_dir.clone(),
        home: cfg.home.clone(),
        agents_file: cfg.agents_file.clone(),
        env: Arc::new(cfg.engine_env.clone()),
        events: ev_tx,
        notify,
        pids: engines::PidBook::new(&cfg.work_dir),
        data_dir: cfg.data_dir.clone(),
        handoff_dir: Some(cfg.handoff_dir.clone()),
    };
    if cfg.engines_pi_added {
        log.line("engines: 舊名 IRORI_ENGINES 的清單沒列 pi（那時還沒有 pi），自動載入 pi；要關掉 pi 請改設 ASN_ENGINES");
    } else if !engines::want_pi(cfg.engines.as_deref()) {
        // 名單上只說「這台的設定把 pi 關掉了」，是哪個設定記在這裡
        log.line("engines: ASN_ENGINES 沒列 pi，不載入 pi 視窗（名單上的前景 pi 會標「這台的設定把 pi 關掉了」）");
    }
    let engine_set = engines::build(&ectx, cfg.engines.as_deref());
    if let Some(e) = &engine_set {
        core.set_engines(e.clone());
    }
    let roster_health = core.roster_health();
    let sys_alert_health = core.sys_alert_health();
    let partner_health = core.partner_health();
    let directory_health = core.directory_health();
    let keyless = core.keyless_state();
    let directory = Some(core.directory_handle());
    let ops = core.partner_ops_handle();
    let rooms_bell = core.rooms_bell.clone();
    crate::launch::term::hand_directory(directory.clone());
    let mut tasks = vec![];
    let loop_done = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let done_guard = LoopDone(loop_done.clone());
    let (loop_wake, loop_mail_wake, loop_room_wake, loop_shutdown) = (wake.clone(), mail_wake.clone(), room_wake.clone(), shutdown.clone());
    tasks.push(crate::rt::spawn(async move {
        let _done = done_guard;
        run_loop(core, lines, launched_rx, ev_rx, loop_wake, loop_mail_wake, loop_room_wake, loop_shutdown).await
    }));
    tasks.push(crate::rt::spawn(engines::acp_doing::share::run(relay.clone(), directory.clone(), log.clone())));
    if let Some(e) = &engine_set {
        tasks.push(e.spawn_refresher(cfg.engine_refresh_ms));
    }
    if let Some(dir) = cfg.data_dir.clone().filter(|_| cfg.acct_wake) {
        tasks.push(crate::rt::spawn(crate::launch::screen_reading::others::serve(relay.clone(), dir, || true)));
    }
    match anon_url {
        Some(url) => {
            let (w2, mw2, rw2, l2) = (wake, mail_wake, room_wake, log.clone());
            let view_wake = cfg.view_wake.clone();
            let perm_wake = cfg.perm_wake.clone();
            let acct_wake = cfg.acct_wake;
            let rings = relay.link.subscribe();
            let only_bell = acct_wake.then(|| relay.clone());
            tasks.push(crate::rt::spawn(async move {
                let topic = crate::bell::await_topic(|| relay.api("whoami", None), |e| l2.line(&format!("whoami failed: {e}"))).await;
                let heard = move |up| {
                    rooms_bell.store(up, std::sync::atomic::Ordering::Relaxed);
                    if let Some(r) = &only_bell {
                        r.link.polls.bell(up);
                    }
                };
                crate::link_run::hear_with_bell(rings, url, topic, heard, move |ring| {
                    if let Some(v) = &view_wake {
                        crate::bell::wake_view(ring, v);
                    }
                    if let Some(p) = &perm_wake {
                        crate::bell::wake_perm(ring, p);
                    }
                    if acct_wake {
                        if crate::bell::ring_actions(ring).contains(&crate::bell::BellAction::WakeScreenRead) {
                            crate::launch::screen_reading::others::rang();
                        }
                        crate::bell::wake_acct(ring, &crate::acct_remote::INCOMING_WAKE);
                        crate::bell::wake_acct_report(ring, &crate::claude_login::WAKE);
                    }
                    match crate::bell::bridge_pull(ring) {
                        crate::bell::BridgePull::Full => w2.notify_one(),
                        crate::bell::BridgePull::MailOnly => mw2.notify_one(),
                        crate::bell::BridgePull::RoomOnly => rw2.notify_one(),
                        crate::bell::BridgePull::None => {}
                    }
                })
                .await;
            }));
        }
        None => log.line("no anon key: doorbell off, polling only"),
    }
    Ok(Running { window_busy: Arc::new(move || window_work.iter().any(|f| f())), shutdown, worker: w, lock, tasks, engines: engine_set, log, loop_done, roster_health, sys_alert_health, partner_health, directory_health, keyless, directory, ops })
}

pub(super) fn now() -> u64 {
    crate::heartbeat::now_ms()
}

pub async fn run_loop(mut core: Core, mut lines: mpsc::UnboundedReceiver<WorkerLine>, launched: Option<mpsc::UnboundedReceiver<Launched>>, mut engine_events: mpsc::UnboundedReceiver<EngineEvent>, wake: Arc<Notify>, mail_wake: Arc<Notify>, room_wake: Arc<Notify>, shutdown: Arc<Notify>) {
    let (_keep, idle) = mpsc::unbounded_channel::<Launched>();
    let mut launched = launched.unwrap_or(idle);
    let every = |ms: u64| {
        let mut i = tokio::time::interval(std::time::Duration::from_millis(ms.max(10)));
        i.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        i
    };
    let (mut roster, mut tick) = (every(core.cfg.roster_ms), every(core.cfg.tick_ms));
    let watch_on = core.cfg.watch_ms > 0;
    let mut watch = every(core.cfg.watch_ms);
    roster.tick().await;
    tick.tick().await;
    watch.tick().await;
    if let Some(e) = core.engines.clone() {
        e.start();
        core.archive_tick(now()).await;
        e.poll();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(8), e.refresh_all()).await;
    }
    core.trim_waits(now());
    core.refresh_roster(now()).await;
    core.pull("startup", now()).await;
    let poll_dur = std::time::Duration::from_millis(core.cfg.poll_ms.max(10));
    let mut polls = core.relay.link.polls.watch();
    let mut pace = core.relay.link.polls.watch();
    let mut pulled = tokio::time::Instant::now();
    let mut asked = pulled;
    let local = core.local_mail();
    let mut clock = clock_step::ClockStep::new(std::time::Instant::now(), now());
    loop {
        let (slow, unpushed_at) = (polls.is_slow(), core.unpushed_at(&polls, poll_dur, asked, pulled));
        tokio::select! {
            Some(l) = lines.recv() => core.on_worker_line(l, now()).await,
            Some(ev) = launched.recv() => core.on_launched(ev, now()).await,
            Some(ev) = engine_events.recv() => {
                core.more_coming(!engine_events.is_empty());
                core.on_engine_event(ev, now()).await;
                core.more_coming(false);
            }
            _ = wake.notified() => { core.pull("bell", now()).await; pulled = tokio::time::Instant::now(); asked = pulled; }
            _ = local.ring.notified() => core.hand_local_mail(now()).await,
            _ = mail_wake.notified() => core.pull_mail("bell-mail", now()).await,
            _ = room_wake.notified() => core.pull_rooms(now()).await,
            _ = polls.due(crate::poll_pace::Poll::Mail, poll_dur, pulled) => {
                if core.ops_wait(&polls, asked) {
                    core.pull_but_ops("poll", now()).await;
                    pulled = tokio::time::Instant::now();
                } else {
                    core.pull("poll", now()).await;
                    pulled = tokio::time::Instant::now();
                    asked = pulled;
                }
            }
            _ = pace.turned() => {}
            _ = tokio::time::sleep_until(unpushed_at), if slow => { core.pull_unpushed(now()).await; asked = tokio::time::Instant::now(); }
            _ = roster.tick() => core.refresh_roster(now()).await,
            _ = watch.tick(), if watch_on => { core.watch_local(now()).await; }
            _ = tick.tick() => {
                if let Some(ms) = clock.back_by(std::time::Instant::now(), now()) { core.clock_back(ms, now()); }
                core.tick(now()).await;
                if core.retry_due(now()) { core.pull("retry", now()).await; pulled = tokio::time::Instant::now(); asked = pulled; }
            }
            _ = shutdown.notified() => break,
        }
    }
    core.flush();
}
