//! #2863：起服務與開窗格前，服務放檔案的資料夾要整理成只有本人能用。沿用 `tests` 的假執行器，走真的 `ensure`／`open_lock`
use super::tests::{mux, Fake};
use super::*;
use std::os::unix::fs::PermissionsExt;

/// 先放一個權限寬的舊資料夾（寬鬆的預設權限建出來的樣子），做完要變成 0700
fn loose_dir() -> (tempfile::TempDir, std::path::PathBuf) {
    let d = tempfile::tempdir().unwrap();
    let dir = paths(d.path()).unwrap().dir;
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o775)).unwrap();
    (d, dir)
}

fn mode(p: &std::path::Path) -> u32 {
    std::fs::metadata(p).unwrap().permissions().mode() & 0o777
}

#[test]
fn _2863_起服務前資料夾收成只有本人() {
    let (d, dir) = loose_dir();
    let r = Fake::new();
    assert!(matches!(mux(&r, d.path()).ensure(), Ok(Ensure::Started { .. })));
    assert_eq!(mode(&dir), 0o700);
}

#[test]
fn _2863_開窗格拿鎖前資料夾收成只有本人() {
    let (d, dir) = loose_dir();
    let r = Fake::new();
    let _lock = mux(&r, d.path()).open_lock().unwrap();
    assert_eq!(mode(&dir), 0o700);
}
