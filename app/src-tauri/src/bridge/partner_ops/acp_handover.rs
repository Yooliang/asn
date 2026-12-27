use super::engines::acp_config::WorkerKey;
use super::handover::HandoverSide;
use super::*;

const STAYS: &str = "換班沒做成，它照舊";
const NEXT_RETRY: &str = "可以再試一次";
const NEXT_NEW_CHAT: &str = "可以再試一次，或從選單按「開新對話」：不要交接，直接換一段新的";
const READ_BELOW: &str = "前任的交接全文附在這段話後面，不用另外去讀交接檔。";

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
            let next = if no.try_new_chat { NEXT_NEW_CHAT } else { NEXT_RETRY };
            let result = no.try_new_chat.then(|| json!({ "kind": "acp", "next": NEW_CHAT }));
            OpResult { result, ..failed(format!("{}。{STAYS}。{next}", no.why)) }
        })
    }

    fn unchanged(&self) -> Result<(), String> {
        if self.acp.has_worker(self.key) { Ok(()) } else { Err("這個工作者在寫交接的時候不見了，沒有換班".into()) }
    }

    fn replace(&self, _partner: &PartnerId, _transcript: Option<&Path>, first_words: &str) -> OpResult {
        self.ops.stage(self.op, "opening");
        match self.acp.take_over(self.key, &format!("{READ_BELOW}\n{first_words}")) {
            Ok(r) => ok("已換班：它寫好交接了，新對話會帶著交接，下一封信來就接著做", Some(r)),
            Err(e) => failed(format!("交接寫好了，但新的對話開不起來：{e}。{STAYS}。{NEXT_RETRY}")),
        }
    }

    fn hold_mail(&self, hold: bool) {
        self.acp.hold_mail(self.key, hold);
    }
}
