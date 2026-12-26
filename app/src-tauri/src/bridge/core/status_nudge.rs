use super::*;

const RECENT_MS: u64 = 3_600_000;
const ASK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);
pub(super) const STATUS_NUDGE_LINE: &str = "（收發室）你的近期狀態超過一小時沒更新了。有空時用 asn_status 工具（或 asn-cli status \"一句話\"）寫一句你在做什麼，不用回信。";

impl Core {
    pub(super) async fn status_nudge_note(&self, to: &PartnerId, owner_mail: bool) -> Option<&'static str> {
        if owner_mail || self.is_respond(Some(to)) || !self.status_nudge_on() || !self.lately_active(to) {
            return None;
        }
        let body = json!({ "partner_id": to.to_string() });
        match tokio::time::timeout(ASK_TIMEOUT, self.relay.api("status_nudge", Some(body))).await {
            Ok(Ok(v)) if v.get("nudge").and_then(Value::as_bool) == Some(true) => Some(STATUS_NUDGE_LINE),
            Ok(Ok(_)) => None,
            Ok(Err(e)) => {
                self.log.line(&format!("status-nudge failed: {e}"));
                None
            }
            Err(_) => {
                self.log.line("status-nudge timed out");
                None
            }
        }
    }

    fn status_nudge_on(&self) -> bool {
        self.cfg.data_dir.as_deref().is_some_and(|d| !super::super::read_settings(d).status_nudge_off)
    }

    fn lately_active(&self, to: &PartnerId) -> bool {
        self.active.get(to).is_some_and(|t| self.now.saturating_sub(*t) < RECENT_MS) || self.roster.iter().any(|w| w.partner_id.as_ref() == Some(to) && w.status.as_deref() == Some("busy"))
    }
}
