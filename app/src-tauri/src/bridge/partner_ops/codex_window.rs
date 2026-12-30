use super::*;
use crate::bridge::engines::codex_ops::{switch_model, Pick};
use crate::bridge::engines::codex_state::{read_turn_settings, turn_running, OpenCodex, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES};

pub(super) const CODEX_SWITCH: bool = false;
pub(super) fn window_gone() -> String {
    crate::i18n::text("zh-Hant", "partner.codex_window_gone", &[])
}

impl PartnerOps {
    pub(super) fn execute_codex(&self, op: &Op, partner: &Partner) -> OpResult {
        if !self.env.codex_switch() || !["info", "model"].contains(&op.op.as_str()) {
            return failed(UNSUPPORTED);
        }
        if (self.protect)(&op.name, 0) {
            return failed(PROTECTED);
        }
        let Some(window) = partner.session.as_ref().and_then(|s| self.env.codex_open(&s.to_string())) else {
            return failed(window_gone());
        };
        let now = read_turn_settings(&window.rollout, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES);
        let status = match turn_running(&window.rollout, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES) {
            Some(false) => "idle",
            _ => "busy",
        };
        if op.op == "info" {
            let (model, effort) = now.map(|n| (Some(n.model), n.effort)).unwrap_or_default();
            return ok(crate::i18n::text("zh-Hant", "partner.codex_info_read", &[]), Some(json!({ "engine": "codex", "status": status, "model": model, "effort": effort })));
        }
        self.switch_codex(op, partner, &window, now.as_ref(), status)
    }

    fn switch_codex(&self, op: &Op, partner: &Partner, window: &OpenCodex, now: Option<&crate::bridge::engines::codex_state::TurnSettings>, status: &str) -> OpResult {
        if let Err(e) = self.reopen_preflight() {
            return failed(e);
        }
        let Some(directory) = self.directory.lock().unwrap().clone() else { return failed(window_gone()) };
        let want = Pick { model: &op.model, effort: &op.effort };
        match switch_model(self.env.os(), &self.env.timing(), &directory, &partner.id, Some(status), &window.cwd, want, now, &|p| self.env.launch(p)) {
            Ok(v) => ok(crate::i18n::text("zh-Hant", "partner.codex_switched", &[]), Some(json!({ "engine": "codex", "pid": v["pid"], "model": v["model"], "effort": v["effort"] }))),
            Err(e) => failed(e),
        }
    }
}
