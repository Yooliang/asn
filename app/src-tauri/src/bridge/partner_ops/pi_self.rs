use super::codex_handover::NO_HANDOFF_WORDS;
use super::handover::HandoverSide;
use super::pi_handover::PiSide;
use super::*;
use crate::bridge::engines::pi_control;
use crate::i18n;

const LANG: &str = "zh-Hant";

impl PartnerOps {
    pub(super) fn pi_control_env<T>(&self, run: impl FnOnce(&pi_control::SetModelEnv) -> T) -> T {
        let os = self.env.os();
        run(&pi_control::SetModelEnv { now: &|| self.env.now_ms(), alive: &|p| os.alive(p), sleep: &|ms| self.env.pi_sleep(ms), wait_ms: self.env.pi_wait_ms(), poll_ms: 500 })
    }

    pub(super) fn interrupt_pi(&self, window: &roster::Window) -> OpResult {
        let sid = window.session_id.as_deref().unwrap_or_default();
        match self.pi_control_env(|env| pi_control::abort(&self.env.pi_home(), sid, env)) {
            Ok(()) => ok(i18n::text(LANG, "partner.interrupt_told", &[]), Some(json!({ "engine": "pi", "halted": true }))),
            Err(e) => failed(e),
        }
    }

    pub(super) fn new_chat_pi(&self, op: &Op, window: &roster::Window, partner: &Partner) -> OpResult {
        if matches!(window.status.as_deref(), Some("busy" | "waiting")) {
            return failed(i18n::text(LANG, "pi.not_idle", &[]));
        }
        let side = PiSide { ops: self, op, window };
        if let Err(why) = side.ready() {
            return failed(why);
        }
        let mut words = NO_HANDOFF_WORDS.to_string();
        if let Some(path) = side.transcript() {
            words.push_str(&format!("：{}", path.display()));
        }
        words.push('。');
        if !op.note.trim().is_empty() {
            words.push('\n');
            words.push_str(&i18n::text(LANG, "pi.owner_said", &[("note", &keep_text(&op.note, 1000))]));
        }
        side.hold_mail(true);
        let r = side.replace(&partner.id, None, &words);
        side.hold_mail(false);
        if r.status == "ok" { OpResult { detail: i18n::text(LANG, "pi.new_chat_done", &[]), ..r } } else { r }
    }

    pub(super) fn pi_command(&self, job: &CommandJob) -> (bool, String) {
        let refused = |why: &str| (false, i18n::text(LANG, "pi.command_refused", &[("command", &job.command), ("why", why)]));
        if !self.env.allow_remote() {
            return refused(CONSENT_OFF);
        }
        let window = match self.directory_entry(&job.partner.to_string()) {
            Ok((partner, _)) => self.pi_window_of(&partner),
            Err(why) => return refused(why),
        };
        let Some(sid) = window.and_then(|w| w.session_id) else { return refused(PI_WINDOW_GONE) };
        let keys = [job.partner.to_string()];
        if !self.claim(&keys) {
            return refused(super::worker_slash::HANDS_FULL);
        }
        let ran = self.pi_control_env(|env| pi_control::run_command(&self.env.pi_home(), &sid, &job.command, job.args.trim(), env));
        self.release(&keys);
        match ran {
            Ok(pi_control::Ran::Queued) => (true, i18n::text(LANG, "pi.command_queued", &[("command", &job.command)])),
            Ok(pi_control::Ran::Compacting) => (true, i18n::text(LANG, "pi.compacting", &[])),
            Ok(pi_control::Ran::Sent) => (true, i18n::text(LANG, "pi.command_done", &[("command", &job.command)])),
            Ok(pi_control::Ran::TerminalOnly) => refused(&i18n::text(LANG, "pi.terminal_only", &[])),
            Err(e) => refused(&e),
        }
    }
}
