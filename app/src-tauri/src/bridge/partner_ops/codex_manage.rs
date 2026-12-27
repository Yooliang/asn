use super::*;
use crate::bridge::engines::codex_ops;
use crate::bridge::engines::codex_state::{read_context_usage, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES};
use crate::launch::codex_open::desk::{codex_profile, Look, MSG_NO_PROFILE};
use crate::launch::codex_open::stop::Stopped;
use crate::partner::id::SessionId;

pub(super) const CODEX_ENGINE: &str = crate::bridge::engines::codex::ENGINE_ID;
pub(super) const CODEX_GONE: &str = "找不到這個 Codex 視窗，可能已經關了";
const CODEX_NOT_YET: &str = "Codex 視窗還不能從這裡切換模型";
const CODEX_NAME_TAKEN: &str = "這台電腦已經有同名的視窗，換個名字";
const CODEX_NAME_OPEN: &str = "這台電腦已經有同名的視窗開著，不能喚醒；請先關掉那個視窗，或改它的名字";
const CODEX_UNCONFIRMED: &str = "Codex 視窗開了，但一直沒看到它接上原本的對話（可能停在確認畫面，請到電腦前看一下）";
const CODEX_MAIL_WAITS: &str = "停下來了，對話還在；之後的信要等有人在它的視窗送出一句話，才會接著處理";
const RELEASE_TRIES: u64 = 3;
const CODEX_LINGERS: &str = "已關閉視窗；Codex 的背景服務還留著這段對話，名單可能晚一點才會更新";

impl PartnerOps {
    pub(super) fn execute_codex_partner(&self, op: &Op, partner: &Partner) -> OpResult {
        if !self.env.codex_manage() {
            return failed(UNSUPPORTED);
        }
        if (self.protect)(&op.name, 0) {
            return failed(PROTECTED);
        }
        let sid = op.session_id.as_str();
        if op.op == "resume" {
            return self.resume_codex(&op.name, &partner.id, sid, None);
        }
        if !["info", "rename", "close", "handover", "new_chat", "interrupt"].contains(&op.op.as_str()) {
            return failed(CODEX_NOT_YET);
        }
        let desk = self.env.codex_desk();
        if !roster::valid_sid(sid) || !desk.is_open(sid) {
            return failed(CODEX_GONE);
        }
        match op.op.as_str() {
            "rename" => return self.rename_codex(&op.name, &op.new_name, sid),
            "interrupt" => return self.interrupt_codex(sid),
            _ => {}
        }
        match desk.look(sid) {
            Err(e) => failed(e),
            Ok(None) => failed(CODEX_GONE),
            Ok(Some(look)) if op.op == "info" => self.info_codex(partner, sid, &look),
            Ok(Some(look)) if op.op == "close" => self.close_codex(op, partner, sid, &look),
            Ok(Some(look)) => self.codex_successor(op, partner, sid, look),
        }
    }

    pub(super) fn codex_target(&self, id: &PartnerId, sid: &str) -> Result<codex_ops::CodexTarget, String> {
        let directory = self.directory.lock().unwrap().clone().ok_or(CODEX_GONE)?;
        let os = self.env.os();
        let table = os.processes();
        codex_ops::resolve(os, &table, &directory, id).or_else(|why| codex_ops::only_one_in_folder(os, &table, sid, &self.env.codex_desk().open_talks()).ok_or(why))
    }

    pub(super) fn codex_let_go(&self, sid: &str) -> bool {
        let (os, t, desk) = (self.env.os(), self.env.timing(), self.env.codex_desk());
        let gone = || !desk.is_open(sid);
        gone() || (0..RELEASE_TRIES).any(|_| {
            desk.release(sid);
            switch::wait_until(os, t.gone_wait_ms / RELEASE_TRIES, t.poll_ms, gone)
        })
    }

    fn interrupt_codex(&self, sid: &str) -> OpResult {
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        let os = self.env.os();
        match self.env.codex_desk().stop_turn(os, codex_ops::window_of_session(os, sid), sid) {
            Ok(Stopped::MailGoesOn) => ok("停下來了，對話還在", None),
            Ok(Stopped::MailWaits) => ok(CODEX_MAIL_WAITS, None),
            Err(why) => failed(why),
        }
    }

    pub(super) fn rename_codex(&self, now: &str, new: &str, sid: &str) -> OpResult {
        let new = new.trim();
        if !is_compliant(new) {
            return failed(NEW_NAME_HINT);
        }
        if Self::window_called(new, now) {
            return failed("新名字和現在的一樣");
        }
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        let desk = self.env.codex_desk();
        if self.typed_name_in_use(new, NameScope::Windows { awaiting: false }) || (self.protect)(new, 0) || desk.label_taken(new, sid) {
            return failed(CODEX_NAME_TAKEN);
        }
        if let Err(e) = desk.rename(sid, new) {
            return failed(e);
        }
        if !self.typed_name_in_use(now, NameScope::Claude { except_pid: None }) {
            self.env.relabel_terminal(now, new);
        }
        ok("已改名，對話保留；它視窗最下面那行名字，下次重開才會換", Some(json!({ "engine": CODEX_ENGINE, "new_name": new })))
    }

    fn close_codex(&self, op: &Op, partner: &Partner, sid: &str, look: &Look) -> OpResult {
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        self.stage(op, "closing");
        let done = match codex_ops::close(self.env.os(), &self.env.timing(), &|| self.codex_target(&partner.id, sid), Some(look.status)) {
            Ok(v) => v,
            Err(e) => return failed(e),
        };
        let freed = self.codex_let_go(sid);
        let detail = if freed { done["detail"].as_str().unwrap_or_default() } else { CODEX_LINGERS };
        ok(detail, Some(json!({ "engine": CODEX_ENGINE, "pid": done["pid"], "kept_terminal": done["kept_terminal"] })))
    }

    pub(super) fn info_codex(&self, partner: &Partner, sid: &str, look: &Look) -> OpResult {
        let os = self.env.os();
        let table = os.processes();
        let pid = self.codex_target(&partner.id, sid).ok().map(|t| t.pid);
        let mut r = json!({ "engine": CODEX_ENGINE, "status": look.status });
        if let Some(m) = &look.model {
            r["model"] = json!(clean(m, 80));
        }
        if let Some(e) = &look.effort {
            r["effort"] = json!(clean(e, 20));
        }
        if !look.cwd.is_empty() {
            r["cwd"] = json!(clean(&look.cwd, 300));
        }
        if let Some(at) = look.started_ms {
            r["started_at"] = json!(at);
        }
        if let Some(pid) = pid {
            r["pid"] = json!(pid);
            r["opened_by"] = json!(if switch::opened_by_asn(os, &table, pid) { "asn" } else { "user" });
        }
        if let Some((percent, used, limit)) = look.rollout.as_deref().and_then(|p| read_context_usage(p, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES)) {
            r["context"] = json!({ "used": used, "limit": limit, "percent": percent });
        }
        ok("", Some(r))
    }

    pub(super) fn resume_codex(&self, label: &str, partner: &PartnerId, sid: &str, inherit: Option<SessionId>) -> OpResult {
        if !roster::valid_sid(sid) {
            return failed(NO_SESSION_ID);
        }
        if !is_compliant(label) {
            self.log.line(&format!("resume codex refused: session={sid}, closed partner name is not valid (len={})", label.chars().count()));
            return failed(crate::launch::resume_name::CLOSED_NAME_RULE_TEXT);
        }
        let desk = self.env.codex_desk();
        if desk.is_open(sid) {
            return failed("這位夥伴已經在線上");
        }
        let look = match desk.look(sid) {
            Err(e) => return failed(e),
            Ok(None) => return failed(NO_RECORD),
            Ok(Some(l)) => l,
        };
        let config = match self.env.launch_config() {
            Ok(c) => c,
            Err(e) => return failed(crate::bridge::launcher::setup_error(self.env.headless_viewable().is_some(), &e)),
        };
        let Some(profile) = codex_profile(&config) else { return failed(MSG_NO_PROFILE) };
        if !Path::new(&look.cwd).is_dir() {
            return failed("原本的工作資料夾已經不存在了");
        }
        let mut req = LaunchReq { profile: &profile, name: label, cwd: look.cwd.clone() };
        if let Err(e) = check_launch(&config, &mut req, &[], self.env.now_ms()) {
            return failed(format!("{e}，不能從遠端喚醒"));
        }
        if self.typed_name_in_use(label, NameScope::Windows { awaiting: true }) || desk.label_taken(label, sid) {
            return failed(CODEX_NAME_OPEN);
        }
        if let Some(refused) = self.refuse_foreign_session(partner, inherit.as_ref()) {
            return refused;
        }
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        if !self.env.claim_opening(sid, partner) {
            return failed(format!("{}，請稍候幾秒再看名單", crate::launch::opening::BUSY));
        }
        if let Some(session) = inherit {
            self.note_inherit(session, partner);
        }
        let cwd = crate::launch::local::strip_verbatim_prefix(&req.cwd);
        let pid = match desk.resume(&config, label, &cwd, sid) {
            Ok(pid) => Some(pid),
            Err(e) if self.env.launch_parked() => {
                self.log.line(&format!("resume codex: spawn timed out but the pane is parked for background reclaim, keep waiting: {e}"));
                None
            }
            Err(e) => {
                self.env.release_opening(sid, partner);
                return failed(format!("開不起來：{e}"));
            }
        };
        let native = self.env.launched_native();
        let t = self.env.timing();
        if !switch::wait_until(self.env.os(), t.appear_wait_ms, t.poll_ms, || desk.is_open(sid)) {
            self.env.release_opening(sid, partner);
            return unconfirmed(CODEX_UNCONFIRMED);
        }
        let mut result = json!({ "engine": CODEX_ENGINE, "pid": pid, "session_id": sid });
        let note = native.map_or("", |why| {
            result["term"] = json!("native");
            result["reason"] = json!(why);
            NATIVE_TERM_NOTE
        });
        ok(format!("視窗已喚醒，接著同一段對話{note}"), Some(result))
    }
}
