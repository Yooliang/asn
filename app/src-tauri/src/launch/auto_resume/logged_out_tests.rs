use super::super::*;
use crate::launch::logout_list::{mark, note, Row, State};
use std::sync::{Arc, Mutex};

fn logged_out(work: &Path) {
    let row = Row { name: "甲".into(), engine: "claude".into(), session: "s-1".into(), ..Row::default() };
    note(work, State::Closing, &[row], Some(1), 1).unwrap();
    mark(work, State::Closed, 1).unwrap();
}

fn dirs() -> (tempfile::TempDir, tempfile::TempDir, Arc<Mutex<Vec<String>>>) {
    (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), Arc::default())
}

#[test]
fn _9045_登出時關了夥伴_重開_asn_或重開機都不自己接回() {
    let (work, data, said) = dirs();
    std::fs::write(data.path().join(STATUS_FILE), "{}").unwrap();
    logged_out(work.path());
    let to = said.clone();
    start(work.path(), data.path(), Arc::new(move |l| to.lock().unwrap().push(l.into())));
    assert!(data.path().join(STATUS_FILE).exists(), "開機接回沒有開始（開始會先清掉上次的結果）");
    assert_eq!(said.lock().unwrap().len(), 1, "留一行原因");
}

#[test]
fn _9045_登出時關了夥伴_終端服務不見了也不接回() {
    let (work, data, said) = dirs();
    logged_out(work.path());
    let crash = crate::launch::mux_watch::Incident { partners: vec!["甲".into()], resume: true, ..Default::default() };
    after_mux_crash(work.path(), data.path(), &crash, &|l| said.lock().unwrap().push(l.into()));
    assert_eq!(read_status(data.path()), Value::Null);
    assert_eq!(said.lock().unwrap().len(), 1);
}

#[test]
fn _9045_登出時關了夥伴_收發室不啟動_登入後才啟動() {
    let (work, data, _) = dirs();
    let m = crate::bridge::Manager::new(None, None, "T".into(), work.path().to_path_buf(), data.path().to_path_buf());
    logged_out(work.path());
    m.start_if_enabled();
    assert_eq!(m.status().error.unwrap(), crate::i18n::text("zh-Hant", "logout.stopped", &[]));
    mark(work.path(), State::Restoring, 2).unwrap();
    m.start_if_enabled();
    assert!(m.status().error.unwrap().contains("節點金鑰"), "過了這一關，才輪到原本的檢查");
}
