use super::{ask, reply, Reading, Screen};
use crate::hex_lower::sha256_hex;
use crate::relay::Relay;
use serde_json::{json, Value};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::Notify;
use tokio::time::{sleep, Instant};

pub const CAP: &str = "screen_read";
pub(super) const LOOK_EVERY: Duration = Duration::from_secs(4);
pub(super) const WAIT: Duration = Duration::from_secs(40);

static RELAY: OnceLock<Arc<Relay>> = OnceLock::new();
static ASKED: Notify = Notify::const_new();
static ANSWERED: Notify = Notify::const_new();

pub fn rang() {
    ASKED.notify_one();
    ANSWERED.notify_waiters();
}

pub(super) fn sent(screen: &Screen) -> Option<Value> {
    let (text, options) = ask::masked(screen)?;
    let options: Vec<Value> = screen.options.iter().zip(options).map(|((n, _), label)| json!({ "n": n, "label": label })).collect();
    let body = json!({ "text": text, "options": options, "lang": screen.lang });
    Some(json!({ "hash": sha256_hex(body.to_string().as_bytes()), "screen": body }))
}

pub(super) trait Backend {
    async fn ask(&self, body: Value) -> Result<Value, String>;
    async fn get(&self, body: Value) -> Result<Value, String>;
    async fn take(&self) -> Result<Value, String>;
    async fn answer(&self, body: Value) -> Result<Value, String>;
}

impl Backend for Relay {
    async fn ask(&self, body: Value) -> Result<Value, String> {
        self.api("screen_read_ask", Some(body)).await
    }
    async fn get(&self, body: Value) -> Result<Value, String> {
        self.api("screen_read_get", Some(body)).await
    }
    async fn take(&self) -> Result<Value, String> {
        self.api("screen_read_take", Some(json!({}))).await
    }
    async fn answer(&self, body: Value) -> Result<Value, String> {
        self.api("screen_read_answer", Some(body)).await
    }
}

pub(super) async fn ask_with(backend: &impl Backend, screen: &Screen) -> Option<Reading> {
    let body = sent(screen)?;
    let hash = body["hash"].clone();
    let asked = backend.ask(body).await.inspect_err(|why| elog!("[ASN] my other devices could not be asked: {why}")).ok()?;
    let id = asked.get("id")?.clone();
    let until = Instant::now() + WAIT;
    while Instant::now() < until {
        tokio::select! {
            _ = ANSWERED.notified() => {}
            _ = sleep(LOOK_EVERY) => {}
        }
        match backend.get(json!({ "id": id })).await {
            Err(why) => elog!("[ASN] no word yet from my other device: {why}"),
            Ok(got) if got["status"] == "waiting" => {}
            Ok(got) if got["status"] == "ready" && got["hash"] == hash => return reply::reading(&got["reading"].to_string(), screen),
            Ok(_) => return None,
        }
    }
    None
}

pub(super) async fn ask_other_devices(screen: &Screen) -> Option<Reading> {
    ask_with(RELAY.get()?.as_ref(), screen).await
}

pub(super) fn asked_screen(one: &Value) -> Option<(String, Screen)> {
    let (id, screen) = (one["id"].as_str()?, &one["screen"]);
    let options: Option<Vec<(u32, String)>> = screen["options"].as_array()?.iter().map(|o| Some((u32::try_from(o["n"].as_u64()?).ok()?, o["label"].as_str()?.to_string()))).collect();
    Some((id.to_string(), Screen { hash: format!("asked-{id}"), text: screen["text"].as_str()?.to_string(), options: options?, lang: screen["lang"].as_str()?.to_string() }))
}

pub(super) async fn answer_with<R: Future<Output = Option<Reading>>>(backend: &impl Backend, read: impl Fn(Screen) -> R) -> usize {
    let taken = match backend.take().await {
        Ok(taken) => taken,
        Err(why) => {
            elog!("[ASN] could not fetch screens to read for my other devices: {why}");
            return 0;
        }
    };
    let mut answered = 0;
    for (id, screen) in taken["asks"].as_array().into_iter().flatten().filter_map(asked_screen) {
        let reading = read(screen).await.map_or(Value::Null, |r| super::shown(&r));
        match backend.answer(json!({ "id": id, "reading": reading })).await {
            Ok(_) => answered += 1,
            Err(why) => elog!("[ASN] could not hand back a screen reading: {why}"),
        }
    }
    answered
}

pub(super) fn caps(data_dir: &Path, has_claude: bool) -> Option<Value> {
    can_read(data_dir, has_claude).then(|| json!({ CAP: 1 }))
}

fn can_read(data_dir: &Path, has_claude: bool) -> bool {
    crate::settings::account_security::screen_reading(data_dir) && has_claude
}

pub(super) async fn when_rung<R: Future<Output = Option<Reading>>>(backend: &impl Backend, data_dir: &Path, signed_in: bool, has_claude: bool, read: impl Fn(Screen) -> R) -> usize {
    if !signed_in || !can_read(data_dir, has_claude) {
        return 0;
    }
    answer_with(backend, read).await
}

pub async fn serve(relay: Arc<Relay>, data_dir: PathBuf, signed_in: impl Fn() -> bool) {
    use super::claude::installed;
    if RELAY.set(relay.clone()).is_err() {
        return;
    }
    super::unknown::live_in(data_dir.clone());
    let dir = data_dir.clone();
    relay.set_caps_source(CAP, Arc::new(move || caps(&dir, installed())));
    loop {
        ASKED.notified().await;
        when_rung(relay.as_ref(), &data_dir, signed_in(), installed(), |screen| super::read_for_other(&super::READINGS, screen, |s| super::read_here(&data_dir, s))).await;
    }
}
