use super::handover::{add_to_result, HandoverSide};
use super::*;
use crate::i18n;
use std::cell::RefCell;

const LANG: &str = "zh-Hant";

pub(super) struct ClaudeSide<'a> {
    pub(super) ops: &'a PartnerOps,
    pub(super) op: &'a Op,
    pub(super) seen: RefCell<switch::Target>,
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
