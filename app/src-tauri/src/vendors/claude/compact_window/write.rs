//! 補寫使用者層 `settings.json` 的頂層 `autoCompactWindow`（#2835）。
//!
//! 只在「環境變數、頂層、任何模型底下都沒有明確寫」時才補；已有任何值（包括 `"auto"` 這類不能用的）一律不碰。
//! 補的時候只加這一個欄位、其餘位元組原封不動（文字層插在最外層物件的最後一個成員後面，不重排整檔）：
//! 先備份、用暫存檔換上、換完讀回核對。檔案讀不懂（官方只收嚴格 JSON：註解、尾逗號都算壞）、唯讀、備份失敗、
//! 寫入失敗一律不動它、回原因（呼叫端寫 log），ASN 自己照預設值算。
use super::{parse_env, settings_file, Config, DEFAULT_WINDOW, KEY};
use crate::claude_json::{line_indent, scan_top_members};
use serde_json::Value;
use std::path::Path;

/// 補寫前的備份檔名（和狀態列還原的 `settings.json.asn-bak` 分開，兩邊不互相蓋掉）
pub const BACKUP_NAME: &str = "settings.json.asn-bak-compact";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// 補寫了
    Written,
    /// 已經有人明確設定（環境變數、頂層或模型底下），沒有動檔
    Explicit,
    /// Claude 的設定資料夾不存在（沒裝 Claude）：不建資料夾、不寫
    NoDir,
}

fn new_member() -> String {
    format!("\"{KEY}\": {DEFAULT_WINDOW}")
}

fn fresh_text(nl: &str) -> String {
    format!("{{{nl}  {}{nl}}}{nl}", new_member())
}

fn newline_of(text: &str) -> &'static str {
    if text.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

/// 在最外層物件最後一個成員後面加上新成員，其餘文字不動（純函式）。最外層不是物件回 None
pub(super) fn splice(text: &str) -> Option<String> {
    let top = scan_top_members(text, |_, _, _, _| {})?;
    let open = text.find('{')?;
    let before = text[..top.close].trim_end();
    let rest = &text[top.close..];
    let sep = if top.members > 0 { "," } else { "" };
    let member = new_member();
    Some(if text[open..top.close].contains('\n') {
        let nl = newline_of(text);
        let ind = top.first_key.map(|k| line_indent(text, k)).filter(|i| !i.is_empty()).unwrap_or_else(|| "  ".to_string());
        format!("{before}{sep}{nl}{ind}{member}{nl}{rest}")
    } else if top.members > 0 {
        format!("{before}{sep} {member}{rest}")
    } else {
        format!("{before}{member}{rest}")
    })
}

/// 新檔的內容要等於「原內容＋這一個欄位（排在最後）」，其餘欄位的值與順序都沒變
fn only_added(old: &Value, new_text: &str) -> bool {
    let Ok(new) = crate::statusline_restore::parse_settings(new_text.trim_start_matches('\u{feff}')) else { return false };
    let (Some(o), Some(n)) = (old.as_object(), new.as_object()) else { return false };
    let mut keys: Vec<&String> = o.keys().collect();
    let added = KEY.to_string();
    keys.push(&added);
    n.keys().eq(keys) && o.iter().all(|(k, v)| n.get(k) == Some(v)) && n.get(KEY).and_then(Value::as_u64) == Some(DEFAULT_WINDOW)
}

/// 原檔只有本人能讀寫（Unix 沒有群組與其他人的權限位）
#[cfg(unix)]
fn owner_only(p: Option<&std::fs::Permissions>) -> bool {
    use std::os::unix::fs::PermissionsExt;
    p.is_some_and(|p| p.mode() & 0o077 == 0)
}

#[cfg(not(unix))]
fn owner_only(_: Option<&std::fs::Permissions>) -> bool {
    false
}

/// 換上暫存檔：新檔預設是別的權限，原檔的權限要原樣帶過去（Unix 的 0600 之類；設定檔裡可能放著金鑰）。
/// 原檔只有本人能讀、或原檔不存在（新建）時，暫存檔一開始就用 0600，換上之前也不會有別人讀得到
fn write_text(path: &Path, text: &str) -> Result<(), String> {
    let orig = std::fs::metadata(path).ok().map(|m| m.permissions());
    let opts = if orig.is_none() || owner_only(orig.as_ref()) { crate::settings::atomic::SECRET_SETTINGS } else { crate::settings::atomic::SETTINGS };
    crate::settings::atomic::write(path, text.as_bytes(), opts).map_err(|e| format!("寫入 settings.json 失敗：{e}"))?;
    #[cfg(unix)]
    if let Some(p) = orig {
        std::fs::set_permissions(path, p).map_err(|e| format!("內容補好了，但沒能套回原本的檔案權限：{e}"))?;
    }
    Ok(())
}

/// 沒有明確設定時補寫。`env`＝ASN 程序環境裡的 `CLAUDE_CODE_AUTO_COMPACT_WINDOW`（有效的值就算明確設定）
pub fn ensure_written(dir: &Path, env: Option<&str>) -> Result<Outcome, String> {
    if env.and_then(parse_env).is_some() {
        return Ok(Outcome::Explicit);
    }
    let path = settings_file(dir);
    // 連結檔（常見於用設定檔管理工具維護）：換上暫存檔會把連結換成一般檔，不動它
    if std::fs::symlink_metadata(&path).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        return Err("settings.json 是連結檔，換上新檔會讓連結失效，沒有動它".into());
    }
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if !dir.is_dir() {
                return Ok(Outcome::NoDir);
            }
            write_text(&path, &fresh_text("\n"))?;
            return Ok(Outcome::Written);
        }
        Err(e) => return Err(format!("讀不到 settings.json：{e}")),
    };
    let body = text.trim_start_matches('\u{feff}');
    let old = crate::statusline_restore::parse_settings(body).map_err(|_| "settings.json 不是合法的 JSON 物件（官方不收註解與尾逗號），沒有動它".to_string())?;
    if Config::from_value(&old).has_explicit() {
        return Ok(Outcome::Explicit);
    }
    if std::fs::metadata(&path).map_err(|e| format!("讀不到 settings.json：{e}"))?.permissions().readonly() {
        return Err("settings.json 是唯讀的，沒有動它".into());
    }
    let new = if body.trim().is_empty() { fresh_text(newline_of(&text)) } else { splice(&text).ok_or("settings.json 最外層不是物件，沒有動它")? };
    if !only_added(&old, &new) {
        return Err("算出來的新內容不只多一個欄位，沒有動它".into());
    }
    if !text.trim().is_empty() {
        std::fs::copy(&path, dir.join(BACKUP_NAME)).map_err(|e| format!("備份 settings.json 失敗，沒有動它：{e}"))?;
    }
    write_text(&path, &new)?;
    // 讀回核對：不一致是寫完之後別的程式又改了它，不再動（還原會蓋掉對方的新內容）
    match std::fs::read_to_string(&path) {
        Ok(t) if t == new => Ok(Outcome::Written),
        _ => Err("寫完核對時內容已被別的程式改過，沒有再動它".into()),
    }
}
