use super::engines::acp_config::WorkerKey;
use super::handover::HandoverSide;
use super::*;
use crate::i18n;

const LANG: &str = "zh-Hant";

fn not_done(why: &str, try_new_chat: bool) -> OpResult {
    let why = [("why", why)];
    failed(if try_new_chat { i18n::text(LANG, "handoff.retry_or_new", &why) } else { i18n::text(LANG, "handoff.retry", &why) })
}

pub(super) struct AcpSide<'a> {
    pub ops: &'a PartnerOps,
    pub op: &'a Op,
    pub key: &'a WorkerKey,
    pub acp: &'a dyn AcpAdmin,
}

impl HandoverSide for AcpSide<'_> {
    fn shown(&self) -> DisplayName {
        DisplayName::new(&self.op.name)
    }

    fn ready(&self) -> Result<(), String> {
        self.acp.ready_to_hand_over(self.key)
    }

    fn alone(&self) -> Result<(), String> {
        Ok(())
    }

    fn transcript(&self) -> Option<PathBuf> {
        None
    }

    fn ask(&self, _path: &Path) -> Result<Option<String>, OpResult> {
        let facts = self.op.ask;
        let wrote = self.acp.write_handoff(self.key, &handoff_ask::ask_handoff_reply_text(facts.who, facts.ctx_pct, facts.compactions));
        wrote.map(Some).map_err(|no| {
            let result = no.try_new_chat.then(|| json!({ "kind": "acp", "next": NEW_CHAT }));
            OpResult { result, ..not_done(&no.why, no.try_new_chat) }
        })
    }

    fn unchanged(&self) -> Result<(), String> {
        if self.acp.has_worker(self.key) { Ok(()) } else { Err(i18n::text(LANG, "handoff.gone", &[])) }
    }

    fn replace(&self, _partner: &PartnerId, _transcript: Option<&Path>, first_words: &str) -> OpResult {
        self.ops.stage(self.op, "opening");
        match self.acp.take_over(self.key, first_words) {
            Ok(r) => ok(i18n::text(LANG, "handoff.done", &[]), Some(r)),
            Err(e) => not_done(&i18n::text(LANG, "handoff.not_opened", &[("why", &e)]), false),
        }
    }

    fn hold_mail(&self, hold: bool) {
        self.acp.hold_mail(self.key, hold);
    }
}
