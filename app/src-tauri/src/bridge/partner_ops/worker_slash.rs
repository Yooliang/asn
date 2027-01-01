use super::*;
use crate::i18n;

const LANG: &str = "zh-Hant";

pub(super) fn not_done(command: &str, why: &str) -> (bool, String) {
    (false, i18n::text(LANG, "codex_slash.not_run", &[("command", &format!("/{command}")), ("why", why)]))
}

impl PartnerOps {
    pub(crate) fn worker_takes_commands(&self, partner: &PartnerId) -> bool {
        self.directory_entry(&partner.to_string()).is_ok_and(|(found, _)| [ACP_ENGINE, PI_ENGINE].contains(&found.engine.0.as_str()))
    }

    pub(crate) fn start_worker_command(self: &Arc<Self>, job: CommandJob) {
        let (j2, fail_prefix) = (job.clone(), i18n::text(LANG, "codex_slash.prefix", &[("command", &job.command)]));
        self.spawn_job(job, fail_prefix, move |me| me.worker_command(&j2));
    }

    pub(super) fn worker_command(&self, job: &CommandJob) -> (bool, String) {
        let pi = self.directory_entry(&job.partner.to_string()).is_ok_and(|(found, _)| found.engine.0 == PI_ENGINE);
        let op = match (job.command.as_str(), job.args.trim().is_empty()) {
            ("model", true) => return self.model_in_use(job),
            ("model", false) => "model",
            ("new" | "clear", true) => NEW_CHAT,
            ("stop", true) => INTERRUPT,
            ("name", false) if pi => "rename",
            _ if pi => return self.pi_command(job),
            (other, _) => return (false, i18n::text(LANG, "worker_slash.not_here", &[("command", other)])),
        };
        let r = self.worker_op(job, op);
        if r.status == "ok" { (true, r.detail) } else { not_done(&job.command, &r.detail) }
    }

    fn model_in_use(&self, job: &CommandJob) -> (bool, String) {
        let r = self.worker_op(job, "info");
        if r.status != "ok" {
            return not_done(&job.command, &r.detail);
        }
        match r.result.as_ref().and_then(|v| v["model"].as_str()).filter(|m| !m.is_empty()) {
            Some(now) => (true, i18n::text(LANG, "worker_slash.model_now", &[("model", now)])),
            None => (true, i18n::fixed(LANG, "worker_slash.model_unknown").into()),
        }
    }

    fn worker_op(&self, job: &CommandJob, what: &str) -> OpResult {
        let op = Op::parse(&json!({ "id": job.mail_id, "name": job.window, "op": what, "model": job.args.trim(), "new_name": job.args.trim(), "partner_id": job.partner.to_string() }));
        let keys = [job.partner.to_string()];
        let first = self.claim(&keys);
        if !first && !self.close_allowed_during_handoff(what, &keys[0]) {
            return failed(i18n::fixed(LANG, "worker_slash.hands_full").to_string());
        }
        let r = self.execute(&op);
        if first {
            self.release(&keys);
        }
        r
    }
}
