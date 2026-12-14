//! MiniMax 金鑰的存放：Windows 憑證管理員的讀寫與其他系統的退路。
use super::*;

// ---------- MiniMax key：Windows 憑證管理員 ----------
/// 憑證管理員裡正式項目的名稱前綴
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) const CRED_PREFIX: &str = "ASN/quota-minimax/";

/// 測試版一律用這個前綴（永遠不會等於正式前綴）；cred 層在測試版也只認這個前綴，其餘直接 panic
#[cfg(test)]
pub(super) const CRED_TEST_PREFIX: &str = "ASN-TEST/quota-minimax/";

#[cfg(not(test))]
pub(super) fn cred_target(email: &str) -> String {
    format!("{CRED_PREFIX}{email}")
}

#[cfg(test)]
pub(super) fn cred_target(email: &str) -> String {
    format!("{CRED_TEST_PREFIX}{email}")
}

#[cfg(windows)]
pub(super) fn minimax_key(email: &str) -> Option<String> {
    cred::read(&cred_target(email))
}

#[cfg(not(windows))]
pub(super) fn minimax_key(_email: &str) -> Option<String> {
    None
}

#[cfg(windows)]
pub(super) fn store_minimax_key(email: &str, key: &str) -> Result<(), String> {
    cred::write(&cred_target(email), key)
}

#[cfg(not(windows))]
pub(super) fn store_minimax_key(_email: &str, _key: &str) -> Result<(), String> {
    Err("這台電腦不支援".into())
}

#[cfg(windows)]
pub(super) fn delete_minimax_key(email: &str) {
    cred::delete(&cred_target(email));
}

#[cfg(not(windows))]
pub(super) fn delete_minimax_key(_email: &str) {}
