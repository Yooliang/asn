use super::ContextRead;
use crate::heartbeat::now_ms;
use crate::key_tables::SessionIdTable;
use crate::vendor_adapter::CompactionSign;
use serde_json::Value;
use std::sync::{Arc, Mutex};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Compacted {
    pub times: u32,
    pub last_ms: u64,
    pub read_ms: u64,
    whole: bool,
}

#[derive(Clone, Default)]
pub(super) struct Packed {
    all: Arc<Mutex<SessionIdTable<Compacted>>>,
    sign: CompactionSign,
}

fn fell(before: Option<ContextRead>, now: ContextRead) -> bool {
    let (Some(ContextRead::Known(was, size)), ContextRead::Known(left, _)) = (before, now) else { return false };
    left > 0 && was >= size / 2 && left < was / 2
}

impl Compacted {
    pub fn counted(times: u64, last_ms: u64) -> Option<Compacted> {
        (times > 0).then(|| Compacted { times: times.try_into().unwrap_or(u32::MAX), last_ms, read_ms: 0, whole: true })
    }
}

impl Packed {
    pub(super) fn of_program(command: &str) -> Packed {
        let vendor = crate::vendor_adapter::by_program(super::super::acp_worker::program_name(command));
        Packed { sign: vendor.map(|v| v.compaction_sign()).unwrap_or_default(), ..Default::default() }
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
        if self.sign == CompactionSign::UsageFell && fell(before, now) {
            self.once_more(sid);
        }
        if let Some(c) = self.all.lock().unwrap().get_mut(sid) {
            c.read_ms = now_ms();
        }
    }

    pub(super) fn of(&self, sid: &str) -> Option<Compacted> {
        self.all.lock().unwrap().get(sid).copied().filter(|c| c.times > 0 && c.last_ms.max(c.read_ms) > 0)
    }

    pub(super) fn whole_talk(&self, sid: &str) -> Option<u64> {
        self.all.lock().unwrap().get(sid).filter(|c| c.whole).map(|c| c.times.into())
    }

    pub(super) fn begin(&self, sid: &str) {
        let whole = self.sign != CompactionSign::Unknown;
        *self.all.lock().unwrap() = [(sid.to_string(), Compacted { whole, ..Default::default() })].into();
    }

    pub(super) fn carry_on(&self, sid: &str, times: Option<u64>) {
        let times = times.filter(|_| self.sign != CompactionSign::Unknown).map(|n| n.try_into().unwrap_or(u32::MAX));
        *self.all.lock().unwrap() = times.map(|times| (sid.to_string(), Compacted { times, whole: true, ..Default::default() })).into_iter().collect();
    }
}
