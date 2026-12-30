use super::{ask, reply, Reading, Screen};
use crate::hex_lower::sha256_hex;
use crate::relay::Relay;
use serde_json::{json, Value};
use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::Notify;
use tokio::time::{timeout, Instant};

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

pub(super) fn sent(screen: &Screen) -> Value {
    let (text, options) = ask::masked(screen);
    let options: Vec<Value> = screen.options.iter().zip(options).map(|((n, _), label)| json!({ "n": n, "label": label })).collect();
    let body = json!({ "text": text, "options": options, "lang": screen.lang });
    json!({ "hash": sha256_hex(body.to_string().as_bytes()), "screen": body })
}

pub(super) async fn ask_with<F: Future<Output = Result<Value, String>>>(call: impl Fn(&'static str, Value) -> F, screen: &Screen) -> Option<Reading> {
    let body = sent(screen);
    let hash = body["hash"].clone();
    let asked = call("screen_read_ask", body).await.ok()?;
    let id = asked.get("id")?.clone();
    let until = Instant::now() + WAIT;
    while Instant::now() < until {
        let _ = timeout(LOOK_EVERY, ANSWERED.notified()).await;
        let Ok(got) = call("screen_read_get", json!({ "id": id })).await else { continue };
        match got["status"].as_str() {
            Some("ready") if got["hash"] == hash => return reply::reading(&got["reading"].to_string(), screen),
            Some("waiting") => {}
            _ => return None,
        }
    }
    None
}

pub(super) async fn ask_other_devices(screen: &Screen) -> Option<Reading> {
    let relay = RELAY.get()?;
    ask_with(|action, body| relay.api(action, Some(body)), screen).await
}

pub(super) fn asked_screen(one: &Value) -> Option<(String, Screen)> {
    let (id, screen) = (one["id"].as_str()?, &one["screen"]);
    let options: Option<Vec<(u32, String)>> = screen["options"].as_array()?.iter().map(|o| Some((u32::try_from(o["n"].as_u64()?).ok()?, o["label"].as_str()?.to_string()))).collect();
    Some((id.to_string(), Screen { hash: format!("asked-{id}"), text: screen["text"].as_str()?.to_string(), options: options?, lang: screen["lang"].as_str()?.to_string() }))
}

pub(super) async fn answer_with<F, R>(call: impl Fn(&'static str, Value) -> F, read: impl Fn(Screen) -> R) -> usize
where
    F: Future<Output = Result<Value, String>>,
    R: Future<Output = Option<Reading>>,
{
    let Ok(taken) = call("screen_read_take", json!({})).await else { return 0 };
    let mut answered = 0;
    for (id, screen) in taken["asks"].as_array().into_iter().flatten().filter_map(asked_screen) {
        let reading = read(screen).await.map_or(Value::Null, |r| super::shown(&r));
        match call("screen_read_answer", json!({ "id": id, "reading": reading })).await {
            Ok(_) => answered += 1,
            Err(why) => elog!("[ASN] could not hand back a screen reading: {why}"),
        }
    }
    answered
}

pub async fn serve(relay: Arc<Relay>, data_dir: PathBuf, signed_in: impl Fn() -> bool) {
    if RELAY.set(relay.clone()).is_err() {
        return;
    }
    let dir = data_dir.clone();
    relay.set_caps_source(CAP, Arc::new(move || able(&dir).then(|| json!({ CAP: 1 }))));
    loop {
        ASKED.notified().await;
        if signed_in() && able(&data_dir) {
            answer_with(|action, body| relay.api(action, Some(body)), |screen| super::read_for_other(&data_dir, screen)).await;
        }
    }
}

fn able(data_dir: &std::path::Path) -> bool {
    crate::settings::account_security::screen_reading(data_dir) && super::claude::installed()
}
