use super::Core;
use std::sync::atomic::{AtomicU64, Ordering};

pub(in crate::bridge) const SYNC_EVERY_MS: u64 = 60_000;
pub(in crate::bridge) const RETRY_UNREAD_MS: u64 = 10_000;
static LAST_AT: AtomicU64 = AtomicU64::new(0);

pub(in crate::bridge) fn due(now: u64, last: u64, read: bool) -> bool {
    last == 0 || now >= last.saturating_add(if read { SYNC_EVERY_MS } else { RETRY_UNREAD_MS })
}

impl Core {
    pub async fn account_security_tick(&mut self, now: u64) {
        let Some(dir) = self.cfg.data_dir.clone() else { return };
        let read = crate::settings::account_security::known(&dir) == crate::settings::account_security::Known::Read;
        if !due(now, LAST_AT.load(Ordering::Relaxed), read) {
            return;
        }
        LAST_AT.store(now, Ordering::Relaxed);
        match self.relay.api("account_flags", None).await {
            Ok(v) if crate::settings::account_security::save_from(&dir, &v) => (self.security_applied)(&dir),
            Ok(_) => self.log.line("account-security: reply has no security settings, keep the saved copy"),
            Err(e) => self.log.line(&format!("account-security failed: {e}")),
        }
    }
}
