use super::*;

impl Core {
    pub fn clock_back(&mut self, by_ms: u64, now: u64) {
        self.log.line(&format!("clock went back {}s: pending retries run now", by_ms / 1000));
        for at in [
            &mut self.ack_retry_at,
            &mut self.archive_next_at,
            &mut self.auto_notices.retry_at,
            &mut self.login_retry_at,
            &mut self.mux_blind_retry_at,
            &mut self.mux_notice_retry_at,
            &mut self.mux_pending_at,
            &mut self.mux_resume_notice_retry_at,
            &mut self.next_probe_at,
            &mut self.no_plugin.retry_at,
            &mut self.outbox_bad_retry_at,
            &mut self.selftest_next_at,
            &mut self.rotate.manual_retry_at,
            &mut self.stuck_retry_at,
            &mut self.wait_retry_at,
        ] {
            *at = (*at).min(now);
        }
        self.sys_alert.clock_back(now);
        self.hold_try_at = 0;
        self.retry_at = self.retry_at.map(|t| t.min(now));
        self.rewind_outbox(now, 0);
        self.up_retry.rewind(by_ms, now);
        self.room_fail_notices.values_mut().for_each(|(at, _)| *at = (*at).min(now));
        self.rewind_waits(now);
    }

    pub fn trim_waits(&mut self, now: u64) {
        self.rewind_outbox(now, outbox::RETRY_GAPS_MS[outbox::RETRY_GAPS_MS.len() - 1]);
        self.rewind_waits(now);
    }

    fn rewind_waits(&mut self, now: u64) {
        if let Err(e) = self.held.rewind(now) {
            self.log.line(&format!("rooms held save failed: {e}"));
        }
        if let Err(e) = self.room_outbox.rewind(now) {
            self.log.line(&format!("room reply outbox save failed: {e}"));
        }
    }

    fn rewind_outbox(&mut self, now: u64, keep: u64) {
        let mut moved = false;
        for it in self.outbox.items.iter_mut().filter(|i| i.next_at > now + keep) {
            it.next_at = now;
            it.first_failed_at = it.first_failed_at.min(now);
            moved = true;
        }
        if moved {
            if let Err(e) = self.outbox.persist() {
                self.log.line(&format!("reply outbox save failed: {e}"));
            }
        }
    }
}
