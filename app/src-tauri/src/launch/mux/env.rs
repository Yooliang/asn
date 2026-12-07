//! 窗格環境：使用者環境變數名、衝突與碰撞檢查、要移除的名字、舊檔清理。
use super::*;
use crate::env_table::EnvVars;
use crate::key_tables::EnvNames;
use std::collections::BTreeMap;

/// 使用者環境變數（HKCU\Environment）裡所有變數的**名字**。只列名字，絕不讀值（值可能是金鑰）；非 Windows、讀不到＝空。
/// 規格 11.2-6：WezTerm 會把這些變數加進每個窗格，而且登錄檔的值蓋過呼叫端給的
pub fn user_env_names() -> Vec<String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS};
        use windows_sys::Win32::System::Registry::{RegCloseKey, RegEnumValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE};
        let sub: Vec<u16> = "Environment".encode_utf16().chain(std::iter::once(0)).collect();
        let mut out = vec![];
        unsafe {
            let mut key: HKEY = std::ptr::null_mut();
            if RegOpenKeyExW(HKEY_CURRENT_USER, sub.as_ptr(), 0, KEY_QUERY_VALUE, &mut key) != ERROR_SUCCESS {
                return out;
            }
            let mut i = 0u32;
            // 登錄檔變數名上限 16383 個字元；資料的緩衝區與長度都給空指標＝只取名字，不讀值
            let mut buf = vec![0u16; 16384];
            loop {
                let mut len = buf.len() as u32;
                let rc = RegEnumValueW(key, i, buf.as_mut_ptr(), &mut len, std::ptr::null(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut());
                if rc == ERROR_NO_MORE_ITEMS {
                    break;
                }
                if rc == ERROR_SUCCESS || rc == ERROR_MORE_DATA {
                    // 預設值的名字是空字串，不是變數
                    if rc == ERROR_SUCCESS && len > 0 {
                        out.push(String::from_utf16_lossy(&buf[..len as usize]));
                    }
                } else {
                    break;
                }
                i += 1;
            }
            RegCloseKey(key);
        }
        out
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// 登錄檔變數名 vs 這個窗格要給的環境（名字比對一律不分大小寫）：
/// - `collide`：窗格環境也要設的名字。登錄檔的值會蓋過我們給的，夥伴自己的值就沒了；
/// - `secret_like`：`child_env` 會濾掉的名字（`CLAUDE*`、`NO_COLOR`、金鑰類）。登錄檔裡有的話 WezTerm 仍會帶進窗格。
/// 只回名字。這裡不改登錄檔；提示在 `secret_notice`；撞名一律不在 mux 裡開（見 `pane_collisions`）
pub fn registry_conflicts(names: &[String], pane_env: &EnvVars) -> (Vec<String>, Vec<String>) {
    let ours: EnvNames = pane_env.keys().map(|k| k.to_ascii_uppercase()).collect();
    let collide = names.iter().filter(|n| ours.contains(&n.to_ascii_uppercase())).cloned().collect();
    let secret_like = names.iter().filter(|n| super::config::env_filtered_out(n)).cloned().collect();
    (collide, secret_like)
}

/// 登錄檔變數名 vs 這個窗格自己的變數：窗格環境裡「跟共用白名單（`base`）不同」的那些（逐夥伴給的，例如 `ASN_PI_NAME`），
/// 若在登錄檔也有同名的，登錄檔的值會蓋過（B0 實測），夥伴就拿到錯的值。名字比對不分大小寫，只回名字。
/// `PATH`、`PATHEXT` 不算：Windows 本來就會把使用者的和系統的串在一起，幾乎每台電腦的登錄檔都有 Path，算進來就誰都開不了
pub fn pane_collisions(names: &[String], pane_env: &EnvVars, base: &EnvVars) -> Vec<String> {
    let own: EnvNames = pane_env
        .iter()
        .filter(|(k, v)| base.get(*k) != Some(*v))
        .map(|(k, _)| k.to_ascii_uppercase())
        .filter(|k| k != "PATH" && k != "PATHEXT")
        .collect();
    names.iter().filter(|n| own.contains(&n.to_ascii_uppercase())).cloned().collect()
}

/// 包裝殼要從夥伴環境移除的名字：登錄檔裡有、`child_env` 會濾掉的，夥伴拿到的環境才和原生主控台相同。
/// 這個窗格自己要給的不動（走 `pane_collisions`）。名字比對不分大小寫，只用名字，不讀值
pub fn wrapper_removals(names: &[String], pane_env: &EnvVars) -> Vec<String> {
    let ours: EnvNames = pane_env.keys().map(|k| k.to_ascii_uppercase()).collect();
    names.iter().filter(|n| super::config::env_filtered_out(n) && !ours.contains(&n.to_ascii_uppercase())).cloned().collect()
}

/// 夥伴清單上的提示（規格 11.2-6）：登錄檔使用者變數裡有 `child_env` 會濾掉的名字。有包裝殼的夥伴不會收到（`wrapper_removals`），pi 窗格沒有包裝殼，還會收到。
/// 只列名字（最多 5 個，每個最多 40 字），沒有就回 None。不改使用者的登錄檔
pub fn secret_notice(names: &[String]) -> Option<String> {
    let (_, secret_like) = registry_conflicts(names, &BTreeMap::new());
    if secret_like.is_empty() {
        return None;
    }
    let mut shown: Vec<String> = secret_like.iter().take(5).map(|n| n.chars().take(40).collect()).collect();
    if secret_like.len() > 5 {
        shown.push("…".into());
    }
    Some(format!("使用者環境變數裡有 ASN 不傳給夥伴的變數（{}）。Claude 夥伴不會收到；經 pi 開的夥伴目前還會收到，建議移到別處", shown.join("、")))
}

/// 更新留下的舊執行檔（安裝程式把占用中的檔改名成 `.old`、`.old1`…）：ASN 啟動時試著刪，舊 mux 還在用的刪不掉就留到下次。
/// 只看 wezterm 資料夾本身這一層，只刪檔名含 `.old` 而且原檔名在清單上的。回傳刪掉幾個
pub fn clean_old(wezterm_dir: &Path, known: &[&str]) -> usize {
    let Ok(rd) = std::fs::read_dir(wezterm_dir) else { return 0 };
    let mut n = 0;
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let Some(i) = name.rfind(".old") else { continue };
        let (orig, suffix) = name.split_at(i);
        let rotation_ok = suffix[4..].chars().all(|c| c.is_ascii_digit());
        if rotation_ok && known.contains(&orig) && e.path().is_file() && std::fs::remove_file(e.path()).is_ok() {
            n += 1;
        }
    }
    n
}

/// 建終端服務放檔案的資料夾（已經在的也一併整理權限）。起服務、開窗格前都走這一個
pub(super) fn make_dir(dir: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("建立終端服務資料夾失敗：{e}"))?;
    crate::private_fs::restrict_dir(dir);
    Ok(())
}
