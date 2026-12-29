use super::super::acp_aside::Aside;
use super::super::acp_board::Board;
use super::super::rpc::{Log, Rpc, RpcError};
use serde_json::{json, Value};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const WAIT_MS: u64 = 10_000;
const TRIES: u32 = 3;
const NO_SUCH_METHOD: i64 = -32601;

pub(super) struct Delegated {
    pub(super) board: Arc<Mutex<Board>>,
    pub(super) tell: Arc<dyn Fn(Aside) + Send + Sync>,
    pub(super) act: Arc<dyn Fn() + Send + Sync>,
    pub(super) log: Log,
    known: AtomicBool,
    asking: Mutex<(bool, bool)>,
    last_words: Mutex<u64>,
}

impl Delegated {
    pub(super) fn new(board: Arc<Mutex<Board>>, tell: Arc<dyn Fn(Aside) + Send + Sync>, act: Arc<dyn Fn() + Send + Sync>, log: Log) -> Arc<Delegated> {
        Arc::new(Delegated { board, tell, act, log, known: AtomicBool::new(false), asking: Mutex::default(), last_words: Mutex::new(0) })
    }

    pub(super) fn running(&self) -> bool {
        self.known.load(Ordering::SeqCst) && !self.board.lock().unwrap().list().is_empty()
    }

    pub(super) fn may_have_changed(&self, update: &Value) -> bool {
        match update.get("sessionUpdate").and_then(Value::as_str) {
            Some("tool_call_update") => update.pointer("/rawOutput/details/sub_session_id").is_some(),
            Some("session_info_update") => self.running(),
            _ => false,
        }
    }

    pub(super) fn ask(self: &Arc<Self>, rpc: Rpc, sid: String) {
        {
            let mut a = self.asking.lock().unwrap();
            if a.0 {
                a.1 = true;
                return;
            }
            a.0 = true;
        }
        let me = self.clone();
        crate::rt::spawn(async move {
            loop {
                me.refresh(&rpc, &sid).await;
                let mut a = me.asking.lock().unwrap();
                if !std::mem::take(&mut a.1) {
                    a.0 = false;
                    return;
                }
            }
        });
    }

    async fn refresh(&self, rpc: &Rpc, sid: &str) {
        for n in 1..=TRIES {
            match rpc.request("mcode/session/delegation/get", json!({ "sessionId": sid }), WAIT_MS).await {
                Ok(told) => {
                    self.known.store(true, Ordering::SeqCst);
                    if self.board.lock().unwrap().children(&told) {
                        (self.tell)(Aside::Board);
                    }
                    return;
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
        let running = self.board.lock().unwrap().list();
        for child in running {
            let one = json!({ "sessionId": sid, "targetSessionId": child.id, "limit": 1 });
            match rpc.request("mcode/session/delegation/transcript", one, WAIT_MS).await {
                Ok(told) => told["updates"].to_string().hash(&mut words),
                Err(e) => return (self.log)(format!("subagent transcript unknown: {}", e.message)),
            }
        }
        let now = words.finish();
        if std::mem::replace(&mut *self.last_words.lock().unwrap(), now) != now {
            (self.act)();
        }
        self.ask(rpc, sid);
    }

    pub(super) async fn stop(self: &Arc<Self>, rpc: Rpc, sid: String) {
        let told: Result<Value, RpcError> = rpc.request("mcode/session/delegation/stop", json!({ "sessionId": sid }), WAIT_MS).await;
        if let Err(e) = told {
            (self.log)(format!("subagent did not stop: {}", e.message));
        }
        self.ask(rpc, sid);
    }
}
