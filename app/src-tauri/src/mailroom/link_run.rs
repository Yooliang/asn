use crate::bell::{bell_kind, Ring};
use crate::link_core::{version_note, LinkConfig, LinkCore, LINK_CLOSE_REPLACED, LINK_NEWS_LEVEL};
use crate::link_doing::DoingLine;
use crate::link_uplink::{Answer, Desk, Door};
use crate::poll_pace::{Health, PollPace};
use crate::relay::presence_token::{fail_kind_of_err, parse_token, renew_delay, retry_delay, FailKind};
use crate::relay::{jittered_ms, Relay};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::net::TcpStream;
use tokio::sync::{broadcast, watch};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, SEC_WEBSOCKET_PROTOCOL};
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

const PROTOCOL: &str = "asn-link.v1";
const CLOSE_EXPIRED: u16 = 4401;
const FRESH_TOKEN_TRIES: u32 = 3;
const APP_CLOSES: std::ops::RangeInclusive<u16> = 4000..=4999;
const RING_BACKLOG: usize = 64;
const OPEN_WAIT: Duration = Duration::from_secs(20);
const CLOSE_WAIT: Duration = Duration::from_secs(1);
pub(crate) const REPLACED_EVENT: &str = "link-replaced";

pub(crate) struct Rings {
    out: broadcast::Sender<Ring>,
    turns: watch::Sender<u64>,
    replaced: watch::Sender<bool>,
    retries: watch::Sender<u64>,
    pub(crate) door: Arc<Door>,
    on: AtomicBool,
    pub(crate) polls: PollPace,
    pub(crate) doing: DoingLine,
    #[cfg(test)]
    pub(crate) mid_turn: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
    #[cfg(test)]
    pub(crate) mid_read: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

impl Default for Rings {
    fn default() -> Rings {
        Rings { out: broadcast::channel(RING_BACKLOG).0, turns: watch::channel(0).0, replaced: watch::channel(false).0, retries: watch::channel(0).0, door: Default::default(), on: AtomicBool::new(false), polls: PollPace::default(), doing: DoingLine::default(), #[cfg(test)] mid_turn: Mutex::new(None), #[cfg(test)] mid_read: Mutex::new(None) }
    }
}

impl Rings {
    pub(crate) fn subscribe(&self) -> broadcast::Receiver<Ring> {
        self.out.subscribe()
    }

    pub(crate) fn ring(&self, ring: Ring) {
        self.out.send(ring).ok();
    }

    pub(crate) fn has_ears(&self) -> bool {
        self.out.receiver_count() > 0
    }

    pub(crate) fn is_on(&self) -> bool {
        self.on.load(Ordering::Relaxed)
    }

    pub(crate) fn turn_foreground(&self, change: impl FnOnce() -> bool) -> bool {
        self.turns.send_if_modified(|n| {
            let moved = change();
            *n += u64::from(moved);
            moved
        })
    }

    #[cfg(test)]
    pub(crate) fn hold(hook: &Mutex<Option<Arc<dyn Fn() + Send + Sync>>>) {
        let h = lock(hook).clone();
        if let Some(h) = h {
            h();
        }
    }

    pub(crate) fn replaced(&self) -> bool {
        *self.replaced.borrow()
    }

    pub(crate) fn retry(&self) {
        self.retries.send_modify(|n| *n += 1);
    }

    fn mark_replaced(&self, on: bool) {
        self.replaced.send_if_modified(|was| std::mem::replace(was, on) != on);
    }

    pub(crate) fn tell_replaced(&self, tell: impl Fn(bool) + Send + 'static) -> impl Future<Output = ()> + Send + 'static {
        let mut replaced = self.replaced.subscribe();
        async move {
            while replaced.changed().await.is_ok() {
                let on = *replaced.borrow_and_update();
                tell(on);
            }
        }
    }
}

#[derive(Clone)]
struct Front {
    relay: Arc<Relay>,
    turns: watch::Receiver<u64>,
}

impl Front {
    fn of(relay: Arc<Relay>) -> Front {
        let turns = relay.link.turns.subscribe();
        Front { relay, turns }
    }

    fn left(&mut self) -> Option<Duration> {
        let _seen = self.turns.borrow_and_update();
        #[cfg(test)]
        Rings::hold(&self.relay.link.mid_read);
        self.relay.foreground_left()
    }

    async fn here(&mut self) {
        loop {
            if self.left() != Some(Duration::ZERO) || self.turns.changed().await.is_err() {
                return;
            }
        }
    }

    async fn gone(&mut self) {
        loop {
            match self.left() {
                None => std::future::pending().await,
                Some(Duration::ZERO) => return,
                Some(left) => tokio::select! {
                    _ = self.turns.changed() => return,
                    _ = tokio::time::sleep(left) => {}
                },
            }
        }
    }
}

async fn refill(mut front: Front, ring: RingTo) {
    front.here().await;
    loop {
        front.gone().await;
        front.here().await;
        ring(Ring::Joined, &Value::Null);
    }
}

pub(crate) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

#[cfg(test)]
#[path = "link_front_tests.rs"]
mod front_tests;

#[cfg(test)]
pub(crate) async fn hear(rings: broadcast::Receiver<Ring>, url: String, topic: String, on_ring: impl Fn(&Ring) + Send + 'static) {
    hear_with_bell(rings, url, topic, |_| {}, on_ring).await
}

pub(crate) async fn hear_with_bell(mut rings: broadcast::Receiver<Ring>, url: String, topic: String, bell: impl Fn(bool) + Send + 'static, on_ring: impl Fn(&Ring) + Send + 'static) {
    let on_ring = Arc::new(Mutex::new(on_ring));
    let by_bell = on_ring.clone();
    let by_link = async move {
        loop {
            match rings.recv().await {
                Ok(ring) => lock(&on_ring)(&ring),
                Err(broadcast::error::RecvError::Lagged(_)) => lock(&on_ring)(&Ring::Joined),
                Err(broadcast::error::RecvError::Closed) => return,
            }
        }
    };
    let by_bell = move |ring: &Ring| {
        match ring {
            Ring::Down => return bell(false),
            Ring::Joined => bell(true),
            Ring::Bell(_) => {}
        }
        lock(&by_bell)(ring)
    };
    tokio::join!(crate::bell::run_with_down(url, topic, by_bell), by_link);
}

pub(crate) type RingTo = Arc<dyn Fn(Ring, &Value) + Send + Sync>;
pub(crate) type LogTo = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Clone)]
struct Sinks {
    ring: RingTo,
    health: Arc<dyn Fn(Health) + Send + Sync>,
    log: LogTo,
}

#[derive(Clone, Copy)]
pub(crate) struct Pace {
    pub(crate) core: LinkConfig,
    pub(crate) life: Duration,
    pub(crate) steady: Duration,
    pub(crate) dropped: Duration,
    pub(crate) rest: fn(FailKind, u32) -> Duration,
    pub(crate) jitter: fn() -> u32,
}

impl Default for Pace {
    fn default() -> Pace {
        Pace { core: LinkConfig::default(), life: Duration::from_secs(1800), steady: Duration::from_secs(60), dropped: Duration::from_secs(4), rest: retry_delay, jitter: crate::relay::jitter_rand }
    }
}

impl Pace {
    pub(crate) fn pause(&self, kind: FailKind, steady: bool, failures: u32) -> Duration {
        match kind {
            FailKind::Refused => (self.rest)(kind, failures),
            FailKind::Transient => {
                let base = if steady { self.dropped } else { (self.rest)(kind, failures) };
                Duration::from_millis(jittered_ms(base.as_millis() as u64, (self.jitter)()))
            }
        }
    }
}

struct LostOnLeave(Arc<dyn Fn(Health) + Send + Sync>);

impl Drop for LostOnLeave {
    fn drop(&mut self) {
        (self.0)(Health::Lost);
    }
}

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct Fall {
    kind: FailKind,
    why: String,
    code: Option<u16>,
    note: Option<&'static str>,
}

impl Fall {
    fn soon(why: impl Into<String>) -> Fall {
        Fall { kind: FailKind::Transient, why: why.into(), code: None, note: None }
    }

    fn of(why: String) -> Fall {
        Fall { kind: fail_kind_of_err(&why), why, code: None, note: None }
    }

    fn closed(code: Option<u16>) -> Fall {
        let kind = match code {
            Some(c) if c != CLOSE_EXPIRED && APP_CLOSES.contains(&c) => FailKind::Refused,
            _ => FailKind::Transient,
        };
        let why = code.map_or_else(|| "連線斷了".to_string(), |c| format!("常駐層關閉連線（{c}）"));
        Fall { kind, why, code, note: None }
    }

    fn told(actions: &[Value]) -> Fall {
        if actions.iter().any(|a| is(a, "fallback") && a["reason"] == "replaced") {
            return Fall { code: Some(LINK_CLOSE_REPLACED as u16), ..Fall::soon("常駐層通知，同一台有另一條連線接手") };
        }
        Fall { note: mismatch_note(actions), ..Fall::soon("心跳沒有回應，或常駐層請這台先退回門鈴") }
    }

    fn replaced(&self) -> bool {
        self.code.map(i64::from) == Some(LINK_CLOSE_REPLACED)
    }
}

struct Link<F> {
    url: String,
    fetch: F,
    pace: Pace,
    sinks: Sinks,
    core: LinkCore,
    born: Instant,
    failures: u32,
    told: Option<&'static str>,
    pressed: Option<Instant>,
    mismatched: bool,
    desk: Desk,
}

pub(crate) async fn fetched<Fut: Future>(f: &mut Option<Pin<Box<Fut>>>) -> Fut::Output {
    match f {
        Some(fut) => fut.as_mut().await,
        None => std::future::pending().await,
    }
}

fn is(action: &Value, t: &str) -> bool {
    action["t"] == t
}

fn mismatch_note(actions: &[Value]) -> Option<&'static str> {
    actions.iter().find_map(|a| a["why"].as_str()).map(version_note)
}

impl<F, Fut> Link<F>
where
    F: Fn() -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    fn now(&self) -> i64 {
        self.born.elapsed().as_millis() as i64
    }

    fn feed(&mut self, mut event: Value) -> Vec<Value> {
        event["now"] = json!(self.now());
        self.core.handle(&event)
    }

    fn until_due(&self) -> Option<Duration> {
        let at = self.core.snapshot()["wakeAt"].as_i64()?;
        Some(Duration::from_millis((at - self.now()).max(0) as u64))
    }

    async fn open(&self) -> Result<Socket, Fall> {
        let token = token_of((self.fetch)().await)?;
        let mut req = self.url.as_str().into_client_request().map_err(|e| Fall::soon(e.to_string()))?;
        let mut offer = HeaderValue::from_str(&format!("{PROTOCOL}, {token}")).map_err(|_| Fall::soon("後台給的憑證放不進標頭"))?;
        offer.set_sensitive(true);
        req.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL, offer);
        match tokio::time::timeout(OPEN_WAIT, crate::ws_dial::dial(req)).await {
            Ok(Ok((ws, _))) => Ok(ws),
            Ok(Err(WsError::Http(res))) if res.status().as_u16() == 401 && self.failures < FRESH_TOKEN_TRIES => Err(Fall::soon("link HTTP 401")),
            Ok(Err(WsError::Http(res))) => Err(Fall::of(format!("link HTTP {}", res.status().as_u16()))),
            Ok(Err(e)) => Err(Fall::soon(e.to_string())),
            Err(_) => Err(Fall::soon("連線等太久")),
        }
    }

    async fn act(&mut self, actions: Vec<Value>, frame: &Value, ws: &mut Socket) -> Result<(), Fall> {
        self.desk.settle(&actions, frame);
        for action in &actions {
            if is(action, "send") {
                ws.send(Message::text(self.desk.text(&action["frame"]))).await.map_err(|e| Fall::soon(e.to_string()))?;
            } else if is(action, "deliver") || is(action, "bell") || is(action, "doing") {
                (self.sinks.ring)(Ring::Bell(bell_kind(&json!({ "kind": frame["kind"] }))), frame);
            } else if is(action, "resync") {
                (self.sinks.ring)(Ring::Joined, &Value::Null);
                self.feed(json!({"t": "resynced", "cursor": frame["seq"]}));
            } else if is(action, "close") {
                ws.close(None).await.ok();
                return Err(Fall::told(&actions));
            } else if is(action, "agreed") && std::mem::take(&mut self.mismatched) {
                self.told = None;
                (self.sinks.log)("版本對上了，恢復即時連線");
            }
        }
        Ok(())
    }

    fn note_health(&self, frame: &Value, calm_from: &mut Instant) {
        if self.core.snapshot()["misses"] != 0 {
            *calm_from = Instant::now();
            (self.sinks.health)(Health::Lost);
        } else if is(frame, "pong") && calm_from.elapsed() >= self.pace.steady {
            (self.sinks.health)(Health::Well);
        }
    }

    async fn stay(&mut self, mut ws: Socket, front: &mut Front) -> Option<Fall> {
        let _leave = LostOnLeave(self.sinks.health.clone());
        let mut calm_from = Instant::now();
        let opened = self.feed(json!({"t": "opened"}));
        if let Err(fall) = self.act(opened, &Value::Null, &mut ws).await {
            return Some(fall);
        }
        (self.sinks.ring)(Ring::Joined, &Value::Null);
        let mut renew_at = tokio::time::Instant::now() + renew_delay(self.pace.life, (self.pace.jitter)());
        let mut renew_fails = 0u32;
        let mut fetching: Option<Pin<Box<Fut>>> = None;
        let mut greeting = None;
        let mut greet = self.desk.idle();
        loop {
            if std::mem::take(&mut greet) {
                let (request, answer) = self.desk.greet();
                greeting = Some(Box::pin(answer));
                let actions = request.map(|r| self.feed(r)).unwrap_or_default();
                if let Err(fall) = self.act(actions, &Value::Null, &mut ws).await {
                    return Some(fall);
                }
            }
            let due = self.until_due().unwrap_or(self.pace.life);
            let mut frame = Value::Null;
            let actions = tokio::select! {
                _ = front.gone() => {
                    (self.sinks.health)(Health::Away);
                    tokio::time::timeout(CLOSE_WAIT, ws.close(None)).await.ok();
                    return None;
                }
                _ = tokio::time::sleep(due) => self.feed(json!({"t": "tick"})),
                _ = tokio::time::sleep_until(renew_at), if fetching.is_none() => {
                    fetching = Some(Box::pin((self.fetch)()));
                    continue;
                }
                answer = fetched(&mut greeting) => {
                    greeting = None;
                    if matches!(answer, Ok(Answer::Done(200, _))) {
                        self.desk.open();
                    } else if self.desk.first_refusal() {
                        (self.sinks.log)("即時連線還不能送請求，照舊走原本的路");
                    }
                    continue;
                }
                call = self.desk.next() => self.desk.take(call).map(|r| self.feed(r)).unwrap_or_default(),
                got = fetched(&mut fetching) => {
                    fetching = None;
                    match token_of(got) {
                        Ok(token) => {
                            renew_fails = 0;
                            greet = greeting.is_none() && self.desk.idle();
                            renew_at = tokio::time::Instant::now() + renew_delay(self.pace.life, (self.pace.jitter)());
                            vec![json!({"t": "send", "frame": {"t": "renew", "token": token}})]
                        }
                        Err(fall) => {
                            renew_fails += 1;
                            renew_at = tokio::time::Instant::now() + (self.pace.rest)(fall.kind, renew_fails);
                            continue;
                        }
                    }
                }
                msg = ws.next() => match msg {
                    Some(Ok(Message::Text(text))) => {
                        frame = serde_json::from_str(text.as_str()).unwrap_or_default();
                        if is(&frame, "renewed") {
                            continue;
                        }
                        self.feed(json!({"t": "frame", "frame": frame}))
                    }
                    Some(Ok(Message::Close(close))) => return Some(Fall::closed(close.map(|c| c.code.into()))),
                    Some(Ok(_)) => continue,
                    Some(Err(_)) | None => return Some(Fall::closed(None)),
                },
            };
            self.note_health(&frame, &mut calm_from);
            if let Err(fall) = self.act(actions, &frame, &mut ws).await {
                return Some(fall);
            }
            if self.desk.went_late() {
                (self.sinks.log)("即時連線送請求沒有等到結果，先改走原本的路，確認通了再用");
                greet = true;
            }
        }
    }

    async fn rest(&mut self, fall: Fall, stayed: Option<Duration>, front: &mut Front) -> bool {
        let steady = stayed.is_some_and(|d| d >= self.pace.steady);
        if steady {
            self.failures = 0;
            self.told = None;
        }
        if !steady || fall.kind == FailKind::Refused {
            self.failures = self.failures.saturating_add(1);
        }
        let floor = self.pace.pause(fall.kind, steady, self.failures);
        let closed = self.feed(json!({"t": "closed", "code": fall.code}));
        let note = fall.note.or(mismatch_note(&closed));
        self.mismatched |= note.is_some();
        let mut wait = self.until_due().unwrap_or_default().max(floor);
        let text = note.unwrap_or(told_text(fall.kind));
        if self.told != Some(text) {
            self.told = Some(text);
            let detail = if note.is_some() { String::new() } else { format!("，先照舊用門鈴：{}", fall.why) };
            (self.sinks.log)(&format!("{text}，{} 秒後再試{detail}", wait.as_secs_f64().round()));
        }
        let offer = fall.replaced() && !self.pressed.take().is_some_and(|at| at.elapsed() < self.pace.steady);
        let relay = front.relay.clone();
        let mut retries = relay.link.retries.subscribe();
        relay.link.mark_replaced(offer);
        let again = loop {
            tokio::select! {
                _ = front.gone(), if fall.kind == FailKind::Transient => break false,
                _ = retries.changed(), if offer => {
                    self.pressed = Some(Instant::now());
                    self.feed(json!({"t": "stop"}));
                    self.feed(json!({"t": "start"}));
                    break true;
                }
                _ = tokio::time::sleep(wait) => {}
            }
            if self.feed(json!({"t": "tick"})).iter().any(|a| is(a, "connect")) {
                break true;
            }
            wait = self.until_due().unwrap_or(self.pace.steady).max(Duration::from_millis(1));
        };
        relay.link.mark_replaced(false);
        again
    }

    async fn keep_up(&mut self, front: &mut Front) {
        loop {
            let opened = tokio::select! {
                biased;
                _ = front.gone() => return,
                opened = self.open() => opened,
            };
            let (fall, stayed) = match opened {
                Ok(ws) => {
                    let since = Instant::now();
                    let fall = self.stay(ws, front).await;
                    self.desk.leave();
                    let Some(fall) = fall else { return };
                    (fall, Some(since.elapsed()))
                }
                Err(fall) => (fall, None),
            };
            if !self.rest(fall, stayed, front).await {
                return;
            }
        }
    }

    async fn run(mut self, mut front: Front) {
        loop {
            front.here().await;
            self.feed(json!({"t": "stop"}));
            self.feed(json!({"t": "start"}));
            self.keep_up(&mut front).await;
        }
    }
}

fn token_of(body: Result<Value, String>) -> Result<String, Fall> {
    parse_token(&body.map_err(Fall::of)?).map(|(token, _)| token).map_err(Fall::soon)
}

fn told_text(kind: FailKind) -> &'static str {
    match kind {
        FailKind::Transient => "即時連線暫時不通",
        FailKind::Refused => "後台沒有開放這台的即時連線",
    }
}

async fn run<F, Fut>(url: String, fetch: F, pace: Pace, sinks: Sinks, desk: Desk, front: Front, kind: &'static str)
where
    F: Fn() -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let core = LinkCore::new(pace.core).with_hello(kind, env!("CARGO_PKG_VERSION")).with_news(if kind == "app" { LINK_NEWS_LEVEL } else { 0 });
    Link { url, fetch, pace, sinks, core, born: Instant::now(), failures: 0, told: None, pressed: None, mismatched: false, desk }.run(front).await
}

pub(crate) fn link_url(base: &str) -> Option<String> {
    crate::bell::ws_origin(base).map(|origin| format!("{origin}/link"))
}

pub(crate) fn start(relay: Arc<Relay>, data_dir: &Path, tell: impl Fn(bool) + Send + 'static) -> Option<crate::rt::JoinHandle<()>> {
    let telling = relay.link.tell_replaced(tell);
    let task = start_with(relay, data_dir, Pace::default())?;
    crate::rt::spawn(telling);
    Some(task)
}

pub(crate) fn start_with(relay: Arc<Relay>, data_dir: &Path, pace: Pace) -> Option<crate::rt::JoinHandle<()>> {
    let log_to = relay.clone();
    start_logged(relay, data_dir, pace, Arc::new(move |l| log_to.log_line(l)))
}

pub(crate) fn start_logged(relay: Arc<Relay>, data_dir: &Path, pace: Pace, log: LogTo) -> Option<crate::rt::JoinHandle<()>> {
    let (kind, ring_to) = (relay.link_kind(), relay.clone());
    start_to(relay, data_dir, pace, Arc::new(move |r, _| ring_to.link.ring(r)), log, kind)
}

const PRESENCE_ASK: &str = "presence_ask";

pub(crate) fn start_to(relay: Arc<Relay>, data_dir: &Path, pace: Pace, ring: RingTo, log: LogTo, kind: &'static str) -> Option<crate::rt::JoinHandle<()>> {
    let flags = crate::settings::peek_in::<crate::settings::NamesDoc>(data_dir).value;
    if !flags.link_enabled {
        return None;
    }
    let url = link_url(relay.base())?;
    relay.link.on.store(true, Ordering::Relaxed);
    let front = Front::of(relay.clone());
    if flags.link_uplink {
        crate::link_uplink::lend_to_account(&relay.link.door, relay.base());
    }
    let desk = Desk::new(flags.link_uplink.then(|| relay.link.door.clone()));
    let (health_to, dir, tell) = (relay.clone(), data_dir.to_path_buf(), log.clone());
    let health = move |h| {
        if h != Health::Well {
            health_to.link.doing.line(false);
        }
        if let Some(line) = health_to.link.polls.set(h, || crate::settings::peek_in::<crate::settings::NamesDoc>(&dir).value.link_slow_poll) {
            tell(line);
        }
    };
    let asked = relay.clone();
    let ring: RingTo = Arc::new(move |r, frame| {
        if is(frame, "cmd") && frame["kind"] == PRESENCE_ASK {
            asked.presence_wake.notify_one();
        } else if !asked.link.doing.caught(frame) {
            if r == Ring::Joined {
                asked.link.doing.line(true);
            }
            ring(r, frame);
        }
    });
    let sinks = Sinks { ring, health: Arc::new(health), log };
    let fetch = move || {
        let r = relay.clone();
        async move {
            let got = r.api_with("link_token", Some(json!({})), Duration::from_secs(15)).await;
            if let Ok(body) = &got {
                r.link.polls.note_push(body["push"] == true);
                r.link.polls.note_push_cmds(crate::link_asks::Asks::listed(&body["push_cmds"]));
            }
            got
        }
    };
    Some(crate::rt::spawn(async move {
        tokio::join!(refill(front.clone(), sinks.ring.clone()), run(url, fetch, pace, sinks, desk, front, kind));
    }))
}
