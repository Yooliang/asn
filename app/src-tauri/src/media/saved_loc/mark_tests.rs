//! 五種副檔名（docx、xlsx、pptx、csv、zip）「確認已標記為網路下載才給開啟檔案」的單元測試：放行規則三態、`can_open`、`open_target`、正式路徑。
//! 共用的小工具（id、ent、real_file、marks、Gate、abs、LISTED、MARKED、REFUSED、saved_file、counting、plain…）用上兩層（tests.rs、open_tests.rs）的。
use super::*;
use crate::download_mark;

const NO_MARK: &str = "[saved:no_mark] 這個檔案不能直接開啟，請改按「開啟資料夾」";

/// 路徑指到（不必真的存在的）完整路徑的一筆記錄
fn entry_of(n: usize, leaf: &str) -> Entry {
    Entry { path: Some(abs(leaf).display().to_string()), ..ent(n, NOW) }
}

/// 假檔案一律「在」、標記由 `marked` 決定，查這些路徑的結果
fn rows_of(leaves: &[String], marked: Marked) -> Vec<SavedState> {
    let es: Vec<Entry> = leaves.iter().enumerate().map(|(i, l)| entry_of(i + 1, l)).collect();
    check_exists_with(&es, Arc::new(|_: &Path| true), marked, Duration::from_secs(2), &|_| {})
}

fn leaves_of(exts: &[&str]) -> Vec<String> {
    exts.iter().map(|e| format!("a.{e}")).collect()
}

fn hits() -> Arc<AtomicUsize> {
    Arc::new(AtomicUsize::new(0))
}

// ---------- 放行規則：三種 ----------

#[test]
fn 放行規則分三種_十一種直接開_五種要標記_其餘不給() {
    for e in LISTED {
        assert_eq!(open_rule(&abs(&format!("a.{e}"))), OpenRule::Free, "{e}");
    }
    for e in MARKED {
        assert_eq!(open_rule(&abs(&format!("a.{e}"))), OpenRule::NeedsMark, "{e}");
        assert!(openable(&abs(&format!("a.{e}"))), "{e}：路徑這一層有機會開（標記另外查）");
    }
    for e in REFUSED {
        assert_eq!(open_rule(&abs(&format!("a.{e}"))), OpenRule::No, "{e}");
        assert!(!openable(&abs(&format!("a.{e}"))), "{e}");
    }
}

#[test]
fn 五種和十一種走同一套路徑規則_大小寫_結尾點空白_冒號_斜線_雙副檔名() {
    let shapes = [
        "a.{}", "A.{}", "報告 v2.{}", "a.{}.", "a.{} ", "a.{}. .", "x.exe/a.{}", "a.exe.{}", "a.{}:x.exe", "a.{}::$DATA", "a.{}:Zone.Identifier", "dir:x/a.{}", "a.{}/", r"a.{}\", "a.{}.exe", ".{}", "{}", "a.",
    ];
    for shape in shapes {
        let free = open_rule(&abs(&shape.replace("{}", "pdf")));
        for e in MARKED {
            for ext in [e.to_string(), e.to_uppercase()] {
                let got = open_rule(&abs(&shape.replace("{}", &ext)));
                let want = if free == OpenRule::Free { OpenRule::NeedsMark } else { OpenRule::No };
                assert_eq!(got, want, "{shape:?} 換成 {ext}：路徑規則要和 pdf 一樣，只是放行的那一種改叫「要標記」");
            }
        }
    }
    assert_eq!(open_rule(&abs("a.DOCX.")), OpenRule::NeedsMark, "大寫加結尾點：照樣是要標記的那種");
    for rel in ["a.docx", "dir/a.xlsx", "../a.zip", ""] {
        assert_eq!(open_rule(Path::new(rel)), OpenRule::No, "{rel:?} 是相對路徑");
    }
}

#[test]
fn 備用資料流的路徑有冒號_是程式內部組的_不拿去給放行規則判斷() {
    // 說明：`has_stray_colon`、`open_rule` 只收「存檔路徑」；補標記用的 `<檔>:Zone.Identifier` 是 download_mark 自己組、自己讀寫，
    // 兩邊不混、也不放寬冒號規則。這裡把兩邊的界線釘住：存檔路徑放行，組出來的備用資料流路徑一律不放行。
    for e in MARKED {
        let f = abs(&format!("a.{e}"));
        let s = download_mark::stream_path(&f).unwrap();
        assert!(s.to_str().unwrap().ends_with(":Zone.Identifier"));
        assert_eq!(open_rule(&s), OpenRule::No, "{e}：備用資料流的路徑不能被當成存檔路徑");
        assert!(!openable(&s));
        assert_eq!(open_rule(&f), OpenRule::NeedsMark);
    }
}

// ---------- can_open：五種有標記才是真 ----------

#[test]
fn 五種有標記才給開啟檔案_沒標記只有在原位_不能直接開() {
    let mut leaves = leaves_of(&MARKED);
    leaves.extend(MARKED.iter().map(|e| format!("B.{}", e.to_uppercase())));
    leaves.push("a.DOCX.".into());
    leaves.push("c.csv ".into());
    for r in rows_of(&leaves, marks(true)) {
        assert_eq!((r.state, r.can_open), (State::Here, true), "{}：有標記", r.id);
    }
    for r in rows_of(&leaves, marks(false)) {
        assert_eq!((r.state, r.can_open), (State::Here, false), "{}：沒標記只有開啟資料夾", r.id);
    }
}

#[test]
fn 十一種直接放行的不看標記_一次都不問_有沒有標記結果都一樣() {
    for answer in [true, false] {
        let h = hits();
        let r = rows_of(&leaves_of(&LISTED), counting(&h, answer));
        assert_eq!(r.len(), LISTED.len());
        assert!(r.iter().all(|s| s.state == State::Here && s.can_open), "標記說 {answer}：結果一樣");
        assert_eq!(h.load(Ordering::SeqCst), 0, "直接放行的不能去查標記（網路磁碟上白白多一次讀）");
    }
}

#[test]
fn 不放行的也不看標記_有標記也不給() {
    let h = hits();
    let r = rows_of(&leaves_of(&REFUSED), counting(&h, true));
    assert!(r.iter().all(|s| s.state == State::Here && !s.can_open));
    assert_eq!(h.load(Ordering::SeqCst), 0);
}

#[test]
fn 搬走了或查不準的不去查標記() {
    let h = hits();
    let es = vec![entry_of(1, "a.docx")];
    let r = check_exists_with(&es, Arc::new(|_: &Path| false), counting(&h, true), Duration::from_secs(1), &|_| {});
    assert_eq!((r[0].state, r[0].can_open), (State::Moved, false));
    let gate = Gate::new();
    let hang = vec![Entry { path: Some(std::env::temp_dir().join("hang-1.docx").display().to_string()), ..ent(1, NOW) }];
    let r = check_exists_with(&hang, gate.exists_fn(Arc::new(Mutex::new(vec![]))), counting(&h, true), Duration::from_millis(200), &|_| {});
    assert_eq!((r[0].state, r[0].can_open), (State::Unknown, false));
    assert_eq!(h.load(Ordering::SeqCst), 0, "沒確定檔案在原位之前不查標記（放掉閘門之前看；放掉之後卡住的那條執行緒會自己接著查完）");
    gate.open();
}

#[test]
fn 查標記與查檔案在同一條背景執行緒() {
    let seen = Arc::new(Mutex::new(vec![]));
    let (a, b) = (seen.clone(), seen.clone());
    let exists: Exists = Arc::new(move |_: &Path| {
        a.lock().unwrap().push(("exists", std::thread::current().id()));
        true
    });
    let marked: Marked = Arc::new(move |_: &Path| {
        b.lock().unwrap().push(("marked", std::thread::current().id()));
        true
    });
    let r = check_exists_with(&[entry_of(1, "a.xlsx")], exists, marked, Duration::from_secs(2), &|_| {});
    assert!(r[0].can_open);
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.iter().map(|(k, _)| *k).collect::<Vec<_>>(), vec!["exists", "marked"], "先查檔案在不在、在才查標記");
    assert_eq!(seen[0].1, seen[1].1, "同一條執行緒");
    assert_ne!(seen[0].1, std::thread::current().id(), "不在呼叫的人這一條（網路磁碟可能卡住）");
}

#[test]
fn 標記查詢卡住_和檔案查詢共用總時限_不確定_不等太久() {
    let gate = Gate::new();
    let g = gate.clone();
    let stuck: Marked = Arc::new(move |_: &Path| {
        let mut open = g.0.lock().unwrap();
        while !*open {
            open = g.1.wait(open).unwrap();
        }
        true
    });
    let es = vec![entry_of(1, "a.pdf"), entry_of(2, "b.docx"), entry_of(3, "c.docx")];
    let s = RefCell::new(vec![]);
    let t0 = Instant::now();
    let r = check_exists_with(&es, Arc::new(|_: &Path| true), stuck, Duration::from_millis(300), &pusher(&s));
    let spent = t0.elapsed();
    gate.open();
    assert!(spent < Duration::from_millis(1500), "標記卡住也只等一次總時限：{spent:?}");
    assert!(spent >= Duration::from_millis(250), "沒到時限就放棄了：{spent:?}");
    assert_eq!((r[0].state, r[0].can_open), (State::Here, true), "卡住之前回來的照用");
    assert!(r[1..].iter().all(|x| x.state == State::Unknown && !x.can_open), "標記卡住的與排在後面的：不確定、不給開（維持上一次畫面）");
    assert_eq!(s.borrow().len(), 1, "有不確定的要留一行 log：{:?}", s.borrow());
}

// ---------- 開啟檔案：真開之前最後一次檢查 ----------

#[test]
fn 要標記的檔沒有標記_不開_回白話_不含路徑() {
    for e in MARKED {
        let d = tempfile::tempdir().unwrap();
        let (file, _) = saved_file(d.path(), &format!("out/報告.{e}"));
        let (exists_hits, mark_hits, s) = (hits(), hits(), RefCell::new(vec![]));
        let err = open_target_with(&file, &id(1), counting(&exists_hits, true), counting(&mark_hits, false), Duration::from_secs(1), &pusher(&s)).unwrap_err();
        assert_eq!(err, NO_MARK, "{e}");
        plain(&err, d.path());
        assert_eq!((exists_hits.load(Ordering::SeqCst), mark_hits.load(Ordering::SeqCst)), (1, 1), "{e}：先查檔案在不在、再查一次標記");
        assert_eq!(s.borrow().len(), 1, "{e}：原因要寫 log：{:?}", s.borrow());
    }
}

#[test]
fn 要標記的檔有標記_開得了_給的是檔案本身() {
    for e in MARKED {
        let d = tempfile::tempdir().unwrap();
        let (file, saved) = saved_file(d.path(), &format!("out/b/報告.{e}"));
        let s = RefCell::new(vec![]);
        assert_eq!(open_target_with(&file, &id(1), Arc::new(is_regular_file), marks(true), Duration::from_secs(1), &pusher(&s)).unwrap(), saved, "{e}");
        assert!(s.borrow().is_empty());
    }
}

#[test]
fn 直接放行的開檔案不看標記_有沒有標記都開得了() {
    let d = tempfile::tempdir().unwrap();
    let (file, saved) = saved_file(d.path(), "out/a.pdf");
    for answer in [true, false] {
        let h = hits();
        assert_eq!(open_target_with(&file, &id(1), Arc::new(is_regular_file), counting(&h, answer), Duration::from_secs(1), &|_| {}).unwrap(), saved);
        assert_eq!(h.load(Ordering::SeqCst), 0, "pdf 不能去查標記");
    }
}

#[test]
fn 不放行的副檔名連標記都不查() {
    let d = tempfile::tempdir().unwrap();
    let (file, _) = saved_file(d.path(), "a.exe");
    let (exists_hits, mark_hits) = (hits(), hits());
    assert_eq!(open_target_with(&file, &id(1), counting(&exists_hits, true), counting(&mark_hits, true), Duration::from_secs(1), &|_| {}).unwrap_err(), NO_OPEN);
    assert_eq!((exists_hits.load(Ordering::SeqCst), mark_hits.load(Ordering::SeqCst)), (0, 0));
}

#[test]
fn 要標記的檔搬走或卡住_先講檔案的事_不查標記() {
    let d = tempfile::tempdir().unwrap();
    let (file, saved) = saved_file(d.path(), "hang/a.docx");
    let h = hits();
    let gate = Gate::new();
    let stuck = open_target_with(&file, &id(1), gate.exists_fn(Arc::new(Mutex::new(vec![]))), counting(&h, true), Duration::from_millis(200), &|_| {}).unwrap_err();
    assert_eq!(stuck, "[saved:unsure] 暫時查不到這個檔案，請稍後再試");
    assert_eq!(h.load(Ordering::SeqCst), 0, "沒確定檔案在原位之前不查標記（放掉閘門之前看）");
    gate.open();
    let h = hits();   // 換一個計數：上面卡住的那條執行緒放開後會自己接著查完，不能和下面混在一起
    std::fs::remove_file(&saved).unwrap();
    let gone = open_target_with(&file, &id(1), Arc::new(is_regular_file), counting(&h, true), Duration::from_secs(1), &|_| {}).unwrap_err();
    assert_eq!(gone, "[saved:gone] 找不到這個檔案，可能已被移動或刪除");
    assert_eq!(h.load(Ordering::SeqCst), 0, "檔案不在了就不查標記");
}

#[test]
fn 要標記的路徑是資料夾或連結_不開_也不查標記() {
    let d = tempfile::tempdir().unwrap();
    let dir = d.path().join("out/folder.docx");
    std::fs::create_dir_all(&dir).unwrap();
    let file = table_path(d.path()).unwrap();
    record_path(&file, &id(1), &dir, NOW, &|_| {}).unwrap();
    let h = hits();
    let e = open_target_with(&file, &id(1), Arc::new(is_regular_file), counting(&h, true), Duration::from_secs(1), &|_| {}).unwrap_err();
    assert_eq!(e, "[saved:gone] 找不到這個檔案，可能已被移動或刪除", "資料夾不是一般檔案");
    assert_eq!(h.load(Ordering::SeqCst), 0, "不是一般檔案就不用查標記");
    let real = real_file(d.path(), "real.docx");
    let link = d.path().join("link.docx");
    if !make_link(&real, &link) {
        eprintln!("跳過連結那一半：這個環境建不了連結（Windows 要開發人員模式或系統管理員權限）");
        return;
    }
    record_path(&file, &id(1), &link, NOW, &|_| {}).unwrap();
    let e = open_target_with(&file, &id(1), Arc::new(is_regular_file), counting(&h, true), Duration::from_secs(1), &|_| {}).unwrap_err();
    assert_eq!(e, "[saved:gone] 找不到這個檔案，可能已被移動或刪除", "不跟連結：連結不算一般檔案");
    assert_eq!(h.load(Ordering::SeqCst), 0);
}

// ---------- 正式路徑：真的讀備用資料流 ----------

#[cfg(windows)]
#[test]
fn 正式路徑_沒標記不給開_補了標記才給() {
    for e in MARKED {
        let d = tempfile::tempdir().unwrap();
        let (file, saved) = saved_file(d.path(), &format!("a.{e}"));
        let off = SavedState { id: id(1), state: State::Here, can_open: false, uri: None };
        assert_eq!(saved_states(&file, &[id(1)], &|_| {}), vec![off], "{e}：舊檔沒有標記");
        assert_eq!(open_target(&file, &id(1), &|_| {}).unwrap_err(), NO_MARK, "{e}");
        download_mark::mark_after_save(&saved, &|m| panic!("補標記不該失敗：{m}"));
        assert_eq!(saved_states(&file, &[id(1)], &|_| {}), vec![here(1)], "{e}：補了標記之後可以直接開");
        assert_eq!(open_target(&file, &id(1), &|_| {}).unwrap(), saved, "{e}");
    }
}

#[cfg(windows)]
#[test]
fn 正式路徑_標記是區域二的不給開() {
    let d = tempfile::tempdir().unwrap();
    let (file, saved) = saved_file(d.path(), "a.docx");
    std::fs::write(download_mark::stream_path(&saved).unwrap(), "[ZoneTransfer]\r\nZoneId=2\r\n").unwrap();
    assert!(!saved_states(&file, &[id(1)], &|_| {})[0].can_open, "只存在不夠：區域 2 不算有標記");
    assert_eq!(open_target(&file, &id(1), &|_| {}).unwrap_err(), NO_MARK);
}

#[cfg(windows)]
#[test]
fn 正式路徑_標記被拿掉_主檔還在_只剩開啟資料夾() {
    for e in MARKED {
        let d = tempfile::tempdir().unwrap();
        let (file, saved) = saved_file(d.path(), &format!("a.{e}"));
        download_mark::mark_after_save(&saved, &|m| panic!("標記不該失敗：{m}"));
        assert_eq!(saved_states(&file, &[id(1)], &|_| {}), vec![here(1)], "{e}：先確認有標記時可以開");
        std::fs::remove_file(download_mark::stream_path(&saved).unwrap()).unwrap(); // 只拿掉標記，主檔還在
        let off = SavedState { id: id(1), state: State::Here, can_open: false, uri: None };
        assert_eq!(saved_states(&file, &[id(1)], &|_| {}), vec![off], "{e}：標記被拿掉：還在原位，但不能直接開");
        let err = open_target(&file, &id(1), &|_| {}).unwrap_err();
        assert_eq!(err, NO_MARK, "{e}");
        plain(&err, d.path());
    }
}

#[cfg(windows)]
#[test]
fn 正式路徑_十一種不受標記影響() {
    let d = tempfile::tempdir().unwrap();
    let (file, _) = saved_file(d.path(), "a.pdf");
    assert_eq!(saved_states(&file, &[id(1)], &|_| {}), vec![here(1)], "沒有標記也照開");
}

#[cfg(not(windows))]
#[test]
fn 非windows_五種永遠不給開啟檔案_十一種不受影響() {
    for e in MARKED {
        let d = tempfile::tempdir().unwrap();
        let (file, saved) = saved_file(d.path(), &format!("a.{e}"));
        let lookalike = PathBuf::from(format!("{}:Zone.Identifier", saved.display())); // Linux 檔名可以有冒號：長得像標記的一般檔案
        std::fs::write(&lookalike, download_mark::MARK_BODY).unwrap();
        let off = SavedState { id: id(1), state: State::Here, can_open: false, uri: None };
        assert_eq!(saved_states(&file, &[id(1)], &|_| {}), vec![off], "{e}：非 Windows 沒有標記可言，保守不給");
        assert_eq!(open_target(&file, &id(1), &|_| {}).unwrap_err(), NO_MARK, "{e}");
    }
    let d = tempfile::tempdir().unwrap();
    let (file, saved) = saved_file(d.path(), "a.pdf");
    assert_eq!(saved_states(&file, &[id(1)], &|_| {}), vec![here(1)]);
    assert_eq!(open_target(&file, &id(1), &|_| {}).unwrap(), saved);
}

#[cfg(not(windows))]
#[test]
fn 非windows_就算假的標記檢查說有_正式的檢查仍然說沒有() {
    let d = tempfile::tempdir().unwrap();
    let f = real_file(d.path(), "a.docx");
    std::fs::write(PathBuf::from(format!("{}:Zone.Identifier", f.display())), download_mark::MARK_BODY).unwrap();
    assert!(marks(true)(f.as_path()), "假的說有");
    assert!(!download_mark::has_mark(&f), "正式的 has_mark 在非 Windows 一律沒有");
    assert!(!(default_marked())(f.as_path()), "正式的預設檢查就是它");
}

#[cfg(windows)]
#[test]
fn 正式的預設標記檢查就是has_mark() {
    let d = tempfile::tempdir().unwrap();
    let f = real_file(d.path(), "a.docx");
    assert!(!(default_marked())(f.as_path()));
    download_mark::write_mark(&f).unwrap();
    assert!((default_marked())(f.as_path()));
}
