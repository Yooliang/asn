use serde_json::{json, Value};
use std::sync::{Mutex, MutexGuard};
use tokio::sync::Notify;

#[derive(Default)]
pub(crate) struct LocalMail {
    waiting: Mutex<Vec<Value>>,
    pub(crate) ring: Notify,
}

impl LocalMail {
    fn waiting(&self) -> MutexGuard<'_, Vec<Value>> {
        self.waiting.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn put(&self, node: &str, from: &str, to: &str, text: &str, now_ms: u64) {
        let id = crate::relay::new_client_id();
        self.waiting().push(json!({ "id": id, "from_node": node, "from_agent": from, "to_agent": to, "body": text, "trust": "owner", "expects_reply": false, "created_at": crate::timeutil::iso_secs(now_ms as i64) }));
        self.ring.notify_one();
    }

    pub(crate) fn letters(&self) -> Vec<Value> {
        self.waiting().clone()
    }

    pub(crate) fn take(&self, ids: &[String]) {
        self.waiting().retain(|letter| !ids.iter().any(|id| letter["id"] == id.as_str()));
    }
}
