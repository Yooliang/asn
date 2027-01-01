use super::*;
use crate::i18n;
use std::cell::RefCell;

const LANG: &str = "zh-Hant";

pub(super) fn wrote_none(why: &str) -> OpResult {
    OpResult { result: Some(json!({ "next": NEW_CHAT })), ..failed(i18n::text(LANG, "handoff.retry_or_new", &[("why", why.trim_end_matches('。'))])) }
}

pub(super) trait HandoverSide {
    fn shown(&self) -> DisplayName;
    fn ready(&self) -> Result<(), String>;
    fn alone(&self) -> Result<(), String>;
    fn transcript(&self) -> Option<PathBuf>;
    fn ask(&self, path: &Path) -> Result<Option<String>, OpResult>;
    fn unchanged(&self) -> Result<(), String>;
    fn replace(&self, partner: &PartnerId, transcript: Option<&Path>, first_words: &str) -> OpResult;
    fn hold_mail(&self, _hold: bool) {}
}

pub(super) struct HeldMail<'a>(&'a dyn HandoverSide);

impl<'a> HeldMail<'a> {
    pub(super) fn start(side: &'a dyn HandoverSide) -> HeldMail<'a> {
        side.hold_mail(true);
        HeldMail(side)
    }
}

impl Drop for HeldMail<'_> {
    fn drop(&mut self) {
        self.0.hold_mail(false);
    }
}

fn save_handoff(path: &Path, text: &str) -> Result<(), OpResult> {
    if text.trim().is_empty() {
        return Err(failed(handoff_wait::fail_text(&i18n::text(LANG, "handoff.wrote_nothing", &[]))));
    }
    crate::settings::atomic::write(path, text.as_bytes(), crate::settings::atomic::STATE).map_err(|e| {
        elog!("[換班] 交接檔寫不進去：{e}");
        failed(handoff_wait::fail_text(&i18n::text(LANG, "handoff.not_saved", &[])))
    })
}

fn add_to_result(r: &mut OpResult, extra: Value) {
    let Value::Object(extra) = extra else { return };
    match r.result.as_mut().and_then(Value::as_object_mut) {
        Some(m) => m.extend(extra),
        None => r.result = Some(Value::Object(extra)),
    }
}

impl PartnerOps {
    pub(super) fn ask_in_window(&self, op: &Op, t: &switch::Target, path: &Path, tell: impl FnOnce(&str) -> Result<(), String>, gave_up: &dyn Fn() -> Option<String>) -> Result<Option<String>, OpResult> {
        let label = clean(&t.name, PARTNER_NAME_MAX);
        if let Err(e) = tell(&ask_handoff_text(op.ask.who, op.ask.ctx_pct, op.ask.compactions, path)) {
            self.log.line(&format!("partner_op handover: cannot ask {label} to write handoff: {}", clean(&e, 120)));
            return Err(failed(handoff_wait::fail_text(&i18n::text(LANG, "handoff.not_asked", &[]))));
        }
        match self.wait_for_handoff(op, t, path, gave_up) {
            handoff_wait::HandoffWait::Written => Ok(None),
            handoff_wait::HandoffWait::WindowGone => Err(failed(i18n::text(LANG, "handoff.window_gone", &[("next", handoff_wait::FAIL_NEXT_GONE)]))),
            handoff_wait::HandoffWait::Abandoned => {
                self.log.line(&format!("partner_op handover: {label} was compacted again while the handoff was being written, round abandoned, old window left open (path {})", path.display()));
                Err(abandoned(handoff_wait::abandon_text(op.ask.who == Notifier::System)))
            }
            handoff_wait::HandoffWait::GaveUp(why) => {
                self.log.line(&format!("partner_op handover: {label} failed on the handoff request, old window left open"));
                Err(failed(handoff_wait::fail_text(why.trim_end_matches('。'))))
            }
            handoff_wait::HandoffWait::TimedOut => {
                self.log.line(&format!("partner_op handover: {label} did not finish the handoff in time, old window left open (path {})", path.display()));
                Err(failed(handoff_wait::fail_text(&i18n::text(LANG, "handoff.not_done_in_time", &[]))))
            }
        }
    }

    pub(super) fn handover(&self, op: &Op, t: switch::Target) -> OpResult {
        self.handover_with(op, &ClaudeSide { ops: self, op, seen: RefCell::new(t) })
    }

    pub(super) fn handover_with(&self, op: &Op, side: &dyn HandoverSide) -> OpResult {
        if let Err(why) = side.ready() {
            return failed(why);
        }
        let partner = match self.directory_entry(&op.partner_id) {
            Ok((found, _)) => found.id,
            Err(why) => return failed(why),
        };
        let Some(path) = handoff_path(&self.handoff_dir, &partner.to_string(), self.env.now_ms()) else {
            return failed(i18n::text(LANG, "handoff.bad_place", &[]));
        };
        if let Some(dir) = path.parent() {
            if let Err(e) = std::fs::create_dir_all(dir) {
                return failed(i18n::text(LANG, "handoff.no_folder", &[("why", &e.to_string())]));
            }
        }
        if let Err(why) = side.alone() {
            return failed(why);
        }
        let transcript = side.transcript();
        self.stage(op, "handoff");
        let _handing = handoff_wait::HandingGuard::new(&self.handing, &lock_key(&op.partner_id));
        let _held = HeldMail::start(side);
        let told = match side.ask(&path) {
            Ok(told) => told,
            Err(stopped) => return stopped,
        };
        if let Some(text) = told.as_deref() {
            if let Err(stopped) = save_handoff(&path, text) {
                return stopped;
            }
        }
        if let Err(why) = side.unchanged().and_then(|_| side.alone()) {
            return failed(why);
        }
        let first_words = match told.as_deref() {
            Some(text) => told_prompt(&side.shown(), &op.note, text),
            None => handover_prompt(&side.shown(), &op.note, transcript.as_deref(), &path, true),
        };
        let mut r = side.replace(&partner, transcript.as_deref(), &first_words);
        if r.status != "failed" {
            add_to_result(&mut r, json!({ "handoff_path": path.to_string_lossy(), "handoff_done": true }));
        }
        r
    }
}

struct ClaudeSide<'a> {
    ops: &'a PartnerOps,
    op: &'a Op,
    seen: RefCell<switch::Target>,
}

impl HandoverSide for ClaudeSide<'_> {
    fn shown(&self) -> DisplayName {
        DisplayName::new(&self.seen.borrow().name)
    }

    fn ready(&self) -> Result<(), String> {
        let t = self.seen.borrow();
        if !is_compliant(&t.name) {
            self.ops.log.line(&format!("partner_op handover refused: window name is not valid, session={}", t.session_id));
            return Err(crate::launch::resume_name::NAME_RULE_TEXT.into());
        }
        self.ops.reopen_preflight()?;
        if self.ops.shares_name_with_other(&t) {
            return Err(HANDOVER_SAME_NAME.into());
        }
        Ok(())
    }

    fn alone(&self) -> Result<(), String> {
        self.ops.other_window_blocks(&self.seen.borrow()).map_or(Ok(()), Err)
    }

    fn transcript(&self) -> Option<PathBuf> {
        find_transcript(&self.ops.dirs.projects, &self.seen.borrow().session_id).map(|(p, _)| p)
    }

    fn ask(&self, path: &Path) -> Result<Option<String>, OpResult> {
        let t = self.seen.borrow();
        self.ops.ask_in_window(self.op, &t, path, |text| self.ops.env.tell(&t.name, text), &|| None)
    }

    fn unchanged(&self) -> Result<(), String> {
        let now = self.ops.find_target(self.op)?;
        {
            let before = self.seen.borrow();
            if now.pid != before.pid || now.session_id != before.session_id {
                return Err(i18n::text(LANG, "handoff.window_changed", &[]));
            }
        }
        self.seen.replace(now);
        Ok(())
    }

    fn replace(&self, partner: &PartnerId, transcript: Option<&Path>, first_words: &str) -> OpResult {
        let t = self.seen.borrow();
        let (model, model_basis) = pick_handover_model(transcript.and_then(last_assistant_model), switch::current_model(&t.args));
        let fresh = crate::rand_id::uuid_v4().parse::<crate::partner::id::SessionId>().ok();
        let argv = match &fresh {
            Some(sid) => switch::rewrite_args_fresh_session(&t.args, &sid.to_string(), &t.name, model.as_deref(), Some(first_words)),
            None => switch::rewrite_args_opts(&t.args, None, &t.name, model.as_deref(), Some(first_words)),
        };
        let mut r = self.ops.reopen(Some(self.op), Some(partner), &t, &t.name, argv, true, fresh);
        if r.status != "failed" {
            add_to_result(&mut r, json!({ "model": model, "model_basis": model_basis }));
        }
        r
    }
}
