use super::*;

#[test]
fn 哪些錯誤算暫時性() {
    use crate::relay::is_transient_api_err as t;
    assert!(t("send 連線失敗：error sending request（逾時）"));
    assert!(t("send 連線失敗：讀回應中斷"));
    assert!(t("send HTTP 502") && t("send HTTP 503 gateway") && t("send HTTP 504"));
    assert!(t("send HTTP 408") && t("send HTTP 429 rate_limited") && t("send HTTP 500 internal"));
    assert!(!t("send HTTP 400 bad_attachment") && !t("send HTTP 422 not_receivable") && !t("send HTTP 404 not_found") && !t("send HTTP 501"));
}

#[test]
fn t1249_has_reply_待送項與待通知項都算() {
    let mk = |rt: &str, gave: Option<&str>| OutboxItem { client_id: rt.into(), to_node: "W".into(), to_agent: "A".into(), body: "x".into(), reply_to: rt.into(), from_agent: "T".into(), gave_up: gave.map(str::to_string), ..Default::default() };
    let ob = Outbox { items: vec![mk("live", None), mk("gone", Some("原因"))], ..Default::default() };
    assert!(ob.has_reply("live") && ob.has_reply("gone") && !ob.has_reply("none"));
    assert!(ob.has_gave_up("gone") && !ob.has_gave_up("live"));
}

#[test]
fn 重寄間隔() {
    assert_eq!([1, 2, 3, 4, 5, 6, 7, 50].map(retry_gap), [15_000, 60_000, 120_000, 300_000, 600_000, 1_800_000, 1_800_000, 1_800_000]);
}

#[test]
fn 壞檔改名失敗_同一份只通知一次_壞檔變了再通知_成功後刪標記() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join(OUTBOX_FILE), "{ 壞").unwrap();
    let fail = |_: &std::path::Path, _: &std::path::Path| -> std::io::Result<()> { Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "locked")) };
    let (ob, logs, notify) = Outbox::load_with(d.path(), &fail);
    assert!(ob.items.is_empty());
    assert!(notify, "第一次改名失敗要通知（訊號不能丟）");
    assert!(logs.iter().any(|l| l.contains("rename") && l.contains("failed")), "{logs:?}");
    assert!(d.path().join(OUTBOX_FILE).exists(), "原壞檔還在原處");
    let mark = d.path().join(format!("{OUTBOX_FILE}{BAD_MARK}"));
    assert!(mark.exists(), "寫了已通知標記");
    // 同一份壞檔第二次啟動：不再通知
    let (_, logs, notify) = Outbox::load_with(d.path(), &fail);
    assert!(!notify, "{logs:?}");
    assert!(logs.iter().any(|l| l.contains("不再通知")), "{logs:?}");
    // 壞檔內容變了（大小不同）：再通知一次，並更新標記
    std::fs::write(d.path().join(OUTBOX_FILE), "{ 壞得不一樣、更長").unwrap();
    let (_, _, notify) = Outbox::load_with(d.path(), &fail);
    assert!(notify, "壞檔變了要再通知");
    let (_, _, notify) = Outbox::load_with(d.path(), &fail);
    assert!(!notify, "更新標記後又不再通知");
    // 只有修改時間不同（大小相同）也再通知
    let f = std::fs::OpenOptions::new().write(true).open(d.path().join(OUTBOX_FILE)).unwrap();
    f.set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(10)).unwrap();
    drop(f);
    let (_, _, notify) = Outbox::load_with(d.path(), &fail);
    assert!(notify, "修改時間變了要再通知");
    // 標記檔不算進壞檔保留名額
    assert_eq!(bad_stamp(&format!("{OUTBOX_FILE}{BAD_MARK}")), None);
    assert_eq!(bad_stamp(&format!("{OUTBOX_FILE}{BAD_MARK}.123.tmp")), None);
    // 改名成功則通知，並刪掉標記
    let (_, logs, notify) = Outbox::load(d.path());
    assert!(notify && logs.iter().any(|l| l.contains("moved to")), "{logs:?}");
    assert!(!d.path().join(OUTBOX_FILE).exists());
    assert!(!mark.exists(), "改名成功後標記被刪");
}

fn names(d: &std::path::Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(d).unwrap().filter_map(|e| e.ok()?.file_name().to_str().map(str::to_string)).collect();
    v.sort();
    v
}

#[test]
fn 壞檔只留最新五個_舊格式算最舊_依數值不是字串排序() {
    let d = tempfile::tempdir().unwrap();
    for n in [OUTBOX_FILE.to_string() + ".bad", format!("{OUTBOX_FILE}.bad-9"), format!("{OUTBOX_FILE}.bad-100"), format!("{OUTBOX_FILE}.bad-200"), format!("{OUTBOX_FILE}.bad-300"), format!("{OUTBOX_FILE}.bad-400"), format!("{OUTBOX_FILE}.bad-500"), "other.txt".to_string()] {
        std::fs::write(d.path().join(n), "x").unwrap();
    }
    let logs = prune_bad_files(d.path(), BAD_KEEP, &|p| std::fs::remove_file(p));
    // 7 個壞檔留 5 個＝刪 2 個：舊格式 .bad（算最舊）與 .bad-9（數值最小；字串排序的話會誤刪 .bad-100）
    assert_eq!(logs.len(), 2, "{logs:?}");
    assert!(logs.iter().all(|l| l.contains("已刪除")));
    let left = names(d.path());
    assert_eq!(left.len(), 6, "{left:?}");
    assert!(left.contains(&"other.txt".to_string()));
    for gone in [".bad", ".bad-9"] {
        assert!(!left.contains(&format!("{OUTBOX_FILE}{gone}")), "{gone} 應被刪");
    }
    for kept in [".bad-100", ".bad-500"] {
        assert!(left.contains(&format!("{OUTBOX_FILE}{kept}")), "{kept} 應保留");
    }
}

#[test]
fn 壞檔清理_刪除失敗只記_log() {
    let d = tempfile::tempdir().unwrap();
    for i in 1..=3 {
        std::fs::write(d.path().join(format!("{OUTBOX_FILE}.bad-{i}")), "x").unwrap();
    }
    let logs = prune_bad_files(d.path(), 1, &|_| Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "locked")));
    assert_eq!(logs.len(), 2);
    assert!(logs.iter().all(|l| l.contains("失敗")), "{logs:?}");
    assert_eq!(names(d.path()).len(), 3);
}

#[test]
fn _1959_放棄過的信最多記五百封_舊的先忘_記過的重記算最新() {
    let mut ob = Outbox::default();
    for n in 0..given_up::GIVEN_UP_MAX {
        ob.note_given_up(&format!("m{n}"));
    }
    ob.note_given_up("m0");
    ob.note_given_up("new");
    assert_eq!(ob.given_up.len(), given_up::GIVEN_UP_MAX);
    assert!(ob.was_given_up("m0") && ob.was_given_up("new") && ob.was_given_up("m2") && !ob.was_given_up("m1") && !ob.was_given_up("other"));
}

#[test]
fn _1959_正式版寄回信最多等八秒() {
    assert_eq!(REPLY_SEND_LIMIT, std::time::Duration::from_secs(8));
}

#[test]
fn _1959_重開前放棄的也記得_不管存檔裡有沒有留下() {
    let d = tempfile::tempdir().unwrap();
    let pending = OutboxItem { client_id: "c".into(), reply_to: "kept".into(), gave_up: Some("原因".into()), ..Default::default() };
    std::fs::write(d.path().join(OUTBOX_FILE), file_text(&[pending])).unwrap();
    std::fs::write(d.path().join(format!("{OUTBOX_FILE}.gave-up")), r#"{"marked":""}"#).unwrap();
    let mut ob = Outbox::load(d.path()).0;
    ob.apply_tomb(1, &mut vec![]);
    ob.items.clear();
    assert!(ob.was_given_up("kept") && ob.was_given_up("marked") && !ob.was_given_up("other"));
}
