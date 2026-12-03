//! 帳號庫的檔案與路徑：真實家目錄、各檔位置、email 正規化與資料夾名、資料夾權限、建帳號庫。
use super::*;

/// 真實家目錄（可用 ASN_CLAUDE_HOME（舊名 IRORI_ASN_CLAUDE_HOME） 指到別處）；只有 Tauri 指令會呼叫，測試不碰
pub fn claude_home() -> PathBuf {
    crate::envc::get_os("ASN_CLAUDE_HOME").map(PathBuf::from).unwrap_or_else(crate::identity::home_dir)
}

// ---------- 路徑與名稱 ----------
pub(crate) fn cred_path(home: &Path) -> PathBuf {
    home.join(".claude").join(CRED)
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
    let t = s.trim().to_lowercase();
    let n = t.chars().count();
    let (user, host) = t.split_once('@')?;
    let ok = (3..=120).contains(&n)
        && !user.is_empty()
        && !host.is_empty()
        && !host.contains('@')
        && !t.chars().any(|c| c.is_control() || c.is_whitespace() || "/\\:*?\"<>|".contains(c));
    ok.then_some(t)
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

/// 資料夾權限只給本人。Windows 用 icacls 拿掉繼承、只授權目前使用者；其他系統用 0700。
/// 盡力而為（失敗只印固定字串，不影響功能；帳號庫本來就在家目錄底下，不是共享位置）。
pub(super) fn restrict_dir(dir: &Path) {
    let _ = std::fs::create_dir_all(dir);
    #[cfg(windows)]
    {
        if let Some(user) = std::env::var_os("USERNAME") {
            let who = format!("{}:(OI)(CI)F", user.to_string_lossy());
            let ok = std::process::Command::new("icacls").no_window()
                .arg(dir)
                .args(["/inheritance:r", "/grant:r"])
                .arg(who)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            if !ok {
                elog!("claude 帳號庫：無法限縮資料夾權限（沿用家目錄的權限）");
            }
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    }
}

pub(super) fn ensure_store(home: &Path) {
    let root = store_root(home);
    if !root.exists() {
        restrict_dir(&root);
    }
}
