//! 原子寫入保留原檔權限（#2843，Unix）：換檔後新檔的權限要和原檔一樣，不是 umask 給的預設值。
//! 測的權限都選「預設的 0644 以外」的（0600、0640、0664、0444、0755），不靠 umask 碰巧一樣。
#![cfg(unix)]
use super::*;
use std::os::unix::fs::PermissionsExt;

fn mode_of(p: &Path) -> u32 {
    std::fs::metadata(p).unwrap().permissions().mode() & 0o7777
}

fn put(dir: &Path, mode: u32) -> PathBuf {
    let p = dir.join("settings.json");
    std::fs::write(&p, b"old").unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(mode)).unwrap();
    p
}

fn tmps(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".tmp"))
        .collect()
}

#[test]
fn 原檔是什麼權限_換完就還是什麼權限_兩種非私人的類別都一樣() {
    for (name, opts) in [("設定", SETTINGS), ("狀態", STATE)] {
        for mode in [0o600, 0o640, 0o664, 0o444, 0o755] {
            let d = tempfile::tempdir().unwrap();
            let p = put(d.path(), mode);
            write(&p, b"new", opts).unwrap();
            assert_eq!(std::fs::read_to_string(&p).unwrap(), "new", "{name} {mode:o}");
            assert_eq!(mode_of(&p), mode, "{name}：換完權限和原檔一樣 {mode:o}");
            assert!(tmps(d.path()).is_empty(), "{name} {mode:o}：不留暫存檔");
        }
    }
}

#[test]
fn 連續寫兩次_權限不會越寫越寬() {
    let d = tempfile::tempdir().unwrap();
    let p = put(d.path(), 0o600);
    write(&p, b"a", SETTINGS).unwrap();
    write(&p, b"b", SETTINGS).unwrap();
    assert_eq!(std::fs::read_to_string(&p).unwrap(), "b");
    assert_eq!(mode_of(&p), 0o600);
}

#[test]
fn 原檔不存在_維持現狀_不帶任何權限() {
    let d = tempfile::tempdir().unwrap();
    // 同一個資料夾、同一個 umask 下新建的普通檔就是「預設權限」
    let plain = d.path().join("plain");
    std::fs::write(&plain, b"").unwrap();
    let p = d.path().join("new.json");
    write(&p, b"x", SETTINGS).unwrap();
    assert_eq!(mode_of(&p), mode_of(&plain), "沒有原檔可帶：和預設一樣");
    let s = d.path().join("secret.json");
    write(&s, b"x", SECRET_SETTINGS).unwrap();
    assert_eq!(mode_of(&s), 0o600, "私人類新建仍是 0600");
}

#[test]
fn 私人類_不帶原檔權限_一律只有本人能讀寫() {
    for (name, opts) in [("帳號", SECRET_SETTINGS), ("佇列", QUEUE)] {
        for mode in [0o644, 0o640, 0o444, 0o755] {
            let d = tempfile::tempdir().unwrap();
            let p = put(d.path(), mode);
            write(&p, b"new", opts).unwrap();
            assert_eq!(std::fs::read_to_string(&p).unwrap(), "new", "{name} {mode:o}");
            assert_eq!(mode_of(&p), 0o600, "{name}：原檔 {mode:o} 的寬權限不會被帶回來");
        }
    }
}

#[test]
fn 讀原檔權限_有檔就是它的權限_沒有檔是沒有值_私人類不讀() {
    let d = tempfile::tempdir().unwrap();
    let p = put(d.path(), 0o640);
    assert_eq!(target_mode(&p, SETTINGS).unwrap(), Some(0o640));
    assert_eq!(target_mode(&d.path().join("none"), SETTINGS).unwrap(), None, "不存在不是錯");
    assert_eq!(target_mode(&p, SECRET_SETTINGS).unwrap(), None, "私人類不帶原檔權限");
}

#[test]
fn 讀不到原檔權限而且不是不存在_回原錯誤_不建暫存檔_舊檔不動() {
    let d = tempfile::tempdir().unwrap();
    let file = put(d.path(), 0o600);
    // 路徑的上一層是個普通檔：讀它底下的東西會是「不是資料夾」，不是「不存在」
    let under = file.join("x.json");
    let opts = Opts { create_dirs: false, ..SETTINGS };
    let e = write(&under, b"new", opts).unwrap_err();
    assert_ne!(e.kind(), io::ErrorKind::NotFound, "{e}");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "old");
    assert!(tmps(d.path()).is_empty());
}

#[test]
fn 套不上權限時的分岔_只有本人能讀的原檔才當失敗() {
    for m in [0o600, 0o400, 0o700] {
        assert!(owner_only(m), "{m:o}");
    }
    for m in [0o640, 0o604, 0o644, 0o664, 0o444] {
        assert!(!owner_only(m), "{m:o}");
    }
    let err = || io::Error::from_raw_os_error(1);
    // 原檔只有本人能讀：不能悄悄變寬，回原錯誤（呼叫端清掉暫存檔、舊檔不動）
    let e = on_carry_failure(0o600, err()).unwrap_err();
    assert_eq!(e.raw_os_error(), Some(1));
    // 原檔本來就開放：照寫（掛載的檔案系統 chmod 回錯時設定才存得進去）
    assert!(on_carry_failure(0o644, err()).is_ok());
}
