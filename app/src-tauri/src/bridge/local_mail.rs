use crate::bridge::clock_step::moved_back;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use tokio::sync::Notify;

const KEEP_MS: u64 = 24 * 60 * 60 * 1000;
const AGAIN_MS: u64 = 30_000;

#[derive(Default)]
pub(crate) struct LocalMail {
    waiting: Mutex<Vec<Value>>,
    pub(crate) ring: Notify,
    tried: AtomicU64,
}

impl LocalMail {
    fn waiting(&self) -> MutexGuard<'_, Vec<Value>> {
        self.waiting.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn put(&self, node: &str, from: &str, to: &str, text: &str, now_ms: u64) {
        let id = crate::relay::new_client_id();
        self.waiting().push(json!({ "id": id, "from_node": node, "from_agent": from, "to_agent": to, "body": text, "trust": "member", "expects_reply": false, "created_at": crate::timeutil::iso_secs(now_ms as i64), "at": now_ms }));
        self.ring.notify_one();
    }

    pub(crate) fn try_now(&self, now: u64) {
        self.tried.store(now, Ordering::Relaxed);
    }

    pub(crate) fn again(&self, now: u64) -> bool {
        now.saturating_sub(self.tried.load(Ordering::Relaxed)) >= AGAIN_MS
    }

    pub(crate) fn clock_back(&self, by_ms: u64, now: u64) {
        self.tried.store(0, Ordering::Relaxed);
        for letter in self.waiting().iter_mut() {
            letter["at"] = json!(moved_back(letter["at"].as_u64().unwrap_or(now), by_ms, now));
            letter["next"] = json!(now);
        }
    }

    pub(crate) fn box_failed(&self, id: &str, now: u64) -> bool {
        let mut waiting = self.waiting();
        let Some(letter) = waiting.iter_mut().find(|letter| letter["id"] == id) else { return false };
        let tries = letter["box_tries"].as_u64().unwrap_or(0);
        letter["box_tries"] = json!(tries + 1);
        letter["next"] = json!(now + (AGAIN_MS << tries.min(5)));
        tries == 0
    }

    pub(crate) fn too_old(&self, now: u64, busy: &dyn Fn(&str) -> bool) -> Vec<Value> {
        let mut waiting = self.waiting();
        let (old, kept) = std::mem::take(&mut *waiting).into_iter().partition(|letter| !busy(letter["id"].as_str().unwrap_or_default()) && now.saturating_sub(letter["at"].as_u64().unwrap_or(now)) > KEEP_MS);
        *waiting = kept;
        old
    }

    pub(crate) fn letters(&self) -> Vec<Value> {
        self.waiting().clone()
    }

    pub(crate) fn take(&self, ids: &[String]) {
        self.waiting().retain(|letter| !ids.iter().any(|id| letter["id"] == id.as_str()));
    }
}
