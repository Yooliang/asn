use super::super::rpc::{Log, Rpc};
use super::Left;
use serde_json::{json, Value};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const WAIT_MS: u64 = 10_000;
const TRIES: u32 = 3;
const NO_SUCH_METHOD: i64 = -32601;

#[derive(Default)]
struct Asking {
    now: bool,
    again: bool,
}

pub(super) struct Children {
    left: Left,
    act: Arc<dyn Fn() + Send + Sync>,
    log: Log,
    met: AtomicBool,
    asking: Mutex<Asking>,
    words: Mutex<u64>,
}

impl Children {
    pub(super) fn new(left: Left, act: Arc<dyn Fn() + Send + Sync>, log: Log) -> Arc<Children> {
        Arc::new(Children { left, act, log, met: AtomicBool::new(false), asking: Mutex::default(), words: Mutex::new(0) })
    }

    pub(super) fn met(&self) -> bool {
        self.met.load(Ordering::SeqCst)
    }

    pub(super) fn running(&self, sid: &str) -> Vec<String> {
        if !self.met() {
            return vec![];
        }
        self.left.chunks.lock().unwrap().get(sid).map(|t| t.running().into_iter().map(|w| w.id).collect()).unwrap_or_default()
    }

    pub(super) fn may_have_changed(&self, sid: &str, update: &Value) -> bool {
        match update["sessionUpdate"].as_str() {
            Some("tool_call_update") if update.pointer("/rawOutput/details/sub_session_id").is_some() => {
                self.met.store(true, Ordering::SeqCst);
                true
            }
            Some("session_info_update") => !self.running(sid).is_empty(),
            _ => false,
        }
    }

    pub(super) fn ask(self: &Arc<Self>, rpc: Rpc, sid: String) {
        {
            let mut a = self.asking.lock().unwrap();
            if a.now {
                a.again = true;
                return;
            }
            a.now = true;
        }
        let me = self.clone();
        crate::rt::spawn(async move {
            loop {
                me.refresh(&rpc, &sid).await;
                let mut a = me.asking.lock().unwrap();
                if !std::mem::take(&mut a.again) {
                    a.now = false;
                    return;
                }
            }
        });
    }

    async fn refresh(&self, rpc: &Rpc, sid: &str) {
        for n in 1..=TRIES {
            match rpc.request("mcode/session/delegation/get", json!({ "sessionId": sid }), WAIT_MS).await {
                Ok(told) => {
                    self.left.chunks.lock().unwrap().entry(sid.to_string()).or_default().children(&told);
                    return self.left.check();
                }
                Err(e) => {
                    (self.log)(format!("subagent status unknown, try {n}: {}", e.message));
                    if e.code == Some(NO_SUCH_METHOD) || !rpc.alive() {
                        return;
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }

    pub(super) async fn look(self: &Arc<Self>, rpc: Rpc, sid: String) {
        let mut words = DefaultHasher::new();
        for child in self.running(&sid) {
            let one = json!({ "sessionId": sid, "targetSessionId": child, "limit": 1 });
            match rpc.request("mcode/session/delegation/transcript", one, WAIT_MS).await {
                Ok(told) => told["updates"].to_string().hash(&mut words),
                Err(e) => (self.log)(format!("subagent transcript unknown: {}", e.message)),
            }
        }
        let now = words.finish();
        if std::mem::replace(&mut *self.words.lock().unwrap(), now) != now {
            (self.act)();
        }
        self.ask(rpc, sid);
    }

    pub(super) async fn stop(self: &Arc<Self>, rpc: Rpc, sid: String) {
        match rpc.request("mcode/session/delegation/stop", json!({ "sessionId": sid }), WAIT_MS).await {
            Ok(told) => {
                let left = |k: &str| told["receipt"][k].as_array().map_or(0, Vec::len);
                let left = left("activeSessionIds") + left("failedSessionIds");
                if left > 0 {
                    (self.log)(format!("{left} subagents are still running after stop"));
                }
            }
            Err(e) => (self.log)(format!("subagents did not stop: {}", e.message)),
        }
        self.ask(rpc, sid);
    }
}

#[cfg(test)]
#[path = "children_tests.rs"]
mod tests;
