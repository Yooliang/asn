//! #2479 S1a：終端服務手上的夥伴目錄把手——收發橋交進來、停橋時收回；交進來的是同一份目錄，不是複本。
use super::*;
use crate::bridge::core::DirectoryToken;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::SourceName;
use crate::partner::record::{Engine, Observation, Presence};

#[test]
fn _2479_s1a_終端服務拿到目錄把手_停橋時收回() {
    let data = tempfile::tempdir().unwrap();
    let terms = live_for_test(data.path());
    assert!(terms.directory().is_none(), "橋沒在跑：沒有目錄");

    let token = DirectoryToken::for_test();
    let directory = PartnerDirectory::new(&token);
    let gen = directory.claim_generation(&token);
    let work = tempfile::tempdir().unwrap();
    assert!(directory.load(&token, gen, work.path(), 0).is_empty());
    let seen = Observation {
        name: SourceName::from("甲".to_string()),
        engine: Engine("claude".into()),
        presence: Presence::Online,
        session: Some("sess-0001".parse().unwrap()),
        process: None,
        terminal: None,
        worker_id: None,
    };
    let id = directory.ingest(&token, gen, vec![seen], 1_000).expect("目前世代寫得進來").remove(0);

    terms.set_directory(Some(directory.clone()));
    let handed = terms.directory().expect("交進來了");
    assert!(handed.get(&id).is_some(), "拿到的是同一份目錄：橋之後寫進去的，這裡看得到");
    assert_eq!(handed.session_of(&id), directory.session_of(&id));

    terms.set_directory(None);
    assert!(terms.directory().is_none(), "停橋收回");
}

#[test]
fn _2479_s1a_沒有全域終端服務時交把手什麼都不做() {
    // 測試與沒有畫面的建置沒有全域終端服務（`global()` 回 None）：橋啟動與停止照常，不 panic、不碰別人的狀態
    let token = DirectoryToken::for_test();
    hand_directory(Some(PartnerDirectory::new(&token)));
    hand_directory(None);
    assert!(global().is_none());
}
