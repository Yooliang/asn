use crate::account::{call, ctx};
use crate::auth::AuthState;
use serde_json::{json, Map, Value};
use tauri::State;

const UNREAD: &str = "這項設定暫時讀不到，請稍後再試";

pub fn security_of(v: &Value) -> Result<Map<String, Value>, String> {
    v.get("security")
        .and_then(Value::as_object)
        .filter(|m| m.values().all(Value::is_boolean))
        .cloned()
        .ok_or_else(|| UNREAD.to_string())
}

pub fn security_key_ok(key: &str) -> bool {
    (1..=40).contains(&key.len()) && key.starts_with(|c: char| c.is_ascii_lowercase()) && key.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
}

pub fn saved_as(v: &Value, key: &str, on: bool) -> Result<Map<String, Value>, String> {
    let m = security_of(v)?;
    if m.get(key).and_then(Value::as_bool) != Some(on) {
        return Err("這項設定沒有存成，請稍後再試".into());
    }
    Ok(m)
}

#[tauri::command]
pub async fn auth_account_security_get(app: State<'_, crate::App>, auth: State<'_, AuthState>) -> Result<Value, String> {
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let v = call(&c.client, &c.relay_url, &token, "account_settings", None, json!({})).await?;
    let m = security_of(&v)?;
    crate::settings::account_security::save_from(&app.data_dir, &v);
    Ok(Value::Object(m))
}

#[tauri::command]
pub async fn auth_account_security_set(app: State<'_, crate::App>, auth: State<'_, AuthState>, key: String, on: bool) -> Result<Value, String> {
    if !security_key_ok(&key) {
        return Err("沒有這個設定，請關掉這一頁再打開一次".into());
    }
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let v = call(&c.client, &c.relay_url, &token, "account_settings", None, json!({ "security": { key.as_str(): on } })).await?;
    let m = saved_as(&v, &key, on)?;
    crate::settings::account_security::save_from(&app.data_dir, &v);
    #[cfg(desktop)]
    crate::perm_remote::set_user_off(!crate::settings::account_security::current(&app.data_dir).perm_phone);
    Ok(Value::Object(m))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 帳號安全性設定_只認全是開關的物件_沒帶回或格式不對就回錯_不猜() {
        let m = security_of(&json!({ "ai_wake_limit": 20, "security": { "keep_photo_location": true } })).unwrap();
        assert_eq!(m.get("keep_photo_location"), Some(&Value::Bool(true)));
        for v in [json!({ "ai_wake_limit": 20 }), json!({ "security": null }), json!({ "security": [true] }), json!({ "security": { "keep_photo_location": "true" } })] {
            assert!(security_of(&v).is_err(), "{v}");
        }
    }

    #[test]
    fn 改帳號安全性設定_後台沒帶回改好的值就算沒存成() {
        assert!(saved_as(&json!({ "security": { "keep_photo_location": true } }), "keep_photo_location", true).is_ok());
        assert!(saved_as(&json!({ "security": { "keep_photo_location": false } }), "keep_photo_location", true).is_err());
        assert!(saved_as(&json!({ "security": {} }), "keep_photo_location", false).is_err());
        assert!(saved_as(&json!({ "ai_wake_limit": 20 }), "keep_photo_location", false).is_err());
    }

    #[test]
    fn 設定鍵只收小寫英文與底線() {
        assert!(security_key_ok("keep_photo_location"));
        for k in ["", "Keep", "_x", "a-b", "a b", "鍵", &"a".repeat(41)] {
            assert!(!security_key_ok(k), "{k}");
        }
    }
}
