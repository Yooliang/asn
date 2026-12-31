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
            &mut self.outbox_bad_retry_at,
            &mut self.selftest_next_at,
            &mut self.rotate.manual_retry_at,
            &mut self.stuck_retry_at,
            &mut self.wait_retry_at,
        ] {
            *at = (*at).min(now);
        }
        for at in [&mut self.fwd_turn_open, &mut self.roster_fail_since].into_iter().flatten() {
            *at = (*at).min(now);
        }
        for at in self.missing.values_mut().chain(self.owner_receipt_at.values_mut()) {
            *at = (*at).min(now);
        }
        for (at, _) in &mut self.owner_receipts {
            *at = (*at).saturating_sub(by_ms).max(now).min(*at);
        }
        self.no_plugin.clock_back(now);
        self.partner_fail.clock_back(now);
        self.owner_submit.clock_back(now);
        self.respond_gap.clock_back(now);
        self.respond_pause_clock_back(by_ms, now);
        self.identity.clock_back(now);
        self.rotate.clock_back(now);
        self.wait_alerts.clock_back(now);
        self.login_alerts.clock_back(now);
        self.sys_alert.clock_back(now);
        self.hold_try_at = 0;
        self.retry_at = self.retry_at.map(|t| t.min(now));
        self.rewind_outbox(now, 0);
        self.up_retry.rewind(by_ms, now);
        self.room_fail_notices.values_mut().for_each(|(at, _)| *at = (*at).min(now));
        self.rewind_pending(now, Some(by_ms));
        self.rewind_waits(now);
    }

    pub fn trim_waits(&mut self, now: u64) {
        self.rewind_outbox(now, outbox::RETRY_GAPS_MS[outbox::RETRY_GAPS_MS.len() - 1]);
        self.rewind_pending(now, None);
        self.rewind_waits(now);
    }

    fn rewind_pending(&mut self, now: u64, by_ms: Option<u64>) {
        for p in self.pending.iter().filter(|p| p.t0 > now && p.state != State::Forwarding && self.sent_to_sender(p)) {
            crate::cli::mark_replied(&self.cfg.work_dir, &p.id, now);
        }
        self.drop_sent_marks_after(now);
        let keep = self.cfg.late_keep_ms;
        for p in &mut self.pending {
            let put_off = by_ms.map_or(p.t.saturating_sub(p.t0) >= keep, |by| p.t > now + by);
            p.t = p.t.min(if put_off { now + keep } else { now });
            p.t0 = p.t0.min(now);
            p.notified_at = p.notified_at.map(|t| t.min(now));
        }
        self.persist();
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
