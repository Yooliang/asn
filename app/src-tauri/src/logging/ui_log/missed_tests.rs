//! #3201 第 2 點：ui.log 寫不進去的記錄不能無聲消失——累計漏掉的行數，下一次寫成功時先補一行「過去 N 行記錄寫入失敗」。
//! 「寫不進去」用「ui.log 的位置被一個資料夾占住」做出來：開檔附加一定失敗（Windows 拒絕存取、Linux 是資料夾），
//! 不靠權限設定，各系統一樣；每支測試各用各的暫存資料夾（失敗計數依資料夾分開記，互不影響）。
use super::*;
use std::sync::atomic::{AtomicU32, Ordering};

fn fresh(tag: &str) -> PathBuf {
    static N: AtomicU32 = AtomicU32::new(0);
    let d = std::env::temp_dir().join(format!("asn-uilog-missed-{tag}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn block(dir: &Path) {
    std::fs::create_dir(path(dir)).unwrap();
}

fn unblock(dir: &Path) {
    std::fs::remove_dir(path(dir)).unwrap();
}

fn text(dir: &Path) -> String {
    std::fs::read_to_string(path(dir)).unwrap()
}

fn s(x: &str) -> String {
    x.to_string()
}

#[test]
fn 寫不進去的行數累計_下次寫成功先補一行_回傳的行數不含補的那一行() {
    let d = fresh("basic");
    block(&d);
    assert!(append(&d, &[s("一"), s("二")]).is_err());
    assert!(append(&d, &[s("三")]).is_err());
    unblock(&d);
    assert_eq!(append(&d, &[s("四")]), Ok(1), "回傳的是這一批寫進去的行數");
    let t = text(&d);
    let rows: Vec<&str> = t.lines().collect();
    assert_eq!(rows.len(), 2, "補的一行加這一批：{t}");
    assert!(rows[0].contains(" warn [ASN] 過去 3 行記錄寫入失敗"), "前兩批共 3 行：{t}");
    assert!(rows[0].contains("最近一次原因：") && !rows[0].contains("原因：）"), "原因不能是空的：{t}");
    assert_eq!(rows[1], "四", "{t}");
}

#[test]
fn 補過一次就清掉_之後的寫入不再重複補() {
    let d = fresh("once");
    block(&d);
    assert!(append(&d, &[s("一")]).is_err());
    unblock(&d);
    assert_eq!(append(&d, &[s("二")]), Ok(1));
    assert_eq!(append(&d, &[s("三")]), Ok(1));
    let t = text(&d);
    assert_eq!(t.matches("寫入失敗").count(), 1, "只補一次：{t}");
    assert!(t.ends_with("二\n三\n"), "{t}");
}

#[test]
fn 沒漏過就什麼都不多寫() {
    let d = fresh("clean");
    assert_eq!(append(&d, &[s("甲"), s("乙")]), Ok(2));
    assert_eq!(text(&d), "甲\n乙\n");
}

#[test]
fn 補行跟這一批在同一次寫入_寫不進去就連它一起留到下次_行數接著算() {
    let d = fresh("again");
    block(&d);
    assert!(append(&d, &[s("一")]).is_err());
    // 補行的那次寫入也失敗（仍被占住）：計數不能被清掉，還要把這一批也算進去
    assert!(append(&d, &[s("二"), s("三")]).is_err());
    unblock(&d);
    assert_eq!(append(&d, &[s("四")]), Ok(1));
    let t = text(&d);
    assert!(t.contains("過去 3 行記錄寫入失敗"), "{t}");
}

#[test]
fn 空資料夾與空白行不算寫入失敗() {
    // 還沒有節點金鑰時工作資料夾是空路徑（#859）、整批都是空白：本來就不寫，不能算成漏掉
    assert_eq!(append(Path::new(""), &[s("x")]), Ok(0));
    let d = fresh("empty");
    assert_eq!(append(&d, &[s("   "), s("\n")]), Ok(0));
    assert_eq!(append(&d, &[s("丙")]), Ok(1));
    assert_eq!(text(&d), "丙\n", "沒有失敗過就不能冒出補行");
}

#[test]
fn 沒有要寫的內容時_就算漏過也不單獨寫補行_也不憑空建出_ui_log() {
    // 開機先看資料夾有沒有 ui.log 來判斷是不是第一次執行（shell/first_run.rs）：補行只能跟著真的記錄一起寫
    let d = fresh("norows");
    block(&d);
    assert!(append(&d, &[s("一")]).is_err());
    unblock(&d);
    assert_eq!(append(&d, &[]), Ok(0));
    assert!(!path(&d).exists(), "沒有要寫的記錄，不能因為補行建出 ui.log");
    assert_eq!(append(&d, &[s("二")]), Ok(1));
    assert!(text(&d).contains("過去 1 行記錄寫入失敗"));
}

#[test]
fn 失敗計數依資料夾分開_一個資料夾的失敗不會補到另一個的記錄() {
    let (a, b) = (fresh("dir-a"), fresh("dir-b"));
    block(&a);
    assert!(append(&a, &[s("一")]).is_err());
    assert_eq!(append(&b, &[s("乙")]), Ok(1));
    assert_eq!(text(&b), "乙\n", "b 沒失敗過");
    unblock(&a);
    assert_eq!(append(&a, &[s("二")]), Ok(1));
    assert!(text(&a).contains("過去 1 行記錄寫入失敗"));
}

#[test]
fn 補的那一行的格式_跟其他記錄同一種_查記錄的人與送記錄的篩選都認得() {
    let l = missed_line(0, 3, "拒絕存取");
    assert_eq!(l, "1970-01-01T00:00:00Z warn [ASN] 過去 3 行記錄寫入失敗（最近一次原因：拒絕存取）");
    assert_eq!(clean_line(&l).as_deref(), Some(l.as_str()), "單行、不含控制字元、沒超過一行的長度上限");
}

#[test]
fn 意外關閉通知的刪檔失敗那一行_照常進_ui_log_不受補行影響() {
    // crash_notice::boot 的 drop_file：刪不掉記一行，正式接線是 |l| ui_log::log_info(&exit_log_dir, l)（lib.rs）
    let (wd, gd, exe) = (fresh("cn-work"), fresh("cn-guard"), fresh("cn-exe"));
    // 「安裝完成的記號」換成有內容的資料夾：remove_file 回的錯不是「不存在」，一定走「刪不掉」那條
    std::fs::create_dir_all(exe.join(crate::guard::crash_notice::INSTALLED_FILE).join("x")).unwrap();
    crate::guard::crash_notice::boot(&gd, 1, false, Some(&exe), 1_000_000_000_000, |l| log_info(&wd, l));
    let t = text(&wd);
    assert!(t.contains("安裝完成的記號刪不掉"), "{t}");
    assert!(!t.contains("寫入失敗"), "沒失敗過就沒有補行：{t}");
}

#[test]
fn 意外關閉通知的記錄在_ui_log_被占住時漏掉_之後補一行說明() {
    let (wd, gd, exe) = (fresh("cn2-work"), fresh("cn2-guard"), fresh("cn2-exe"));
    std::fs::create_dir_all(exe.join(crate::guard::crash_notice::INSTALLED_FILE).join("x")).unwrap();
    block(&wd);
    crate::guard::crash_notice::boot(&gd, 1, false, Some(&exe), 1_000_000_000_000, |l| log_info(&wd, l));
    unblock(&wd);
    log_info(&wd, "之後的一行");
    let t = text(&wd);
    assert!(t.contains("行記錄寫入失敗"), "漏掉的那行要有交代：{t}");
    assert!(t.trim_end().ends_with("之後的一行"), "{t}");
    assert!(!t.contains("安裝完成的記號刪不掉"), "漏掉的原文補不回來，只補說明：{t}");
}
