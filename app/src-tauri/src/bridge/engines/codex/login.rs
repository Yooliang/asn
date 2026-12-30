use super::{now_ms, Inner};
use serde_json::Value;

impl Inner {
    pub(super) fn save_quota(&self, acc: &Value, rl: &Value) {
        let from_login = || crate::codex_accounts::current(&self.home).ok().flatten().filter(|c| c.mode == "chatgpt").map(|c| c.email);
        let Some(email) = crate::codex_quota::email_from_account(acc).or_else(from_login) else { return };
        let windows = crate::codex_quota::windows_from_rate_limits(rl, now_ms() as i64);
        if let Err(e) = crate::codex_quota::save(&self.ctx.work_dir, &email, &windows, now_ms() as i64) {
            self.once("quota-save", format!("codex: quota could not be saved to the work dir (skipped): {e}"));
        }
    }
}
