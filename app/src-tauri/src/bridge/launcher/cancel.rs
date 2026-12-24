use super::*;
use crate::launch::awaiting::Refusal;

pub type PairedHook = Arc<dyn Fn(&str) -> bool + Send + Sync>;

#[derive(Default)]
pub struct Cancels {
    opened: Mutex<Vec<Opened>>,
    paired: Mutex<Option<PairedHook>>,
    seen: Mutex<crate::key_tables::RequestIdSet>,
    cancelled: Mutex<crate::key_tables::RequestIdSet>,
}

const OPENED_MAX: usize = 50;
const OPENED_KEEP_MS: u64 = 24 * HOUR_MS;
const RELEASE_POLLS: u32 = 5;

pub const CANCEL_CLOSED: &str = "已取消：沒進到對話的視窗已經關掉，可以重新開";
pub const CANCEL_GONE: &str = "已經不在了";
pub const CANCEL_NO_RECORD: &str = "這台重開過，找不到這次開窗的紀錄，請到那台確認那扇視窗";
pub const CANCEL_NO_SESSION: &str = "這個視窗不是用預留的對話開的，這裡認不出是哪一扇，請到那台電腦處理";
pub const CANCEL_NOT_READY: &str = "那台電腦還沒準備好確認這個視窗有沒有對上夥伴，請稍後再試";

pub struct Opened {
    id: String,
    name_lower: String,
    session: Option<String>,
    at: u64,
}

fn log_id(id: &str) -> String {
    id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(40).collect()
}

impl Launcher {
    pub fn set_paired(&self, hook: PairedHook) {
        *self.cancel.paired.lock().unwrap_or_else(|e| e.into_inner()) = Some(hook);
    }

    #[cfg(test)]
    pub fn paired_for_test(&self) -> std::sync::MutexGuard<'_, Option<PairedHook>> {
        self.cancel.paired.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(super) fn is_cancelled(&self, id: &str) -> bool {
        self.cancel.cancelled.lock().unwrap_or_else(|e| e.into_inner()).contains(id)
    }

    pub(super) fn note_opened(&self, l: &Value, session: Option<String>) {
        let s = |k: &str| l.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let now = now_ms();
        let mut v = self.cancel.opened.lock().unwrap_or_else(|e| e.into_inner());
        v.retain(|o| now.saturating_sub(o.at) < OPENED_KEEP_MS);
        v.push(Opened { id: s("id"), name_lower: s("name").to_lowercase(), session, at: now });
        while v.len() > OPENED_MAX {
            v.remove(0);
        }
    }

    #[cfg(test)]
    pub fn note_opened_for_test(&self, l: &Value, session: Option<String>) {
        self.note_opened(l, session);
    }

    #[cfg(test)]
    pub fn age_opened_for_test(&self, ms: u64) {
        for o in self.cancel.opened.lock().unwrap_or_else(|e| e.into_inner()).iter_mut() {
            o.at = o.at.saturating_sub(ms);
        }
    }

    fn opened_of(&self, id: &str) -> Option<Option<String>> {
        let now = now_ms();
        self.cancel.opened.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|o| o.id == id && now.saturating_sub(o.at) < OPENED_KEEP_MS).map(|o| o.session.clone())
    }

    async fn release_cancelled(&self, id: &str) {
        let name = {
            let mut v = self.cancel.opened.lock().unwrap_or_else(|e| e.into_inner());
            let name = v.iter().find(|o| o.id == id).map(|o| o.name_lower.clone());
            v.retain(|o| o.id != id);
            name
        };
        self.cancel.cancelled.lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string());
        self.forget_late(id);
        let Some(name) = name else { return };
        for _ in 0..RELEASE_POLLS {
            if !self.inflight.lock().unwrap_or_else(|e| e.into_inner()).contains(&name) {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(self.poll_ms)).await;
        }
    }

    pub(super) async fn cancel_all(self: &Arc<Self>, pending: &Value) {
        for c in pending.get("cancels").and_then(Value::as_array).cloned().unwrap_or_default() {
            self.cancel_unmatched(c).await;
        }
    }

    pub async fn cancel_unmatched(self: &Arc<Self>, c: Value) {
        let s = |k: &str| c.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let (id, by) = (s("id"), s("requested_by"));
        if id.is_empty() || !self.cancel.seen.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone()) {
            return;
        }
        let outcome = self.decide_cancel(&id).await;
        let (kind, detail, code) = match outcome {
            Unmatched::Closed => ("closed", CANCEL_CLOSED.to_string(), "closed"),
            Unmatched::Gone => ("gone", CANCEL_GONE.to_string(), "gone"),
            Unmatched::Refused(r) => ("refused", r.say, r.code),
        };
        if kind != "refused" {
            self.release_cancelled(&id).await;
        }
        let why = if code == "no_record" { format!(" {detail}") } else { String::new() };
        self.log.line(&format!("launch cancel {} by={} -> {code}{why}", log_id(&id), log_id(&by)));
        let body = json!({ "id": id, "outcome": kind, "detail": detail });
        if let Err(e) = self.relay.api("launch_cancel_result", Some(body)).await {
            self.log.line(&format!("launch_cancel_result failed id={}: {e}", log_id(&id)));
        }
    }

    async fn decide_cancel(self: &Arc<Self>, id: &str) -> Unmatched {
        let env = self.env.clone();
        if !tokio::task::spawn_blocking(move || env.remote_consent()).await.unwrap_or(false) {
            return Unmatched::Refused(Refusal::new("remote_off", TERM_NO_CONSENT));
        }
        let Some(session) = self.opened_of(id) else { return Unmatched::Refused(Refusal::new("no_record", CANCEL_NO_RECORD)) };
        let Some(session) = session else { return Unmatched::Refused(Refusal::new("no_session", CANCEL_NO_SESSION)) };
        let Some(paired) = self.cancel.paired.lock().unwrap_or_else(|e| e.into_inner()).clone() else { return Unmatched::Refused(Refusal::new("not_ready", CANCEL_NOT_READY)) };
        let env = self.env.clone();
        tokio::task::spawn_blocking(move || env.close_unmatched(&session, &*paired)).await.unwrap_or_else(|_| Unmatched::Refused(Refusal::new("task_failed", CANCEL_NOT_READY)))
    }
}
