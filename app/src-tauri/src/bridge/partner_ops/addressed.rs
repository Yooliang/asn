//! 遠端操作指的是哪一位（#2479）：後台帶了夥伴代號就照夥伴目錄認人，改用那位現在的視窗名往下做；
//! 認不得就拒絕，不照手機送來的名字找（改名之後，同名的可能是別人）。
//! 沒帶代號的原樣放行，由執行端（`execute`）回失敗；只有使用者自己開的前景程序「接手」本來就沒有代號，照做。
use super::Op;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::PartnerId;
use crate::partner::record::Presence;

pub(super) const UNKNOWN_PARTNER: &str = "這台電腦認不得這位夥伴（可能已經關了很久），請重新整理名單再試";
pub(super) const PARTNER_GONE: &str = "這位夥伴的視窗目前沒有開著";

/// 對關著的夥伴也能做的操作
const ON_CLOSED: [&str; 3] = ["resume", "restart", "remove"];

/// 喚醒一位目錄沒有列的離線夥伴（#2706）：升級後沒再開過的夥伴，目錄只在看到視窗在線時才建列，所以後台名冊與畫面都有、
/// 本機目錄卻沒有。只有喚醒、代號格式正確、目錄真的沒有這一列才算；回指令帶的代號。
/// 其他動作（詳情、關閉、改名、換模型、換班、重開、移除）一個字不放寬。這裡只認「放行」，真正的守門在喚醒本身（`resume`）
pub(super) fn unlisted_resume(directory: &PartnerDirectory, op: &Op) -> Option<PartnerId> {
    let id = (op.op == "resume").then(|| op.partner_id.parse::<PartnerId>().ok()).flatten()?;
    directory.get(&id).is_none().then_some(id)
}

/// 回要實際執行的那一筆
pub(super) fn addressed(directory: &PartnerDirectory, op: &Op) -> Result<Op, &'static str> {
    if op.partner_id.is_empty() {
        return Ok(op.clone());
    }
    let found = op.partner_id.parse::<PartnerId>().ok().and_then(|id| Some((directory.get(&id)?, directory.wire_name(&id)?)));
    let Some((partner, current)) = found else {
        // 目錄沒有這一列的離線夥伴：喚醒照指令帶的名字與對話放行（回到舊版的做法），其他動作照舊認不得
        return if unlisted_resume(directory, op).is_some() { Ok(op.clone()) } else { Err(UNKNOWN_PARTNER) };
    };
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
        // 沒帶代號：這一步原樣放行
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

    /// 升級後沒再開過的離線夥伴（#2706）：目錄沒有它的列。只有喚醒放行（帶指令原樣的名字與對話），其他動作一個字不放寬
    #[test]
    fn _2706_目錄沒有列_只有喚醒放行_其他動作與壞代號照舊認不得() {
        let token = DirectoryToken::for_test();
        let directory = PartnerDirectory::new(&token);
        let generation = directory.claim_generation(&token);
        let work = tempfile::tempdir().unwrap();
        directory.load(&token, generation, work.path(), 1);
        let unlisted = "p_00000000000000000000";
        let resume = op("resume", unlisted);
        let passed = addressed(&directory, &resume).unwrap();
        assert_eq!((passed.name.as_str(), passed.partner_id.as_str(), passed.op.as_str()), ("舊名", unlisted, "resume"), "照指令帶的名字與代號放行");
        assert_eq!(unlisted_resume(&directory, &resume).map(|id| id.to_string()), Some(unlisted.to_string()));
        // 其他動作（含重開、移除）不放寬
        for action in ["info", "close", "rename", "model", "handover", "restart", "remove"] {
            assert_eq!(addressed(&directory, &op(action, unlisted)).unwrap_err(), UNKNOWN_PARTNER, "{action}");
            assert!(unlisted_resume(&directory, &op(action, unlisted)).is_none(), "{action}");
        }
        // 喚醒但代號格式不對、沒帶代號：不算「沒列的離線夥伴」
        assert_eq!(addressed(&directory, &op("resume", "亂寫")).unwrap_err(), UNKNOWN_PARTNER);
        assert!(unlisted_resume(&directory, &op("resume", "")).is_none());
        // 目錄有這一列：照舊走目錄的資料（名字換成目錄記的現名），不再算「沒列」
        let listed = directory.ingest(&token, generation, vec![seen("現名", 1)], 10).unwrap()[0].to_string();
        assert!(unlisted_resume(&directory, &op("resume", &listed)).is_none());
        assert_eq!(addressed(&directory, &op("resume", &listed)).unwrap().name, "現名");
    }
}
