//! 往來記錄標頭裡的名字（檔頭的目前名字、每筆記錄的寄件名與收件名）寫進去前一律整理成單行。
use super::*;
use crate::bridge::corrlog::{self, CorrLog, Dir, Entry};

/// 以「▌」開頭的行（每筆記錄的標頭行）
fn record_headers(text: &str) -> Vec<&str> {
    text.lines().filter(|l| l.starts_with('▌')).collect()
}

#[test]
fn 往來記錄標頭的名字統一整理成單行() {
    let dir = tempfile::tempdir().unwrap();
    let log = CorrLog::new(dir.path().to_path_buf());
    let partner: crate::partner::id::PartnerId = PID_B.parse().unwrap();
    let e = Entry { ts_ms: T0, dir: Dir::Received, from: "寄件\n▌ 乙\r丙", to: "收件\u{2028}▌ 丁", id: "id-1\n戊", body: "內文", attachments: &[] };
    log.append(&partner, "目前\n▌ 己", &e).unwrap();
    let text = std::fs::read_to_string(corrlog::pid_file_of(dir.path(), PID_B)).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    assert!(lines[0].starts_with(corrlog::HEADER_PREFIX) && lines[0].ends_with("目前名字：目前 ▌ 己"), "檔頭仍是單行：{:?}", lines[0]);
    assert_eq!(lines[1], "", "檔頭後面空一行，接著就是記錄");
    let heads = record_headers(&text);
    assert_eq!(heads.len(), 1, "只有一筆記錄標頭：{heads:?}");
    assert!(heads[0].contains("寄件 ▌ 乙 丙 → 收件 ▌ 丁｜id=id-1 戊"), "寄件名、收件名、編號都在同一行：{:?}", heads[0]);
    assert!(text.lines().any(|l| l == "內文"), "內文照舊");
}

#[test]
fn 往來記錄標頭的名字整理後_一般名字原樣() {
    assert_eq!(corrlog::one_line("T-乙"), "T-乙");
    assert_eq!(corrlog::one_line(" 甲 乙 "), "甲 乙");
    assert_eq!(corrlog::header_line("p_0123456789abcdef0123", "T-乙"), "# 夥伴 ID：p_0123456789abcdef0123｜目前名字：T-乙");
}

#[test]
fn 名字含換行的夥伴_換班帶的前情仍找得到那份往來記錄() {
    // 檔頭寫入時名字已整理成單行；用原樣的名字去找，也要走同一個整理，不然找不到檔、前情是空的
    let dir = tempfile::tempdir().unwrap();
    let log = CorrLog::new(dir.path().to_path_buf());
    let partner: crate::partner::id::PartnerId = PID_B.parse().unwrap();
    let e = Entry { ts_ms: T0, dir: Dir::Received, from: "甲", to: "乙", id: "id-1", body: "前情內文", attachments: &[] };
    log.append(&partner, "目前\n▌ 己", &e).unwrap();
    let tail = corrlog::history_tail(dir.path(), &partner, 2000, None).unwrap();
    assert!(tail.contains("前情內文"), "名字含換行也要找得到：{tail:?}");
}
