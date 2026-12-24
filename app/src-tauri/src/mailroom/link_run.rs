use crate::bell::{bell_kind, Ring};
use crate::link_core::{version_note, LinkConfig, LinkCore};
use crate::relay::presence_token::{fail_kind_of_err, parse_token, renew_delay, retry_delay, FailKind};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::net::TcpStream;
use tokio::sync::broadcast;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, SEC_WEBSOCKET_PROTOCOL};
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};

const PROTOCOL: &str = "asn-link.v1";
const CLOSE_EXPIRED: u16 = 4401;
const APP_CLOSES: std::ops::RangeInclusive<u16> = 4000..=4999;
const RING_BACKLOG: usize = 64;
const OPEN_WAIT: Duration = Duration::from_secs(20);
const TOKEN_MARGIN: Duration = Duration::from_secs(15);

pub(crate) struct Rings(broadcast::Sender<Ring>);

impl Default for Rings {
    fn default() -> Rings {
        Rings(broadcast::channel(RING_BACKLOG).0)
    }
}

impl Rings {
    pub(crate) fn subscribe(&self) -> broadcast::Receiver<Ring> {
        self.0.subscribe()
    }

    pub(crate) fn ring(&self, ring: Ring) {
        self.0.send(ring).ok();
    }
}

pub(crate) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

pub(crate) async fn hear(mut rings: broadcast::Receiver<Ring>, url: String, topic: String, on_ring: impl Fn(&Ring) + Send + 'static) {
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
    tokio::join!(crate::bell::run(url, topic, move |ring| lock(&by_bell)(ring)), by_link);
}

#[derive(Clone)]
pub(crate) struct Sinks {
    pub(crate) ring: Arc<dyn Fn(Ring, &Value) + Send + Sync>,
    pub(crate) log: Arc<dyn Fn(&str) + Send + Sync>,
}

#[derive(Clone, Copy)]
pub(crate) struct Pace {
    pub(crate) core: LinkConfig,
    pub(crate) life: Duration,
    pub(crate) steady: Duration,
    pub(crate) rest: fn(FailKind, u32) -> Duration,
    pub(crate) jitter: fn() -> u32,
}

impl Default for Pace {
    fn default() -> Pace {
        Pace { core: LinkConfig::default(), life: Duration::from_secs(1800), steady: Duration::from_secs(60), rest: retry_delay, jitter: crate::relay::jitter_rand }
    }
}

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct Pass {
    token: String,
    good_until: Instant,
}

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
}

struct Link<F> {
    url: String,
    fetch: F,
    pace: Pace,
    sinks: Sinks,
    core: LinkCore,
    born: Instant,
    pass: Option<Pass>,
    failures: u32,
    told: Option<&'static str>,
    mismatched: bool,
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

    fn keep(&mut self, body: Value) -> Result<String, Fall> {
        let (token, expires_in) = parse_token(&body).map_err(Fall::soon)?;
        self.pass = Some(Pass { token: token.clone(), good_until: Instant::now() + expires_in.saturating_sub(TOKEN_MARGIN) });
        Ok(token)
    }

    async fn token(&mut self) -> Result<String, Fall> {
        if let Some(p) = self.pass.as_ref().filter(|p| Instant::now() < p.good_until) {
            return Ok(p.token.clone());
        }
        let body = (self.fetch)().await.map_err(Fall::of)?;
        self.keep(body)
    }

    async fn open(&mut self) -> Result<Socket, Fall> {
        let token = self.token().await?;
        let mut req = self.url.as_str().into_client_request().map_err(|e| Fall::soon(e.to_string()))?;
        let mut offer = HeaderValue::from_str(&format!("{PROTOCOL}, {token}")).map_err(|_| Fall::soon("後台給的憑證放不進標頭"))?;
        offer.set_sensitive(true);
        req.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL, offer);
        match tokio::time::timeout(OPEN_WAIT, connect_async(req)).await {
            Ok(Ok((ws, _))) => Ok(ws),
            Ok(Err(WsError::Http(res))) => {
                self.pass = None;
                Err(Fall::of(format!("link HTTP {}", res.status().as_u16())))
            }
            Ok(Err(e)) => Err(Fall::soon(e.to_string())),
            Err(_) => Err(Fall::soon("連線等太久")),
        }
    }

    async fn act(&mut self, actions: Vec<Value>, frame: &Value, ws: &mut Socket) -> Result<(), Fall> {
        let note = mismatch_note(&actions);
        for action in actions {
            if is(&action, "send") {
                ws.send(Message::text(action["frame"].to_string())).await.map_err(|e| Fall::soon(e.to_string()))?;
            } else if is(&action, "deliver") || is(&action, "bell") {
                (self.sinks.ring)(Ring::Bell(bell_kind(&json!({ "kind": frame["kind"] }))), frame);
            } else if is(&action, "resync") {
                (self.sinks.ring)(Ring::Joined, &Value::Null);
                self.feed(json!({"t": "resynced", "cursor": frame["seq"]}));
            } else if is(&action, "close") {
                ws.close(None).await.ok();
                return Err(Fall { note, ..Fall::soon("心跳沒有回應，或常駐層請這台先退回門鈴") });
            } else if is(&action, "agreed") && std::mem::take(&mut self.mismatched) {
                self.told = None;
                (self.sinks.log)("版本對上了，恢復即時連線");
            }
        }
        Ok(())
    }

    async fn stay(&mut self, mut ws: Socket) -> Fall {
        let opened = self.feed(json!({"t": "opened"}));
        if let Err(fall) = self.act(opened, &Value::Null, &mut ws).await {
            return fall;
        }
        (self.sinks.ring)(Ring::Joined, &Value::Null);
        let mut renew_at = tokio::time::Instant::now() + renew_delay(self.pace.life, (self.pace.jitter)());
        let mut renew_fails = 0u32;
        let mut fetching: Option<Pin<Box<Fut>>> = None;
        loop {
            let due = self.until_due().unwrap_or(self.pace.life);
            let mut frame = Value::Null;
            let actions = tokio::select! {
                _ = tokio::time::sleep(due) => self.feed(json!({"t": "tick"})),
                _ = tokio::time::sleep_until(renew_at), if fetching.is_none() => {
                    fetching = Some(Box::pin((self.fetch)()));
                    continue;
                }
                got = fetched(&mut fetching) => {
                    fetching = None;
                    match got.map_err(Fall::of).and_then(|body| self.keep(body)) {
                        Ok(token) => {
                            renew_fails = 0;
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
                    Some(Ok(Message::Close(close))) => return Fall::closed(close.map(|c| c.code.into())),
                    Some(Ok(_)) => continue,
                    Some(Err(_)) | None => return Fall::closed(None),
                },
            };
            if let Err(fall) = self.act(actions, &frame, &mut ws).await {
                return fall;
            }
        }
    }

    async fn rest(&mut self, fall: Fall, stayed: Option<Duration>) {
        let steady = stayed.is_some_and(|d| d >= self.pace.steady);
        if steady {
            self.failures = 0;
            self.told = None;
        }
        if fall.code == Some(CLOSE_EXPIRED) {
            self.pass = None;
        }
        let floor = if steady && fall.kind == FailKind::Transient {
            Duration::ZERO
        } else {
            self.failures = self.failures.saturating_add(1);
            (self.pace.rest)(fall.kind, self.failures)
        };
        let closed = self.feed(json!({"t": "closed", "code": fall.code}));
        let note = fall.note.or(mismatch_note(&closed));
        self.mismatched |= note.is_some();
        let mut wait = self.until_due().unwrap_or_default().max(floor);
        let text = note.unwrap_or(told_text(fall.kind));
        if self.told != Some(text) {
            self.told = Some(text);
            let detail = if note.is_some() { String::new() } else { format!("，先照舊用門鈴：{}", fall.why) };
            (self.sinks.log)(&format!("{text}，{} 秒後再試{detail}", wait.as_secs()));
        }
        loop {
            tokio::time::sleep(wait).await;
            if self.feed(json!({"t": "tick"})).iter().any(|a| is(a, "connect")) {
                return;
            }
            wait = self.until_due().unwrap_or(self.pace.steady).max(Duration::from_millis(1));
        }
    }

    async fn run(mut self) {
        self.feed(json!({"t": "start"}));
        loop {
            let (fall, stayed) = match self.open().await {
                Ok(ws) => {
                    let since = Instant::now();
                    (self.stay(ws).await, Some(since.elapsed()))
                }
                Err(fall) => (fall, None),
            };
            self.rest(fall, stayed).await;
        }
    }
}

fn told_text(kind: FailKind) -> &'static str {
    match kind {
        FailKind::Transient => "即時連線暫時不通",
        FailKind::Refused => "後台沒有開放這台的即時連線",
    }
}

pub(crate) async fn run<F, Fut>(url: String, fetch: F, pace: Pace, sinks: Sinks, kind: &'static str)
where
    F: Fn() -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let core = LinkCore::new(pace.core).with_hello(kind, env!("CARGO_PKG_VERSION"));
    Link { url, fetch, pace, sinks, core, born: Instant::now(), pass: None, failures: 0, told: None, mismatched: false }.run().await
}

pub(crate) fn link_url(base: &str) -> Option<String> {
    crate::bell::ws_origin(base).map(|origin| format!("{origin}/link"))
}

pub(crate) fn start(relay: Arc<crate::relay::Relay>, data_dir: &Path) -> Option<crate::rt::JoinHandle<()>> {
    start_with(relay, data_dir, Pace::default())
}

pub(crate) fn start_with(relay: Arc<crate::relay::Relay>, data_dir: &Path, pace: Pace) -> Option<crate::rt::JoinHandle<()>> {
    let kind = relay.link_kind();
    let (ring_to, log_to) = (relay.clone(), relay.clone());
    let sinks = Sinks { ring: Arc::new(move |r, _| ring_to.link.ring(r)), log: Arc::new(move |l| log_to.log_line(l)) };
    start_to(relay, data_dir, pace, sinks, kind)
}

pub(crate) fn start_to(relay: Arc<crate::relay::Relay>, data_dir: &Path, pace: Pace, sinks: Sinks, kind: &'static str) -> Option<crate::rt::JoinHandle<()>> {
    if !crate::settings::peek_in::<crate::settings::NamesDoc>(data_dir).value.link_enabled {
        return None;
    }
    let url = link_url(relay.base())?;
    let fetch = move || {
        let r = relay.clone();
        async move { r.api_with("link_token", Some(json!({})), Duration::from_secs(15)).await }
    };
    Some(crate::rt::spawn(run(url, fetch, pace, sinks, kind)))
}
