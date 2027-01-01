use super::codex_manage::CODEX_ENGINE;
use super::*;
use crate::bridge::engines::codex_ops::{switch_model, Pick, Reopen};
use crate::bridge::engines::codex_state::{read_turn_settings, TurnSettings, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES};
use crate::launch::codex_open::desk::Look;

pub(super) fn now_using(look: &Look) -> Option<TurnSettings> {
    let written = look.rollout.as_deref().and_then(|p| read_turn_settings(p, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES));
    written.or_else(|| Some(TurnSettings { model: look.model.clone()?, effort: look.effort.clone() }))
}

impl PartnerOps {
    pub(super) fn switch_codex(&self, op: &Op, partner: &Partner, sid: &str, look: &Look) -> OpResult {
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        if let Err(e) = self.reopen_preflight() {
            return failed(e);
        }
        let desk = self.env.codex_desk();
        let freed = || {
            if !self.codex_let_go(sid) {
                self.log.line(&format!("codex switch model: old window closed, its background service still holds the conversation, partner={}", partner.id));
            }
        };
        self.stage(op, "closing");
        let way = Reopen {
            talk: sid,
            name: &op.name,
            cwd: &look.cwd,
            find: &|| self.codex_target(&partner.id, sid),
            freed: &freed,
            launch: &|p| self.env.launch(p),
            shown: &|| desk.is_open(sid),
        };
        let want = Pick { model: &op.model, effort: &op.effort };
        match switch_model(self.env.os(), &self.env.timing(), Some(look.status), want, now_using(look).as_ref(), &way) {
            Ok(v) => ok(crate::i18n::text("zh-Hant", "partner.model_switched", &[]), Some(json!({ "engine": CODEX_ENGINE, "pid": v["pid"], "model": v["model"], "effort": v["effort"] }))),
            Err(e) => failed(e),
        }
    }
}
