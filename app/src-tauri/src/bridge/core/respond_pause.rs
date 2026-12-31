use super::super::mail::taipei_hm;
use super::*;
use std::collections::BTreeSet;

const ERROR_RETRY_MS: u64 = 60_000;
const QUOTA_KEEP_MS: u64 = 8 * 86_400_000;
const LATER_NOTE: &str = "（收發室）這則晚了一點才交給你（額度用完、登入過期或暫時出錯），上一輪可能做到一半，先確認現況再動手。";
const GAVE_UP: &str = "它暫時出錯，自動再試一次還是沒有成功。";

#[derive(Clone, Copy, PartialEq)]
enum Why {
    Quota,
    Auth,
    Error,
}

pub(super) struct Pause {
    until: u64,
    why: Why,
}

impl Core {
    pub(super) fn respond_save(&self, snap: &mut Value) {
        if let Some(p) = self.respond_pause.as_ref().filter(|p| p.why != Why::Error) {
            snap["respondPause"] = json!({ "until": p.until, "auth": p.why == Why::Auth });
        }
        if !self.respond_told.is_empty() {
            let told: BTreeSet<(&str, &str)> = self.respond_told.iter().map(|s| (s.node.as_str(), s.agent.as_str())).collect();
            snap["respondTold"] = json!(told);
        }
    }

    pub(super) fn respond_load(&mut self, saved: &Value) {
        let told: Vec<(String, String)> = serde_json::from_value(saved["respondTold"].clone()).unwrap_or_default();
        self.respond_told = told.iter().map(|(node, agent)| SenderKey::new(node, agent)).collect();
        self.respond_pause = saved["respondPause"]["until"].as_u64().filter(|u| *u <= self.now + QUOTA_KEEP_MS).map(|until| match saved["respondPause"]["auth"].as_bool() {
            Some(true) => Pause { until: self.now, why: Why::Auth },
            _ => Pause { until, why: Why::Quota },
        });
    }

    pub(super) fn respond_paused(&self, to: Option<&PartnerId>) -> bool {
        self.respond_pause.is_some() && self.is_respond(to)
    }

    pub(super) async fn respond_quota(&mut self, resets_at: Option<u64>, kind: &str) {
        let known = self.respond_pause.as_ref().filter(|p| p.why == Why::Quota).map(|p| p.until);
        let until = resets_at.map(|s| s * 1000 + QUOTA_MARGIN_MS).or(known).filter(|u| *u > self.now).unwrap_or(self.now + QUOTA_RETRY_MS);
        self.log.line(&format!("worker quota exhausted ({kind}): respond mode pauses until {}", taipei_hm(until)));
        self.respond_stop(until, Why::Quota).await;
    }

    pub(super) async fn respond_auth(&mut self) {
        let wait = if self.respond_told.is_empty() { AUTH_FIRST_PROBE_MS } else { QUOTA_RETRY_MS };
        self.log.line("worker reported an authentication failure: respond mode pauses");
        self.respond_stop(self.now + wait, Why::Auth).await;
    }

    pub(super) fn respond_error(&mut self) {
        if self.cfg.respond.is_some() && self.respond_pause.is_none() && self.pending.iter().any(|p| p.redo.is_some()) {
            self.log.line("worker turn failed: respond mode tries once more in a minute");
            self.respond_pause = Some(Pause { until: self.now + ERROR_RETRY_MS, why: Why::Error });
        }
    }

    async fn respond_stop(&mut self, until: u64, why: Why) {
        self.respond_pause = Some(Pause { until, why });
        self.persist();
        let open: Vec<Origin> = self.pending.iter().filter(|p| p.redo.is_some()).map(Origin::of).collect();
        for o in open {
            channel_turns::clear(&self.cfg.work_dir, &o.id);
            if self.pending.iter().any(|p| p.id == o.id && p.room.is_none()) {
                self.respond_tell(&o).await;
            }
        }
    }

    pub(super) async fn respond_tell(&mut self, o: &Origin) {
        let Some(p) = &self.respond_pause else { return };
        let text = match p.why {
            Why::Quota => format!("Claude 額度用完，約 {}（台北）重置；信已收到，重置後會接著回答。", taipei_hm(p.until)),
            Why::Auth => "Claude 登入失效了，信已收到，重新登入後會接著回答。".to_string(),
            Why::Error => return,
        };
        if Self::is_system_notice(&o.from_agent) || !self.respond_told.insert(o.sender()) {
            return;
        }
        self.persist();
        self.send_back(o, &text, None, Some(false)).await;
    }

    pub(super) fn respond_recovered(&mut self) {
        self.respond_told.clear();
        if let Some(p) = &mut self.respond_pause {
            p.until = self.now;
        }
    }

    pub(super) fn respond_pause_clock_back(&mut self, by_ms: u64, now: u64) {
        let Some(p) = &mut self.respond_pause else { return };
        if p.why != Why::Quota {
            p.until = p.until.min(now);
        } else if p.until <= now + by_ms + QUOTA_RETRY_MS {
            p.until = p.until.min(now + QUOTA_RETRY_MS);
        }
    }

    pub(super) async fn respond_pause_tick(&mut self, now: u64) {
        if self.respond_open || !self.respond_pause.as_ref().is_some_and(|p| now >= p.until) {
            return;
        }
        let once = self.respond_pause.take().is_some_and(|p| p.why == Why::Error);
        self.respond_note_left();
        self.log.line(&format!("respond mode resumes: {} unanswered", self.respond_left.len()));
        self.respond_again(LATER_NOTE, once.then_some(GAVE_UP)).await;
    }
}
