use super::mod_ops::effort_left_text;
use super::*;
use crate::bridge::engines::pi_control;

pub(super) fn pi_switched_text(asked: Option<&str>, now: Option<&str>) -> String {
    match (asked, now) {
        (Some(asked), Some(now)) if asked != now => crate::i18n::text("zh-Hant", "partner.pi_effort_nearest", &[("asked", asked), ("now", now)]),
        _ => crate::i18n::text("zh-Hant", "partner.model_switched", &[]),
    }
}

pub(super) fn effort_kept(asked: &str, done: Value) -> Result<Value, String> {
    if asked.is_empty() || done.get("effort").is_some() {
        return Ok(done);
    }
    Err(effort_left_text(done.get("model").and_then(Value::as_str), &crate::i18n::text("zh-Hant", "partner.pi_effort_kept", &[])))
}

impl PartnerOps {
    pub(super) fn info_pi(&self, window: &roster::Window) -> OpResult {
        let (home, sid) = (self.env.pi_home(), window.session_id.as_deref().unwrap_or_default());
        let mut r = json!({ "engine": "pi", "pid": window.pid, "model": window.model, "cwd": clean(&window.cwd, 300), "status": window.status });
        if pi_control::window_ext(&home, sid) >= pi_control::THINKING_EXT {
            r["effort"] = json!(pi_control::window_thinking(&home, sid));
        }
        ok("", Some(r))
    }

    pub(super) fn stop_pi(&self, window: &roster::Window) -> OpResult {
        let os = self.env.os();
        let env = pi_control::SetModelEnv { now: &|| self.env.now_ms(), alive: &|p| os.alive(p), sleep: &|ms| self.env.pi_sleep(ms), wait_ms: self.env.pi_wait_ms(), poll_ms: 500 };
        match pi_control::abort(&self.env.pi_home(), window.session_id.as_deref().unwrap_or_default(), &env) {
            Ok(()) => ok(crate::i18n::text("zh-Hant", "partner.interrupt_told", &[]), Some(json!({ "engine": "pi", "halted": true }))),
            Err(e) => failed(e),
        }
    }

    pub(super) fn switch_pi(&self, op: &Op, window: &roster::Window) -> OpResult {
        let os = self.env.os();
        let env = pi_control::SetModelEnv { now: &|| self.env.now_ms(), alive: &|p| os.alive(p), sleep: &|ms| self.env.pi_sleep(ms), wait_ms: self.env.pi_wait_ms(), poll_ms: 500 };
        let effort = Some(op.effort.as_str()).filter(|e| !e.is_empty());
        let spec = if op.model.is_empty() && effort.is_some() { window.model.clone().unwrap_or_default() } else { pi_model_spec(&op.model) };
        let v = match pi_control::set_model(&self.env.pi_home(), window.session_id.as_deref().unwrap_or_default(), &spec, effort, &env) {
            Ok(v) => v,
            Err(e) => return failed(e),
        };
        let now = v.get("effort").and_then(Value::as_str);
        let mut r = json!({ "engine": "pi", "model": v.get("model"), "provider": v.get("provider") });
        if let Some(level) = now {
            r["effort"] = json!(level);
        }
        if v.get("queued").and_then(Value::as_bool) == Some(true) {
            r["queued"] = json!(true);
            r["tells_failure"] = json!(self.pi_queue_note(op, window, &v));
            return ok(crate::i18n::text("zh-Hant", "partner.pi_switch_queued", &[]), Some(r));
        }
        self.pi_queue_replaced(op);
        if let Err(why) = effort_kept(&op.effort, v.clone()) {
            return failed(why);
        }
        ok(pi_switched_text(effort, now), Some(r))
    }
}
