use super::codex_manage::CODEX_ENGINE;
use super::takeover::{program_found, refuse, unsupported, Site, Stopped, TakeoverReq, ALREADY_ASN, NOTHING_TO_RESUME, STILL_WORKING, WINDOW_CHANGED};
use super::*;
use crate::bridge::engines::codex_ops::{self, CodexTarget};
use crate::launch::codex_open::desk::codex_profile;

fn which_window_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_takeover.which_window")
}

fn no_codex_profile_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_takeover.no_profile")
}

fn no_codex_program_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_takeover.no_program")
}

fn same_label_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_takeover.same_name")
}

fn still_held_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_takeover.still_held")
}

fn not_seen_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_takeover.not_seen")
}

fn options_left_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_takeover.options_left")
}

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
        let Ok(window) = self.codex_target(partner, &sid) else { return answer(0, Some(which_window_text().into())) };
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
            return Err(refuse(crate::i18n::text("zh-Hant", "codex_takeover.folder_gone", &[("cwd", &cwd)])));
        }
        let config = self.env.launch_config_here().map_err(|e| refuse(crate::i18n::text("zh-Hant", "codex_takeover.no_settings", &[("why", &e)])))?;
        let profile = codex_profile(&config).ok_or_else(|| refuse(no_codex_profile_text()))?;
        if !canonical_launch_cwd(&cwd).is_ok_and(|c| config.cwd_allow.contains(&c)) {
            return Err(refuse(crate::i18n::text("zh-Hant", "codex_takeover.folder_not_allowed", &[("cwd", &cwd)])));
        }
        let command = crate::launch::config::expand_vars(&config.profiles[&profile].command, &crate::launch::config::child_env());
        if !program_found(&command, Path::new(&cwd), site.path.as_deref(), site.os) {
            return Err(refuse(no_codex_program_text()));
        }
        if !is_compliant(&label) {
            return Err(refuse(crate::launch::resume_name::NAME_RULE_TEXT));
        }
        if desk.label_taken(&label, sid) || self.typed_name_in_use(&label, NameScope::Claude { except_pid: None }) {
            return Err(refuse(same_label_text()));
        }
        let manual = switch::manual_command_for(site.os, &cwd, &[command, "resume".into(), sid.to_string()], None);
        Ok(Ready { config, label, cwd, manual })
    }

    pub(super) fn takeover_codex(&self, req: &TakeoverReq, site: &Site) -> Result<Value, Stopped> {
        let sid = self.codex_talk(&req.partner_id)?;
        let window = self.codex_target(&req.partner_id, &sid).map_err(|_| refuse(which_window_text()))?;
        if sid != req.session_id || window.pid != req.pid {
            return Err(refuse(WINDOW_CHANGED));
        }
        let ready = self.takeover_codex_ready(&req.partner_id, &sid, &window, site)?;
        if !self.env.claim_opening(&sid, &req.partner_id) {
            return Err(refuse(crate::i18n::text("zh-Hant", "codex_takeover.busy", &[("why", crate::launch::opening::BUSY)])));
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
            .map_err(|e| Stopped { stage: "close", reason: crate::i18n::text("zh-Hant", "codex_takeover.not_closed", &[("why", &e)]), manual: String::new(), closed: false })?;
        let gone = |stage: &'static str, reason: String| Stopped { stage, reason, manual: ready.manual.clone(), closed: true };
        if !self.codex_let_go(sid) {
            return Err(gone("release", still_held_text().into()));
        }
        let pid = match desk.resume(&ready.config, &ready.label, &ready.cwd, sid) {
            Ok(pid) => Some(pid),
            Err(e) if self.env.launch_parked() => {
                self.log.line(&format!("codex takeover: spawn timed out but the pane is parked for background reclaim, keep waiting: {e}"));
                None
            }
            Err(e) => return Err(gone("launch", crate::i18n::text("zh-Hant", "codex_takeover.not_opened", &[("why", &e)]))),
        };
        if !switch::wait_until(os, t.appear_wait_ms, t.poll_ms, || desk.is_open(sid)) {
            return Err(gone("verify", not_seen_text().into()));
        }
        Ok(json!({ "ok": true, "engine": CODEX_ENGINE, "newPid": pid, "sessionId": sid, "cwd": ready.cwd, "manual": ready.manual, "note": options_left_text() }))
    }
}
