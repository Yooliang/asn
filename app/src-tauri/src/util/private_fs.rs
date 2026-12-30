//! 「只有本人讀得到」的檔案與資料夾：全專案寫私有檔、收緊私有資料夾的唯一出口（#2863）。
//! 守門：`settings/guard_tests.rs` 的私有檔守門（正式碼不准另寫一份 0600 暫存檔再換名）。
use std::path::{Path, PathBuf};

/// 寫私有檔：非 Windows 先用 0600 建暫存檔、寫完同步再換名蓋過原檔，從頭到尾都只有本人讀得到（和登入憑證的寫法相同）。
/// 不能先寫好再改權限：中間那一刻是預設權限（通常 0644），同一台的其他使用者讀得到。
/// 上一層資料夾沒有就先建；任何一步失敗都會刪掉自己的暫存檔，原檔不動
pub(crate) fn write_private(path: &Path, text: &[u8]) -> std::io::Result<()> {
    if let Some(p) = path.parent() {
        create_dir_all(p)?;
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

#[cfg(unix)]
pub(crate) fn create_dir_all(d: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(d)
}
#[cfg(not(unix))]
pub(crate) fn create_dir_all(d: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(d)
}

pub(crate) fn open_append(path: &Path) -> std::io::Result<std::fs::File> {
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).read(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
}

pub(crate) fn append_line_durable(path: &Path, line: &str) -> std::io::Result<()> {
    use std::io::{Read, Seek, SeekFrom, Write};
    let mut f = open_append(path)?;
    let mut last = [b'\n'];
    if f.seek(SeekFrom::End(0))? > 0 {
        f.seek(SeekFrom::End(-1))?;
        f.read_exact(&mut last)?;
    }
    let torn = if last == [b'\n'] { "" } else { "\n" };
    f.write_all(format!("{torn}{line}\n").as_bytes())?;
    f.sync_all()
}

pub(crate) fn is_leftover(file: &str) -> bool {
    file.rsplit('.').next() == Some("tmp")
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

#[cfg(any(windows, test))]
fn qualified(user: &str, domain: &str) -> Option<String> {
    match (user, domain) {
        ("", _) => None,
        (u, "") => Some(u.into()),
        (u, d) => Some(format!(r"{d}\{u}")),
    }
}

#[cfg(windows)]
pub(crate) fn windows_account() -> Option<String> {
    let var = |k| std::env::var(k).unwrap_or_default();
    qualified(&var("USERNAME"), &var("USERDOMAIN"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 給_windows_的帳號一律帶上電腦或網域名() {
        assert_eq!(qualified("amy", "amy").as_deref(), Some(r"amy\amy"), "電腦跟使用者同名時，只寫 amy 會被認成整台電腦");
        assert_eq!(qualified("amy", "CORP").as_deref(), Some(r"CORP\amy"));
        assert_eq!(qualified("amy", "").as_deref(), Some("amy"));
        assert_eq!(qualified("", "CORP"), None);
    }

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

    #[cfg(unix)]
    #[test]
    fn 建資料夾_新建的每一層都是_0700() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a/b/c");
        create_dir_all(&p).unwrap();
        for sub in ["a", "a/b", "a/b/c"] {
            assert_eq!(mode(&d.path().join(sub)), 0o700, "{sub}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn 建資料夾_已存在的資料夾不改權限_只有缺的那一層是新的() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let old = d.path().join("old");
        std::fs::create_dir(&old).unwrap();
        std::fs::set_permissions(&old, std::fs::Permissions::from_mode(0o775)).unwrap();
        create_dir_all(&old).unwrap();
        assert_eq!(mode(&old), 0o775);
        let child = old.join("machine-x");
        create_dir_all(&child).unwrap();
        assert_eq!(mode(&old), 0o775);
        assert_eq!(mode(&child), 0o700);
        let deep = old.join("p/q");
        create_dir_all(&deep).unwrap();
        assert_eq!(mode(&old), 0o775);
        assert_eq!(mode(&old.join("p")), 0o700);
        assert_eq!(mode(&deep), 0o700);
    }

    #[cfg(unix)]
    #[test]
    fn 寫私有檔_上層資料夾沒有時新建的是_0700_已有的不動() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let home = d.path().join("home");
        std::fs::create_dir(&home).unwrap();
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o775)).unwrap();
        write_private(&home.join("machine-n/x.key"), b"k").unwrap();
        assert_eq!(mode(&home), 0o775);
        assert_eq!(mode(&home.join("machine-n")), 0o700);
    }

    #[test]
    fn 橋建資料根與機器資料夾與金鑰資料夾都走共用出口() {
        let files = [
            ("headless.rs", include_str!("../headless.rs")),
            ("device/device_login.rs", include_str!("../device/device_login.rs")),
            ("device/secret_file.rs", include_str!("../device/secret_file.rs")),
            ("bridge/lock.rs", include_str!("../bridge/lock.rs")),
            ("mailroom/heartbeat.rs", include_str!("../mailroom/heartbeat.rs")),
            ("accounts/account.rs", include_str!("../accounts/account.rs")),
        ];
        for (name, src) in files {
            let prod = crate::settings::src_scan::prod_source(src);
            assert!(prod.contains("private_fs::create_dir_all("), "{name} 沒有走 private_fs::create_dir_all");
            assert!(!prod.replace("private_fs::create_dir_all(", "").contains("fs::create_dir_all("), "{name} 又自己用 create_dir_all 建資料夾");
        }
        let me = crate::settings::src_scan::prod_source(include_str!("private_fs.rs"));
        let w = me.split("fn write_private(").nth(1).unwrap().split("\n}").next().unwrap();
        assert!(w.contains("create_dir_all(p)") && !w.contains("std::fs::create_dir_all"), "寫私有檔建上層要走共用建法");
    }
}
