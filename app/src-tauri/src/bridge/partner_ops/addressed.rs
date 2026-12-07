//! 遠端操作指的是哪一位（#2479）：後台帶了夥伴代號就照夥伴目錄認人，改用那位現在的視窗名往下做；
//! 認不得就拒絕，不照手機送來的名字找（改名之後，同名的可能是別人）。
//! 沒帶代號的原樣放行，由執行端（`execute`）回失敗；只有使用者自己開的前景程序「接手」本來就沒有代號，照做。
use super::Op;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::PartnerId;
use crate::partner::record::Presence;
use crate::partner::store::DiskState;

pub(super) const UNKNOWN_PARTNER: &str = "這台電腦找不到這位夥伴，可能已經關閉很久了。如果它還在，稍後再操作一次。";
/// 視窗剛開不久、電腦還沒和後台對上號（#2727）：手機帶來的代號目錄認不得，而這台電腦上正好有在線、還認不出是哪一位的視窗。
/// 手機端（`partner-ops.mjs` 的 `NOT_PAIRED_YET_TEXT`）逐字相同，測試會對照；這是死路句，後面不接重試、不叫人重新整理名單
pub(super) const NOT_PAIRED_YET: &str = "這個視窗剛開不久，這台電腦還沒和後台對上號，暫時不能從手機操作，請先在電腦上處理";
pub(super) const PARTNER_GONE: &str = "這位夥伴的視窗目前沒有開著";
/// 夥伴目錄的存檔還沒讀成（暫時讀不到、還沒讀）：目錄裡沒有任何列、也沒有任何對話對照，
/// 「目錄沒有這一列」「這段對話沒記在別位名下」都不是真的。喚醒不放行，回這一句；存檔讀成之後再按一次就會好
pub(super) const DIRECTORY_NOT_READY: &str = "這台電腦還在整理夥伴名單，請稍後再試";
/// 夥伴目錄的存檔是較新版本寫的（`DiskState::Locked`）：這次啟動不會再讀，再按多少次都不會好，所以不能回上面那句「請稍後再試」。
/// 喚醒一樣不放行，改回這一句不可重試的；畫面端的 `DIRECTORY_TOO_NEW_TEXT` 與它逐字相同，測試會對照
pub(super) const DIRECTORY_TOO_NEW: &str = "這台電腦的 ASN 版本比較舊，請先更新再喚醒";

#[cfg(test)]
mod plain_words {
    use super::*;

    // 還原驗證：把任一句改回「請重新整理名單／在手機上…」，這支會紅。這些句子會原樣上畫面（失敗詳情），不能叫人去做做不到的事
    #[test]
    fn _2702_找不到夥伴的句子是白話_不提名單與重新整理() {
        for (label, s) in [("認不得", UNKNOWN_PARTNER), ("沒指明", super::super::NO_PARTNER_ID), ("沒視窗", super::super::NO_PARTNER_WINDOW)] {
            assert!(!s.is_empty(), "{label}");
            for bad in ["名單", "重新整理", "手機上", "partner", "id"] {
                assert!(!s.contains(bad), "{label} 不該含「{bad}」：{s}");
            }
        }
        assert!(UNKNOWN_PARTNER.contains("稍後再操作一次") && super::super::NO_PARTNER_WINDOW.contains("稍後再操作一次"));
    }
}

/// 存檔還沒讀成時喚醒要回的那一句；讀成了回 None。`Locked` 與其他沒讀成的狀態分開回（前者不會自己好）
pub(super) fn not_ready_reason(state: DiskState) -> Option<&'static str> {
    match state {
        DiskState::Ready => None,
        DiskState::Locked => Some(DIRECTORY_TOO_NEW),
        DiskState::NotRead | DiskState::Retrying => Some(DIRECTORY_NOT_READY),
    }
}

/// 對關著的夥伴也能做的操作
const ON_CLOSED: [&str; 3] = ["resume", "restart", "remove"];

/// 喚醒一位目錄沒有列的離線夥伴（#2706）：升級後沒再開過的夥伴，目錄只在看到視窗在線時才建列，所以後台名冊與畫面都有、
/// 本機目錄卻沒有。只有喚醒、代號格式正確、目錄真的沒有這一列才算：`Ok(Some(代號))` 放行（回指令帶的代號）；
/// `Ok(None)` 不是這種喚醒（別的動作、代號沒帶或格式不對、目錄有這一列），照原本的路走。
/// 目錄存檔還沒讀成時什麼列都沒有，「沒有這一列」不是真的（那一位可能只是還沒讀進來）：不放行，回 `Err`（句子見 `not_ready_reason`：
/// 會自己好的回 `DIRECTORY_NOT_READY`，較新版本寫的回 `DIRECTORY_TOO_NEW`）。
/// 其他動作（詳情、關閉、改名、換模型、換班、重開、移除）一個字不放寬。這裡只認「放行」，真正的守門在喚醒本身（`resume`）
pub(super) fn unlisted_resume(directory: &PartnerDirectory, op: &Op) -> Result<Option<PartnerId>, &'static str> {
    let Some(id) = (op.op == "resume").then(|| op.partner_id.parse::<PartnerId>().ok()).flatten() else { return Ok(None) };
    if directory.get(&id).is_some() {
        return Ok(None);
    }
    match not_ready_reason(directory.disk_state()) {
        Some(why) => Err(why),
        None => Ok(Some(id)),
    }
}

/// 目錄認不得的代號要回哪一句：格式對、而且這台電腦上有在線但還認不出是哪一位的視窗＝剛開不久還沒對上號；其餘是真的不認得
fn unknown_reason(directory: &PartnerDirectory, partner_id: &str) -> &'static str {
    if partner_id.parse::<PartnerId>().is_ok() && directory.has_unpaired_online() {
        NOT_PAIRED_YET
    } else {
        UNKNOWN_PARTNER
    }
}

/// 回要實際執行的那一筆
pub(super) fn addressed(directory: &PartnerDirectory, op: &Op) -> Result<Op, &'static str> {
    if op.partner_id.is_empty() {
        return Ok(op.clone());
    }
    let found = op.partner_id.parse::<PartnerId>().ok().and_then(|id| Some((directory.get(&id)?, directory.wire_name(&id)?)));
    let Some((partner, current)) = found else {
        // 目錄沒有這一列的離線夥伴：喚醒照指令帶的名字與對話放行（回到舊版的做法），其他動作照舊認不得；目錄還沒讀成時喚醒也不放行
        return match unlisted_resume(directory, op) {
            Ok(Some(_)) => Ok(op.clone()),
            Ok(None) => Err(unknown_reason(directory, &op.partner_id)),
            Err(why) => Err(why),
        };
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

    /// 寫進一輪觀察，再模擬後台替待編號的視窗都發了編號（#2903）；回每筆觀察現在的（正式）編號
    fn ingest_paired(d: &PartnerDirectory, token: &DirectoryToken, gen: u64, round: Vec<Observation>, now: u64) -> Vec<PartnerId> {
        let ids = d.ingest(token, gen, round, now).unwrap();
        let done = d.test_settle_claims(token, gen);
        ids.into_iter().map(|id| done.iter().find(|(t, _)| *t == id).map_or(id, |(_, r)| r.clone())).collect()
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
        let first = ingest_paired(&directory, &token, generation, vec![seen("舊名", 1)], 10)[0].to_string();
        // 本人改名，另一個視窗拿走舊名
        ingest_paired(&directory, &token, generation, vec![seen("新名", 1), seen("舊名", 2)], 20);
        let done = addressed(&directory, &op("close", &first)).unwrap();
        assert_eq!((done.name.as_str(), done.partner_id.as_str()), ("新名", first.as_str()));
        // 沒帶代號：這一步原樣放行
        assert_eq!(addressed(&directory, &op("close", "")).unwrap().name, "舊名");
        // 認不得的代號、格式不對
        for bad in ["p_00000000000000000000", "亂寫"] {
            assert_eq!(addressed(&directory, &op("close", bad)).unwrap_err(), UNKNOWN_PARTNER, "{bad}");
        }
        // 本人關掉了：對開著視窗的操作拒絕（名字可能在別人身上），喚醒、重開、移除照做
        ingest_paired(&directory, &token, generation, vec![seen("舊名", 2)], 30);
        for action in ["info", "close", "rename", "model", "handover"] {
            assert_eq!(addressed(&directory, &op(action, &first)).unwrap_err(), PARTNER_GONE, "{action}");
        }
        for action in ON_CLOSED {
            assert_eq!(addressed(&directory, &op(action, &first)).unwrap().name, "新名", "{action}");
        }
    }

    /// #2727：手機帶來目錄認不得的代號，而這台電腦上正好有剛開、一把鍵都沒有的在線視窗＝回「剛開不久還沒對上號」；
    /// 沒有這種視窗、或代號格式不對，仍是一般的「認不得」。句子逐字固定（手機端對照）
    #[test]
    fn _2727_認不得的代號_有剛開沒鍵的在線視窗才回還沒對上號() {
        let token = DirectoryToken::for_test();
        let directory = PartnerDirectory::new(&token);
        let generation = directory.claim_generation(&token);
        let work = tempfile::tempdir().unwrap();
        directory.load(&token, generation, work.path(), 1);
        let backend_code = "p_7c3a91e5d2b84f06a1d9";
        // 只有有鍵的視窗：照舊認不得
        ingest_paired(&directory, &token, generation, vec![seen("舊名", 1)], 10);
        assert!(!directory.has_unpaired_online());
        assert_eq!(addressed(&directory, &op("close", backend_code)).unwrap_err(), UNKNOWN_PARTNER);
        // 多了一個一把鍵都沒有的在線視窗（剛開不久）
        let bare = Observation { name: SourceName::from("新視窗".to_string()), engine: Engine("claude".into()), presence: Presence::Online, session: None, process: None, terminal: None, worker_id: None };
        ingest_paired(&directory, &token, generation, vec![seen("舊名", 1), bare], 20);
        assert!(directory.has_unpaired_online());
        for action in ["info", "close", "rename", "model", "handover", "restart", "remove"] {
            assert_eq!(addressed(&directory, &op(action, backend_code)).unwrap_err(), NOT_PAIRED_YET, "{action}");
        }
        assert_eq!(addressed(&directory, &op("close", "亂寫")).unwrap_err(), UNKNOWN_PARTNER, "格式不對的代號不算剛開");
        assert_eq!(NOT_PAIRED_YET, "這個視窗剛開不久，這台電腦還沒和後台對上號，暫時不能從手機操作，請先在電腦上處理");
        for retry in ["再按一次", "稍後", "重新整理"] {
            assert!(!NOT_PAIRED_YET.contains(retry), "死路句不接重試：{retry}");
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
        assert_eq!(unlisted_resume(&directory, &resume).unwrap().map(|id| id.to_string()), Some(unlisted.to_string()));
        // 其他動作（含重開、移除）不放寬
        for action in ["info", "close", "rename", "model", "handover", "restart", "remove"] {
            assert_eq!(addressed(&directory, &op(action, unlisted)).unwrap_err(), UNKNOWN_PARTNER, "{action}");
            assert!(unlisted_resume(&directory, &op(action, unlisted)).unwrap().is_none(), "{action}");
        }
        // 喚醒但代號格式不對、沒帶代號：不算「沒列的離線夥伴」
        assert_eq!(addressed(&directory, &op("resume", "亂寫")).unwrap_err(), UNKNOWN_PARTNER);
        assert!(unlisted_resume(&directory, &op("resume", "")).unwrap().is_none());
        // 目錄有這一列：照舊走目錄的資料（名字換成目錄記的現名），不再算「沒列」
        let listed = directory.ingest(&token, generation, vec![seen("現名", 1)], 10).unwrap()[0].to_string();
        assert!(unlisted_resume(&directory, &op("resume", &listed)).unwrap().is_none());
        assert_eq!(addressed(&directory, &op("resume", &listed)).unwrap().name, "現名");
    }

    /// 目錄存檔暫時讀不到（#2706 審查）：什麼列都沒有，「沒有這一列」不能當真。喚醒不放行、回可重試的一句；其他動作的答案不變
    #[test]
    fn _2706_目錄存檔還沒讀成_喚醒不放行_其他動作與壞代號照舊() {
        let token = DirectoryToken::for_test();
        let directory = PartnerDirectory::new(&token);
        let generation = directory.claim_generation(&token);
        let work = tempfile::tempdir().unwrap();
        std::fs::create_dir(work.path().join(crate::partner::store::PARTNER_DIRECTORY_FILE)).unwrap();
        // 還沒讀
        let unlisted = "p_00000000000000000000";
        assert_eq!(directory.disk_state(), DiskState::NotRead);
        assert_eq!(addressed(&directory, &op("resume", unlisted)).unwrap_err(), DIRECTORY_NOT_READY, "還沒讀");
        // 暫時讀不到
        directory.load(&token, generation, work.path(), 1);
        assert_eq!(directory.disk_state(), DiskState::Retrying);
        assert_eq!(unlisted_resume(&directory, &op("resume", unlisted)), Err(DIRECTORY_NOT_READY));
        assert_eq!(addressed(&directory, &op("resume", unlisted)).unwrap_err(), DIRECTORY_NOT_READY);
        for action in ["info", "close", "rename", "model", "handover", "restart", "remove"] {
            assert_eq!(addressed(&directory, &op(action, unlisted)).unwrap_err(), UNKNOWN_PARTNER, "{action}");
        }
        assert_eq!(addressed(&directory, &op("resume", "亂寫")).unwrap_err(), UNKNOWN_PARTNER, "壞代號不受影響");
        // 讀成了：同一個喚醒放行
        std::fs::remove_dir(work.path().join(crate::partner::store::PARTNER_DIRECTORY_FILE)).unwrap();
        directory.load(&token, generation, work.path(), 2);
        assert_eq!(addressed(&directory, &op("resume", unlisted)).unwrap().partner_id, unlisted);
    }

    /// 目錄存檔是較新版本寫的（#2706 複審）：這次啟動不再重讀，再按多少次都不會好，所以回「先更新」那一句，不是「請稍後再試」
    #[test]
    fn _2706_目錄存檔是較新版本寫的_喚醒回先更新那一句_讀不成的句子不同() {
        let token = DirectoryToken::for_test();
        let directory = PartnerDirectory::new(&token);
        let generation = directory.claim_generation(&token);
        let work = tempfile::tempdir().unwrap();
        let file = work.path().join(crate::partner::store::PARTNER_DIRECTORY_FILE);
        std::fs::write(&file, json!({ "version": 2, "whatever": [] }).to_string()).unwrap();
        directory.load(&token, generation, work.path(), 1);
        assert_eq!(directory.disk_state(), DiskState::Locked);
        let unlisted = "p_00000000000000000000";
        assert_eq!(unlisted_resume(&directory, &op("resume", unlisted)), Err(DIRECTORY_TOO_NEW));
        assert_eq!(addressed(&directory, &op("resume", unlisted)).unwrap_err(), DIRECTORY_TOO_NEW);
        for action in ["info", "close", "rename", "model", "handover", "restart", "remove"] {
            assert_eq!(addressed(&directory, &op(action, unlisted)).unwrap_err(), UNKNOWN_PARTNER, "{action}");
        }
        assert_eq!(addressed(&directory, &op("resume", "亂寫")).unwrap_err(), UNKNOWN_PARTNER, "壞代號不受影響");
        // 檔不在了、下一輪重讀：還是這一句（`Locked` 這次啟動不再讀），所以不能叫人稍後再試
        std::fs::remove_file(&file).unwrap();
        directory.load(&token, generation, work.path(), 2);
        assert_eq!(directory.disk_state(), DiskState::Locked);
        assert_eq!(addressed(&directory, &op("resume", unlisted)).unwrap_err(), DIRECTORY_TOO_NEW);
        // 四種狀態各回哪一句；兩句不同，較新版本那一句不叫人「稍後再試」
        assert_eq!([DiskState::NotRead, DiskState::Retrying, DiskState::Locked, DiskState::Ready].map(not_ready_reason), [Some(DIRECTORY_NOT_READY), Some(DIRECTORY_NOT_READY), Some(DIRECTORY_TOO_NEW), None]);
        assert!(DIRECTORY_TOO_NEW.contains("更新") && !DIRECTORY_TOO_NEW.contains("稍後再試"), "{DIRECTORY_TOO_NEW}");
    }
}
