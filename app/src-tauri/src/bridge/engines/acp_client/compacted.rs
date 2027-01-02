use super::ContextRead;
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
pub(super) struct Packed {
    all: Arc<Mutex<SessionIdTable<Compacted>>>,
    unsaid: bool,
}

fn fell(before: Option<ContextRead>, now: ContextRead) -> bool {
    let (Some(ContextRead::Known(was, size)), ContextRead::Known(left, _)) = (before, now) else { return false };
    left > 0 && was >= size / 2 && left < was / 2
}

impl Packed {
    pub(super) fn of_program(command: &str) -> Packed {
        let vendor = crate::vendor_adapter::by_program(super::super::acp_worker::program_name(command));
        Packed { unsaid: vendor.is_some_and(|v| v.compacts_unsaid()), ..Default::default() }
    }

    fn once_more(&self, sid: &str) {
        let mut all = self.all.lock().unwrap();
        let c = all.entry(sid.to_string()).or_default();
        c.times = c.times.saturating_add(1);
        c.last_ms = now_ms();
    }

    pub(super) fn heard(&self, sid: &str, params: &Value) {
        if params.pointer("/update/sessionUpdate").and_then(Value::as_str) != Some("auto_compact_completed") {
            return;
        }
        self.once_more(sid);
    }

    pub(super) fn read(&self, sid: &str, before: Option<ContextRead>, now: ContextRead) {
        if self.unsaid && fell(before, now) {
            self.once_more(sid);
        }
        if let Some(c) = self.all.lock().unwrap().get_mut(sid) {
            c.read_ms = now_ms();
        }
    }

    pub(super) fn of(&self, sid: &str) -> Option<Compacted> {
        self.all.lock().unwrap().get(sid).copied()
    }

    pub(super) fn keep_only(&self, sid: &str) {
        self.all.lock().unwrap().retain(|k, _| k == sid);
    }
}
