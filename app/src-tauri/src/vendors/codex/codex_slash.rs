use super::codex_manage::{CODEX_ENGINE, codex_gone_text};
use super::*;
use crate::bridge::engines::codex_ops;
use crate::launch::codex_open::slash::Order;

fn rename_how_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_slash.rename_how")
}

pub(super) fn not_here(command: &str) -> String {
    crate::i18n::text("zh-Hant", "codex_slash.not_here", &[("command", command)])
}

impl PartnerOps {
    pub(crate) fn codex_command_target(&self, partner: &PartnerId) -> Option<String> {
        if !self.env.codex_manage() {
            return None;
        }
        let p = self.directory.lock().unwrap().clone()?.get(partner).filter(|p| p.engine.0 == CODEX_ENGINE)?;
        let sid = p.session?.to_string();
        (roster::valid_sid(&sid) && !(self.protect)(&p.display.to_string(), 0) && self.env.codex_desk().is_open(&sid)).then_some(sid)
    }

    pub(crate) fn start_codex_command(self: &Arc<Self>, job: CommandJob, sid: String) {
        let (j2, fail_prefix) = (job.clone(), crate::i18n::text("zh-Hant", "codex_slash.prefix", &[("command", &job.command)]));
        self.spawn_job(job, fail_prefix, move |me| me.codex_command(&j2, &sid));
    }

    pub(super) fn codex_command(&self, job: &CommandJob, sid: &str) -> (bool, String) {
        let order = match job.command.as_str() {
            "compact" => Some(Order::Compact),
            "review" => Some(Order::review(&job.args)),
            "status" | "rename" => None,
            other => return (false, not_here(other)),
        };
        let cmd = format!("/{}", job.command);
        let keys = [job.partner.to_string()];
        let wait_ms = self.env.mod_wait_ms();
        if !switch::wait_until(self.env.os(), wait_ms, 500, || self.claim(&keys)) {
            return (false, crate::i18n::text("zh-Hant", "codex_slash.still_busy", &[("time", &wait_text(wait_ms)), ("command", &cmd)]));
        }
        let mut held = true;
        let mut free = || {
            if std::mem::take(&mut held) {
                self.release(&keys);
            }
        };
        let done = if self.codex_command_target(&job.partner).as_deref() != Some(sid) {
            Err(codex_gone_text().to_string())
        } else if let Some(order) = order {
            let os = self.env.os();
            self.env.codex_desk().run_slash(os, codex_ops::window_of_session(os, sid), sid, &order, wait_ms, &mut free)
        } else if job.command == "status" {
            self.codex_status(&job.partner, sid)
        } else {
            self.codex_retitle(job, sid)
        };
        free();
        match done {
            Ok(text) => (true, keep_text(&text, COMMAND_DETAIL_MAX)),
            Err(why) => (false, crate::i18n::text("zh-Hant", "codex_slash.not_run", &[("command", &cmd), ("why", &keep_text(&why, COMMAND_DETAIL_MAX))])),
        }
    }

    fn codex_retitle(&self, job: &CommandJob, sid: &str) -> Result<String, String> {
        if job.args.is_empty() {
            return Err(rename_how_text().into());
        }
        let now = self.directory.lock().unwrap().clone().and_then(|d| d.get(&job.partner)).ok_or(codex_gone_text())?.display.to_string();
        let r = self.rename_codex(&now, &job.args, sid);
        if r.status == "ok" { Ok(r.detail) } else { Err(r.detail) }
    }

    fn codex_status(&self, partner: &PartnerId, sid: &str) -> Result<String, String> {
        let who = self.directory.lock().unwrap().clone().and_then(|d| d.get(partner)).ok_or(codex_gone_text())?;
        let look = self.env.codex_desk().look(sid)?.ok_or(codex_gone_text())?;
        let info = self.info_codex(&who, sid, &look).result.unwrap_or_default();
        let doing = match look.status {
            "busy" => crate::i18n::fixed("zh-Hant", "codex_slash.doing_busy"),
            "idle" => crate::i18n::fixed("zh-Hant", "codex_slash.doing_idle"),
            _ => crate::i18n::fixed("zh-Hant", "codex_slash.doing_unknown"),
        };
        let mut lines = vec![crate::i18n::text("zh-Hant", "codex_slash.status", &[("doing", doing)])];
        if let Some(model) = info["model"].as_str() {
            lines.push(match info["effort"].as_str() {
                Some(effort) => crate::i18n::text("zh-Hant", "codex_slash.model_effort", &[("model", model), ("effort", effort)]),
                None => crate::i18n::text("zh-Hant", "codex_slash.model", &[("model", model)]),
            });
        }
        if let Some(percent) = info.pointer("/context/percent").filter(|p| p.is_number()) {
            lines.push(crate::i18n::text("zh-Hant", "codex_slash.length", &[("percent", &percent.to_string())]));
        }
        if let Some(cwd) = info["cwd"].as_str() {
            lines.push(crate::i18n::text("zh-Hant", "codex_slash.folder", &[("cwd", cwd)]));
        }
        Ok(lines.join("\n"))
    }
}
