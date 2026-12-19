use crate::presence_conn::{self as conn, CertSource, Command, Credential, Event, Pace};
use crate::presence_pace::{track_payload, Pacer, Pacing, Poll, States};
use crate::presence_view::{Tracker, Update};
use crate::relay::presence_token::{fail_kind_of_err, fail_reason, retry_delay, FailKind, PresenceCert, Renewer, Step};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, watch};

const IDLE_WAIT: Duration = Duration::from_secs(3600);

#[derive(Clone)]
pub(crate) struct Sinks {
    pub(crate) update: Arc<dyn Fn(&Update) + Send + Sync>,
    pub(crate) ready: Arc<dyn Fn(bool) + Send + Sync>,
    pub(crate) log: Arc<dyn Fn(&str) + Send + Sync>,
}

#[derive(Clone, Copy)]
pub(crate) struct Timing {
    pub(crate) conn: Pace,
    pub(crate) pacing: Pacing,
    pub(crate) jitter: fn() -> u32,
}

struct LeaseSource(Arc<Mutex<Renewer>>);

impl CertSource for LeaseSource {
    fn current(&mut self) -> Option<Credential> {
        let renewer = lock(&self.0);
        renewer.current().map(|c| Credential { token: c.token().to_string(), topic: c.topic().to_string() })
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

fn handle(tracker: &Mutex<Tracker>, sinks: &Sinks, event: Event) {
    if let Event::Refused(reason) = &event {
        (sinks.log)(&format!("忙閒頻道加入被拒，這台先不用：{reason}"));
    }
    let (before, after, update) = {
        let mut t = lock(tracker);
        let before = t.ready();
        let update = t.apply(event);
        (before, t.ready(), update)
    };
    if before != after {
        (sinks.ready)(after);
    }
    if let Some(u) = update {
        (sinks.update)(&u);
    }
}

struct Conn {
    fut: Pin<Box<dyn Future<Output = ()> + Send>>,
    cmds: mpsc::Sender<Command>,
}

struct Supervisor {
    entry: &'static crate::relay::Entry,
    url: String,
    key: String,
    timing: Timing,
    sinks: Sinks,
    renewer: Arc<Mutex<Renewer>>,
    tracker: Arc<Mutex<Tracker>>,
    pacer: Pacer,
    conn: Option<Conn>,
    hold_until: Option<Instant>,
    ended_streak: u32,
    last_fail: Option<FailKind>,
}

impl Supervisor {
    fn log(&self, line: &str) {
        (self.sinks.log)(line);
    }

    fn open_conn(&mut self, now: Instant) {
        let (cmds, rx) = mpsc::channel(8);
        let (tracker, sinks) = (self.tracker.clone(), self.sinks.clone());
        let fut = conn::run(self.entry, self.url.clone(), self.key.clone(), LeaseSource(self.renewer.clone()), self.timing.conn, rx, std::future::pending(), move |e| handle(&tracker, &sinks, e));
        self.conn = Some(Conn { fut: Box::pin(fut), cmds });
        self.pacer.resend(now);
    }

    fn leave(&mut self) {
        self.conn = None;
        handle(&self.tracker, &self.sinks, Event::Down);
    }

    fn conn_ended(&mut self, now: Instant) {
        self.leave();
        self.ended_streak = self.ended_streak.saturating_add(1);
        let delay = retry_delay(FailKind::Refused, self.ended_streak);
        self.hold_until = Some(now + delay);
        self.log(&format!("忙閒頻道連線已結束，{} 秒後再試", delay.as_secs()));
    }

    fn after_fetch(&mut self, res: Result<PresenceCert, String>, now: Instant) {
        match res {
            Ok(cert) => {
                if self.last_fail.take().is_some() {
                    self.log("忙閒憑證換到了");
                }
                let token = cert.token().to_string();
                lock(&self.renewer).accept(cert, now, (self.timing.jitter)());
                if let Some(c) = &self.conn {
                    if let Err(e) = c.cmds.try_send(Command::Token(token)) {
                        self.log(&format!("忙閒頻道的新憑證沒送出去：{e}"));
                    }
                }
            }
            Err(e) => {
                let kind = fail_kind_of_err(&e);
                let delay = lock(&self.renewer).fail(kind, now);
                if self.last_fail != Some(kind) {
                    self.log(&format!("{}，{} 秒後再試：{e}", fail_reason(kind), delay.as_secs()));
                }
                self.last_fail = Some(kind);
            }
        }
    }

    fn tick(&mut self, now: Instant) -> (Duration, bool) {
        let step = lock(&self.renewer).step(now);
        let (mut wait, mut want_fetch) = (IDLE_WAIT, false);
        match step {
            Step::Degrade => {
                self.log("忙閒憑證到期前沒換到，退出忙閒頻道，改走名單鈴");
                self.leave();
            }
            Step::Renew => want_fetch = true,
            Step::Wait(d) => wait = d,
        }
        if self.conn.is_none() && lock(&self.renewer).current().is_some() {
            match self.hold_until.filter(|t| *t > now) {
                Some(t) => wait = wait.min(t - now),
                None => self.open_conn(now),
            }
        }
        if lock(&self.tracker).ready() {
            self.ended_streak = 0;
        }
        if let Some(c) = &self.conn {
            match self.pacer.poll(now) {
                Poll::Send(states) => {
                    let cmd = if states.is_empty() { Command::Untrack } else { Command::Track(track_payload(&states)) };
                    if let Err(e) = c.cmds.try_send(cmd) {
                        self.log(&format!("忙閒狀態沒送出去：{e}"));
                    }
                }
                Poll::Wait(d) => wait = wait.min(d),
                Poll::Idle => {}
            }
        }
        (wait, want_fetch)
    }
}

async fn fetched<Fut: Future>(f: &mut Option<Pin<Box<Fut>>>) -> Fut::Output {
    match f {
        Some(fut) => fut.as_mut().await,
        None => std::future::pending().await,
    }
}

async fn ended(c: &mut Option<Conn>) {
    match c {
        Some(c) => c.fut.as_mut().await,
        None => std::future::pending().await,
    }
}

pub(crate) async fn supervise<F, Fut>(entry: &'static crate::relay::Entry, url: String, key: String, fetch: F, mut states: watch::Receiver<Option<States>>, timing: Timing, sinks: Sinks)
where
    F: Fn() -> Fut,
    Fut: Future<Output = Result<PresenceCert, String>>,
{
    let mut sv = Supervisor {
        entry,
        url,
        key,
        timing,
        sinks,
        renewer: Arc::new(Mutex::new(Renewer::default())),
        tracker: Arc::new(Mutex::new(Tracker::default())),
        pacer: Pacer::new(timing.pacing),
        conn: None,
        hold_until: None,
        ended_streak: 0,
        last_fail: None,
    };
    let initial = states.borrow_and_update().clone();
    if let Some(s) = initial {
        sv.pacer.offer(s, Instant::now());
    }
    let mut fetching: Option<Pin<Box<Fut>>> = None;
    loop {
        let (wait, want_fetch) = sv.tick(Instant::now());
        if want_fetch && fetching.is_none() {
            fetching = Some(Box::pin(fetch()));
        }
        tokio::select! {
            _ = tokio::time::sleep(wait) => {}
            changed = states.changed() => {
                if changed.is_err() {
                    sv.log("忙閒狀態的來源已關閉，忙閒頻道不再更新");
                    return;
                }
                let latest = states.borrow_and_update().clone();
                if let Some(s) = latest {
                    sv.pacer.offer(s, Instant::now());
                }
            }
            res = fetched(&mut fetching) => {
                fetching = None;
                sv.after_fetch(res, Instant::now());
            }
            _ = ended(&mut sv.conn) => sv.conn_ended(Instant::now()),
        }
    }
}

pub(crate) fn start(relay: Arc<crate::relay::Relay>, url: String, node: String, on_update: impl Fn(&Update) + Send + Sync + 'static) -> crate::rt::JoinHandle<()> {
    let (ready_to, log_to, fetch_from) = (relay.clone(), relay.clone(), relay.clone());
    let sinks = Sinks { update: Arc::new(on_update), ready: Arc::new(move |b| ready_to.set_presence_ready(b)), log: Arc::new(move |l| log_to.log_presence(l)) };
    let states = relay.presence_states_rx();
    let timing = Timing { conn: Pace::default(), pacing: Pacing::default(), jitter: crate::relay::presence_jitter };
    crate::rt::spawn(async move {
        let fetch = move || {
            let r = fetch_from.clone();
            async move { r.presence_cert().await }
        };
        supervise(crate::relay::entry_global(), url, node, fetch, states, timing, sinks).await
    })
}

pub(crate) fn start_quiet(relay: Arc<crate::relay::Relay>, url: String, node: String) -> crate::rt::JoinHandle<()> {
    start(relay, url, node, |_| {})
}
