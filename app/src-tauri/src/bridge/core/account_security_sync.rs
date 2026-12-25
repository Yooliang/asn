use super::Core;
use std::sync::atomic::{AtomicU64, Ordering};

pub(in crate::bridge) const SYNC_EVERY_MS: u64 = 60_000;
pub(in crate::bridge) const RETRY_UNREAD_MS: u64 = 10_000;
static LAST_AT: AtomicU64 = AtomicU64::new(0);

pub(in crate::bridge) fn due(now: u64, last: u64, slow: bool) -> bool {
    last == 0 || now >= last.saturating_add(if slow { SYNC_EVERY_MS } else { RETRY_UNREAD_MS })
}

impl Core {
    pub async fn account_security_tick(&mut self, now: u64) {
        let Some(dir) = self.cfg.data_dir.clone() else { return };
        use crate::settings::account_security as sec;
        let slow = sec::known(&dir) == sec::Known::Read || sec::answered_without();
        if !due(now, LAST_AT.load(Ordering::Relaxed), slow) {
            return;
        }
        LAST_AT.store(now, Ordering::Relaxed);
        match self.relay.api("account_flags", None).await {
            Ok(v) if sec::save_from(&dir, &v) => {
                sec::set_answered_without(false);
                (self.security_applied)(&dir)
            }
            Ok(_) => {
                if !sec::set_answered_without(true) {
                    self.log.line("account-security: reply has no security settings, keep the saved copy")
                }
            }
            Err(e) => {
                sec::set_answered_without(false);
                self.log.line(&format!("account-security failed: {e}"))
            }
        }
    }
}
