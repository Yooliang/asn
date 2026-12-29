use super::*;
use super::roster::SubmitBlock;

const GRACE_MS: u64 = 600_000;
const RETRY_MS: u64 = 60_000;
const GIVE_UP_MS: u64 = 3_600_000;

#[derive(Default)]
pub(super) struct NoPluginNotice {
    since: Option<u64>,
    told: bool,
    pub(super) retry_at: u64,
}

impl NoPluginNotice {
    pub(super) fn clock_back(&mut self, now: u64) {
        self.since = self.since.map(|t| t.min(now));
        self.retry_at = self.retry_at.min(now);
    }
}

impl Core {
    fn window_without_plugin(&self) -> bool {
        self.roster.iter().any(|w| {
            w.engine == "claude"
                && !w.is_self_pull()
                && w.pid != 0
                && w.session_id.as_deref().is_some_and(|sid| roster::mod_submit_block(&self.cfg.status_dir, sid, self.now) == SubmitBlock::NoStatusFile)
        })
    }

    pub async fn no_plugin_notice_tick(&mut self, now: u64) {
        if self.cfg.respond.is_some() || !self.cfg.report_asn_window {
            return;
        }
        if !self.window_without_plugin() {
            self.no_plugin = NoPluginNotice::default();
            return;
        }
        if self.no_plugin.told || now < self.no_plugin.retry_at {
            return;
        }
        let since = *self.no_plugin.since.get_or_insert(now);
        let waited = now.saturating_sub(since);
        if waited < GRACE_MS {
            return;
        }
        match self.relay.api_status("no_plugin_notice", json!({})).await {
            Ok((200, v)) => {
                self.no_plugin.told = true;
                let notify = v.get("notify").and_then(Value::as_str).unwrap_or("");
                self.log.line(&format!("no-plugin: owner notice requested notify={notify}"));
            }
            Ok((status, _)) if (400..500).contains(&status) => {
                self.no_plugin.told = true;
                self.log.line(&format!("no-plugin: 後台回 {status}，只留本機紀錄"));
            }
            Ok((status, _)) => {
                self.log.line(&format!("no-plugin: 後台回 {status}，稍後再試"));
                self.no_plugin_retry_or_give_up(now, waited);
            }
            Err(e) => {
                self.log.line(&format!("no-plugin: owner notice failed: {e}"));
                self.no_plugin_retry_or_give_up(now, waited);
            }
        }
    }

    fn no_plugin_retry_or_give_up(&mut self, now: u64, waited: u64) {
        if waited > GRACE_MS + GIVE_UP_MS {
            self.no_plugin.told = true;
            self.log.line("no-plugin: 送過但一直失敗，過了一小時，不再通知");
        } else {
            self.no_plugin.retry_at = now + RETRY_MS;
        }
    }
}
