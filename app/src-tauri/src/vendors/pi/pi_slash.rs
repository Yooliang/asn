use super::worker_slash::not_done;
use super::*;
use crate::bridge::engines::pi_control::{self, Ran};
use crate::i18n;

const LANG: &str = "zh-Hant";

impl PartnerOps {
    pub(super) fn pi_command(&self, job: &CommandJob) -> (bool, String) {
        let refused = |why: &str| not_done(&job.command, why);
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
            return refused(i18n::fixed(LANG, "worker_slash.hands_full"));
        }
        let os = self.env.os();
        let env = pi_control::SetModelEnv { now: &|| self.env.now_ms(), alive: &|p| os.alive(p), sleep: &|ms| self.env.pi_sleep(ms), wait_ms: self.env.pi_wait_ms(), poll_ms: 500 };
        let ran = pi_control::run_command(&self.env.pi_home(), &sid, &job.command, job.args.trim(), &env);
        self.release(&keys);
        let named = [("command", job.command.as_str())];
        match ran {
            Ok(Ran::Queued) => (true, i18n::text(LANG, "pi_slash.queued", &named)),
            Ok(Ran::Compacting) => (true, i18n::text(LANG, "pi_slash.compacting", &named)),
            Ok(Ran::Sent) => (true, i18n::text(LANG, "pi_slash.sent", &named)),
            Err(why) => refused(&why),
        }
    }
}
