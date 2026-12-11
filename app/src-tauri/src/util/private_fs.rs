//! 「只有本人讀得到」的檔案與資料夾：全專案寫私有檔、收緊私有資料夾的唯一出口（#2863）。
//! 守門：`settings/guard_tests.rs` 的私有檔守門（正式碼不准另寫一份 0600 暫存檔再換名）。
use std::path::{Path, PathBuf};

/// 寫私有檔：非 Windows 先用 0600 建暫存檔、寫完同步再換名蓋過原檔，從頭到尾都只有本人讀得到（和登入憑證的寫法相同）。
/// 不能先寫好再改權限：中間那一刻是預設權限（通常 0644），同一台的其他使用者讀得到。
/// 上一層資料夾沒有就先建；任何一步失敗都會刪掉自己的暫存檔，原檔不動
pub(crate) fn write_private(path: &Path, text: &[u8]) -> std::io::Result<()> {
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p)?;
    }
    let tmp = PathBuf::from(format!("{}.{}.tmp", path.display(), std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let r = (|| {
        use std::io::Write;
        let mut f = opts.open(&tmp)?;
        f.write_all(text)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)
    })();
    if r.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    r
}

pub(crate) fn write_private_new(path: &Path, text: &[u8]) -> std::io::Result<bool> {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let tmp = PathBuf::from(format!("{}.{}.{}.link", path.display(), std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    write_private(&tmp, text)?;
    let linked = std::fs::hard_link(&tmp, path);
    if let Err(e) = std::fs::remove_file(&tmp) {
        elog!("[ASN] 清不掉暫存檔：{e}");
    }
    match linked {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(_) => write_private(path, text).map(|_| true),
    }
}

/// 把資料夾收緊成只有本人能進（Unix 0700；Windows 沿用使用者資料夾的權限）。盡力而為，失敗不回報
#[cfg(unix)]
pub(crate) fn restrict_dir(d: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o700));
}
#[cfg(not(unix))]
pub(crate) fn restrict_dir(_: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn mode(p: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(p).unwrap().permissions().mode() & 0o777
    }

    #[cfg(unix)]
    #[test]
    fn 私有檔_新檔與覆寫舊檔都是_0600() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("sub/dir/x.key");
        write_private(&p, b"secret").unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"secret");
        assert_eq!(mode(&p), 0o600);
        // 目標先存在而且權限寬鬆：覆寫後是新內容、權限收回 0600
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o644)).unwrap();
        write_private(&p, b"second").unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"second");
        assert_eq!(mode(&p), 0o600);
        // 沒有殘留暫存檔
        let left: Vec<_> = std::fs::read_dir(p.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, vec![std::ffi::OsString::from("x.key")]);
    }

    #[cfg(unix)]
    #[test]
    fn 私有檔_暫存檔建立時就是_0600_不是事後改() {
        let f = include_str!("private_fs.rs");
        let f = f.split("fn write_private(").nth(1).unwrap().split("\n}").next().unwrap();
        assert!(f.find("opts.mode(0o600)").unwrap() < f.find("opts.open(&tmp)").unwrap(), "先定權限再建檔");
        assert!(!f.contains("set_permissions"), "不是事後改權限");
    }

    #[test]
    fn 私有檔_換名失敗時刪掉暫存檔且不動原處() {
        let d = tempfile::tempdir().unwrap();
        // 目標是資料夾：換名一定失敗
        let p = d.path().join("target");
        std::fs::create_dir(&p).unwrap();
        std::fs::write(p.join("keep"), "k").unwrap();
        assert!(write_private(&p, b"x").is_err());
        assert!(p.join("keep").exists());
        let names: Vec<_> = std::fs::read_dir(d.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, vec!["target".to_string()], "不留暫存檔");
    }

    #[cfg(unix)]
    #[test]
    fn 私有資料夾_收緊成_0700() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let s = d.path().join("s");
        std::fs::create_dir(&s).unwrap();
        std::fs::set_permissions(&s, std::fs::Permissions::from_mode(0o755)).unwrap();
        restrict_dir(&s);
        assert_eq!(mode(&s), 0o700);
    }
}
