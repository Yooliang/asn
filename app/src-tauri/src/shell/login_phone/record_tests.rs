use super::record::*;
use crate::device_relay::pair;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

const NOW: u64 = 1_800_000_000_000;

fn file(d: &tempfile::TempDir) -> std::path::PathBuf {
    d.path().join(FILE)
}

fn live_code(d: &tempfile::TempDir, now: u64) -> Option<String> {
    match peek(d.path(), now).unwrap() {
        Peek::Live(l) => Some(l.code.to_string()),
        _ => None,
    }
}

#[test]
fn 發出的碼_十六字元_檔案只有本人能讀_十分鐘有效() {
    let d = tempfile::tempdir().unwrap();
    let (code, exp) = issue(d.path(), NOW).unwrap();
    assert_eq!(code.len(), 16);
    assert_eq!(exp, NOW + 10 * 60 * 1000);
    #[cfg(unix)]
    assert_eq!(std::fs::metadata(file(&d)).unwrap().permissions().mode() & 0o777, 0o600);
    assert_eq!(live_code(&d, NOW + 1).as_deref(), Some(code.as_str()));
    assert_eq!(live_code(&d, exp - 1).as_deref(), Some(code.as_str()));
}

#[test]
fn 過期就失效_而且檔案被收掉() {
    let d = tempfile::tempdir().unwrap();
    let (_, exp) = issue(d.path(), NOW).unwrap();
    assert!(matches!(peek(d.path(), exp).unwrap(), Peek::Expired));
    assert!(!file(&d).exists());
    assert!(matches!(peek(d.path(), exp).unwrap(), Peek::None));
}

#[test]
fn 只能用一次_用掉就沒了() {
    let d = tempfile::tempdir().unwrap();
    let (code, _) = issue(d.path(), NOW).unwrap();
    consume(d.path(), &code);
    assert!(!file(&d).exists());
    assert!(live_code(&d, NOW).is_none());
}

#[test]
fn 用別的碼去消耗_不會刪掉現在的碼() {
    let d = tempfile::tempdir().unwrap();
    let (code, _) = issue(d.path(), NOW).unwrap();
    consume(d.path(), "0000000000000000");
    assert_eq!(live_code(&d, NOW).as_deref(), Some(code.as_str()));
}

#[test]
fn 失敗五次作廢_第五次起正確的碼也不收() {
    let d = tempfile::tempdir().unwrap();
    let (code, _) = issue(d.path(), NOW).unwrap();
    for n in 1..MAX_FAILS {
        assert_eq!(fail(d.path(), &code), Failed::Counted(n));
        assert!(live_code(&d, NOW).is_some(), "第 {n} 次之後還有效");
    }
    assert_eq!(fail(d.path(), &code), Failed::Voided);
    assert!(!file(&d).exists());
    assert!(live_code(&d, NOW).is_none(), "作廢後正確的碼也不收");
}

#[test]
fn 重新發碼_失敗次數歸零_舊碼不再有效() {
    let d = tempfile::tempdir().unwrap();
    let (old, _) = issue(d.path(), NOW).unwrap();
    for _ in 0..4 {
        fail(d.path(), &old);
    }
    let (new, _) = issue(d.path(), NOW + 1).unwrap();
    assert_ne!(old.as_str(), new.as_str());
    assert_eq!(fail(d.path(), &new), Failed::Counted(1));
    assert_eq!(fail(d.path(), &old), Failed::Counted(0), "舊碼的失敗不記在新碼上");
    assert_eq!(live_code(&d, NOW).as_deref(), Some(new.as_str()));
}

#[test]
fn 壞掉的紀錄回錯誤_不當成有效() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(file(&d), "not json").unwrap();
    assert!(peek(d.path(), NOW).is_err());
}

#[test]
fn 紀錄裡存的是正規化後的碼_手機輸入的各種寫法都對得上() {
    let d = tempfile::tempdir().unwrap();
    let (code, _) = issue(d.path(), NOW).unwrap();
    let typed = pair::display(&code).to_lowercase();
    assert_eq!(pair::normalise(&typed).as_deref().map(String::as_str), Some(code.as_str()));
    assert_eq!(live_code(&d, NOW), Some(code.to_string()));
}
