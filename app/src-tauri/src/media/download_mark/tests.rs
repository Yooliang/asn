//! 標記為網路下載的單元測試：標記內容、備用資料流路徑、讀寫（只有 Windows 真的讀寫）、判讀規則、`mark_after_save` 不會讓存檔失敗。
//! 判讀規則（`zone_is_downloaded`）是純函式，每個作業系統都跑；真的讀寫備用資料流的測試只在 Windows 編。
use super::*;
use std::cell::RefCell;

/// 暫存資料夾裡建一個內容是 x 的檔
fn plain_file(d: &Path, leaf: &str) -> PathBuf {
    let p = d.join(leaf);
    std::fs::write(&p, b"x").unwrap();
    p
}

/// 這台機器上的完整路徑（暫存資料夾底下、不必真的存在）
fn some_abs(leaf: &str) -> PathBuf {
    std::env::temp_dir().join(leaf)
}

/// 收集 log 的小工具：回傳的函式把每一行存進傳進來的清單
fn lines_into(s: &RefCell<Vec<String>>) -> impl Fn(&str) + '_ {
    move |m| s.borrow_mut().push(m.to_string())
}

/// log 裡不能有路徑：沒有暫存資料夾的完整路徑（含家目錄名）、沒有資料夾名與檔名、沒有路徑分隔字元（#2809）
#[cfg(windows)]
fn assert_no_path(lines: &[String], dir: &Path) {
    let full = dir.to_string_lossy().to_string();
    let leaf = dir.file_name().unwrap().to_string_lossy().to_string();
    for l in lines {
        assert!(!l.contains(&full) && !l.contains(&leaf), "log 不能有資料夾路徑：{l}");
        assert!(!l.contains("不存在") && !l.contains("沒有這個資料夾") && !l.contains("相對路徑") && !l.contains("Users"), "log 不能有檔名、資料夾名或家目錄名：{l}");
        assert!(!l.contains('\\') && !l.contains('/'), "log 不能有路徑分隔字元：{l}");
    }
}

// ---------- 標記內容與備用資料流的路徑 ----------

#[test]
fn 標記內容與瀏覽器下載的一模一樣_純ascii_沒有bom_不帶網址() {
    assert_eq!(MARK_BODY, "[ZoneTransfer]\r\nZoneId=3\r\n");
    assert!(MARK_BODY.is_ascii(), "純 ASCII，沒有 BOM");
    assert!(!MARK_BODY.contains("Url"), "不加 HostUrl、ReferrerUrl：存檔位置與寄件人網址都不寫進標記");
    assert!(MARK_BODY.len() < READ_MAX);
}

#[test]
fn 備用資料流的路徑是完整路徑接上固定後綴() {
    let f = some_abs("報告.docx");
    let s = stream_path(&f).unwrap();
    assert_eq!(s.to_str().unwrap(), format!("{}:Zone.Identifier", f.to_str().unwrap()));
    assert_eq!(s.parent(), f.parent(), "還在同一個資料夾，只是檔名多了後綴");
}

#[test]
fn 相對路徑與空路徑組不出來() {
    for rel in ["a.docx", "dir/a.docx", "./a.docx", ""] {
        assert!(stream_path(Path::new(rel)).is_none(), "{rel:?} 是相對路徑");
    }
    #[cfg(windows)]
    for rel in [r"\a.docx", "C:a.docx"] {
        assert!(stream_path(Path::new(rel)).is_none(), "{rel:?} 在 Windows 上也不是完整路徑");
    }
}

#[test]
fn 不是有效文字的路徑組不出來() {
    #[cfg(windows)]
    let bad = {
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let mut w: Vec<u16> = std::env::temp_dir().as_os_str().encode_wide().collect();
        w.push(0xD800); // 單獨的高代理：不是有效的 UTF-16
        PathBuf::from(std::ffi::OsString::from_wide(&w))
    };
    #[cfg(unix)]
    let bad = {
        use std::os::unix::ffi::OsStrExt;
        PathBuf::from(std::ffi::OsStr::from_bytes(b"/tmp/\xff.docx"))
    };
    assert!(stream_path(&bad).is_none());
}

// ---------- 判讀：只有 ZoneId=3、4 才算「有標記」（純函式，每個作業系統都跑）----------

#[test]
fn 區域三與四算有標記_換行與空白與大小寫都容許() {
    for body in [
        "[ZoneTransfer]\r\nZoneId=3\r\n",
        "[ZoneTransfer]\nZoneId=3\n",
        "[ZoneTransfer]\r\nZoneId=4\r\n",
        "[ZoneTransfer]\nZoneId=4",
        "[ZoneTransfer]\r\n  ZoneId = 3  \r\n",
        "  [ZoneTransfer]  \r\n\tzoneid=3\r\n",
        "[zonetransfer]\r\nZONEID=4\r\n",
        "[ZoneTransfer]\r\nReferrerUrl=https://a.example/\r\nZoneId=3\r\nHostUrl=https://b.example/\r\n",
        "[ZoneTransfer]\r\nHostUrl=https://例.example/路徑\r\nZoneId=3\r\n",
        "[Other]\r\nZoneId=1\r\n[ZoneTransfer]\r\nZoneId=3\r\n",
        "\r\n\r\n[ZoneTransfer]\r\n\r\nZoneId=3\r\n",
    ] {
        assert!(zone_is_downloaded(body.as_bytes()), "{body:?} 應該算有標記");
    }
    assert!(zone_is_downloaded(MARK_BODY.as_bytes()), "自己寫的內容當然算");
}

#[test]
fn 區域零一二與其他的值不算有標記() {
    for body in [
        "[ZoneTransfer]\r\nZoneId=0\r\n",
        "[ZoneTransfer]\r\nZoneId=1\r\n",
        "[ZoneTransfer]\r\nZoneId=2\r\n",
        "[ZoneTransfer]\r\nZoneId=5\r\n",
        "[ZoneTransfer]\r\nZoneId=30\r\n",
        "[ZoneTransfer]\r\nZoneId=33\r\n",
        "[ZoneTransfer]\r\nZoneId=34\r\n",
        "[ZoneTransfer]\r\nZoneId=3x\r\n",
        "[ZoneTransfer]\r\nZoneId=3 3\r\n",
        "[ZoneTransfer]\r\nZoneId=3;註解\r\n",
        "[ZoneTransfer]\r\nZoneId=-3\r\n",
        "[ZoneTransfer]\r\nZoneId=+3\r\n",
        "[ZoneTransfer]\r\nZoneId=03\r\n",
        "[ZoneTransfer]\r\nZoneId=0x3\r\n",
        "[ZoneTransfer]\r\nZoneId=\r\n",
        "[ZoneTransfer]\r\nZoneId\r\n",
        "[ZoneTransfer]\r\nZone Id=3\r\n",
        "[ZoneTransfer]\r\nXZoneId=3\r\n",
        "[ZoneTransfer]\r\n;ZoneId=3\r\n",
        "[ZoneTransfer]\r\nHostUrl=ZoneId=3\r\n",
    ] {
        assert!(!zone_is_downloaded(body.as_bytes()), "{body:?} 不該算有標記");
    }
}

#[test]
fn 區段外的與換了別的區段之後的區域欄位不算() {
    for body in [
        "ZoneId=3",
        "ZoneId=3\r\n",
        "ZoneId=3\r\n[ZoneTransfer]\r\nHostUrl=https://a.example/\r\n",
        "[Other]\r\nZoneId=3\r\n",
        "[ZoneTransfer]\r\nHostUrl=https://a.example/\r\n[Other]\r\nZoneId=3\r\n",
        "[ZoneTransfer]\r\n[Other]\r\nZoneId=3\r\n",
        "[ZoneTransfer2]\r\nZoneId=3\r\n",
        "[ ZoneTransfer ]\r\nZoneId=3\r\n",
        "[ZoneTransfer\r\nZoneId=3\r\n",
        "ZoneTransfer]\r\nZoneId=3\r\n",
        "[]\r\nZoneId=3\r\n",
        "[",
        "]",
    ] {
        assert!(!zone_is_downloaded(body.as_bytes()), "{body:?} 不該算有標記");
    }
}

#[test]
fn 空的與亂碼與有bom的不算有標記() {
    assert!(!zone_is_downloaded(b""));
    assert!(!zone_is_downloaded(b"\r\n\r\n"));
    assert!(!zone_is_downloaded("隨便一段文字，沒有那個欄位".as_bytes()));
    assert!(!zone_is_downloaded(&[0xff, 0xfe, 0x00, 0x01, 0x80, 0x81]));
    let utf16: Vec<u8> = "[ZoneTransfer]\r\nZoneId=3\r\n".encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    assert!(!zone_is_downloaded(&utf16), "看不懂的編碼保守當作沒有");
    let with_bom = |bom: &[u8]| [bom, MARK_BODY.as_bytes()].concat();
    for bom in [&[0xEF, 0xBB, 0xBF][..], &[0xFF, 0xFE], &[0xFE, 0xFF]] {
        assert!(!zone_is_downloaded(&with_bom(bom)), "有 BOM 一律不認：{bom:?}");
        let bom_then_blank_line = [bom, b"\r\n", MARK_BODY.as_bytes()].concat(); // BOM 單獨佔一行：不靠區段判讀擋下，要靠 BOM 檢查
        assert!(!zone_is_downloaded(&bom_then_blank_line), "BOM 後面接空行也不認：{bom:?}");
    }
    assert!(zone_is_downloaded(&with_bom(&[])), "對照：同樣的內容沒有 BOM 就算");
}

#[test]
fn 第一個區域欄位說了算() {
    assert!(!zone_is_downloaded(b"[ZoneTransfer]\r\nZoneId=2\r\nZoneId=3\r\n"), "第一個是 2：不算");
    assert!(zone_is_downloaded(b"[ZoneTransfer]\r\nZoneId=3\r\nZoneId=2\r\n"), "第一個是 3：算");
    assert!(!zone_is_downloaded(b"[Other]\r\nZoneId=3\r\n[ZoneTransfer]\r\nZoneId=2\r\n"), "別的區段裡的不算數，算數的第一個是 2");
}

#[test]
fn 只讀前四千零九十六位元組_超過之後才出現的不算() {
    assert_eq!(READ_MAX, 4096);
    let late = format!("[ZoneTransfer]\r\n{}\r\nZoneId=3\r\n", "a".repeat(READ_MAX));
    assert!(!zone_is_downloaded(late.as_bytes()), "欄位在 4096 位元組之後才出現");
    let early = format!("{MARK_BODY}{}", "a".repeat(5000));
    assert!(zone_is_downloaded(early.as_bytes()), "欄位在前面、後面還有一大段：照算");
    let exact = format!("{MARK_BODY}{}", "a".repeat(READ_MAX - MARK_BODY.len()));
    assert_eq!(exact.len(), READ_MAX);
    assert!(zone_is_downloaded(exact.as_bytes()), "剛好 4096 位元組沒有被截");
}

#[test]
fn 被截斷的那一行不算_不會把三十四讀成三() {
    // 「ZoneId=3」剛好結束在第 4096 個位元組，後面其實還有一個 4（真正的值是 34）
    let head = "[ZoneTransfer]\n";
    let cut = format!("{head}{}\nZoneId=34", "a".repeat(READ_MAX - head.len() - 9));
    assert_eq!(cut.len(), READ_MAX + 1);
    assert!(!zone_is_downloaded(cut.as_bytes()), "被截斷的行不能當成完整的一行");
    let whole = format!("{head}{}\nZoneId=3", "a".repeat(READ_MAX - head.len() - 9));
    assert_eq!(whole.len(), READ_MAX, "同樣的內容不被截就算");
    assert!(zone_is_downloaded(whole.as_bytes()));
}

// ---------- 讀不到：任何作業系統都是「沒有標記」----------

#[test]
fn 檔案不存在_沒有標記() {
    assert!(!has_mark(&some_abs("download-mark-not-here.docx")));
    assert!(!has_mark(Path::new("相對路徑.docx")));
}

#[test]
fn 沒有備用資料流的檔_沒有標記() {
    let d = tempfile::tempdir().unwrap();
    let f = plain_file(d.path(), "a.docx");
    assert!(!has_mark(&f), "只存在不夠，要有標記才算");
    assert!(!has_mark(d.path()), "資料夾不是");
}

// ---------- 真的讀寫備用資料流（只有 Windows）----------

#[cfg(windows)]
fn marked_with(d: &Path, body: &[u8]) -> PathBuf {
    let f = plain_file(d, "a.docx");
    std::fs::write(stream_path(&f).unwrap(), body).unwrap();
    f
}

#[cfg(windows)]
#[test]
fn 寫出來的標記內容逐字相同_檔案本身沒變() {
    let d = tempfile::tempdir().unwrap();
    let f = plain_file(d.path(), "報告.docx");
    write_mark(&f).unwrap();
    assert_eq!(std::fs::read(stream_path(&f).unwrap()).unwrap(), MARK_BODY.as_bytes(), "與瀏覽器下載的內容逐字相同");
    assert_eq!(std::fs::read(&f).unwrap(), b"x", "檔案本身的內容不動");
    assert!(has_mark(&f));
    assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 1, "資料夾裡沒有多出別的檔");
}

#[cfg(windows)]
#[test]
fn 寫兩次還是一份標記() {
    let d = tempfile::tempdir().unwrap();
    let f = plain_file(d.path(), "a.zip");
    write_mark(&f).unwrap();
    write_mark(&f).unwrap();
    assert_eq!(std::fs::read(stream_path(&f).unwrap()).unwrap(), MARK_BODY.as_bytes());
}

#[cfg(windows)]
#[test]
fn 換掉別的程式寫的舊標記() {
    let d = tempfile::tempdir().unwrap();
    let f = marked_with(d.path(), b"[ZoneTransfer]\r\nZoneId=2\r\nHostUrl=https://a.example/some/very/long/path\r\n");
    assert!(!has_mark(&f), "區域 2 不算");
    write_mark(&f).unwrap();
    assert_eq!(std::fs::read(stream_path(&f).unwrap()).unwrap(), MARK_BODY.as_bytes(), "整份換成標準內容、沒有留尾巴");
    assert!(has_mark(&f));
}

#[cfg(windows)]
#[test]
fn 檔案不在_寫不了_也不會把空檔案建出來() {
    let d = tempfile::tempdir().unwrap();
    let missing = d.path().join("不存在.docx");
    let e = write_mark(&missing).unwrap_err();
    assert!(!e.is_empty());
    assert!(!missing.exists(), "對不存在的檔寫備用資料流，系統會憑空建出主檔：不能發生");
    assert!(!stream_path(&missing).unwrap().exists(), "流也沒有被建出來");
    assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 0, "資料夾裡沒有多出任何檔");
}

#[cfg(windows)]
#[test]
fn 標記被拿掉_主檔還在_就是沒有標記() {
    let d = tempfile::tempdir().unwrap();
    let f = plain_file(d.path(), "a.docx");
    write_mark(&f).unwrap();
    assert!(has_mark(&f));
    std::fs::remove_file(stream_path(&f).unwrap()).unwrap(); // 只刪流，主檔還在
    assert!(f.exists(), "主檔還在");
    assert!(!has_mark(&f), "標記被拿掉了：不算有標記");
}

#[cfg(windows)]
#[test]
fn 覆寫主檔之後重新標記_就又有標記() {
    let d = tempfile::tempdir().unwrap();
    let f = plain_file(d.path(), "a.docx");
    write_mark(&f).unwrap();
    std::fs::write(&f, b"overwritten").unwrap(); // 同一個路徑再存一次，內容整個換掉
    eprintln!("覆寫主檔之後、重新標記之前，舊標記還在嗎：{}", has_mark(&f)); // 依系統而定，不拿來斷言
    write_mark(&f).unwrap(); // 覆蓋存檔之後 save_as 會再補一次
    assert!(has_mark(&f), "不論舊標記有沒有留下，重新標記之後一定有");
    assert_eq!(std::fs::read(stream_path(&f).unwrap()).unwrap(), MARK_BODY.as_bytes());
    assert_eq!(std::fs::read(&f).unwrap(), b"overwritten", "主檔內容不動");
}

#[cfg(windows)]
#[test]
fn 唯讀的檔寫不了標記_只留一行log_不當掉_不多出檔() {
    let d = tempfile::tempdir().unwrap();
    let f = plain_file(d.path(), "a.docx");
    let mut perm = std::fs::metadata(&f).unwrap().permissions();
    perm.set_readonly(true);
    std::fs::set_permissions(&f, perm).unwrap();
    let s = RefCell::new(vec![]);
    mark_after_save(&f, &lines_into(&s));
    let marked = has_mark(&f);
    let mut perm = std::fs::metadata(&f).unwrap().permissions();
    #[allow(clippy::permissions_set_readonly_false)]
    perm.set_readonly(false); // 還原，暫存資料夾才刪得掉
    std::fs::set_permissions(&f, perm).unwrap();
    assert!(!marked, "唯讀的檔寫不進流");
    assert_eq!(s.borrow().len(), 1, "寫不進去留一行 log：{:?}", s.borrow());
    assert_no_path(&s.borrow(), d.path());
    assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 1, "沒有多出檔");
    assert_eq!(std::fs::read(&f).unwrap(), b"x");
}

#[cfg(windows)]
#[test]
fn 資料夾不存在或路徑是資料夾_寫不了() {
    let d = tempfile::tempdir().unwrap();
    assert!(write_mark(&d.path().join("沒有這個資料夾").join("a.docx")).is_err());
    assert!(write_mark(d.path()).is_err(), "資料夾不是一般檔案");
    assert!(write_mark(Path::new("相對路徑.docx")).is_err());
}

#[cfg(windows)]
#[test]
fn 真的讀寫之後的判讀與純函式一致() {
    let d = tempfile::tempdir().unwrap();
    for (body, want) in [("[ZoneTransfer]\r\nZoneId=3\r\n", true), ("[ZoneTransfer]\nZoneId=4\n", true), ("[ZoneTransfer]\r\nZoneId=0\r\n", false), ("", false), ("亂碼", false)] {
        let f = marked_with(d.path(), body.as_bytes());
        assert_eq!(has_mark(&f), want, "{body:?}");
    }
    let late = marked_with(d.path(), format!("{}\r\nZoneId=3\r\n", "a".repeat(READ_MAX)).as_bytes());
    assert!(!has_mark(&late), "4096 位元組之後才出現：不算");
}

// ---------- 非 Windows：什麼都不做、一律沒有標記 ----------

#[cfg(not(windows))]
#[test]
fn 非windows_不寫不讀_就算有檔名長得像標記的一般檔案() {
    let d = tempfile::tempdir().unwrap();
    let f = plain_file(d.path(), "a.docx");
    write_mark(&f).unwrap();
    assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 1, "什麼都沒寫");
    assert!(!has_mark(&f));
    let lookalike = d.path().join(format!("a.docx{}", ":Zone.Identifier")); // Linux 的檔名可以有冒號：這只是個一般檔案
    std::fs::write(&lookalike, MARK_BODY).unwrap();
    assert!(!has_mark(&f), "非 Windows 沒有標記可言：長得像也不算");
    assert!(write_mark(Path::new("相對路徑.docx")).is_ok() && write_mark(&d.path().join("不存在.docx")).is_ok(), "非 Windows 一律什麼都不做");
}

// ---------- 存檔後補標記：永遠不會讓存檔失敗 ----------

// log 只說「是哪一類檔」：副檔名。路徑與檔名都可能是個人資訊（#2809），純函式，每個作業系統都跑
#[test]
fn log用的字_只留英數副檔名_路徑與檔名一個字都不出現() {
    for (leaf, want) in [("a.docx", ".docx"), ("b.XLSX", ".xlsx"), ("c.tar.gz", ".gz"), ("王小明的十二月電費單.docx", ".docx")] {
        assert_eq!(ext_label(Path::new(leaf)), want, "{leaf}");
    }
    let home = Path::new(r"C:\Users\王小明\Documents\十二月電費單.xlsx");
    let from_home = ext_label(home);
    assert!(!from_home.contains("王小明") && !from_home.contains("Users") && !from_home.contains("十二月") && !from_home.contains('\\'), "完整路徑只剩副檔名：{from_home}");
    assert_eq!(ext_label(Path::new("noext")), "沒有副檔名");
    assert_eq!(ext_label(Path::new(".docx")), "沒有副檔名", "只有點開頭的隱藏檔名沒有副檔名");
    for odd in ["合約.文件", "a.verylongext", "a.d ocx", "a.王小明"] {
        assert_eq!(ext_label(Path::new(odd)), "副檔名不明", "奇怪的副檔名不原樣進 log：{odd}");
    }
}

#[test]
fn 補標記沒有回傳值_寫不進去只留一行白話_不當掉() {
    let d = tempfile::tempdir().unwrap();
    let s = RefCell::new(vec![]);
    let _: fn(&Path, &dyn Fn(&str)) = mark_after_save; // 簽章釘死：回傳型別是 ()，沒有 Result 可以往上傳，存檔不可能因此失敗
    mark_after_save(&d.path().join("不存在.docx"), &lines_into(&s));
    mark_after_save(&d.path().join("沒有這個資料夾").join("a.docx"), &lines_into(&s));
    mark_after_save(Path::new("相對路徑.docx"), &lines_into(&s));
    mark_after_save(d.path(), &lines_into(&s));
    #[cfg(windows)]
    {
        let lines = s.borrow().clone();
        assert_eq!(lines.len(), 4, "每個寫不進去的都留一行：{lines:?}");
        assert!(lines.iter().all(|l| l.contains("標記") && l.contains("存檔本身已經成功")), "白話說明：{lines:?}");
        assert!(lines[0].contains(".docx"), "log 要看得出是哪一類檔（副檔名）：{}", lines[0]);
        assert_no_path(&lines, d.path());
        assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 0, "沒有憑空建出任何檔");
    }
    #[cfg(not(windows))]
    assert!(s.borrow().is_empty(), "非 Windows 什麼都不做，也就沒有失敗可記");
}

#[cfg(windows)]
#[test]
fn 補標記成功_不留log_檔案就有標記() {
    let d = tempfile::tempdir().unwrap();
    let f = plain_file(d.path(), "a.xlsx");
    let s = RefCell::new(vec![]);
    mark_after_save(&f, &lines_into(&s));
    assert!(s.borrow().is_empty(), "成功不寫 log：{:?}", s.borrow());
    assert!(has_mark(&f));
}

#[cfg(not(windows))]
#[test]
fn 補標記在非windows_什麼都不寫() {
    let d = tempfile::tempdir().unwrap();
    let f = plain_file(d.path(), "a.xlsx");
    let s = RefCell::new(vec![]);
    mark_after_save(&f, &lines_into(&s));
    assert!(s.borrow().is_empty());
    assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 1);
    assert!(!has_mark(&f));
}
