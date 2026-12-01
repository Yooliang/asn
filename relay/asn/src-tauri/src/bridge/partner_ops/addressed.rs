//! 遠端操作指的是哪一位（#2479）：後台帶了夥伴代號就照夥伴目錄認人，改用那位現在的視窗名往下做；
//! 認不得就拒絕，不照手機送來的名字找（改名之後，同名的可能是別人）。
//! 沒帶代號的原樣放行：Claude 視窗那條路在 `find_target` 回失敗，pi、grok、內建通道與喚醒照舊用名字。
use super::Op;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::PartnerId;
use crate::partner::record::Presence;
use crate::partner::resolve::Resolve;

pub(super) const UNKNOWN_PARTNER: &str = "這台電腦認不得這位夥伴（可能已經關了很久），請重新整理名單再試";
pub(super) const PARTNER_GONE: &str = "這位夥伴的視窗目前沒有開著";

/// 對關著的夥伴也能做的操作
const ON_CLOSED: [&str; 3] = ["resume", "restart", "remove"];

/// 記帳（往來記錄、交接檔資料夾）用：這個視窗名現在是哪一位。帶了代號就照代號；沒帶的照目錄裡恰好叫這個名字的那一位
pub(super) fn recorded(directory: &PartnerDirectory, partner_id: &str, address: &str) -> Option<PartnerId> {
    let typed = partner_id.parse::<PartnerId>().ok();
    match directory.resolve_address(typed.as_ref(), address) {
        Resolve::One(id) => Some(id),
        _ => None,
    }
}

/// 回要實際執行的那一筆
pub(super) fn addressed(directory: &PartnerDirectory, op: &Op) -> Result<Op, &'static str> {
    if op.partner_id.is_empty() {
        return Ok(op.clone());
    }
    let found = op.partner_id.parse::<PartnerId>().ok().and_then(|id| Some((directory.get(&id)?, directory.wire_name(&id)?)));
    let Some((partner, current)) = found else { return Err(UNKNOWN_PARTNER) };
    if matches!(partner.presence, Presence::Offline { .. }) && !ON_CLOSED.contains(&op.op.as_str()) {
        return Err(PARTNER_GONE);
    }
    Ok(Op { name: current.to_string(), ..op.clone() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::core::DirectoryToken;
    use crate::partner::id::SourceName;
    use crate::partner::record::{Engine, Observation, ProcRef};
    use serde_json::json;

    fn seen(shown: &str, pid: u32) -> Observation {
        Observation { name: SourceName::from(shown.to_string()), engine: Engine("claude".into()), presence: Presence::Online, session: None, process: Some(ProcRef(pid, 1_000)), terminal: None, worker_id: None }
    }

    /// 手機送來的一筆：名字固定是改名前的「舊名」，帶的代號是 `id`
    fn op(action: &str, id: &str) -> Op {
        Op::parse(&json!({ "id": "1", "op": action, "name": "舊名", "partner_id": id }))
    }

    #[test]
    fn _2479_遠端操作照代號認人_改名後打到本人_認不得就拒絕() {
        let token = DirectoryToken::for_test();
        let directory = PartnerDirectory::new(&token);
        let generation = directory.claim_generation(&token);
        let work = tempfile::tempdir().unwrap();
        directory.load(&token, generation, work.path(), 1);
        let first = directory.ingest(&token, generation, vec![seen("舊名", 1)], 10).unwrap()[0].to_string();
        // 本人改名，另一個視窗拿走舊名
        directory.ingest(&token, generation, vec![seen("新名", 1), seen("舊名", 2)], 20).unwrap();
        let done = addressed(&directory, &op("close", &first)).unwrap();
        assert_eq!((done.name.as_str(), done.partner_id.as_str()), ("新名", first.as_str()));
        // 沒帶代號：照名字
        assert_eq!(addressed(&directory, &op("close", "")).unwrap().name, "舊名");
        // 認不得的代號、格式不對
        for bad in ["p_00000000000000000000", "亂寫"] {
            assert_eq!(addressed(&directory, &op("close", bad)).unwrap_err(), UNKNOWN_PARTNER, "{bad}");
        }
        // 本人關掉了：對開著視窗的操作拒絕（名字可能在別人身上），喚醒、重開、移除照做
        directory.ingest(&token, generation, vec![seen("舊名", 2)], 30).unwrap();
        for action in ["info", "close", "rename", "model", "handover"] {
            assert_eq!(addressed(&directory, &op(action, &first)).unwrap_err(), PARTNER_GONE, "{action}");
        }
        for action in ON_CLOSED {
            assert_eq!(addressed(&directory, &op(action, &first)).unwrap().name, "新名", "{action}");
        }
    }
}
