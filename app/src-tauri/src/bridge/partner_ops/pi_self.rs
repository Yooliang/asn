use super::codex_handover::NO_HANDOFF_WORDS;
use super::handover::HandoverSide;
use super::pi_handover::PiSide;
use super::*;
use crate::bridge::engines::pi_control;

const PI_TERMINAL_ONLY: &str = "這個指令只能在它的視窗裡打。這裡能用的是：/model 型號（切換模型）、/name 名字（改名）、/new（開新對話）、/stop（停下這一輪）、/compact（壓縮），還有它裝了的技能和範本";
const PI_NOT_IDLE: &str = "它還在做事或在等你回答，沒有開新對話，免得做到一半的不見。先按「停下這一輪」，再開新對話";
const PI_SENT_LATER: &str = "pi 正在忙，已排隊：做完這一輪就會執行";

impl PartnerOps {
    pub(super) fn pi_control_env<T>(&self, run: impl FnOnce(&pi_control::SetModelEnv) -> T) -> T {
        let os = self.env.os();
        run(&pi_control::SetModelEnv { now: &|| self.env.now_ms(), alive: &|p| os.alive(p), sleep: &|ms| self.env.pi_sleep(ms), wait_ms: self.env.pi_wait_ms(), poll_ms: 500 })
    }

    pub(super) fn interrupt_pi(&self, window: &roster::Window) -> OpResult {
        let sid = window.session_id.as_deref().unwrap_or_default();
        match self.pi_control_env(|env| pi_control::abort(&self.env.pi_home(), sid, env)) {
            Ok(()) => ok("已停下這一輪，對話留著；寄件人會收到「沒有做完」", Some(json!({ "engine": "pi", "halted": true }))),
            Err(e) => failed(e),
        }
    }

    pub(super) fn new_chat_pi(&self, op: &Op, window: &roster::Window, partner: &Partner) -> OpResult {
        if matches!(window.status.as_deref(), Some("busy" | "waiting")) {
            return failed(PI_NOT_IDLE);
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
            words.push_str(&format!("\n使用者交代：{}", keep_text(&op.note, 1000)));
        }
        side.hold_mail(true);
        let r = side.replace(&partner.id, None, &words);
        side.hold_mail(false);
        if r.status == "ok" { OpResult { detail: "已開新對話，新的 pi 視窗已出現".into(), ..r } } else { r }
    }

    pub(super) fn pi_command(&self, job: &CommandJob) -> (bool, String) {
        let refused = |why: &str| (false, format!("沒執行 /{}：{why}", job.command));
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
            Ok(pi_control::Ran::Queued) => (true, format!("/{}：{PI_SENT_LATER}", job.command)),
            Ok(pi_control::Ran::Compacting) => (true, "已開始壓縮這段對話".into()),
            Ok(pi_control::Ran::Sent) => (true, format!("已執行 /{}", job.command)),
            Ok(pi_control::Ran::TerminalOnly) => refused(PI_TERMINAL_ONLY),
            Err(e) => refused(&e),
        }
    }
}
