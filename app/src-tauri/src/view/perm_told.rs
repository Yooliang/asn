use super::REQ_TTL_MS;
use crate::key_tables::RequestIdTable;

#[derive(Debug)]
struct One {
    status: String,
    detail: String,
    arrived: bool,
    warned: bool,
    at_ms: u64,
}

#[derive(Debug, Default)]
pub(crate) struct Told(RequestIdTable<One>);

pub(crate) fn no_use_again(why: &str) -> bool {
    why.ends_with("HTTP 404 not_found") || why.contains(" HTTP 400")
}

impl Told {
    pub(crate) fn keep(&mut self, id: &str, status: &str, detail: &str, now_ms: u64) {
        self.0.retain(|_, x| now_ms.saturating_sub(x.at_ms) < REQ_TTL_MS);
        self.0.insert(id.to_string(), One { status: status.to_string(), detail: detail.to_string(), arrived: false, warned: false, at_ms: now_ms });
    }

    pub(crate) fn has(&self, id: &str) -> bool {
        self.0.contains_key(id)
    }

    pub(crate) fn body(&self, id: &str) -> Option<serde_json::Value> {
        self.0.get(id).map(|x| serde_json::json!({ "id": id, "status": x.status, "detail": x.detail }))
    }

    pub(crate) fn answered(&mut self, id: &str, reply: Result<serde_json::Value, String>) -> bool {
        let lost = reply.err().filter(|e| !no_use_again(e));
        if let Some(x) = self.0.get_mut(id) {
            x.arrived = lost.is_none();
            if let Some(why) = lost.as_ref().filter(|_| !std::mem::replace(&mut x.warned, true)) {
                elog!("權限框：{id} 的結果沒送到，下次領取再送：{why}");
            }
        }
        lost.is_none()
    }

    pub(crate) fn unsent(&self) -> Vec<String> {
        self.0.iter().filter(|(_, x)| !x.arrived).map(|(id, _)| id.clone()).collect()
    }
}
