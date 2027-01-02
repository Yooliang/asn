use super::codex_manage::CODEX_ENGINE;
use super::handoff_ask::ask_handoff_reply_text;
use super::handover::{wrote_none, HandoverSide, HeldMail};
use super::*;
use crate::bridge::engines::codex_ops;
use crate::launch::codex_open::desk::{codex_profile, Look, no_profile_text};
use crate::launch::codex_open::succeed::{Answer, Seat};
use crate::partner::id::SessionId;
use std::cell::RefCell;

fn pressed_stop_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_handover.pressed_stop")
}

fn empty_handoff_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_handover.empty")
}

fn go_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_handover.go")
}

pub(super) fn no_handoff_words_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_handover.no_notes")
}

fn not_seen_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_handover.not_seen")
}

struct CodexSide<'a> {
    ops: &'a PartnerOps,
    op: &'a Op,
    id: PartnerId,
    sid: String,
    look: Look,
    window: RefCell<Option<u32>>,
}

impl CodexSide<'_> {
    fn find_window(&self) -> Result<u32, String> {
        self.ops.codex_target(&self.id, &self.sid).map(|t| t.pid)
    }

    fn close_old(&self) -> Result<(), String> {
        let desk = self.ops.env.codex_desk();
        let status = desk.look(&self.sid)?.map(|l| l.status);
        codex_ops::close(self.ops.env.os(), &self.ops.env.timing(), &|| self.ops.codex_target(&self.id, &self.sid), status)?;
        if !self.ops.codex_let_go(&self.sid) {
            self.ops.log.line(&format!("codex handover: old window closed, its background service still holds the conversation, partner={}", self.id));
        }
        Ok(())
    }

    fn words_to_start(&self) -> Option<String> {
        if self.op.op == "handover" {
            return Some(go_text().to_string());
        }
        let note = self.op.note.trim();
        (!note.is_empty()).then(|| crate::i18n::text("zh-Hant", "codex_handover.user_note", &[("note", &keep_text(note, 1000))]))
    }

    fn seat(&self) -> Seat<'_> {
        Seat { name: &self.op.name, cwd: &self.look.cwd, model: self.look.model.as_deref(), effort: self.look.effort.as_deref() }
    }
}

impl HandoverSide for CodexSide<'_> {
    fn shown(&self) -> DisplayName {
        DisplayName::new(&self.op.name)
    }

    fn ready(&self) -> Result<(), String> {
        if !is_compliant(&self.op.name) {
            return Err(crate::launch::resume_name::NAME_RULE_TEXT.into());
        }
        if !self.ops.env.allow_remote() {
            return Err(CONSENT_OFF.into());
        }
        let config = self.ops.env.launch_config().map_err(|e| crate::bridge::launcher::setup_error(self.ops.env.headless_viewable().is_some(), &e))?;
        let profile = codex_profile(&config).ok_or(no_profile_text())?;
        if !Path::new(&self.look.cwd).is_dir() {
            return Err(crate::i18n::text("zh-Hant", "codex.folder_gone", &[]));
        }
        let mut req = LaunchReq { profile: &profile, name: &self.op.name, cwd: self.look.cwd.clone() };
        check_launch(&config, &mut req, &[], self.ops.env.now_ms()).map_err(|e| crate::i18n::text("zh-Hant", "codex_handover.refused", &[("why", &e)]))?;
        if self.ops.env.codex_desk().label_taken(&self.op.name, &self.sid) {
            return Err(HANDOVER_SAME_NAME.into());
        }
        Ok(())
    }

    fn alone(&self) -> Result<(), String> {
        let pid = self.find_window()?;
        self.window.replace(Some(pid));
        Ok(())
    }

    fn transcript(&self) -> Option<PathBuf> {
        self.look.rollout.clone()
    }

    fn ask(&self, _path: &Path) -> Result<Option<String>, OpResult> {
        let (env, desk, facts) = (&self.ops.env, self.ops.env.codex_desk(), self.op.ask);
        let mut asked = desk.ask(&self.sid, &self.op.name, &ask_handoff_reply_text(facts.who, facts.ctx_pct, facts.compactions)).map_err(|e| failed(handoff_wait::fail_text(e.trim_end_matches('。'))))?;
        let (t0, total, poll) = (env.mono_ms(), env.handoff_wait_ms(), env.handoff_poll_ms());
        let mut last_notice = None;
        loop {
            match asked.answer() {
                Answer::Done(text) if text.trim().is_empty() => return Err(wrote_none(empty_handoff_text())),
                Answer::Done(text) => return Ok(Some(text)),
                Answer::Broke(why) => return Err(wrote_none(&why)),
                Answer::Paused => return Err(failed(handoff_wait::fail_text(pressed_stop_text()))),
                Answer::Waiting if self.op.abandon.as_ref().is_some_and(|f| f.load(Ordering::SeqCst)) => {
                    self.ops.log.line(&format!("codex handover: compacted again while the handoff was being written, round abandoned, partner={}", self.id));
                    return Err(abandoned(handoff_wait::abandon_text(self.op.ask.who == Notifier::System)));
                }
                Answer::Waiting => {}
            }
            if !desk.is_open(&self.sid) {
                return Err(failed(crate::i18n::text("zh-Hant", "handoff.window_gone", &[("next", handoff_wait::FAIL_NEXT_GONE)])));
            }
            let elapsed = env.mono_ms().saturating_sub(t0);
            if handoff_wait::notice_due(elapsed, last_notice) {
                last_notice = Some(elapsed);
                self.ops.notify_owner_waiting(&self.shown(), None, elapsed / 60_000);
            }
            if elapsed >= total {
                return Err(failed(handoff_wait::fail_text(&crate::i18n::text("zh-Hant", "handoff.not_done_in_time", &[]))));
            }
            env.os().sleep(handoff_wait::poll_interval(poll, elapsed));
        }
    }

    fn hold_mail(&self, hold: bool) {
        self.ops.env.codex_desk().hold_mail(&self.sid, hold);
    }

    fn unchanged(&self) -> Result<(), String> {
        if !self.ops.env.codex_desk().is_open(&self.sid) || self.find_window().ok() != *self.window.borrow() {
            return Err(crate::i18n::text("zh-Hant", "handoff.window_changed", &[]));
        }
        Ok(())
    }

    fn replace(&self, partner: &PartnerId, _transcript: Option<&Path>, first_words: &str) -> OpResult {
        let (env, desk) = (&self.ops.env, self.ops.env.codex_desk());
        let config = match env.launch_config() {
            Ok(c) => c,
            Err(e) => return failed(e),
        };
        self.ops.stage(self.op, "closing");
        if let Err(e) = self.close_old() {
            return failed(e);
        }
        self.ops.stage(self.op, "opening");
        let mut inherit = |new: &str| match new.parse::<SessionId>() {
            Ok(session) => {
                self.ops.note_handover_next(partner, &self.sid, &session);
                self.ops.note_inherit(session, partner);
            }
            Err(_) => self.ops.log.line("codex handover: the new conversation id is not readable, the roster will treat it as a new partner"),
        };
        let (pid, new) = match desk.start_new(&config, &self.seat(), first_words, &mut inherit) {
            Ok(opened) => opened,
            Err(e) => return reopen_retry::failed_after_close(crate::i18n::text("zh-Hant", "codex_handover.not_opened", &[("why", &e)])),
        };
        let native = env.launched_native();
        let t = env.timing();
        let mut result = json!({ "engine": CODEX_ENGINE, "pid": pid, "session_id": new, "model": self.look.model });
        if !switch::wait_until(env.os(), t.appear_wait_ms, t.poll_ms, || desk.is_open(&new)) {
            let mut r = unconfirmed(not_seen_text());
            r.result = Some(result);
            return r;
        }
        let note = native.map_or("", |why| {
            result["term"] = json!("native");
            result["reason"] = json!(why);
            NATIVE_TERM_NOTE
        });
        let said = match self.words_to_start() {
            Some(words) => desk.say(&new, &words),
            None => Ok(()),
        };
        match said {
            Ok(()) => ok(crate::i18n::text("zh-Hant", "codex_handover.opened", &[("note", note)]), Some(result)),
            Err(_) => ok(crate::i18n::text("zh-Hant", "codex_handover.opened_quiet", &[("note", note)]), Some(result)),
        }
    }
}

impl PartnerOps {
    pub(super) fn codex_successor(&self, op: &Op, partner: &Partner, sid: &str, look: Look) -> OpResult {
        let side = CodexSide { ops: self, op, id: partner.id.clone(), sid: sid.to_string(), look, window: RefCell::new(None) };
        if op.op == "handover" {
            return self.handover_with(op, &side);
        }
        if let Err(why) = side.ready().and_then(|()| side.alone()) {
            return failed(why);
        }
        let mut words = no_handoff_words_text().to_string();
        if let Some(path) = side.transcript() {
            words.push_str(&format!("：{}", path.display()));
        }
        words.push('。');
        let _held = HeldMail::start(&side);
        side.replace(&partner.id, None, &words)
    }
}
