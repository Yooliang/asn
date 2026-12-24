//! #2746 第二版的單元測試：放行清單與六條規則（`openable`）、`can_open`、開啟檔案（`open_target`）。
//! 共用的小工具（id、ent、real_file、pusher、Gate…）用上一層 tests.rs 的；新增的放這裡，測試檔每個 500 行以內。
use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

// ---------- 可直接開啟：放行清單與六條規則（#2746 第二版）----------

/// 這台機器上的完整路徑（Windows 用磁碟機代號，其他用 /）；leaf 可含子資料夾與冒號
fn abs(leaf: &str) -> PathBuf {
    #[cfg(windows)]
    return PathBuf::from(format!(r"C:\Users\x\{leaf}"));
    #[cfg(not(windows))]
    return PathBuf::from(format!("/home/x/{leaf}"));
}

fn ok(leaf: &str) -> bool {
    openable(&abs(leaf))
}

const LISTED: [&str; 11] = ["webp", "png", "jpg", "jpeg", "gif", "bmp", "pdf", "txt", "md", "json", "log"];
const MARKED: [&str; 5] = ["docx", "xlsx", "pptx", "csv", "zip"];
const REFUSED: [&str; 30] = [
    "exe", "msi", "bat", "cmd", "ps1", "vbs", "js", "jar", "lnk", "scr", "com", "sh", "apk", "dmg", "app", "hta", "wsf", "reg", "chm", "docm", "xlsm", "iso", "msc", "scf", "url", "py", "html",
    "htm", "svg", "pif",
];

#[test]
fn 放行清單就是合約寫的十一個直接放行加五個要標記的_小寫不含點() {
    assert_eq!(OPENABLE_EXTS, &LISTED[..], "新增或放寬任何副檔名前要先過審");
    assert_eq!(MARKED_EXTS, &MARKED[..], "要標記的五種：新增或放寬前同樣要先過審");
    assert!(OPENABLE_EXTS.iter().chain(MARKED_EXTS).all(|e| !e.starts_with('.') && *e == e.to_ascii_lowercase()));
    assert!(OPENABLE_EXTS.iter().all(|e| !MARKED_EXTS.contains(e)), "同一個副檔名不能兩邊都在");
}

#[test]
fn 清單內的副檔名每個都放行() {
    for e in LISTED.iter().chain(&MARKED) {
        assert!(ok(&format!("a.{e}")), "{e} 應該放行（要標記的五種在路徑這一層也算放行，標記另外查）");
    }
}

#[test]
fn 清單以外的副檔名每個都拒絕_大小寫都一樣() {
    for e in REFUSED {
        assert!(!ok(&format!("a.{e}")), "{e} 應該拒絕");
        assert!(!ok(&format!("a.{}", e.to_uppercase())), "{e} 大寫應該拒絕");
    }
}

#[test]
fn 副檔名不分大小寫() {
    assert!(ok("A.PDF") && ok("a.PdF") && ok("報告.JSON") && ok("a.Jpeg"));
    assert!(!ok("A.EXE") && !ok("a.ExE") && !ok("a.Ps1"));
}

#[cfg(windows)]
#[test]
fn 網路路徑只看副檔名_放行清單內的放行_verbatim前綴不給() {
    // 取捨（一審建議釘住）：\\伺服器\共用\… 沒有冒號、是完整路徑，照副檔名判斷；\\?\C:\… 的冒號不在開頭的「X:」，保守不給
    assert!(openable(Path::new(r"\\server\share\dir\a.pdf")));
    assert!(!openable(Path::new(r"\\server\share\dir\a.exe")));
    assert!(!openable(Path::new(r"\\?\C:\a.pdf")), "verbatim 前綴保守不給");
}

#[test]
fn 只看最後一段_雙副檔名以最後一段為準() {
    assert!(!ok("a.pdf.exe"), "最後一段是 exe");
    assert!(ok("a.exe.pdf"), "最後一段是 pdf");
    assert!(!ok("a.txt.bat") && !ok("a.png.lnk") && ok("a.bat.txt"));
    assert!(ok("x.exe/a.pdf"), "資料夾名字不算，只看檔名的最後一段");
    assert!(!ok("a.pdf/b.exe"));
}

#[test]
fn 結尾的點與空白先去掉再比對_不能繞過() {
    for bad in ["a.exe.", "a.exe ", "a.exe. .", "a.exe ..", "a.bat  ", "a.lnk.", "a.EXE."] {
        assert!(!ok(bad), "{bad:?} 去掉結尾點與空白後是 exe 類，要拒絕");
    }
    for good in ["a.pdf ", "a.pdf.", "a.pdf. .", "a.PDF.", "a.log  "] {
        assert!(ok(good), "{good:?} 去掉結尾點與空白後是放行的副檔名");
    }
    for empty in ["a.", "a. ", "...", "   ", "a ."] {
        assert!(!ok(empty), "{empty:?} 去完結尾點與空白後沒有副檔名");
    }
}

#[test]
fn 路徑裡除了磁碟機代號以外有冒號一律不給_備用資料流() {
    for bad in ["a.pdf:x.exe", "a.pdf::$DATA", "a.exe:x.pdf", "a.txt:s.zip", "a.pdf:", "dir:x/a.pdf", "a:b/c.pdf"] {
        assert!(!ok(bad), "{bad:?} 有冒號，不給開檔案（整個路徑檢查，不只檔名）");
    }
}

#[test]
fn 磁碟機代號的冒號不算() {
    #[cfg(windows)]
    {
        assert!(openable(Path::new(r"C:\a\b.pdf")) && openable(Path::new("c:/a/b.PDF")), "磁碟機代號是第一個冒號，放行");
        assert!(!openable(Path::new(r"C:\a:b\c.pdf")), "磁碟機代號之後再有冒號就不給");
        assert!(!openable(Path::new(r"C:\C:\a.pdf")));
        assert!(!openable(Path::new(r"\\?\C:\a\b.pdf")), "不是開頭的磁碟機代號，保守不給");
    }
    #[cfg(not(windows))]
    {
        assert!(openable(Path::new("/a/b.pdf")));
        assert!(!openable(Path::new("/a/C:/b.pdf")), "非 Windows 沒有磁碟機代號，任何冒號都不給");
    }
}

#[test]
fn 沒有副檔名或只有點開頭的隱藏檔不給() {
    for bad in ["a", "README", ".pdf", ".zip", ".gitignore", ".", "a/b"] {
        assert!(!ok(bad), "{bad:?} 沒有可用的副檔名");
    }
}

#[test]
fn 相對路徑不給() {
    for rel in ["a.pdf", "dir/a.pdf", r"..\a.pdf", "../a.pdf", "./a.pdf", ""] {
        assert!(!openable(Path::new(rel)), "{rel:?} 是相對路徑");
    }
    #[cfg(windows)]
    for rel in [r"\a.pdf", "C:a.pdf", r"C:..\a.pdf"] {
        assert!(!openable(Path::new(rel)), "{rel:?} 在 Windows 上也不是完整路徑");
    }
}

#[test]
fn 結尾是分隔字元的是資料夾寫法_不給() {
    assert!(!ok("a.pdf/") && !ok(r"a.pdf\"), "結尾有斜線表示資料夾");
    assert!(ok("a.pdf"));
}

// ---------- 可直接開啟：給畫面的欄位 can_open ----------

#[test]
fn 給畫面的欄位是id_state_can_open() {
    let rows = vec![SavedState { id: id(1), state: State::Here, can_open: true, uri: None }, SavedState { id: id(2), state: State::Moved, can_open: false, uri: None }];
    let want = serde_json::json!([{ "id": id(1), "state": "here", "can_open": true }, { "id": id(2), "state": "moved", "can_open": false }]);
    assert_eq!(serde_json::to_value(&rows).unwrap(), want);
}

#[test]
fn 可開啟只在檔案還在原位且副檔名放行才是真() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    let pdf = real_file(d.path(), "a.pdf");
    let html = real_file(d.path(), "b.html");
    let gone = real_file(d.path(), "c.txt");
    for (n, p) in [(1, &pdf), (2, &html), (3, &gone)] {
        record_path(&file, &id(n), p, NOW, &|_| {}).unwrap();
    }
    std::fs::remove_file(&gone).unwrap();
    let want = vec![here(1), SavedState { id: id(2), state: State::Here, can_open: false, uri: None }, SavedState { id: id(3), state: State::Moved, can_open: false, uri: None }];
    assert_eq!(saved_states(&file, &[id(1), id(2), id(3)], &|_| {}), want, "在原位且放行才可開；在原位但不放行只能開資料夾；不在就都不行");
}

#[test]
fn 查不準的與搬走的不給開檔案_就算副檔名放行() {
    let tmp = std::env::temp_dir();
    let mk = |n: usize, leaf: &str| Entry { path: Some(tmp.join(leaf).display().to_string()), ..ent(n, NOW) };
    let gate = Gate::new();
    let blocked = gate.exists_fn(Arc::new(Mutex::new(vec![])));
    let exists: Exists = Arc::new(move |p: &Path| !p.to_string_lossy().contains("gone") && blocked(p));
    let es = vec![mk(1, "ok-1.pdf"), mk(2, "gone-2.pdf"), mk(3, "hang-3.pdf")];
    let r = check_exists_with(&es, exists, marks(false), Duration::from_millis(300), &|_| {});
    gate.open();
    assert_eq!((r[0].state, r[0].can_open), (State::Here, true));
    assert_eq!((r[1].state, r[1].can_open), (State::Moved, false), "搬走了：不給開檔案");
    assert_eq!((r[2].state, r[2].can_open), (State::Unknown, false), "查不準：不給開檔案");
}

// ---------- 開啟檔案：只給原位的一般檔案 ----------

const NO_OPEN: &str = "[saved:no_open] 這種檔案不能直接開啟，請改按「開啟資料夾」";

/// 建一個真檔案並記進表；回（記錄檔, 存檔路徑）。編號是 id(1)
fn saved_file(d: &Path, rel: &str) -> (PathBuf, PathBuf) {
    let file = table_path(d).unwrap();
    let saved = real_file(d, rel);
    record_path(&file, &id(1), &saved, NOW, &|_| {}).unwrap();
    (file, saved)
}

/// 開檔案用的假檢查：記下被問過幾次，並一律回 answer
fn counting(hits: &Arc<AtomicUsize>, answer: bool) -> Exists {
    let hits = hits.clone();
    Arc::new(move |_: &Path| {
        hits.fetch_add(1, Ordering::SeqCst);
        answer
    })
}

/// 錯誤字串是給人看的：不含暫存資料夾的路徑、記錄檔名、檔案名稱
fn plain(e: &str, d: &Path) {
    let tmp = d.to_string_lossy().to_string();
    for bad in [tmp.as_str(), "saved-locations", ".pdf", ".exe", "報告"] {
        assert!(!e.contains(bad), "畫面上不放路徑與檔名（{bad}）：{e}");
    }
}

#[test]
fn 開啟檔案給的是檔案本身的完整路徑_不是上一層() {
    let d = tempfile::tempdir().unwrap();
    let (file, saved) = saved_file(d.path(), "out/b/報告.pdf");
    let s = RefCell::new(vec![]);
    assert_eq!(open_target(&file, &id(1), &pusher(&s)).unwrap(), saved);
    assert_eq!(open_target(&file, &id(1).to_uppercase(), &pusher(&s)).unwrap(), saved, "編號不分大小寫");
    assert!(s.borrow().is_empty());
    let seen = Arc::new(Mutex::new(vec![]));
    let probe = seen.clone();
    let spy: Exists = Arc::new(move |p: &Path| {
        probe.lock().unwrap().push(p.to_path_buf());
        true
    });
    assert_eq!(open_target_with(&file, &id(1), spy, marks(false), Duration::from_secs(1), &|_| {}).unwrap(), saved);
    assert_eq!(*seen.lock().unwrap(), vec![saved], "查的就是記錄的那個完整路徑");
}

#[test]
fn 副檔名不在放行清單_不開_連檔案都不查() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    for ext in ["exe", "bat", "lnk", "html", "svg", "docm", "ps1", "msi"] {
        let saved = d.path().join(format!("a.{ext}")); // 不必真的建檔：不放行的連查都不該查
        record_path(&file, &id(1), &saved, NOW, &|_| {}).unwrap();
        let (hits, s) = (Arc::new(AtomicUsize::new(0)), RefCell::new(vec![]));
        let e = open_target_with(&file, &id(1), counting(&hits, true), marks(true), Duration::from_secs(1), &pusher(&s)).unwrap_err();
        assert_eq!(e, NO_OPEN, "{ext}");
        plain(&e, d.path());
        assert_eq!(hits.load(Ordering::SeqCst), 0, "{ext}：不放行的連檔案在不在都不能去查");
        assert_eq!(s.borrow().len(), 1, "{ext}：原因要寫 log：{:?}", s.borrow());
    }
}

#[test]
fn 記錄被改成相對路徑_不開_留log() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    std::fs::write(&file, format!(r#"{{"entries":[{{"id":"{}","path":"a.pdf","at":{NOW}}}]}}"#, id(1))).unwrap();
    std::fs::write(d.path().join("a.pdf"), "x").unwrap();
    let (hits, s) = (Arc::new(AtomicUsize::new(0)), RefCell::new(vec![]));
    let e = open_target_with(&file, &id(1), counting(&hits, true), marks(true), Duration::from_secs(1), &pusher(&s)).unwrap_err();
    assert_eq!(e, "[saved:gone] 找不到這個檔案，可能已被移動或刪除", "相對路徑會依目前資料夾解讀，不能開");
    assert_eq!((hits.load(Ordering::SeqCst), s.borrow().len()), (0, 1), "不查檔案、原因留 log");
}

#[test]
fn 記的路徑現在是資料夾_開不了() {
    let d = tempfile::tempdir().unwrap();
    let dir = d.path().join("out/folder.pdf");
    std::fs::create_dir_all(&dir).unwrap();
    let file = table_path(d.path()).unwrap();
    record_path(&file, &id(1), &dir, NOW, &|_| {}).unwrap();
    assert!(dir.exists(), "只問「在不在」會放它過去");
    let e = open_target(&file, &id(1), &|_| {}).unwrap_err();
    assert_eq!(e, "[saved:gone] 找不到這個檔案，可能已被移動或刪除");
    plain(&e, d.path());
}

fn make_link(target: &Path, link: &Path) -> bool {
    #[cfg(windows)]
    return std::os::windows::fs::symlink_file(target, link).is_ok();
    #[cfg(unix)]
    return std::os::unix::fs::symlink(target, link).is_ok();
    #[cfg(not(any(windows, unix)))]
    return false;
}

#[test]
fn 記的路徑是連結_開不了_建不了連結的環境跳過() {
    let d = tempfile::tempdir().unwrap();
    let real = real_file(d.path(), "real.pdf");
    let link = d.path().join("link.pdf");
    if !make_link(&real, &link) {
        eprintln!("跳過：這個環境建不了連結（Windows 要開發人員模式或系統管理員權限）");
        return;
    }
    assert!(link.exists(), "連結指到真檔案，跟著連結查會說「在」");
    let file = table_path(d.path()).unwrap();
    record_path(&file, &id(1), &link, NOW, &|_| {}).unwrap();
    let e = open_target(&file, &id(1), &|_| {}).unwrap_err();
    assert_eq!(e, "[saved:gone] 找不到這個檔案，可能已被移動或刪除", "不跟連結：連結不算一般檔案");
    record_path(&file, &id(1), &real, NOW, &|_| {}).unwrap();
    assert_eq!(open_target(&file, &id(1), &|_| {}).unwrap(), real, "對照：真檔案本身可以開");
}

#[test]
fn 檔案不在原位_開不了_搬回來又可以() {
    let d = tempfile::tempdir().unwrap();
    let (file, saved) = saved_file(d.path(), "out/a.pdf");
    let away = d.path().join("別處.pdf");
    std::fs::rename(&saved, &away).unwrap();
    let e = open_target(&file, &id(1), &|_| {}).unwrap_err();
    assert_eq!(e, "[saved:gone] 找不到這個檔案，可能已被移動或刪除");
    plain(&e, d.path());
    std::fs::rename(&away, &saved).unwrap();
    assert_eq!(open_target(&file, &id(1), &|_| {}).unwrap(), saved);
}

#[test]
fn 檔案卡住查不準_回稍後再試_不等太久() {
    let d = tempfile::tempdir().unwrap();
    let (file, _) = saved_file(d.path(), "hang/a.pdf");
    let gate = Gate::new();
    let t0 = Instant::now();
    let e = open_target_with(&file, &id(1), gate.exists_fn(Arc::new(Mutex::new(vec![]))), marks(false), Duration::from_millis(200), &|_| {}).unwrap_err();
    let spent = t0.elapsed();
    gate.open();
    assert_eq!(e, "[saved:unsure] 暫時查不到這個檔案，請稍後再試");
    assert!(spent < Duration::from_millis(1500), "只等總時限，不被卡住的檢查拖著：{spent:?}");
}

#[test]
fn 沒存過_編號壞_手機的顯示文字_都不能開() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    record_label(&file, &id(2), "下載/ASN/報告.pdf", None, NOW, &|_| {}).unwrap();
    for bad in [id(1), "../../x".to_string(), "".to_string(), id(2)] {
        let e = open_target(&file, &bad, &|_| {}).unwrap_err();
        assert!(e == "[saved:never_saved] 還沒有存過這個檔案" || e == "[saved:gone] 找不到這個檔案，可能已被移動或刪除", "{bad:?}：{e}");
        plain(&e, d.path());
    }
    assert_eq!(open_target(&file, &id(1), &|_| {}).unwrap_err(), "[saved:never_saved] 還沒有存過這個檔案");
    assert_eq!(open_target(&file, &id(2), &|_| {}).unwrap_err(), "[saved:gone] 找不到這個檔案，可能已被移動或刪除", "顯示用文字絕不拿來開任何東西");
}

#[test]
fn 正式的檢查只認一般檔案() {
    let d = tempfile::tempdir().unwrap();
    let f = real_file(d.path(), "a.pdf");
    assert!(is_regular_file(&f));
    assert!(!is_regular_file(d.path()), "資料夾不是一般檔案");
    assert!(!is_regular_file(&d.path().join("不存在.pdf")));
}

#[path = "mark_tests.rs"]
mod mark_tests;
