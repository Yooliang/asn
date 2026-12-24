use super::*;
use crate::bridge::engines::acp_worker::{half_done, RECEIVED};

const QUIET_MS: u64 = 60_000;

#[derive(Default)]
pub(super) struct RespondGap {
    from: Option<u64>,
    quiet_since: Option<u64>,
    turn_why: Option<String>,
    no_start: Option<&'static str>,
}

impl Core {
    pub(super) fn respond_line(&mut self) {
        self.respond_gap.quiet_since = None;
        self.respond_gap.no_start = None;
    }

    pub(super) fn respond_cannot_start(&mut self, why: &'static str) {
        self.respond_gap.no_start = Some(why);
    }

    pub(super) fn respond_note(&mut self, what: &str) {
        if let Some(name) = &self.cfg.respond {
            self.respond_gap.turn_why = Some(format!("{name} {what}"));
        }
    }

    pub(super) async fn respond_turn_done(&mut self) {
        if let Some(why) = self.respond_gap.turn_why.take() {
            self.respond_fail_all(&why, true).await;
        }
    }

    pub(super) async fn respond_exited(&mut self) {
        let Some(name) = self.cfg.respond.clone() else { return };
        self.respond_gap.turn_why = None;
        let why = match self.respond_gap.no_start.take() {
            Some(why) => format!("{name} 起不來：{why}。好了再寄一次。"),
            None => half_done(&name, "它的程式中途結束了。"),
        };
        self.respond_fail_all(&why, true).await;
    }

    pub(super) async fn respond_tick(&mut self) {
        let Some(name) = self.cfg.respond.clone() else { return };
        self.respond_gap.from.get_or_insert(self.now);
        if self.respond_open {
            self.respond_gap.quiet_since = None;
            return;
        }
        let since = *self.respond_gap.quiet_since.get_or_insert(self.now);
        if self.now.saturating_sub(since) >= QUIET_MS {
            self.respond_fail_all(&format!("{name} {RECEIVED}沒有寫出回答。需要它處理請再寄一次。"), false).await;
        }
    }

    async fn respond_fail_all(&mut self, why: &str, rooms: bool) {
        let from = self.respond_gap.from.unwrap_or(self.now);
        let open: Vec<Pending> = self
            .pending
            .iter()
            .filter(|p| self.is_respond(p.target_id.as_ref()) && !p.replied && (p.state == State::Waiting || (p.state == State::Notified && p.t >= from)))
            .cloned()
            .collect();
        for p in open {
            if (p.room.is_some() && !rooms) || self.replied_directly(&p.id) || self.sent_to_sender(&p) {
                continue;
            }
            self.on_fail(&p.id, why).await;
        }
    }
}
