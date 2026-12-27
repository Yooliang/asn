use super::codex_manage::CODEX_ENGINE;
use super::takeover::{program_found, refuse, unsupported, Site, Stopped, TakeoverReq, ALREADY_ASN, NOTHING_TO_RESUME, STILL_WORKING, WINDOW_CHANGED};
use super::*;
use crate::bridge::engines::codex_ops::{self, CodexTarget};
use crate::launch::codex_open::desk::codex_profile;

const WHICH_WINDOW: &str = "認不出它是哪一個視窗（可能已經關了，或同一個資料夾開了好幾個 Codex），沒有關閉任何視窗。請自己關掉原本的視窗，再按「喚醒」";
const NO_CODEX_PROFILE: &str = "這台電腦還沒有可用的 Codex，原本的視窗沒有關閉。請到這台的 設定 → 進階設定 → Codex 確認安裝與登入狀態，再按一次";
const NO_CODEX_PROGRAM: &str = "找不到啟動 Codex 要用的程式，重開一定會失敗，原本的視窗沒有關閉。請到這台的 設定 → 進階設定 → Codex 確認安裝狀態";
const SAME_LABEL: &str = "已經有同名的視窗開著，原本的視窗沒有關閉。請先把其中一個改名，再按一次接手";
const STILL_HELD: &str = "原本的 Codex 已經關掉了，但它的背景服務還佔著這段對話，所以沒有開新的。過幾分鐘再把下面這行貼到終端機，或等名單顯示它已關閉再按「喚醒」";
const NOT_SEEN: &str = "原本的 Codex 已經關掉了，新的已送出開啟，但一直沒看到它接上。先看 ASN 的終端裡有沒有它，沒有的話才貼下面這行";
const OPTIONS_LEFT: &str = "原本視窗自己加的權限和其他啟動選項沒有帶過來，現在照這台電腦的 Codex 啟動設定。";

struct Ready {
    config: LaunchConfig,
    label: String,
    cwd: String,
    manual: String,
}

impl PartnerOps {
    pub(super) fn runs_codex(&self, partner: &PartnerId) -> bool {
        self.env.codex_manage() && self.directory.lock().unwrap().as_ref().and_then(|d| d.get(partner)).is_some_and(|p| p.engine.0 == CODEX_ENGINE)
    }

    fn codex_talk(&self, partner: &PartnerId) -> Result<String, Stopped> {
        let talk = self.directory.lock().unwrap().as_ref().and_then(|d| d.session_of(partner)).map(|s| s.to_string());
        talk.filter(|sid| roster::valid_sid(sid) && self.env.codex_desk().is_open(sid)).ok_or_else(|| refuse(NO_PARTNER_WINDOW))
    }

    pub(super) fn takeover_codex_look(&self, partner: &PartnerId, site: &Site) -> Value {
        let Ok(sid) = self.codex_talk(partner) else { return json!({ "external": false }) };
        let answer = |pid: u32, why: Option<String>| json!({ "external": true, "engine": CODEX_ENGINE, "ok": why.is_none(), "reason": why.unwrap_or_default(), "pid": pid, "sessionId": sid });
        let os = self.env.os();
        let Ok(window) = self.codex_target(partner, &sid) else { return answer(0, Some(WHICH_WINDOW.into())) };
        if switch::opened_by_asn(os, &os.processes(), window.pid) {
            return json!({ "external": false });
        }
        let checked = unsupported(site.os).map_or_else(|| self.takeover_codex_ready(partner, &sid, &window, site).map(|_| ()), |why| Err(refuse(why)));
        answer(window.pid, checked.err().map(|s| s.reason))
    }

    fn takeover_codex_ready(&self, partner: &PartnerId, sid: &str, window: &CodexTarget, site: &Site) -> Result<Ready, Stopped> {
        let os = self.env.os();
        if switch::opened_by_asn(os, &os.processes(), window.pid) {
            return Err(refuse(ALREADY_ASN));
        }
        let label = self.directory.lock().unwrap().as_ref().and_then(|d| d.wire_name(partner)).map(|n| n.to_string()).unwrap_or_default();
        if (self.protect)(&label, window.pid) {
            return Err(refuse(PROTECTED));
        }
        let desk = self.env.codex_desk();
        let look = desk.look(sid).map_err(refuse)?.ok_or_else(|| refuse(NOTHING_TO_RESUME))?;
        if !switch::is_idle(Some(look.status)) {
            return Err(refuse(STILL_WORKING));
        }
        self.reopen_preflight().map_err(refuse)?;
        let cwd = crate::launch::local::strip_verbatim_prefix(&look.cwd).to_string();
        if !Path::new(&cwd).is_dir() {
            return Err(refuse(format!("工作資料夾（{cwd}）不存在了，原本的視窗沒有關閉")));
        }
        let config = self.env.launch_config_here().map_err(|e| refuse(format!("讀不到這台的啟動設定，原本的視窗沒有關閉。{e}")))?;
        let profile = codex_profile(&config).ok_or_else(|| refuse(NO_CODEX_PROFILE))?;
        if !canonical_launch_cwd(&cwd).is_ok_and(|c| config.cwd_allow.contains(&c)) {
            return Err(refuse(format!("工作資料夾（{cwd}）不在這台電腦允許的清單內，原本的視窗沒有關閉。請到這台的 設定 → 安全性，在「可以開新夥伴的資料夾」加上它，再按一次接手")));
        }
        let command = crate::launch::config::expand_vars(&config.profiles[&profile].command, &crate::launch::config::child_env());
        if !program_found(&command, Path::new(&cwd), site.path.as_deref(), site.os) {
            return Err(refuse(NO_CODEX_PROGRAM));
        }
        if !is_compliant(&label) {
            return Err(refuse(crate::launch::resume_name::NAME_RULE_TEXT));
        }
        if desk.label_taken(&label, sid) || self.typed_name_in_use(&label, NameScope::Claude { except_pid: None }) {
            return Err(refuse(SAME_LABEL));
        }
        let manual = switch::manual_command_for(site.os, &cwd, &[command, "resume".into(), sid.to_string()], None);
        Ok(Ready { config, label, cwd, manual })
    }

    pub(super) fn takeover_codex(&self, req: &TakeoverReq, site: &Site) -> Result<Value, Stopped> {
        let sid = self.codex_talk(&req.partner_id)?;
        let window = self.codex_target(&req.partner_id, &sid).map_err(|_| refuse(WHICH_WINDOW))?;
        if sid != req.session_id || window.pid != req.pid {
            return Err(refuse(WINDOW_CHANGED));
        }
        let ready = self.takeover_codex_ready(&req.partner_id, &sid, &window, site)?;
        if !self.env.claim_opening(&sid, &req.partner_id) {
            return Err(refuse(format!("{}，原本的視窗沒有關閉。請稍候幾秒再看名單", crate::launch::opening::BUSY)));
        }
        let done = self.takeover_codex_move(req, &ready);
        if done.as_ref().is_err_and(|s| s.stage != "verify") {
            self.env.release_opening(&sid, &req.partner_id);
        }
        done
    }

    fn takeover_codex_move(&self, req: &TakeoverReq, ready: &Ready) -> Result<Value, Stopped> {
        let (os, t, desk) = (self.env.os(), self.env.timing(), self.env.codex_desk());
        let sid = req.session_id.as_str();
        let status = desk.look(sid).map_err(refuse)?.map(|l| l.status);
        if !switch::is_idle(status) {
            return Err(refuse(STILL_WORKING));
        }
        let same = || self.codex_target(&req.partner_id, sid).ok().filter(|w| w.pid == req.pid).ok_or_else(|| WINDOW_CHANGED.to_string());
        codex_ops::close(os, &t, &same, status)
            .map_err(|e| Stopped { stage: "close", reason: format!("關不掉原本的 Codex（{e}），沒有開新的。請到那個視窗看一下"), manual: String::new(), closed: false })?;
        let gone = |stage: &'static str, reason: String| Stopped { stage, reason, manual: ready.manual.clone(), closed: true };
        if !self.codex_let_go(sid) {
            return Err(gone("release", STILL_HELD.into()));
        }
        let pid = match desk.resume(&ready.config, &ready.label, &ready.cwd, sid) {
            Ok(pid) => Some(pid),
            Err(e) if self.env.launch_parked() => {
                self.log.line(&format!("codex takeover: spawn timed out but the pane is parked for background reclaim, keep waiting: {e}"));
                None
            }
            Err(e) => return Err(gone("launch", format!("原本的 Codex 已經關掉了，但新的沒開起來（{e}）"))),
        };
        if !switch::wait_until(os, t.appear_wait_ms, t.poll_ms, || desk.is_open(sid)) {
            return Err(gone("verify", NOT_SEEN.into()));
        }
        Ok(json!({ "ok": true, "engine": CODEX_ENGINE, "newPid": pid, "sessionId": sid, "cwd": ready.cwd, "manual": ready.manual, "note": OPTIONS_LEFT }))
    }
}
