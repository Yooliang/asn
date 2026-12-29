use super::*;
use crate::i18n;

const SLASH_MODEL: &str = "model";
const SLASH_NEW: [&str; 2] = ["new", "clear"];
const SLASH_STOP: &str = "stop";
const LANG: &str = "zh-Hant";

fn not_here(command: &str) -> String {
    i18n::text(LANG, "partner.slash_not_here", &[("command", command)])
}

fn not_run(command: &str, why: &str) -> String {
    i18n::text(LANG, "partner.slash_failed", &[("command", command), ("why", why)])
}

impl PartnerOps {
    pub(crate) fn is_background_worker(&self, partner: &PartnerId) -> bool {
        self.directory_entry(&partner.to_string()).is_ok_and(|(found, _)| found.engine.0 == ACP_ENGINE)
    }

    pub(crate) fn start_worker_command(self: &Arc<Self>, job: CommandJob) {
        let (j2, fail_prefix) = (job.clone(), not_run(&job.command, ""));
        self.spawn_job(job, fail_prefix, move |me| me.worker_command(&j2));
    }

    pub(super) fn worker_command(&self, job: &CommandJob) -> (bool, String) {
        let bare = job.args.trim().is_empty();
        let op = match job.command.as_str() {
            SLASH_MODEL if bare => return self.model_in_use(job),
            SLASH_MODEL => "model",
            c if SLASH_NEW.contains(&c) && bare => NEW_CHAT,
            SLASH_STOP if bare => INTERRUPT,
            c => return (false, not_here(c)),
        };
        let r = self.worker_op(job, op);
        if r.status == "ok" { (true, r.detail) } else { (false, not_run(&job.command, &r.detail)) }
    }

    fn model_in_use(&self, job: &CommandJob) -> (bool, String) {
        let r = self.worker_op(job, "info");
        if r.status != "ok" {
            return (false, not_run(&job.command, &r.detail));
        }
        let now = r.result.as_ref().and_then(|v| v["model"].as_str());
        (true, now.map_or_else(|| i18n::text(LANG, "partner.slash_model_unknown", &[]), |m| i18n::text(LANG, "partner.slash_model_now", &[("model", m)])))
    }

    fn worker_op(&self, job: &CommandJob, what: &str) -> OpResult {
        let op = Op::parse(&json!({ "id": job.mail_id, "name": job.window, "op": what, "model": job.args.trim(), "partner_id": job.partner.to_string() }));
        let keys = [job.partner.to_string()];
        let first = self.claim(&keys);
        if !first && !self.close_allowed_during_handoff(what, &keys[0]) {
            return failed(i18n::text(LANG, "partner.slash_busy", &[]));
        }
        let r = self.execute(&op);
        if first {
            self.release(&keys);
        }
        r
    }
}
