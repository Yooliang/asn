//! #2746 手機版「項目還在不在」的單元測試：外殼匯出時給的項目位址（uri）的格式檢查、記錄、讀回、更新、交還畫面。
//! 共用的小工具（id、NOW、pusher…）用上一層 tests.rs 的；測試檔每個 500 行以內。
use super::*;
use std::cell::RefCell;

const GOOD: &str = "content://media/external/downloads/1000012345";

/// 外殼真的會給的位址長相（MediaStore 的下載項目）
fn good(n: u64) -> String {
    format!("{DOWNLOAD_URI_PREFIX}{n}")
}

// ---------- 格式檢查（只此一份）----------

#[test]
fn 項目位址的格式_只收下載清單的項目編號() {
    assert_eq!(DOWNLOAD_URI_PREFIX, "content://media/external/downloads/", "開頭要和外殼那一份一模一樣");
    for ok in [GOOD.to_string(), good(0), good(7), good(u64::MAX), format!("{DOWNLOAD_URI_PREFIX}{}", "9".repeat(20))] {
        assert!(is_download_uri(&ok), "合法的位址要收：{ok}");
    }
}

#[test]
fn 項目位址含多餘字元一律不收() {
    for bad in [
        format!("{GOOD} "),                          // 尾端空白
        format!(" {GOOD}"),                          // 開頭空白
        format!("{GOOD}\n"),                         // 換行（多行正則的 $ 會放過的那種）
        format!("{GOOD}\r\n"),
        format!("{GOOD}\0"),
        format!("{GOOD}/"),                          // 多一層
        format!("{GOOD}/1"),
        format!("{GOOD}?id=1"),                      // 查詢字串
        format!("{GOOD}#top"),
        format!("{DOWNLOAD_URI_PREFIX}12a4"),        // 夾字母
        format!("{DOWNLOAD_URI_PREFIX}-5"),          // 正負號
        format!("{DOWNLOAD_URI_PREFIX}+5"),
        format!("{DOWNLOAD_URI_PREFIX}1.5"),
        format!("{DOWNLOAD_URI_PREFIX}0x10"),
        format!("{DOWNLOAD_URI_PREFIX}１２３"),       // 全形數字
        format!("{DOWNLOAD_URI_PREFIX}١٢٣"),          // 阿拉伯文的數字
        format!("{DOWNLOAD_URI_PREFIX}12\u{200b}3"), // 看不見的字
        GOOD.to_uppercase(),                         // 大小寫要一致
    ] {
        assert!(!is_download_uri(&bad), "有多餘字元不能收：{bad:?}");
    }
}

#[test]
fn 項目位址的路徑穿越與編碼過的寫法不收() {
    for bad in [
        format!("{DOWNLOAD_URI_PREFIX}../1"),
        format!("{DOWNLOAD_URI_PREFIX}1/../2"),
        format!("{DOWNLOAD_URI_PREFIX}..%2f1"),
        format!("{DOWNLOAD_URI_PREFIX}%2e%2e"),
        format!("{DOWNLOAD_URI_PREFIX}%31"),
        "content://media/external/downloads/../../../etc/passwd".to_string(),
        "content://media/external/downloads/..\\1".to_string(),
        "content://media/external/downloads/./1".to_string(),
    ] {
        assert!(!is_download_uri(&bad), "不能收：{bad}");
    }
}

#[test]
fn 項目位址別的來源或別的清單不收() {
    for bad in [
        "content://media/external_primary/downloads/1",
        "content://media/external/images/media/1",
        "content://media/external/file/1",
        "content://media/internal/downloads/1",
        "content://downloads/all_downloads/1",
        "content://downloads/my_downloads/1",
        "content://com.android.providers.downloads.documents/document/1",
        "content://other.app.provider/external/downloads/1",
        "content://media/external/downloads",
        "content://media/external/downloads/",
        "content:/media/external/downloads/1",
        "file:///sdcard/Download/ASN/a.pdf",
        "https://media/external/downloads/1",
        "media/external/downloads/1",
        "/storage/emulated/0/Download/ASN/a.pdf",
        "1",
        "",
    ] {
        assert!(!is_download_uri(bad), "不能收：{bad:?}");
    }
}

#[test]
fn 項目位址太長不收_很長的字串也不會卡住() {
    assert!(!is_download_uri(&format!("{DOWNLOAD_URI_PREFIX}{}", "1".repeat(21))), "編號最多 20 位");
    assert!(!is_download_uri(&format!("{DOWNLOAD_URI_PREFIX}{}", "1".repeat(100_000))));
    assert!(!is_download_uri(&"a".repeat(1_000_000)));
}

// ---------- 記錄與讀回 ----------

#[test]
fn 位址存了讀得回來_檔案裡有這個欄位() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    record_label(&file, &id(1), "下載/ASN/報告.pdf", Some(GOOD), NOW, &|_| {}).unwrap();
    let t = read_table(&file).unwrap();
    assert_eq!(t.entries[0].uri.as_deref(), Some(GOOD));
    assert_eq!((t.entries[0].label.as_deref(), t.entries[0].path.as_deref()), (Some("下載/ASN/報告.pdf"), None));
    let raw: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    assert_eq!(raw["entries"][0]["uri"], GOOD, "真的寫進檔案，不是只活在記憶體");
}

#[test]
fn 舊記錄沒有位址欄位也讀得回來_查詢當作在() {
    // 這是上一版寫出來的檔案原樣（沒有 uri 這個欄位）
    let old = format!(r#"{{"entries":[{{"id":"{}","label":"下載/ASN/舊報告.pdf","at":{}}}]}}"#, id(1), NOW - 5);
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    std::fs::write(&file, &old).unwrap();
    let t = read_table(&file).expect("舊檔要讀得回來");
    assert_eq!((t.entries[0].uri.clone(), t.entries[0].label.as_deref(), t.entries[0].at), (None, Some("下載/ASN/舊報告.pdf"), NOW - 5));
    let rows = assumed_here(&file, &[id(1)], &|_| {});
    assert_eq!(rows, vec![SavedState { id: id(1), state: State::Here, can_open: false, uri: None }], "沒有位址的舊記錄維持「在」，不能一升級就全部變成可下載");
    // 舊記錄在新記錄寫進來之後，也不會長出 uri 欄位
    record_label(&file, &id(2), "下載/ASN/新.pdf", None, NOW, &|_| {}).unwrap();
    assert!(!std::fs::read_to_string(&file).unwrap().contains("uri"), "沒有位址的記錄不寫這個欄位");
}

#[test]
fn 同一個附件再存一次_位址與顯示文字都換新() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    record_label(&file, &id(1), "下載/ASN/報告.pdf", Some(&good(11)), NOW, &|_| {}).unwrap();
    record_label(&file, &id(2), "下載/ASN/別的.pdf", Some(&good(12)), NOW + 1, &|_| {}).unwrap();
    record_label(&file, &id(1), "下載/ASN/報告 (1).pdf", Some(&good(13)), NOW + 2, &|_| {}).unwrap();
    let t = read_table(&file).unwrap();
    assert_eq!(t.entries.len(), 2, "同一個編號只留一筆");
    let e = find(&t, &id(1)).unwrap();
    assert_eq!((e.uri.clone(), e.label.as_deref(), e.at), (Some(good(13)), Some("下載/ASN/報告 (1).pdf"), NOW + 2), "位址、文字、時間都換成最新的");
    assert_eq!(find(&t, &id(2)).unwrap().uri, Some(good(12)), "別的附件不受影響");
    // 這次外殼沒給位址：舊的位址不能留著（它指的是已經不是這次存下來的那個項目）
    record_label(&file, &id(1), "下載/ASN/報告 (2).pdf", None, NOW + 3, &|_| {}).unwrap();
    assert_eq!(find(&read_table(&file).unwrap(), &id(1)).unwrap().uri, None);
}

#[test]
fn 位址格式不對就當作沒有_存檔照記_留一行記錄() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    let s = RefCell::new(vec![]);
    for (bad, n) in [("file:///etc/passwd".to_string(), 1), (format!("{GOOD}/../1"), 2), (String::new(), 3), ("x".repeat(5_000), 4)] {
        record_label(&file, &id(n), "下載/ASN/a.pdf", Some(&bad), NOW, &pusher(&s)).expect("位址不合格不能讓存檔記錄失敗");
    }
    let t = read_table(&file).unwrap();
    assert_eq!(t.entries.len(), 4);
    assert!(t.entries.iter().all(|e| e.uri.is_none() && e.label.as_deref() == Some("下載/ASN/a.pdf")), "位址丟掉、顯示文字照記");
    assert_eq!(s.borrow().len(), 4, "每一筆被丟掉的都要留一行記錄");
    assert!(s.borrow().iter().all(|l| l.contains("[存檔位置]") && l.chars().count() < 300), "記錄只留前面一小段，不把很長的原文整個寫進去：{:?}", s.borrow());
    assert!(!std::fs::read_to_string(&file).unwrap().contains("uri"), "沒有可用位址就不寫欄位");
    let ok = RefCell::new(vec![]);
    record_label(&file, &id(9), "下載/ASN/b.pdf", Some(GOOD), NOW, &pusher(&ok)).unwrap();
    record_label(&file, &id(10), "下載/ASN/c.pdf", None, NOW, &pusher(&ok)).unwrap();
    assert!(ok.borrow().is_empty(), "合格的、或根本沒給的，都不留記錄");
}

#[test]
fn 顯示文字是空的就算有合格的位址也不記() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    assert!(record_label(&file, &id(1), " \n ", Some(GOOD), NOW, &|_| {}).is_err(), "有位址也不能替空的顯示文字記一筆");
    assert!(read_table(&file).unwrap().entries.is_empty());
}

// ---------- 交還畫面 ----------

#[test]
fn 手機查詢把記錄裡的位址交還畫面_沒有位址的不帶() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    record_label(&file, &id(1), "下載/ASN/甲.pdf", Some(&good(21)), NOW, &|_| {}).unwrap();
    record_label(&file, &id(2), "下載/ASN/乙.pdf", None, NOW, &|_| {}).unwrap();
    let rows = assumed_here(&file, &[id(1), id(2), id(3)], &|_| {});
    let phone = |n: usize, uri: Option<String>| SavedState { id: id(n), state: State::Here, can_open: false, uri };
    assert_eq!(rows, vec![phone(1, Some(good(21))), phone(2, None)], "沒記錄的（編號 3）不出現；先回「在」，由畫面請外殼確認");
    assert_eq!(
        serde_json::to_value(&rows).unwrap(),
        serde_json::json!([{ "id": id(1), "state": "here", "can_open": false, "uri": good(21) }, { "id": id(2), "state": "here", "can_open": false }]),
        "有位址才有 uri 欄位"
    );
}

#[test]
fn 電腦版的回應永遠沒有位址欄位() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    let saved = real_file(d.path(), "out/a.pdf");
    record_path(&file, &id(1), &saved, NOW, &|_| {}).unwrap();
    assert!(!std::fs::read_to_string(&file).unwrap().contains("uri"), "電腦的記錄不寫這個欄位");
    let rows = saved_states(&file, &[id(1)], &|_| {});
    assert_eq!(rows, vec![here(1)]);
    assert_eq!(serde_json::to_value(&rows).unwrap(), serde_json::json!([{ "id": id(1), "state": "here", "can_open": true }]), "電腦版回應的形狀和以前一模一樣");
}

#[test]
fn 記錄檔被手改成怪位址_讀出來時也不交給畫面() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    let rows = |uri: &str| format!(r#"{{"entries":[{{"id":"{}","label":"下載/ASN/a.pdf","uri":{},"at":{NOW}}}]}}"#, id(1), serde_json::to_string(uri).unwrap());
    for bad in ["file:///data/data/x/secret.db", "content://media/external/downloads/1/../../2", "https://evil.example/x", ""] {
        std::fs::write(&file, rows(bad)).unwrap();
        assert_eq!(assumed_here(&file, &[id(1)], &|_| {}), vec![SavedState { id: id(1), state: State::Here, can_open: false, uri: None }], "不合格的位址不外傳：{bad:?}");
    }
    std::fs::write(&file, rows(GOOD)).unwrap();
    assert_eq!(assumed_here(&file, &[id(1)], &|_| {})[0].uri.as_deref(), Some(GOOD));
}
