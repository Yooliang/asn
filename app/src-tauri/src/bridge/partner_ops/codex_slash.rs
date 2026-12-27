use super::codex_manage::{CODEX_ENGINE, CODEX_GONE};
use super::*;
use crate::bridge::engines::codex_ops;
use crate::launch::codex_open::slash::Order;

const RENAME_HOW: &str = "要寫新名字，例如 /rename 小明";

pub(super) fn not_here(command: &str) -> String {
    format!("「/{command}」在這裡不能用，沒有送過去。Codex 可以用的有：/compact、/review、/status、/rename。要當成一般文字送的話，前面加個字再送")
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
        let (j2, fail_prefix) = (job.clone(), format!("沒執行 /{}：", job.command));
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
            return (false, format!("等了 {} 視窗還在忙，沒執行 {cmd}", wait_text(wait_ms)));
        }
        let mut held = true;
        let mut free = || {
            if std::mem::take(&mut held) {
                self.release(&keys);
            }
        };
        let done = if self.codex_command_target(&job.partner).as_deref() != Some(sid) {
            Err(CODEX_GONE.to_string())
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
            Err(why) => (false, format!("沒執行 {cmd}：{}", keep_text(&why, COMMAND_DETAIL_MAX))),
        }
    }

    fn codex_retitle(&self, job: &CommandJob, sid: &str) -> Result<String, String> {
        if job.args.is_empty() {
            return Err(RENAME_HOW.into());
        }
        let now = self.directory.lock().unwrap().clone().and_then(|d| d.get(&job.partner)).ok_or(CODEX_GONE)?.display.to_string();
        let r = self.rename_codex(&now, &job.args, sid);
        if r.status == "ok" { Ok(r.detail) } else { Err(r.detail) }
    }

    fn codex_status(&self, partner: &PartnerId, sid: &str) -> Result<String, String> {
        let who = self.directory.lock().unwrap().clone().and_then(|d| d.get(partner)).ok_or(CODEX_GONE)?;
        let look = self.env.codex_desk().look(sid)?.ok_or(CODEX_GONE)?;
        let info = self.info_codex(&who, sid, &look).result.unwrap_or_default();
        let doing = match look.status {
            "busy" => "正在做事",
            "idle" => "閒著",
            _ => "讀不到現在在做什麼",
        };
        let mut lines = vec![format!("狀態：{doing}")];
        if let Some(model) = info["model"].as_str() {
            let effort = info["effort"].as_str().map_or(String::new(), |e| format!("（思考強度 {e}）"));
            lines.push(format!("型號：{model}{effort}"));
        }
        if let Some(percent) = info.pointer("/context/percent").filter(|p| p.is_number()) {
            lines.push(format!("對話長度：用了 {percent}%"));
        }
        if let Some(cwd) = info["cwd"].as_str() {
            lines.push(format!("資料夾：{cwd}"));
        }
        Ok(lines.join("\n"))
    }
}
