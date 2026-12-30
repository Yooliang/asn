use super::*;
use crate::bridge::engines::acp_worker::RECEIVED;

const QUIET_MS: u64 = 60_000;

#[derive(Default)]
pub(super) struct RespondGap {
    from: Option<u64>,
    quiet_since: Option<u64>,
    no_start: Option<&'static str>,
}

impl RespondGap {
    pub(super) fn clock_back(&mut self, now: u64) {
        self.from = self.from.map(|t| t.min(now));
        self.quiet_since = self.quiet_since.map(|t| t.min(now));
    }
}

impl Core {
    pub(super) fn respond_line(&mut self) {
        self.respond_gap.quiet_since = None;
        self.respond_gap.no_start = None;
    }

    pub(super) fn respond_cannot_start(&mut self, why: &'static str) {
        self.respond_gap.no_start = Some(why);
    }

    pub(super) async fn respond_exited(&mut self) {
        if let (Some(name), Some(why)) = (self.cfg.respond.clone(), self.respond_gap.no_start.take()) {
            self.respond_fail_all(&format!("{name} 起不來：{why}。好了再寄一次。"), true).await;
        }
        self.respond_note_left();
    }

    pub(super) async fn respond_tick(&mut self) {
        let Some(name) = self.cfg.respond.clone() else { return };
        self.respond_gap.from.get_or_insert(self.now);
        if self.respond_open || self.respond_pause.is_some() || !self.respond_left.is_empty() {
            self.respond_gap.quiet_since = None;
            return;
        }
        let since = *self.respond_gap.quiet_since.get_or_insert(self.now);
        if self.now.saturating_sub(since) >= QUIET_MS {
            self.respond_fail_all(&format!("{name} {RECEIVED}沒有寫出回答。需要它處理請再寄一次。"), false).await;
        }
    }

    pub(super) fn respond_answered(&self, p: &Pending) -> bool {
        self.replied_directly(&p.id) || self.sent_to_sender(p)
    }

    async fn respond_fail_all(&mut self, why: &str, rooms: bool) {
        let from = self.respond_gap.from.unwrap_or(self.now);
        let open: Vec<Pending> = self
            .pending
            .iter()
            .filter(|p| self.is_respond(p.target_id.as_ref()) && !p.replied && (p.state == State::Waiting || (p.state == State::Notified && p.t >= from)))
            .cloned()
            .collect();
        self.ledger_replied(&open.iter().map(|p| p.id.clone()).collect::<Vec<_>>()).await;
        for p in open {
            if (p.room.is_some() && !rooms) || self.respond_answered(&p) {
                continue;
            }
            self.on_fail(&p.id, why).await;
        }
    }
}
