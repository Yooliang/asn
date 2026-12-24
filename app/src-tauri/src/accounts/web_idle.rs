use crate::err_code::coded;
use crate::account::{call, ctx};
use crate::auth::AuthState;
use serde_json::{json, Value};
use tauri::State;

pub const WEB_IDLE_OPTIONS: [u32; 6] = [60, 240, 720, 1440, 4320, 10080];

pub fn web_idle_of(v: &Value) -> Result<u32, String> {
    v.get("web_idle_minutes")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .filter(|n| WEB_IDLE_OPTIONS.contains(n))
        .ok_or_else(|| coded("account", "setting_unreadable", &[]))
}

#[tauri::command]
pub async fn auth_web_idle_get(auth: State<'_, AuthState>) -> Result<u32, String> {
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let v = call(&c.client, &c.relay_url, &token, "account_settings", None, json!({})).await?;
    web_idle_of(&v)
}

#[tauri::command]
pub async fn auth_web_idle_set(auth: State<'_, AuthState>, minutes: u32) -> Result<u32, String> {
    if !WEB_IDLE_OPTIONS.contains(&minutes) {
        return Err(coded("account", "no_option", &[]));
    }
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let v = call(&c.client, &c.relay_url, &token, "account_settings", None, json!({ "web_idle_minutes": minutes })).await?;
    if web_idle_of(&v)? != minutes {
        return Err(coded("account", "setting_not_saved", &[]));
    }
    Ok(minutes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 網頁閒置登出時間_只認名單內的值_沒帶回或不在名單就回錯_不猜() {
        for m in WEB_IDLE_OPTIONS {
            assert_eq!(web_idle_of(&json!({ "ai_wake_limit": 20, "web_idle_minutes": m })), Ok(m));
        }
        for v in [
            json!({ "ai_wake_limit": 20 }),
            json!({ "web_idle_minutes": null }),
            json!({ "web_idle_minutes": "240" }),
            json!({ "web_idle_minutes": 30 }),
            json!({ "web_idle_minutes": -60 }),
            json!({ "web_idle_minutes": 240.5 }),
            json!({ "web_idle_minutes": 4294967296u64 }),
        ] {
            assert!(web_idle_of(&v).is_err(), "{v}");
        }
    }
}
