use crate::heartbeat::now_ms;
use crate::key_tables::SessionIdTable;
use serde_json::Value;
use std::sync::{Arc, Mutex};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Compacted {
    pub times: u32,
    pub last_ms: u64,
    pub read_ms: u64,
}

#[derive(Clone, Default)]
pub(super) struct Packed(Arc<Mutex<SessionIdTable<Compacted>>>);

impl Packed {
    pub(super) fn heard(&self, sid: &str, params: &Value) {
        if params.pointer("/update/sessionUpdate").and_then(Value::as_str) != Some("auto_compact_completed") {
            return;
        }
        let mut all = self.0.lock().unwrap();
        let c = all.entry(sid.to_string()).or_default();
        c.times = c.times.saturating_add(1);
        c.last_ms = now_ms();
    }

    pub(super) fn read(&self, sid: &str) {
        if let Some(c) = self.0.lock().unwrap().get_mut(sid) {
            c.read_ms = now_ms();
        }
    }

    pub(super) fn of(&self, sid: &str) -> Option<Compacted> {
        self.0.lock().unwrap().get(sid).copied()
    }

    pub(super) fn keep_only(&self, sid: &str) {
        self.0.lock().unwrap().retain(|k, _| k == sid);
    }
}
