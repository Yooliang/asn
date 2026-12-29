use super::core::BridgeLog;
use crate::heartbeat::now_ms;
use crate::key_tables::RequestIdSet;
use crate::relay::Relay;
use serde_json::Value;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const KEEP_MS: u64 = 7 * 24 * 3_600_000;
const AGAIN_MS: [u64; 3] = [5_000, 15_000, 45_000];

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct Unsent {
    action: String,
    id: String,
    body: Value,
    at_ms: u64,
}

impl Unsent {
    fn same_op(&self, o: &Unsent) -> bool {
        self.action == o.action && self.id == o.id
    }
    fn key(&self) -> String {
        format!("{} {}", self.action, self.id)
    }
}

enum Sent {
    Arrived,
    Over,
    Later(String),
}

pub(crate) struct Kept(Unsent);

pub(crate) struct ResultOutbox {
    relay: Arc<Relay>,
    log: Arc<BridgeLog>,
    file: Option<PathBuf>,
    sending: Mutex<RequestIdSet>,
    round: tokio::sync::Mutex<()>,
    again: AtomicBool,
    again_ms: &'static [u64],
}

impl ResultOutbox {
    pub(crate) fn new(relay: Arc<Relay>, log: Arc<BridgeLog>, file: Option<PathBuf>) -> Arc<ResultOutbox> {
        ResultOutbox::with_again(relay, log, file, if cfg!(test) { &[] } else { &AGAIN_MS })
    }

    fn with_again(relay: Arc<Relay>, log: Arc<BridgeLog>, file: Option<PathBuf>, again_ms: &'static [u64]) -> Arc<ResultOutbox> {
        Arc::new(ResultOutbox { relay, log, file, sending: Default::default(), round: Default::default(), again: AtomicBool::new(false), again_ms })
    }

    pub(crate) async fn report(self: &Arc<Self>, action: &str, body: Value) {
        let kept = self.keep(action, body);
        self.send(kept).await;
    }

    pub(crate) fn keep(&self, action: &str, body: Value) -> Kept {
        let id = body.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let item = Unsent { action: action.to_string(), id, body, at_ms: now_ms() };
        self.sending().insert(item.key());
        self.change(|all| {
            all.retain(|x| !x.same_op(&item));
            all.push(item.clone());
        });
        Kept(item)
    }

    pub(crate) async fn send(self: &Arc<Self>, Kept(item): Kept) {
        let sent = self.send_one(&item).await;
        self.sending().remove(&item.key());
        if let Sent::Later(why) = sent {
            self.log.line(&format!("{} failed id={}: {why} (kept, will report again)", item.action, item.id));
            self.again_soon();
        }
    }

    pub(crate) fn unsent(&self) -> RequestIdSet {
        self.waiting().into_iter().map(|x| x.id).collect()
    }

    pub(crate) fn resend(self: &Arc<Self>) {
        if self.waiting().is_empty() {
            return;
        }
        let me = self.clone();
        tokio::spawn(async move {
            me.resend_round().await;
        });
    }

    fn again_soon(self: &Arc<Self>) {
        if self.again_ms.is_empty() || self.again.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.clone();
        tokio::spawn(async move {
            for ms in me.again_ms {
                tokio::time::sleep(Duration::from_millis(*ms)).await;
                me.resend_round().await;
                if me.waiting().is_empty() {
                    break;
                }
            }
            me.again.store(false, Ordering::SeqCst);
        });
    }

    async fn resend_round(&self) {
        let Ok(_one) = self.round.try_lock() else { return };
        for item in self.waiting() {
            if self.sending().contains(&item.key()) {
                continue;
            }
            match self.send_one(&item).await {
                Sent::Arrived => self.log.line(&format!("{} id={} reported late", item.action, item.id)),
                Sent::Over => self.log.line(&format!("{} id={} dropped: already over at backend", item.action, item.id)),
                Sent::Later(why) if crate::err_code::is_api_connect_failed(&why) => return,
                Sent::Later(_) => {}
            }
        }
    }

    async fn send_one(&self, item: &Unsent) -> Sent {
        let body = Some(item.body.clone());
        let answer = match item.action.as_str() {
            "partner_op_result" => self.relay.api("partner_op_result", body).await,
            "launch_result" => self.relay.api("launch_result", body).await,
            "launch_cancel_result" => self.relay.api("launch_cancel_result", body).await,
            _ => Err("HTTP 404 not_found".to_string()),
        };
        let sent = match answer {
            Ok(_) => Sent::Arrived,
            Err(e) if e.ends_with("HTTP 404 not_found") || e.contains(" HTTP 400") => Sent::Over,
            Err(e) => return Sent::Later(e),
        };
        self.change(|all| all.retain(|x| !(x.same_op(item) && x.body == item.body)));
        sent
    }

    fn sending(&self) -> std::sync::MutexGuard<'_, RequestIdSet> {
        self.sending.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn load(&self) -> Vec<Unsent> {
        let text = self.file.as_ref().and_then(|f| std::fs::read_to_string(f).ok());
        text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    }

    fn waiting(&self) -> Vec<Unsent> {
        let now = now_ms();
        self.load().into_iter().filter(|x| now.saturating_sub(x.at_ms) < KEEP_MS).collect()
    }

    fn change(&self, edit: impl FnOnce(&mut Vec<Unsent>)) {
        static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
        let Some(file) = &self.file else { return };
        let _held = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = self.waiting();
        edit(&mut all);
        let text = serde_json::to_string(&all).unwrap_or_else(|_| "[]".to_string());
        if let Err(e) = crate::settings::atomic::write(file, text.as_bytes(), crate::settings::atomic::QUEUE) {
            self.log.line(&format!("unsent results save failed: {e}"));
        }
    }
}

#[cfg(test)]
#[path = "result_outbox/tests.rs"]
mod tests;
