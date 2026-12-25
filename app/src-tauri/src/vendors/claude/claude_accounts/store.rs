//! 帳號庫的檔案與路徑：真實家目錄、各檔位置、email 正規化與資料夾名、資料夾權限、建帳號庫。
use super::*;

/// 真實家目錄（可用 ASN_CLAUDE_HOME（舊名 IRORI_ASN_CLAUDE_HOME） 指到別處）；只有 Tauri 指令會呼叫，測試不碰
pub fn claude_home() -> PathBuf {
    #[cfg(test)]
    if let Some(h) = TEST_HOME.with(|h| h.borrow().clone()) {
        return h;
    }
    crate::envc::get_os("ASN_CLAUDE_HOME").map(PathBuf::from).unwrap_or_else(crate::identity::home_dir)
}

#[cfg(test)]
thread_local! {
    /// 測試接縫：只換目前這條執行緒的家目錄，讓走正式路徑的測試讀寫假的資料夾（asn#3061）
    pub(crate) static TEST_HOME: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

// ---------- 路徑與名稱 ----------
pub(crate) fn cred_path(home: &Path) -> PathBuf {
    cred_path_in(&home.join(".claude"))
}

pub(crate) fn cred_path_in(dir: &Path) -> PathBuf {
    dir.join(CRED)
}

pub(super) fn cj_path(home: &Path) -> PathBuf {
    home.join(".claude.json")
}

pub(super) fn store_root(home: &Path) -> PathBuf {
    home.join(".asn").join("claude-accounts")
}

pub(super) fn backup_dir(home: &Path) -> PathBuf {
    home.join(".asn").join("claude-backup")
}

/// email 正規化：去頭尾空白、轉小寫；必須剛好一個 `@`、兩邊都有字、3～120 字，
/// 不含空白、控制字元或檔名禁用字元。不合格回 None。
pub fn normalize_email(s: &str) -> Option<String> {
    crate::relay::acct_email(s)
}

/// 帳號庫資料夾名：英數與 `@ . - +` 照留，其餘（含 `_` 本身、頭尾的句點）改成 `_` 加 UTF-8 十六進位，
/// 所以不同 email 一定對到不同資料夾，也不可能跳出帳號庫。
pub fn email_dir_name(email: &str) -> String {
    let n = email.chars().count();
    let mut out = String::new();
    for (i, c) in email.chars().enumerate() {
        let edge_dot = c == '.' && (i == 0 || i + 1 == n);
        if (c.is_ascii_alphanumeric() || "@-+".contains(c) || c == '.') && !edge_dot {
            out.push(c);
        } else {
            let mut b = [0u8; 4];
            for x in c.encode_utf8(&mut b).bytes() {
                out.push_str(&format!("_{x:02x}"));
            }
        }
    }
    out
}

pub(super) fn account_dir(home: &Path, email: &str) -> R<PathBuf> {
    let e = normalize_email(email).ok_or(AccErr::BadEmail)?;
    let root = store_root(home);
    let d = root.join(email_dir_name(&e));
    if d.parent() != Some(root.as_path()) {
        return Err(AccErr::BadEmail);
    }
    Ok(d)
}

#[cfg(any(windows, test))]
fn only_owner(who: &str) -> [Vec<String>; 2] {
    [vec!["/reset".into()], vec!["/inheritance:r".into(), "/grant:r".into(), format!("{who}:(OI)(CI)F")]]
}

pub(super) fn restrict_dir(dir: &Path) {
    let _ = std::fs::create_dir_all(dir);
    #[cfg(windows)]
    {
        if let Some(who) = crate::private_fs::windows_account() {
            let ok = only_owner(&who).iter().map(|args| {
                std::process::Command::new("icacls").no_window()
                    .arg(dir)
                    .args(args)
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
                    .is_ok_and(|s| s.success())
            }).fold(true, |all, one| all && one);
            if !ok {
                elog!("claude 帳號庫：無法限縮資料夾權限（沿用家目錄的權限）");
            }
        }
    }
    crate::private_fs::restrict_dir(dir);
}

pub(super) fn ensure_private(dir: &Path) {
    let locked_out = matches!(std::fs::read_dir(dir), Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied);
    if !dir.exists() || locked_out {
        restrict_dir(dir);
    }
}

pub(super) fn ensure_store(home: &Path) {
    ensure_private(&store_root(home));
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt as _;

    #[test]
    fn 設資料夾權限_先清掉原本的設定_再只給本人() {
        let [first, second] = only_owner(r"PC-1\amy");
        assert_eq!(first, ["/reset"]);
        assert_eq!(second, ["/inheritance:r", "/grant:r", r"PC-1\amy:(OI)(CI)F"]);
    }

    #[test]
    fn 帳號庫和備份資料夾被鎖住_用到時自己開回來() {
        let d = tempfile::tempdir().unwrap();
        for dir in [store_root(d.path()), backup_dir(d.path())] {
            fs::create_dir_all(&dir).unwrap();
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o000)).unwrap();
            let locked = fs::read_dir(&dir).is_err();
            ensure_private(&dir);
            if locked {
                assert_eq!(fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
            }
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        }
    }
}
