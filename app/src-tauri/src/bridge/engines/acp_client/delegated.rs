use super::super::acp_aside::Aside;
use super::super::acp_board::Board;
use super::super::rpc::Rpc;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

const WAIT_MS: u64 = 10_000;

pub(super) type Tell = Arc<dyn Fn(Aside) + Send + Sync>;

pub(super) fn may_have_changed(update: &Value, board: &Mutex<Board>) -> bool {
    match update.get("sessionUpdate").and_then(Value::as_str) {
        Some("tool_call_update") => update.pointer("/rawOutput/details/sub_session_id").is_some(),
        Some("session_info_update") => !board.lock().unwrap().list().is_empty(),
        _ => false,
    }
}

pub(super) async fn refresh(rpc: Rpc, sid: String, board: Arc<Mutex<Board>>, tell: Tell) {
    let Ok(told) = rpc.request("mcode/session/delegation/get", json!({ "sessionId": sid }), WAIT_MS).await else { return };
    let changed = board.lock().unwrap().children(&told);
    if changed {
        tell(Aside::Board);
    }
}
