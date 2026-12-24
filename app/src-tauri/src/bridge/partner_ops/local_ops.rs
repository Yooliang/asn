use super::*;
use crate::relay::build_partner_op_body;

const ID_HEAD: &str = "local-";
const LOCAL_WHO: &str = "這台電腦";
const KEEP_ROWS: usize = 50;

static ROWS: Mutex<Vec<Value>> = Mutex::new(Vec::new());

fn with_rows<T>(act: impl FnOnce(&mut Vec<Value>) -> T) -> T {
    act(&mut ROWS.lock().unwrap_or_else(|e| e.into_inner()))
}

fn put(id: &str, status: &str, detail: &str, result: Option<&Value>) {
    let mut row = json!({ "id": id, "status": status, "detail": detail });
    if let Some(r) = result {
        row["result"] = r.clone();
    }
    with_rows(|rows| match rows.iter_mut().find(|r| r["id"] == id) {
        Some(old) => *old = row,
        None => {
            if rows.len() >= KEEP_ROWS {
                if let Some(done) = rows.iter().position(|r| r["status"] != "taken") {
                    rows.remove(done);
                }
            }
            rows.push(row);
        }
    });
}

pub(super) fn stage(id: &str, detail: &str) {
    if id.starts_with(ID_HEAD) {
        put(id, "taken", detail, None);
    }
}

#[cfg(test)]
pub(super) fn running() -> Vec<String> {
    with_rows(|rows| rows.iter().filter(|r| r["status"] == "taken").filter_map(|r| r["detail"].as_str().map(String::from)).collect())
}

pub(crate) fn local_rows(ids: &[String]) -> Option<Value> {
    if ids.is_empty() || !ids.iter().all(|id| id.starts_with(ID_HEAD)) {
        return None;
    }
    let ops: Vec<Value> = with_rows(|rows| rows.iter().filter(|r| ids.iter().any(|id| r["id"] == id.as_str())).cloned().collect());
    Some(json!({ "ops": ops }))
}

pub(crate) fn start_here(ops: Option<Arc<PartnerOps>>, raw: &Value) -> Result<Option<Value>, String> {
    ops.map_or(Ok(None), |o| o.start_local(raw))
}

impl PartnerOps {
    pub(super) fn start_local(self: &Arc<Self>, raw: &Value) -> Result<Option<Value>, String> {
        let body = build_partner_op_body(raw)?;
        if body["node"] != self.relay.node.as_str() {
            return Ok(None);
        }
        let asked = Op { id: format!("{ID_HEAD}{}", crate::rand_id::uuid_v4()), by_label: LOCAL_WHO.into(), created_at: crate::bridge::corrlog::stamp(self.env.now_ms()), ..Op::parse(&body) };
        let Some(op) = self.with_known_session(asked) else { return Ok(None) };
        let id = op.id.clone();
        put(&id, "taken", "", None);
        let me = self.clone();
        tokio::spawn(async move {
            let (op, r, raw) = me.run_in_turn(me.local_twin(), op).await;
            let r = me.settle(&op, r, raw.as_deref()).await;
            let detail: String = r.detail.chars().take(DETAIL_MAX).collect();
            put(&op.id, r.status, &detail, r.result.as_ref());
        });
        Ok(Some(json!({ "id": id })))
    }

    fn with_known_session(&self, op: Op) -> Option<Op> {
        let Ok(Some(partner)) = self.unlisted_resume(&op) else { return Some(op) };
        let known = self.env.known_names()?.entry_of(&partner)?;
        (!known.facts.session.is_empty()).then(|| Op { name: known.name, session_id: known.facts.session, ..op })
    }
}
