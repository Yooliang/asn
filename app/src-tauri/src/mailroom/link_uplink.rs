use crate::link_core::LinkConfig;
use crate::link_run::lock;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot};

const PER_CONN: usize = 12;
const PER_MINUTE: usize = 200;
const FRAME_MAX: usize = 240 * 1024;
const SLOWEST: Duration = Duration::from_secs(20);

#[derive(serde::Deserialize)]
struct RetryTable {
    safe: HashSet<String>,
    unless: BTreeMap<String, Vec<String>>,
    keyed: BTreeMap<String, String>,
}

fn retry_table() -> &'static RetryTable {
    static TABLE: OnceLock<RetryTable> = OnceLock::new();
    TABLE.get_or_init(|| serde_json::from_str(include_str!("../../../../supabase/functions/_shared/action_retry.json")).expect("action_retry.json"))
}

fn whole_number(v: &Value) -> bool {
    match v {
        Value::String(s) => (1..=15).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit()),
        v => v.as_u64().is_some(),
    }
}

pub(crate) fn can_resend(action: &str, query: &Map<String, Value>, body: Option<&Value>) -> bool {
    let table = retry_table();
    let sent = |key: &str| body.and_then(|b| b.get(key)).or_else(|| query.get(key));
    let writes = || table.unless.get(action).is_some_and(|keys| keys.iter().any(|k| sent(k).is_some_and(|v| !v.is_null())));
    let Some(key) = table.keyed.get(action) else { return table.safe.contains(action) && !writes() };
    match sent(key) {
        Some(v) if action == "room_read" => whole_number(v),
        Some(Value::String(s)) => !s.is_empty(),
        Some(v) => v.is_number(),
        None => false,
    }
}

fn split_action(action: &str) -> (String, Map<String, Value>) {
    let (name, query) = action.split_once('&').unwrap_or((action, ""));
    let pairs = reqwest::Url::parse(&format!("http://q/?{query}")).map(|u| u.query_pairs().map(|(k, v)| (k.into_owned(), json!(v))).collect()).unwrap_or_default();
    (name.to_string(), pairs)
}

pub(crate) enum Answer {
    Done(u16, Value),
    Https,
    Lost,
}

pub(crate) struct Call {
    action: String,
    query: Map<String, Value>,
    body: Option<Value>,
    sign: Option<String>,
    resend: bool,
    reply: oneshot::Sender<Answer>,
}

impl Call {
    fn new(action: &str, body: Option<Value>, sign: Option<&str>) -> (Call, oneshot::Receiver<Answer>) {
        let (action, query) = split_action(action);
        let (reply, answer) = oneshot::channel();
        let resend = can_resend(&action, &query, body.as_ref());
        (Call { action, query, body, sign: sign.filter(|s| !s.is_empty()).map(str::to_string), resend, reply }, answer)
    }

    fn frame(&self, id: &str) -> String {
        let mut frame = json!({"v": 1, "t": "req", "id": id, "a": self.action, "q": self.query, "b": self.body});
        if let Some(s) = &self.sign {
            frame["s"] = json!(s);
        }
        frame.to_string()
    }
}

fn unanswered(resend: bool) -> Answer {
    if resend { Answer::Https } else { Answer::Lost }
}

fn read_answer(frame: &Value, resend: bool) -> Answer {
    let status = frame["status"].as_u64().and_then(|s| u16::try_from(s).ok()).unwrap_or(0);
    match (status, frame["err"].as_str().unwrap_or_default()) {
        (401, _) | (403, "https_only") | (413, "too_large") | (429, "busy") => Answer::Https,
        (0 | 502..=504, _) => unanswered(resend),
        _ => Answer::Done(status, frame["b"].clone()),
    }
}

#[derive(Default)]
pub(crate) struct Door(Mutex<Option<mpsc::UnboundedSender<Call>>>);

#[derive(Clone)]
pub(crate) struct LentDoor {
    pub(crate) door: Arc<Door>,
    pub(crate) base: String,
}

static ACCOUNT_DOOR: Mutex<Option<LentDoor>> = Mutex::new(None);

pub(crate) fn lend_to_account(door: &Arc<Door>, base: &str) {
    *lock(&ACCOUNT_DOOR) = Some(LentDoor { door: door.clone(), base: base.to_string() });
}

pub(crate) fn account_door() -> Option<LentDoor> {
    lock(&ACCOUNT_DOOR).clone()
}

pub(crate) async fn ask_as_owner(lent: Option<&LentDoor>, relay_url: &str, token: &str, action: &str, node_key: Option<&str>, body: &Value) -> Answer {
    if node_key.is_some() || token.is_empty() {
        return Answer::Https;
    }
    let Some(l) = lent.filter(|l| l.base.trim_end_matches('/') == relay_url.trim_end_matches('/')) else { return Answer::Https };
    let answer = l.door.ask(action, Some(body), Some(token), SLOWEST).await;
    match &answer {
        Answer::Lost => elog!("[ASN] account action {action} sent over the link got no answer"),
        Answer::Done(status, _) if *status >= 500 => elog!("[ASN] account action {action} sent over the link: server HTTP {status}"),
        _ => {}
    }
    answer
}

impl Door {
    pub(crate) fn is_open(&self) -> bool {
        lock(&self.0).is_some()
    }

    pub(crate) async fn ask(&self, action: &str, body: Option<&Value>, sign: Option<&str>, wait: Duration) -> Answer {
        let Some(to) = lock(&self.0).clone() else { return Answer::Https };
        if wait < Duration::from_millis(LinkConfig::default().timeout_ms as u64) || wait > SLOWEST {
            return Answer::Https;
        }
        let (call, answer) = Call::new(action, body.cloned(), sign);
        let resend = call.resend;
        if to.send(call).is_err() {
            return Answer::Https;
        }
        match tokio::time::timeout(wait, answer).await {
            Ok(Ok(answer)) => answer,
            _ => unanswered(resend),
        }
    }
}

pub(crate) struct Desk {
    door: Option<Arc<Door>>,
    waiting: Option<mpsc::UnboundedReceiver<Call>>,
    live: HashMap<String, Call>,
    https_only: HashSet<String>,
    sent: VecDeque<Instant>,
    last: u64,
    late: bool,
    refused: bool,
}

impl Desk {
    pub(crate) fn new(door: Option<Arc<Door>>) -> Desk {
        Desk { door, waiting: None, live: HashMap::new(), https_only: HashSet::new(), sent: VecDeque::new(), last: 0, late: false, refused: false }
    }

    pub(crate) fn idle(&self) -> bool {
        self.door.is_some() && self.waiting.is_none()
    }

    pub(crate) fn first_refusal(&mut self) -> bool {
        !std::mem::replace(&mut self.refused, true)
    }

    pub(crate) fn greet(&mut self) -> (Option<Value>, oneshot::Receiver<Answer>) {
        let (call, answer) = Call::new("whoami", None, None);
        (self.take(call), answer)
    }

    pub(crate) fn open(&mut self) {
        let (tx, rx) = mpsc::unbounded_channel();
        if let Some(door) = &self.door {
            *lock(&door.0) = Some(tx);
            self.waiting = Some(rx);
        }
    }

    pub(crate) async fn next(&mut self) -> Call {
        match &mut self.waiting {
            Some(rx) => match rx.recv().await {
                Some(call) => call,
                None => std::future::pending().await,
            },
            None => std::future::pending().await,
        }
    }

    pub(crate) fn take(&mut self, call: Call) -> Option<Value> {
        while self.sent.front().is_some_and(|at| at.elapsed() >= Duration::from_secs(60)) {
            self.sent.pop_front();
        }
        self.last += 1;
        let id = format!("u{}", self.last);
        if self.https_only.contains(&call.action) || self.live.len() >= PER_CONN || self.sent.len() >= PER_MINUTE || call.frame(&id).len() > FRAME_MAX {
            call.reply.send(Answer::Https).ok();
            return None;
        }
        self.sent.push_back(Instant::now());
        let event = json!({"t": "request", "id": id, "action": call.action, "retry": call.resend});
        self.live.insert(id, call);
        Some(event)
    }

    pub(crate) fn text(&self, frame: &Value) -> String {
        match frame["id"].as_str().and_then(|id| Some((id, self.live.get(id)?))) {
            Some((id, call)) => call.frame(id),
            None => frame.to_string(),
        }
    }

    pub(crate) fn settle(&mut self, actions: &[Value], frame: &Value) {
        for action in actions {
            let Some((call, t)) = action["id"].as_str().and_then(|id| self.live.remove(id)).zip(action["t"].as_str()) else { continue };
            let answer = match t {
                "resolve" => read_answer(frame, call.resend),
                _ => {
                    self.late = true;
                    self.shut();
                    unanswered(call.resend)
                }
            };
            if frame["err"] == "https_only" {
                self.https_only.insert(call.action);
            }
            call.reply.send(answer).ok();
        }
    }

    pub(crate) fn went_late(&mut self) -> bool {
        let late = std::mem::take(&mut self.late) && self.waiting.is_some();
        if late {
            self.close();
        }
        late
    }

    fn shut(&self) {
        if let Some(door) = &self.door {
            *lock(&door.0) = None;
        }
    }

    fn close(&mut self) {
        self.shut();
        if let Some(mut rx) = self.waiting.take() {
            rx.close();
            while let Ok(call) = rx.try_recv() {
                call.reply.send(Answer::Https).ok();
            }
        }
    }

    pub(crate) fn leave(&mut self) {
        self.close();
        for (_, call) in self.live.drain() {
            call.reply.send(unanswered(call.resend)).ok();
        }
        self.late = false;
    }
}

impl Drop for Desk {
    fn drop(&mut self) {
        self.leave();
    }
}
