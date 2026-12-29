use super::*;

pub(super) fn hands_full() -> String {
    crate::i18n::text("zh-Hant", "partner.hands_full", &[])
}

const SLASH_MODEL: &str = "model";
const SLASH_NEW: [&str; 2] = ["new", "clear"];
const SLASH_NAME: &str = "name";
const SLASH_STOP: &str = "stop";
const SLASH_CAN: &str = "這裡能用的是：/model 型號（切換模型）、/new（開新對話）、/stop（停下這一輪）";
const SLASH_AS_TEXT: &str = "這一句沒有送給它；要當一般文字送，前面多打一個字就好";

fn not_here(command: &str) -> String {
    format!("沒執行 /{command}：它在背景跑，沒有終端可以打這個指令。{SLASH_CAN}。{SLASH_AS_TEXT}")
}

impl PartnerOps {
    pub(crate) fn takes_commands_here(&self, partner: &PartnerId) -> bool {
        self.directory_entry(&partner.to_string()).is_ok_and(|(found, _)| [ACP_ENGINE, PI_ENGINE].contains(&found.engine.0.as_str()))
    }

    pub(crate) fn start_worker_command(self: &Arc<Self>, job: CommandJob) {
        let (j2, fail_prefix) = (job.clone(), format!("沒執行 /{}：", job.command));
        self.spawn_job(job, fail_prefix, move |me| me.worker_command(&j2));
    }

    pub(super) fn worker_command(&self, job: &CommandJob) -> (bool, String) {
        let bare = job.args.trim().is_empty();
        let pi = self.directory_entry(&job.partner.to_string()).is_ok_and(|(found, _)| found.engine.0 == PI_ENGINE);
        let op = match job.command.as_str() {
            SLASH_MODEL if bare => return self.model_in_use(job),
            SLASH_MODEL => "model",
            c if SLASH_NEW.contains(&c) && bare => NEW_CHAT,
            SLASH_STOP if bare => INTERRUPT,
            SLASH_NAME if pi && !bare => "rename",
            _ if pi => return self.pi_command(job),
            c => return (false, not_here(c)),
        };
        let r = self.worker_op(job, op);
        if r.status == "ok" { (true, r.detail) } else { (false, format!("沒執行 /{}：{}", job.command, r.detail)) }
    }

    fn model_in_use(&self, job: &CommandJob) -> (bool, String) {
        let r = self.worker_op(job, "info");
        if r.status != "ok" {
            return (false, format!("沒執行 /{}：{}", job.command, r.detail));
        }
        let now = r.result.as_ref().and_then(|v| v["model"].as_str()).map_or_else(|| "看不出現在用哪個型號".to_string(), |m| format!("現在用的型號是 {m}"));
        (true, format!("{now}。要換就打 /model 型號"))
    }

    fn worker_op(&self, job: &CommandJob, what: &str) -> OpResult {
        let op = Op::parse(&json!({ "id": job.mail_id, "name": job.window, "op": what, "model": job.args.trim(), "new_name": job.args.trim(), "partner_id": job.partner.to_string() }));
        let keys = [job.partner.to_string()];
        let first = self.claim(&keys);
        if !first && !self.close_allowed_during_handoff(what, &keys[0]) {
            return failed(hands_full());
        }
        let r = self.execute(&op);
        if first {
            self.release(&keys);
        }
        r
    }
}
