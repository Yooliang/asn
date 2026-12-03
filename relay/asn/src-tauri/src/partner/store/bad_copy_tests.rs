//! 壞的目錄檔：先改名保留一份再用新內容重建，不直接蓋掉（#2479 一審修正）。
use super::*;
use crate::partner::id::SourceName;
use crate::partner::record::Observation;
use serde_json::{json, Value};

const BAD_BYTES: &str = "{ 壞掉的目錄檔";

fn kept_name() -> String {
    format!("{PARTNER_DIRECTORY_FILE}.bad")
}

fn open() -> (PartnerDirectory, DirectoryToken, u64) {
    let token = DirectoryToken::for_test();
    let d = PartnerDirectory::new(&token);
    let gen = d.claim_generation(&token);
    (d, token, gen)
}

fn one_window() -> Observation {
    Observation { name: SourceName::from("視窗".to_string()), engine: Engine("claude".into()), presence: Presence::Online, session: Some("sess-0001".parse().unwrap()), process: None, terminal: None, worker_id: None }
}

fn text(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap()
}

#[test]
fn _2479_store_壞檔改名保留_另建新檔() {
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join(PARTNER_DIRECTORY_FILE);
    std::fs::write(&file, BAD_BYTES).unwrap();
    let (d, token, gen) = open();
    assert_eq!(d.load(&token, gen, work.path(), 2_000), [(PARTNER_DIRECTORY_FILE, LoadNote::BadKept(Some(kept_name())))]);
    assert_eq!(text(&work.path().join(kept_name())), BAD_BYTES, "壞檔原樣保留");
    assert!(!file.exists(), "壞檔已經改名，原位置先空著等新檔");
    let ids = d.ingest(&token, gen, vec![one_window()], 2_000).expect("讀成了才發代號");
    assert_eq!(d.save_if_dirty(&token, gen, work.path(), 2_000), None);
    let saved: Value = serde_json::from_str(&text(&file)).expect("新檔是好的");
    assert_eq!(saved["version"], json!(1));
    assert!(saved["partners"].as_object().unwrap().contains_key(&ids[0].to_string()), "新檔裡有這一位");
    assert_eq!(text(&work.path().join(kept_name())), BAD_BYTES, "重建不動保留的那一份");
}

#[test]
fn _2479_store_保留的名字已被占用就加時間後綴_先前保留的不蓋掉() {
    let work = tempfile::tempdir().unwrap();
    std::fs::write(work.path().join(kept_name()), "先前保留的").unwrap();
    std::fs::write(work.path().join(PARTNER_DIRECTORY_FILE), BAD_BYTES).unwrap();
    let (d, token, gen) = open();
    let later = format!("{PARTNER_DIRECTORY_FILE}.bad.7000");
    assert_eq!(d.load(&token, gen, work.path(), 7_000), [(PARTNER_DIRECTORY_FILE, LoadNote::BadKept(Some(later.clone())))]);
    assert_eq!(text(&work.path().join(kept_name())), "先前保留的", "先前保留的不能被蓋掉");
    assert_eq!(text(&work.path().join(later)), BAD_BYTES);
}

#[test]
fn _2479_store_舊對照檔暫時讀不到時先不動壞檔_讀得到了才改名() {
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join(PARTNER_DIRECTORY_FILE);
    std::fs::write(&file, BAD_BYTES).unwrap();
    std::fs::create_dir(work.path().join(OLD_SESSIONS_FILE)).unwrap();
    let (d, token, gen) = open();
    let notes = d.load(&token, gen, work.path(), 2_000);
    assert!(matches!(&notes[..], [(f, LoadNote::Unreadable(_))] if *f == OLD_SESSIONS_FILE), "{notes:?}");
    assert_eq!(text(&file), BAD_BYTES, "還沒決定放行之前不動壞檔");
    assert!(!work.path().join(kept_name()).exists());
    std::fs::remove_dir(work.path().join(OLD_SESSIONS_FILE)).unwrap();
    assert_eq!(d.load(&token, gen, work.path(), 3_000), [(PARTNER_DIRECTORY_FILE, LoadNote::BadKept(Some(kept_name())))]);
    assert_eq!(text(&work.path().join(kept_name())), BAD_BYTES);
}

#[test]
fn _2479_store_改名失敗回報沒保留_照舊用新內容蓋掉() {
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join(PARTNER_DIRECTORY_FILE);
    std::fs::write(&file, BAD_BYTES).unwrap();
    // 兩個可用的保留名字都被「放了東西的資料夾」占住，改名一定失敗
    std::fs::create_dir(work.path().join(kept_name())).unwrap();
    let blocked = work.path().join(format!("{PARTNER_DIRECTORY_FILE}.bad.5000"));
    std::fs::create_dir(&blocked).unwrap();
    std::fs::write(blocked.join("x"), "x").unwrap();
    let (d, token, gen) = open();
    assert_eq!(d.load(&token, gen, work.path(), 5_000), [(PARTNER_DIRECTORY_FILE, LoadNote::BadKept(None))]);
    assert_eq!(text(&file), BAD_BYTES, "沒改成名，壞檔還在原位");
    d.ingest(&token, gen, vec![one_window()], 5_000).expect("照樣發代號");
    assert_eq!(d.save_if_dirty(&token, gen, work.path(), 5_000), None);
    assert!(serde_json::from_str::<Value>(&text(&file)).is_ok(), "被新內容蓋成好檔");
}
