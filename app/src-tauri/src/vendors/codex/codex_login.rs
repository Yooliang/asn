use super::{now_ms, Inner};
use serde_json::Value;
use std::time::SystemTime;

pub(super) type Stamp = Option<(SystemTime, u64)>;

impl Inner {
    fn login_stamp(&self) -> Stamp {
        let meta = std::fs::metadata(crate::codex_accounts::auth_file(&self.home)).ok()?;
        Some((meta.modified().ok()?, meta.len()))
    }

    pub(super) async fn renew_reader_after_login(&self) {
        let now = self.login_stamp();
        if self.login.lock().unwrap().replace(now).is_none_or(|was| was == now) {
            return;
        }
        if let Some(old) = self.reader.lock().await.take() {
            self.ctx.log("codex: login changed, restarting the reader app-server so quota is read for the current account");
            old.stop();
        }
    }

    pub(super) fn save_quota(&self, acc: &Value, rl: &Value) {
        let from_login = || crate::codex_accounts::current(&self.home).ok().flatten().filter(|c| c.mode == "chatgpt").map(|c| c.email);
        let Some(email) = crate::codex_quota::email_from_account(acc).or_else(from_login) else { return };
        let windows = crate::codex_quota::windows_from_rate_limits(rl, now_ms() as i64);
        if let Err(e) = crate::codex_quota::save(&self.ctx.work_dir, &email, &windows, now_ms() as i64) {
            self.once("quota-save", format!("codex: quota could not be saved to the work dir (skipped): {e}"));
        }
    }
}
