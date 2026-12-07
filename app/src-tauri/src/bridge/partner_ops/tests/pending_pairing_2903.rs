//! #2903 一審跟進：還在待編號（向後台要號中）的視窗，遠端操作把它當「剛開不久還沒對上號」，不是「找不到夥伴」。
//! 還原驗證：拿掉 `PartnerDirectory::has_unpaired_online` 裡的待編號判斷（`claims.contains_key`）→ 紅。
use super::super::addressed::{addressed, NOT_PAIRED_YET, UNKNOWN_PARTNER};
use super::super::Op;
use crate::bridge::core::DirectoryToken;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::SourceName;
use crate::partner::record::{Engine, Observation, Presence, ProcRef};
use serde_json::json;

fn seen(pid: u32) -> Observation {
    Observation { name: SourceName::from("新視窗".to_string()), engine: Engine("claude".into()), presence: Presence::Online, session: None, process: Some(ProcRef(pid, 1_000)), terminal: None, worker_id: None }
}

fn op(action: &str, id: &str) -> Op {
    Op::parse(&json!({ "id": "1", "op": action, "name": "舊名", "partner_id": id }))
}

#[test]
fn _2903_待編號的視窗_每種遠端操作都回還沒對上號_要到編號之後才回找不到() {
    let token = DirectoryToken::for_test();
    let directory = PartnerDirectory::new(&token);
    let generation = directory.claim_generation(&token);
    let work = tempfile::tempdir().unwrap();
    directory.load(&token, generation, work.path(), 1);
    let backend_code = "p_7c3a91e5d2b84f06a1d9";
    // 有程序鍵的新視窗：本機發了暫時編號、登記待編號（還沒向後台要到）
    let temp = directory.ingest(&token, generation, vec![seen(1)], 10).unwrap()[0].clone();
    assert!(directory.is_pending(&temp));
    for action in ["info", "close", "rename", "model", "handover", "restart", "remove"] {
        assert_eq!(addressed(&directory, &op(action, backend_code)).unwrap_err(), NOT_PAIRED_YET, "{action}");
    }
    // 要到正式編號：不再是待編號，認不得的代號回一般的「找不到」
    assert_eq!(directory.test_settle_claims(&token, generation).len(), 1);
    assert!(!directory.has_unpaired_online());
    assert_eq!(addressed(&directory, &op("close", backend_code)).unwrap_err(), UNKNOWN_PARTNER);
}
