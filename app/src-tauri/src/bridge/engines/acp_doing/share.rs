use super::{board, runs_of, RUNS_KEPT};
use crate::bridge::core::BridgeLog;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::PartnerId;
use crate::relay::Relay;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast::error::RecvError;
use tokio::time::Instant;

const EVERY: Duration = Duration::from_secs(2);
const WATCH_FOR: Duration = Duration::from_secs(75);
const WATCHES_MAX: usize = 16;
const RUNS_BYTES: usize = 120 * 1024;

struct Watch {
    who: (PartnerId, String),
    until: Instant,
    sent: Vec<Value>,
    owed: bool,
}

fn still(run: &Value) -> Value {
    let mut run = run.clone();
    if let Some(o) = run.as_object_mut() {
        o.remove("age");
        o.remove("idle");
    }
    run
}

fn fitting(mut runs: Vec<Value>) -> Vec<Value> {
    let mut size: usize = runs.iter().map(|r| r.to_string().len()).sum();
    while runs.len() > RUNS_KEPT || size > RUNS_BYTES && runs.len() > 1 {
        size -= runs.remove(0).to_string().len();
    }
    runs
}

fn take(watches: &mut Vec<Watch>, ask: &Value, now: Instant) {
    let (Some(partner), Some(to)) = (ask["partner"].as_str().and_then(|p| p.parse::<PartnerId>().ok()), ask["to"].as_str()) else { return };
    let who = (partner, to.to_string());
    let until = now + WATCH_FOR;
    let at = watches.iter().position(|w| w.who == who);
    let mut watch = at.map(|i| watches.remove(i)).unwrap_or(Watch { who, until, sent: vec![], owed: true });
    if ask["fresh"] == true {
        watch.sent.clear();
    }
    watches.push(Watch { until, owed: true, ..watch });
    let over = watches.len().saturating_sub(WATCHES_MAX);
    watches.drain(..over);
}

fn due(watches: &mut Vec<Watch>, now: Instant) -> Vec<Watch> {
    watches.drain(..).filter(|w| w.until > now).collect()
}

async fn tell(relay: &Relay, directory: &PartnerDirectory, log: &BridgeLog, watch: &mut Watch) -> bool {
    let runs = runs_of(board(), directory, &watch.who.0);
    let now: Vec<Value> = runs.iter().map(still).collect();
    let news: Vec<Value> = runs.into_iter().zip(&now).filter(|(_, s)| !watch.sent.contains(s)).map(|(r, _)| r).collect();
    if news.is_empty() && !watch.owed {
        return true;
    }
    let body = json!({ "to": watch.who.1, "partner": watch.who.0.to_string(), "all": watch.sent.is_empty(), "runs": fitting(news) });
    match relay.api("doing_tell", Some(body)).await {
        Ok(got) if got["reached"] == true => {
            (watch.sent, watch.owed) = (now, false);
            true
        }
        Ok(_) => false,
        Err(e) => {
            log.line(&format!("partner steps not sent, waiting to be asked again: {e}"));
            false
        }
    }
}

pub async fn run(relay: Arc<Relay>, directory: Option<PartnerDirectory>, log: Arc<BridgeLog>) {
    let Some(directory) = directory else { return };
    let mut asks = relay.link.doing.asks();
    let mut watches: Vec<Watch> = vec![];
    loop {
        let idle = watches.is_empty();
        tokio::select! {
            ask = asks.recv() => match ask {
                Ok(ask) => take(&mut watches, &ask, Instant::now()),
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => return,
            },
            _ = tokio::time::sleep(EVERY), if !idle => {}
        }
        let mut kept = vec![];
        for mut watch in due(&mut watches, Instant::now()) {
            if tell(&relay, &directory, &log, &mut watch).await {
                kept.push(watch);
            }
        }
        watches = kept;
    }
}

#[cfg(test)]
mod tests;
