use crate::secret_remote::crypto::seal;
use serde_json::{json, Value};
use zeroize::Zeroizing;

pub const LOGIN_CODE_KIND: &str = "login_code";
pub const FORMAT_TEXT: &str = "授權碼的格式不對，沒有送出";
pub const ENDED_TEXT: &str = "這筆登入請求已經結束（過期或已處理），沒有送出";
pub const SEAL_TEXT: &str = "加密沒有成功，沒有送出";
const CODE_MAX: usize = 512;
const CODE_MARKS: &[u8] = b"-_#.~+/=";

pub fn code_ok(code: &[u8]) -> bool {
    !code.is_empty() && code.len() <= CODE_MAX && code.iter().all(|b| b.is_ascii_alphanumeric() || CODE_MARKS.contains(b))
}

pub fn reply_body(id: &str, listing: &Value, code: &Zeroizing<String>) -> Result<Value, &'static str> {
    if !code_ok(code.as_bytes()) {
        return Err(FORMAT_TEXT);
    }
    let want = id.to_ascii_lowercase();
    let row = listing
        .get("requests")
        .and_then(Value::as_array)
        .and_then(|rows| rows.iter().find(|r| r.get("id").and_then(Value::as_str).is_some_and(|i| i.to_ascii_lowercase() == want) && r.get("ask_kind").and_then(Value::as_str) == Some(LOGIN_CODE_KIND)))
        .ok_or(ENDED_TEXT)?;
    let hash = row.get("body_hash").and_then(Value::as_str).ok_or(ENDED_TEXT)?;
    let public = row.get("req_pub").and_then(Value::as_str).ok_or(ENDED_TEXT)?;
    let cipher = seal(&want, public, code.as_bytes()).map_err(|_| SEAL_TEXT)?;
    Ok(json!({ "id": want, "hash": hash, "cipher": cipher }))
}

#[cfg(test)]
#[path = "perm_login_reply_tests.rs"]
mod tests;
