use super::Core;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub(in crate::bridge) const SYNC_EVERY_MS: u64 = 60_000;
pub(in crate::bridge) const RETRY_UNREAD_MS: u64 = 10_000;

struct DirState {
    dir: PathBuf,
    last_at: u64,
    failing: bool,
}

static STATES: Mutex<Vec<DirState>> = Mutex::new(Vec::new());

fn with_state<T>(dir: &Path, f: impl FnOnce(&mut DirState) -> T) -> T {
    let mut list = STATES.lock().unwrap_or_else(|e| e.into_inner());
    if !list.iter().any(|s| s.dir == dir) {
        list.push(DirState { dir: dir.to_path_buf(), last_at: 0, failing: false });
    }
    let i = list.iter().position(|s| s.dir == dir).unwrap_or_default();
    f(&mut list[i])
}

fn failing_now(dir: &Path, failed: bool) -> bool {
    with_state(dir, |s| std::mem::replace(&mut s.failing, failed) != failed)
}

pub(in crate::bridge) fn due(now: u64, last: u64, slow: bool) -> bool {
    last == 0 || !super::super::clock_step::in_last(now, last, if slow { SYNC_EVERY_MS } else { RETRY_UNREAD_MS })
}

impl Core {
    pub async fn account_security_tick(&mut self, now: u64) {
        let Some(dir) = self.cfg.data_dir.clone() else { return };
        use crate::settings::account_security as sec;
        let slow = sec::known(&dir) == sec::Known::Read || sec::answered_without();
        if !with_state(&dir, |s| due(now, s.last_at, slow) && { s.last_at = now; true }) {
            return;
        }
        match self.relay.api("account_flags", None).await {
            Ok(v) if sec::save_from(&dir, &v) => {
                self.reachable_again(&dir);
                sec::set_answered_without(false);
                (self.security_applied)(&dir)
            }
            Ok(_) => {
                self.reachable_again(&dir);
                if !sec::set_answered_without(true) {
                    self.log.line("account-security: reply has no security settings, keep the saved copy")
                }
            }
            Err(e) => {
                sec::set_answered_without(false);
                if failing_now(&dir, true) {
                    self.log.line(&format!("account-security failed: {e}"))
                }
            }
        }
    }

    fn reachable_again(&self, dir: &Path) {
        if failing_now(dir, false) {
            self.log.line("account-security: reachable again")
        }
    }
}
