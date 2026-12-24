use super::Core;
use std::sync::atomic::{AtomicU64, Ordering};

pub(in crate::bridge) const SYNC_EVERY_MS: u64 = 60_000;
static NEXT_AT: AtomicU64 = AtomicU64::new(0);

pub(in crate::bridge) fn due(now: u64, next: u64) -> bool {
    now >= next
}

impl Core {
    pub async fn account_security_tick(&mut self, now: u64) {
        if self.cfg.respond.is_some() || !due(now, NEXT_AT.load(Ordering::Relaxed)) {
            return;
        }
        NEXT_AT.store(now.saturating_add(SYNC_EVERY_MS), Ordering::Relaxed);
        let Some(dir) = self.cfg.data_dir.clone() else { return };
        match self.relay.api("account_flags", None).await {
            Ok(v) if crate::settings::account_security::save_from(&dir, &v) => crate::perm_remote::set_user_off(!crate::settings::account_security::current(&dir).perm_phone),
            Ok(_) => self.log.line("account-security: reply has no security settings, keep the saved copy"),
            Err(e) => self.log.line(&format!("account-security failed: {e}")),
        }
    }
}
