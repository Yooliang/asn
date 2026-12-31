//! 邀請雲端代理（issue #13）：設定頁替雲端代理建立節點、列出自己邀請過的雲端代理、撤銷。
//! 三個動作都用登入憑證（Authorization，只在 Rust 端）呼叫後台的 cloud_node_create／cloud_node_list／cloud_node_revoke；
//! 節點金鑰拿不到登入憑證，所以 AI 視窗與雲端代理自己都做不了這幾件事。
//!
//! 金鑰規矩：新金鑰只在 cloud_node_create 的回應裡出現一次，這裡原樣交給前端顯示一次（前端關掉就丟掉）；
//! 本檔不寫檔、不寫 log、不快取（守門測試會檢查）。給代理看的說明文字（invite_text）不含金鑰。
use crate::account::{self, CallErr};
use crate::auth::AuthState;
use crate::App;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::State;

pub const SKILL_URL: &str = "https://relay.myasn.app/skill/asn-cloud-agent.md";

#[derive(Serialize)]
pub struct Created {
    pub id: String,
    pub name: String,
    pub key: String,
    /// 要貼給代理的說明（只有公開資訊：技能說明網址、節點代號、後端網址、名字）
    pub invite: String,
}
impl std::fmt::Debug for Created {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Created").field("id", &self.id).field("name", &self.name).field("key", &"<不顯示>").finish()
    }
}

/// 名稱：去掉前後空白，1～40 字、不含控制字元。不合格回 None
pub fn clean_name(raw: &str) -> Option<String> {
    let s = raw.trim();
    let n = s.chars().count();
    if n == 0 || n > 40 || s.chars().any(|c| c.is_control()) {
        return None;
    }
    Some(s.to_string())
}

pub fn invite_text(skill_url: &str, id: &str, relay_url: &str, name: &str) -> String {
    format!(
        "請閱讀並照著做：{skill_url}\n你的節點代號：{id}\nASN 後端網址：{relay_url}\n你在好友名單上的名字：{name}\n金鑰由人設在平台：秘密環境變數 ASN_RELAY_KEY，或平台的網路密鑰（由平台在標頭 x-relay-key 代帶，你這邊沒有這個環境變數，照文件第 1.2 節「金鑰由平台的網路密鑰代帶時」那一段多寫一行設定）。不論哪一種都不要嘗試讀出、印出或寫進任何檔案。\n照說明建立收信、寄信、看門與開機自動啟動，完成後回報我。"
    )
}

/// 後台錯誤碼 → 給人看的話（先看雲端代理專屬的，其餘沿用帳號動作的）
pub fn error_text(code: &str) -> String {
    match code {
        "too_many" => "雲端代理（或電腦）的數量已達上限，請先撤銷用不到的".to_string(),
        "not_found" => "找不到這個雲端代理（可能已經撤銷了）".to_string(),
        _ => crate::device_login::approve_error_text(code).unwrap_or_else(|| account::error_text(code)),
    }
}
fn err(e: CallErr) -> String {
    if e.code.is_empty() { e.text } else { error_text(&e.code) }
}

pub async fn create(client: &reqwest::Client, relay_url: &str, token: &str, raw_name: &str) -> Result<Created, String> {
    let name = clean_name(raw_name).ok_or("請輸入代理的名字（1 到 40 個字）")?;
    let v = account::call(client, relay_url, token, "cloud_node_create", None, json!({ "name": name })).await.map_err(err)?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let (id, key) = (s("id"), s("key"));
    if id.is_empty() || key.trim().is_empty() {
        return Err("後台回的資料格式不對".into());
    }
    let shown = if s("name").is_empty() { name } else { s("name") };
    Ok(Created { invite: invite_text(SKILL_URL, &id, relay_url, &shown), id, name: shown, key })
}

/// 已加入的雲端代理 → [{ id, name, last_seen_at, online }]（後台已排除金鑰；這裡再只挑出會顯示的欄位）
pub async fn list(client: &reqwest::Client, relay_url: &str, token: &str) -> Result<Value, String> {
    let v = account::call(client, relay_url, token, "cloud_node_list", None, json!({})).await.map_err(err)?;
    let rows: Vec<Value> = v.get("nodes").and_then(Value::as_array).map(|a| {
        a.iter().filter_map(|n| {
            let id = n.get("id").and_then(Value::as_str)?;
            Some(json!({
                "id": id,
                "name": n.get("name").and_then(Value::as_str).unwrap_or(""),
                "last_seen_at": n.get("last_seen_at").cloned().unwrap_or(Value::Null),
                "online": n.get("online").and_then(Value::as_bool).unwrap_or(false),
            }))
        }).collect()
    }).unwrap_or_default();
    Ok(json!({ "nodes": rows }))
}

pub async fn revoke(client: &reqwest::Client, relay_url: &str, token: &str, node: &str) -> Result<(), String> {
    if node.is_empty() || node.len() > 32 || !node.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("代理資料不對".into());
    }
    account::call(client, relay_url, token, "cloud_node_revoke", None, json!({ "node": node })).await.map(|_| ()).map_err(err)
}

/// 本人替雲端設備改名（只改設備名，代理底下 bot 的名字不會變）。回傳後台確認後的名字
pub async fn rename(client: &reqwest::Client, relay_url: &str, token: &str, node: &str, raw_name: &str) -> Result<String, String> {
    if node.is_empty() || node.len() > 32 || !node.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("代理資料不對".into());
    }
    let name = clean_name(raw_name).ok_or("請輸入設備名（1 到 40 個字）")?;
    let v = account::call(client, relay_url, token, "cloud_node_rename", None, json!({ "node": node, "name": name })).await.map_err(err)?;
    let shown = v.get("name").and_then(Value::as_str).unwrap_or("");
    Ok(if shown.is_empty() { name } else { shown.to_string() })
}


pub fn approve_bind_body(raw_code: &str) -> Result<Value, String> {
    let code = crate::device_login::user_code(raw_code).ok_or(CLAIM_CODE_HINT)?;
    Ok(json!({ "user_code": code, "bind": true }))
}

pub async fn approve_device(client: &reqwest::Client, relay_url: &str, token: &str, code: &str, name: &str, node_id: &str, bind: bool) -> Result<Value, String> {
    let body = if bind { approve_bind_body(code)? } else { crate::device_login::approve_body(code, name, node_id)? };
    let v = account::call(client, relay_url, token, "device_code_approve", None, body).await.map_err(err)?;
    let id = v.get("id").and_then(Value::as_str).unwrap_or("");
    if id.is_empty() {
        return Err("後台回的資料格式不對".into());
    }
    Ok(json!({ "id": id, "name": v.get("name").and_then(Value::as_str).unwrap_or("") }))
}

pub const CLAIM_CODE_HINT: &str = "請輸入雲端代理給你的 8 碼設備碼（例如 ABCD-2345）";

pub fn claim_error_text(code: &str) -> String {
    match code {
        "invalid_code" => "設備碼不對、已經用過，或已經過期（10 分鐘內有效）。打錯了就改正再試；過期或用過的設備碼不能再用，請雲端代理重新給你一組".to_string(),
        "bad_request" => CLAIM_CODE_HINT.to_string(),
        "account_mismatch" => "代理自報的帳號和要綁的不一樣，沒有加入。請核對後重新申請。".to_string(),
        _ => error_text(code),
    }
}
fn claim_err(e: CallErr) -> String {
    if e.code.is_empty() { e.text } else { claim_error_text(&e.code) }
}

pub const BIND_VENDORS: [&str; 5] = ["claude", "codex", "gemini", "grok", "muse"];

pub fn bind_account(vendor: &str, account: &str) -> Result<Option<Value>, String> {
    let vendor = vendor.trim();
    let account = account.trim().to_lowercase();
    if vendor.is_empty() && account.is_empty() {
        return Ok(None);
    }
    let ok_mail = account.len() >= 3 && account.len() <= 120 && account.split('@').count() == 2 && !account.starts_with('@') && !account.ends_with('@') && !account.chars().any(|c| c.is_whitespace() || c.is_control());
    if !BIND_VENDORS.contains(&vendor) || !ok_mail {
        return Err("要配對的帳號不對，請重新打開帳號頁再試".into());
    }
    Ok(Some(json!({ "vendor": vendor, "email": account })))
}

pub fn claim_body(raw_code: &str, device_label: &str, vendor: &str, account: &str, node_id: &str) -> Result<Value, String> {
    let code = crate::device_login::user_code(raw_code).ok_or(CLAIM_CODE_HINT)?;
    let mut body = json!({ "user_code": code });
    if !device_label.trim().is_empty() {
        body["name"] = json!(clean_name(device_label).ok_or("名字要 1 到 40 個字")?);
    }
    if let Some(bind) = bind_account(vendor, account)? {
        body["account"] = bind;
    }
    crate::device_login::put_node_id(&mut body, node_id)?;
    Ok(body)
}

fn unknown_kind_raw(kind: Option<&Value>) -> &str {
    match kind.and_then(Value::as_str) {
        Some(k) if (1..=20).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_lowercase() || b == b'_') => k,
        _ => "other",
    }
}

fn joined_of(v: Option<&Value>) -> Option<Value> {
    let s = |k: &str| v?.get(k)?.as_str();
    let id = s("id").filter(|id| node_ok(id))?;
    let account = |k: &str| v.and_then(|j| j.get("account")).and_then(|a| a.get(k)).and_then(Value::as_str).unwrap_or("");
    let mut out = json!({ "id": id, "name": s("name").unwrap_or("") });
    if let Ok(Some(bound)) = bind_account(account("vendor"), account("email")) {
        out["account"] = bound;
    }
    Some(out)
}

pub async fn peek_device(client: &reqwest::Client, relay_url: &str, token: &str, code: &str) -> Result<Value, String> {
    let code = crate::device_login::user_code(code).ok_or(CLAIM_CODE_HINT)?;
    let v = account::call(client, relay_url, token, "device_code_peek", None, json!({ "user_code": code })).await.map_err(claim_err)?;
    let Some(kind @ ("cloud" | "host" | "bind")) = v.get("kind").and_then(Value::as_str) else {
        return Ok(json!({ "kind": "unknown", "raw": unknown_kind_raw(v.get("kind")) }));
    };
    let mut out = json!({
        "kind": kind,
        "name": v.get("name").and_then(Value::as_str),
        "age_s": v.get("age_s").and_then(Value::as_u64),
    });
    if kind == "bind" {
        out["replaces_key"] = json!(v.get("replaces_key").and_then(Value::as_bool) == Some(true));
    }
    if kind == "cloud" {
        let vendor = v.get("claimed").and_then(|c| c.get("vendor")).and_then(Value::as_str).unwrap_or("");
        let email = v.get("claimed").and_then(|c| c.get("email")).and_then(Value::as_str).unwrap_or("");
        if let Ok(Some(claimed)) = bind_account(vendor, email) {
            out["claimed"] = claimed;
            out["account_state"] = json!(if v.get("account_state").and_then(Value::as_str) == Some("existing") { "existing" } else { "new" });
        }
    }
    if let Some(joined) = joined_of(v.get("joined")) {
        out["joined"] = joined;
    }
    Ok(out)
}

pub async fn claim_device(client: &reqwest::Client, relay_url: &str, token: &str, code: &str, device_label: &str, vendor: &str, account: &str, node_id: &str) -> Result<Value, String> {
    let body = claim_body(code, device_label, vendor, account, node_id)?;
    let v = account::call(client, relay_url, token, "device_code_approve", None, body).await.map_err(claim_err)?;
    let id = v.get("id").and_then(Value::as_str).unwrap_or("");
    if id.is_empty() {
        return Err("後台回的資料格式不對".into());
    }
    let cloud = v.get("kind").and_then(Value::as_str) == Some("cloud");
    let mut out = json!({ "id": id, "name": v.get("name").and_then(Value::as_str).unwrap_or(""), "kind": if cloud { "cloud" } else { "host" } });
    if let Some(a) = v.get("account").filter(|a| a.get("vendor").and_then(Value::as_str).is_some() && a.get("email").and_then(Value::as_str).is_some()) {
        out["account"] = json!({ "vendor": a["vendor"], "email": a["email"] });
    }
    Ok(out)
}

fn node_ok(node: &str) -> bool {
    !node.is_empty() && node.len() <= 32 && node.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn channel_ok(key: &str) -> bool {
    !key.is_empty() && key.len() <= 64 && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn channel_error_text(code: &str) -> String {
    match code {
        "self" => "這是代理自己所在的頻道，不用另外帶入".to_string(),
        "already_joined" => "這個頻道已經加入 ASN 了".to_string(),
        "rate_limited" => "帶入的次數太多，請過一小時再試".to_string(),
        "not_found" => "找不到這個頻道，請代理重新回報頻道清單".to_string(),
        _ => error_text(code),
    }
}
fn channel_err(e: CallErr) -> String {
    if e.code.is_empty() { e.text } else { channel_error_text(&e.code) }
}

pub async fn channels(client: &reqwest::Client, relay_url: &str, token: &str, node: &str) -> Result<Value, String> {
    if !node_ok(node) {
        return Err("代理資料不對".into());
    }
    let v = account::call(client, relay_url, token, "cloud_channel_list", None, json!({ "node": node })).await.map_err(channel_err)?;
    let rows: Vec<Value> = v.get("channels").and_then(Value::as_array).map(|a| {
        a.iter().filter_map(|c| {
            let key = c.get("key").and_then(Value::as_str).filter(|k| channel_ok(k))?;
            let name = c.get("name").and_then(Value::as_str)?;
            let joined = c.get("joined").and_then(|j| {
                let id = j.get("node").and_then(Value::as_str)?;
                let state = if j.get("state").and_then(Value::as_str) == Some("waiting") { "waiting" } else { "joined" };
                Some(json!({ "node": id, "name": j.get("name").and_then(Value::as_str).unwrap_or(""), "state": state }))
            }).unwrap_or(Value::Null);
            Some(json!({ "key": key, "name": name, "self": c.get("self").and_then(Value::as_bool).unwrap_or(false), "joined": joined }))
        }).collect()
    }).unwrap_or_default();
    Ok(json!({ "channels": rows }))
}

pub async fn invite_channel(client: &reqwest::Client, relay_url: &str, token: &str, node: &str, channel: &str, raw_label: &str) -> Result<Value, String> {
    if !node_ok(node) || !channel_ok(channel) {
        return Err("頻道資料不對".into());
    }
    let label = clean_name(raw_label).ok_or("請輸入夥伴的名字（1 到 40 個字）")?;
    let v = account::call(client, relay_url, token, "cloud_channel_invite", None, json!({ "node": node, "channel": channel, "label": label })).await.map_err(channel_err)?;
    let id = v.get("id").and_then(Value::as_str).unwrap_or("");
    let code = v.get("join_code").and_then(Value::as_str).unwrap_or("");
    if id.is_empty() || code.is_empty() {
        return Err("後台回的資料格式不對".into());
    }
    Ok(json!({
        "id": id,
        "name": v.get("name").and_then(Value::as_str).unwrap_or(&label),
        "join_code": code,
        "expires_in": v.get("expires_in").and_then(Value::as_u64).unwrap_or(600),
    }))
}

// ---------- 指令 ----------

fn no_shot(app: &App) -> Result<(), String> {
    if app.shot.is_some() { Err("--shot 模式不連後台".into()) } else { Ok(()) }
}

/// 建立雲端代理。→ { id, name, key, invite }；key 只這一次
#[tauri::command]
pub async fn cloud_agent_create(app: State<'_, App>, auth: State<'_, AuthState>, name: String) -> Result<Created, String> {
    no_shot(&app)?;
    let c = account::ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    create(&c.client, &c.relay_url, &token, &name).await
}

#[tauri::command]
pub async fn cloud_agent_approve(app: State<'_, App>, auth: State<'_, AuthState>, code: String, name: String, node_id: Option<String>, bind: Option<bool>) -> Result<Value, String> {
    no_shot(&app)?;
    let c = account::ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    approve_device(&c.client, &c.relay_url, &token, &code, &name, node_id.as_deref().unwrap_or(""), bind == Some(true)).await
}

#[tauri::command]
pub async fn cloud_agent_peek(app: State<'_, App>, auth: State<'_, AuthState>, code: String) -> Result<Value, String> {
    no_shot(&app)?;
    let c = account::ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    peek_device(&c.client, &c.relay_url, &token, &code).await
}

#[tauri::command]
pub async fn cloud_agent_claim(app: State<'_, App>, auth: State<'_, AuthState>, code: String, label: String, vendor: Option<String>, account: Option<String>, node_id: Option<String>) -> Result<Value, String> {
    no_shot(&app)?;
    let c = account::ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    claim_device(&c.client, &c.relay_url, &token, &code, &label, vendor.as_deref().unwrap_or(""), account.as_deref().unwrap_or(""), node_id.as_deref().unwrap_or("")).await
}

#[tauri::command]
pub async fn cloud_agent_list(app: State<'_, App>, auth: State<'_, AuthState>) -> Result<Value, String> {
    if app.shot.is_some() || !auth.status().signed_in {
        return Ok(json!({ "nodes": [] }));
    }
    let c = account::ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    list(&c.client, &c.relay_url, &token).await
}

/// 撤銷：金鑰立刻失效、從好友名單消失
#[tauri::command]
pub async fn cloud_agent_revoke(app: State<'_, App>, auth: State<'_, AuthState>, node: String) -> Result<(), String> {
    no_shot(&app)?;
    let c = account::ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    revoke(&c.client, &c.relay_url, &token, &node).await
}

/// 替雲端設備改名。→ 後台確認後的名字
#[tauri::command]
pub async fn cloud_agent_rename(app: State<'_, App>, auth: State<'_, AuthState>, node: String, name: String) -> Result<String, String> {
    no_shot(&app)?;
    let c = account::ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    rename(&c.client, &c.relay_url, &token, &node, &name).await
}

#[tauri::command]
pub async fn cloud_channel_list(app: State<'_, App>, auth: State<'_, AuthState>, node: String) -> Result<Value, String> {
    no_shot(&app)?;
    let c = account::ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    channels(&c.client, &c.relay_url, &token, &node).await
}

#[tauri::command]
pub async fn cloud_channel_invite(app: State<'_, App>, auth: State<'_, AuthState>, node: String, channel: String, label: String) -> Result<Value, String> {
    no_shot(&app)?;
    let c = account::ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    invite_channel(&c.client, &c.relay_url, &token, &node, &channel, &label).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// 本機假後端（只連 127.0.0.1）：記下每個請求，依動作名回罐頭
    fn fake_server(status: u16, body: String) -> (String, Arc<Mutex<Vec<String>>>) {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
        let seen = Arc::new(Mutex::new(vec![]));
        let s2 = seen.clone();
        std::thread::spawn(move || {
            for c in l.incoming() {
                let Ok(mut c) = c else { break };
                let mut buf = vec![0u8; 16384];
                let n = c.read(&mut buf).unwrap_or(0);
                s2.lock().unwrap().push(String::from_utf8_lossy(&buf[..n]).to_string());
                let _ = write!(c, "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            }
        });
        (url, seen)
    }

    #[test]
    fn 名稱清理() {
        assert_eq!(clean_name("  小真 ").as_deref(), Some("小真"));
        assert_eq!(clean_name(""), None);
        assert_eq!(clean_name("   "), None);
        assert_eq!(clean_name("a\nb"), None);
        assert_eq!(clean_name(&"字".repeat(40)).map(|s| s.chars().count()), Some(40));
        assert_eq!(clean_name(&"字".repeat(41)), None);
    }

    #[test]
    fn 給代理的說明只有公開資訊_沒有金鑰() {
        let t = invite_text(SKILL_URL, "t5-abcd1234", "https://x.supabase.co/functions/v1/relay", "小真");
        for w in [SKILL_URL, "t5-abcd1234", "https://x.supabase.co/functions/v1/relay", "小真", "ASN_RELAY_KEY", "網路密鑰", "x-relay-key", "金鑰由平台的網路密鑰代帶時"] {
            assert!(t.contains(w), "少了 {w}");
        }
        assert!(t.contains("不要嘗試讀出、印出或寫進任何檔案"));
        assert!(!t.contains("eyJ"), "不放任何憑證樣子的字串");
    }

    #[tokio::test]
    async fn 建立_用登入憑證呼叫_金鑰只在結果裡_說明不含金鑰() {
        let (url, seen) = fake_server(200, r#"{"id":"t5-abcd1234","name":"小真","key":"SECRETKEY_once_only"}"#.into());
        let c = reqwest::Client::new();
        let r = create(&c, &url, "user-access-token-123", "  小真 ").await.unwrap();
        assert_eq!((r.id.as_str(), r.name.as_str(), r.key.as_str()), ("t5-abcd1234", "小真", "SECRETKEY_once_only"));
        assert!(!r.invite.contains("SECRETKEY_once_only") && r.invite.contains("t5-abcd1234") && r.invite.contains(&url));
        assert!(!format!("{r:?}").contains("SECRETKEY_once_only"), "Debug 不印金鑰");
        let reqs = seen.lock().unwrap().clone();
        assert_eq!(reqs.len(), 1);
        let low = reqs[0].to_lowercase();
        assert!(reqs[0].starts_with("POST /relay?action=cloud_node_create"));
        assert!(low.contains("authorization: bearer user-access-token-123"), "{low}");
        assert!(reqs[0].contains(r#""name":"小真""#));
        assert!(!low.contains("x-relay-key"), "不帶任何節點金鑰");
    }

    #[tokio::test]
    async fn 建立_名稱不合格不連後台_後台缺金鑰或失敗都不回成功() {
        let (url, seen) = fake_server(200, r#"{"id":"t5-abcd1234","name":"a","key":""}"#.into());
        let c = reqwest::Client::new();
        assert!(create(&c, &url, "tok", "  ").await.unwrap_err().contains("名字"));
        assert!(seen.lock().unwrap().is_empty(), "名稱不合格就不送出");
        assert!(create(&c, &url, "tok", "a").await.unwrap_err().contains("格式不對"), "沒給金鑰＝不當成成功");
        let (u401, _) = fake_server(401, r#"{"error":"unauthorized"}"#.into());
        assert!(create(&c, &u401, "tok", "a").await.unwrap_err().contains("重新登入"));
        let (u429, _) = fake_server(429, r#"{"error":"too_many"}"#.into());
        assert!(create(&c, &u429, "tok", "a").await.unwrap_err().contains("上限"));
    }

    #[test]
    fn 認領_3521_設備碼整理_名字可留空() {
        assert_eq!(claim_body(" abcd 2345 ", "", "", "", "").unwrap(), json!({ "user_code": "ABCD-2345" }));
        assert_eq!(claim_body("ABCD-2345", " 小真 ", "", "", "").unwrap(), json!({ "user_code": "ABCD-2345", "name": "小真" }));
        assert!(claim_body("ABC", "", "", "", "").unwrap_err().contains("設備碼"));
        assert!(claim_body("ABCD-2345", &"字".repeat(41), "", "", "").is_err());
        assert_eq!(claim_body("ABCD-2345", "", "claude", " Me@Example.test ", "").unwrap(), json!({ "user_code": "ABCD-2345", "account": { "vendor": "claude", "email": "me@example.test" } }));
        assert!(claim_body("ABCD-2345", "", "minimax", "me@example.test", "").is_err());
        assert!(claim_body("ABCD-2345", "", "claude", "不是信箱", "").is_err());
        assert!(claim_body("ABCD-2345", "", "claude", "", "").is_err());
        assert!(claim_error_text("invalid_code").contains("請雲端代理重新給你一組"));
        assert!(!claim_error_text("invalid_code").contains("短碼"));
        assert!(claim_error_text("invalid_code").contains("10 分鐘"));
        assert_eq!(claim_body("ABCD-2345", "", "muse", "Me@Example.test", "").unwrap(), json!({ "user_code": "ABCD-2345", "account": { "vendor": "muse", "email": "me@example.test" } }), "#3835 muse 要能綁");
        assert_eq!(claim_body("ABCD-2345", "", "gemini", "me@example.test", "").unwrap()["account"]["vendor"], "gemini", "#1918 gemini 要能綁");
        assert_eq!(claim_error_text("account_mismatch"), "代理自報的帳號和要綁的不一樣，沒有加入。請核對後重新申請。");
    }

    #[tokio::test]
    async fn 認領_掛到帳號時也能指定節點代號_一起送給後台_4270() {
        let body = claim_body("abcd2345", "小真", "claude", "me@example.test", " t1-cloud ").unwrap();
        assert_eq!(body, json!({ "user_code": "ABCD-2345", "name": "小真", "account": { "vendor": "claude", "email": "me@example.test" }, "node_id": "t1-cloud" }));
        assert_eq!(claim_body("ABCD-2345", "", "", "", "t1-cloud").unwrap()["node_id"], "t1-cloud");
        assert!(claim_body("ABCD-2345", "", "claude", "me@example.test", "  ").unwrap().get("node_id").is_none(), "留空就不送，由後台自動取");
        assert!(claim_body("ABCD-2345", "", "claude", "me@example.test", "bad id").unwrap_err().contains("節點代號"));

        let c = reqwest::Client::new();
        let (url, seen) = fake_server(200, r#"{"ok":true,"id":"t1-cloud","name":"小真","kind":"cloud","account":{"vendor":"claude","email":"me@example.test"}}"#.into());
        let v = claim_device(&c, &url, "tok", "ABCD-2345", "", "claude", "me@example.test", "t1-cloud").await.unwrap();
        assert_eq!((v["id"].as_str(), v["account"]["email"].as_str()), (Some("t1-cloud"), Some("me@example.test")));
        let req = seen.lock().unwrap()[0].clone();
        assert!(req.contains(r#""node_id":"t1-cloud""#) && req.contains(r#""account":"#), "{req}");

        let (taken, _) = fake_server(409, r#"{"error":"id_taken"}"#.into());
        assert!(claim_device(&c, &taken, "tok", "ABCD-2345", "", "claude", "me@example.test", "t1-cloud").await.unwrap_err().contains("節點代號已經有人用了"));
        let (bad, _) = fake_server(400, r#"{"error":"bad_id_prefix","prefix":"t1-"}"#.into());
        assert!(claim_device(&c, &bad, "tok", "ABCD-2345", "", "claude", "me@example.test", "x-cloud").await.unwrap_err().contains("開頭不符合"));
    }

    #[tokio::test]
    async fn 認領_3521_先查再核准_都用登入憑證_金鑰不經過這裡() {
        let c = reqwest::Client::new();
        let (url, seen) = fake_server(200, r#"{"kind":"cloud","name":"小真","age_s":200}"#.into());
        let v = peek_device(&c, &url, "tok", "abcd2345").await.unwrap();
        assert_eq!(v, json!({ "kind": "cloud", "name": "小真", "age_s": 200 }));
        let req = seen.lock().unwrap()[0].clone();
        assert!(req.starts_with("POST /relay?action=device_code_peek") && req.contains(r#""user_code":"ABCD-2345""#));
        assert!(req.to_lowercase().contains("authorization: bearer tok"));

        let (url, seen) = fake_server(200, r#"{"ok":true,"id":"n-c1","name":"小真","kind":"cloud","key":"LEAK"}"#.into());
        let v = claim_device(&c, &url, "tok", "ABCD-2345", "", "", "", "").await.unwrap();
        assert_eq!(v, json!({ "id": "n-c1", "name": "小真", "kind": "cloud" }));
        let req = seen.lock().unwrap()[0].clone();
        assert!(req.starts_with("POST /relay?action=device_code_approve") && !req.contains(r#""name""#) && !req.contains(r#""account""#));

        let (url, seen) = fake_server(200, r#"{"ok":true,"id":"n-c1","name":"小真","kind":"cloud","account":{"vendor":"claude","email":"me@example.test"}}"#.into());
        let v = claim_device(&c, &url, "tok", "ABCD-2345", "", "claude", "me@example.test", "").await.unwrap();
        assert_eq!(v["account"], json!({ "vendor": "claude", "email": "me@example.test" }));
        let req = seen.lock().unwrap()[0].clone();
        assert!(req.contains(r#""account":{"email":"me@example.test","vendor":"claude"}"#) || req.contains(r#""account":{"vendor":"claude","email":"me@example.test"}"#));

        let (bad, seen) = fake_server(400, r#"{"error":"invalid_code"}"#.into());
        assert_eq!(peek_device(&c, &bad, "tok", "ABCD-2345").await.unwrap_err(), claim_error_text("invalid_code"));
        assert!(peek_device(&c, &bad, "tok", "AB").await.is_err());
        assert_eq!(seen.lock().unwrap().len(), 1, "設備碼不合格就不送出");
    }

    #[tokio::test]
    async fn 預覽_4075_認得三種類型_綁定類型多回換金鑰旗標_認不出類型視為異常() {
        let c = reqwest::Client::new();
        let (url, _) = fake_server(200, r#"{"kind":"bind","name":"機房甲","age_s":125,"replaces_key":true,"fingerprint":"LEAK","pubkey":"LEAK"}"#.into());
        assert_eq!(peek_device(&c, &url, "tok", "ABCD-2345").await.unwrap(), json!({ "kind": "bind", "name": "機房甲", "age_s": 125, "replaces_key": true }), "只留顯示用欄位，不帶指紋或公鑰");
        let (url, _) = fake_server(200, r#"{"kind":"bind","name":"機房甲","age_s":5}"#.into());
        assert_eq!(peek_device(&c, &url, "tok", "ABCD-2345").await.unwrap()["replaces_key"], json!(false));
        let (url, _) = fake_server(200, r#"{"kind":"host","name":null,"age_s":30,"replaces_key":true}"#.into());
        let v = peek_device(&c, &url, "tok", "ABCD-2345").await.unwrap();
        assert_eq!(v, json!({ "kind": "host", "name": null, "age_s": 30 }));
        let odd = [
            (r#"{"name":"x","age_s":1}"#, "other"),
            (r#"{"kind":"future_kind","name":"x","age_s":9}"#, "future_kind"),
            (r#"{"kind":"Cloud","name":"x"}"#, "other"),
            (r#"{"kind":"abcdefghijklmnopqrstu","name":"x"}"#, "other"),
            (r#"{"kind":"has space"}"#, "other"),
            (r#"{"kind":""}"#, "other"),
            (r#"{"kind":7}"#, "other"),
            (r#"{}"#, "other"),
        ];
        for (body, raw) in odd {
            let (url, _) = fake_server(200, body.into());
            assert_eq!(peek_device(&c, &url, "tok", "ABCD-2345").await.unwrap(), json!({ "kind": "unknown", "raw": raw }), "{body}");
        }
        let (url, _) = fake_server(400, r#"{"error":"invalid_code"}"#.into());
        assert_eq!(peek_device(&c, &url, "tok", "ABCD-2345").await.unwrap_err(), claim_error_text("invalid_code"));
        let (url, _) = fake_server(200, r#"{"kind":"cloud","name":"麻糬","age_s":60,"claimed":{"vendor":"muse","email":"Mochi@Example.test"},"account_state":"new","key":"LEAK"}"#.into());
        assert_eq!(peek_device(&c, &url, "tok", "ABCD-2345").await.unwrap(), json!({ "kind": "cloud", "name": "麻糬", "age_s": 60, "claimed": { "vendor": "muse", "email": "mochi@example.test" }, "account_state": "new" }), "#3835 自報身分要透傳、其他欄位不帶");
        let (url, _) = fake_server(200, r#"{"kind":"cloud","name":"x","age_s":60,"claimed":{"vendor":"minimax","email":"a@example.test"},"account_state":"existing"}"#.into());
        assert_eq!(peek_device(&c, &url, "tok", "ABCD-2345").await.unwrap(), json!({ "kind": "cloud", "name": "x", "age_s": 60 }), "不合格的自報身分不透傳");
    }

    #[tokio::test]
    async fn 預覽_8526_自己剛核准過的碼_帶出加好的那一台與綁的帳號_其他欄位不帶() {
        let c = reqwest::Client::new();
        for (sent, want) in [
            (json!({ "id": "n-c1", "name": "小真", "account": { "vendor": "claude", "email": "me@example.test" }, "key": "LEAK" }), json!({ "id": "n-c1", "name": "小真", "account": { "vendor": "claude", "email": "me@example.test" } })),
            (json!({ "id": "n-c1", "name": "小真" }), json!({ "id": "n-c1", "name": "小真" })),
            (json!({ "id": "不合格 的", "name": "小真" }), Value::Null),
            (json!(true), Value::Null),
        ] {
            let (url, _) = fake_server(200, json!({ "kind": "cloud", "name": "麻糬", "age_s": 60, "joined": sent }).to_string());
            assert_eq!(peek_device(&c, &url, "tok", "ABCD-2345").await.unwrap().get("joined").cloned().unwrap_or_default(), want);
        }
    }

    #[tokio::test]
    async fn 核准_4075_綁定類型帶_bind_且不送名字與節點代號_其他類型不帶() {
        let c = reqwest::Client::new();
        assert_eq!(approve_bind_body(" abcd 2345 ").unwrap(), json!({ "user_code": "ABCD-2345", "bind": true }));
        assert!(approve_bind_body("ABC").unwrap_err().contains("設備碼"));
        let (url, seen) = fake_server(200, r#"{"ok":true,"id":"t5-box","name":"機房甲","kind":"bind","signed":true,"key":"LEAK"}"#.into());
        let v = approve_device(&c, &url, "tok", "ABCD-2345", "不該送的名字", "t5-x", true).await.unwrap();
        assert_eq!(v, json!({ "id": "t5-box", "name": "機房甲" }));
        let req = seen.lock().unwrap()[0].clone();
        assert!(req.starts_with("POST /relay?action=device_code_approve") && req.contains(r#""bind":true"#) && req.contains(r#""user_code":"ABCD-2345""#));
        assert!(!req.contains("不該送的名字") && !req.contains("node_id"), "綁定類型不送名字與節點代號");
        assert!(req.to_lowercase().contains("authorization: bearer tok"));

        let (url, seen) = fake_server(200, r#"{"ok":true,"id":"t5-h","name":"機房乙","kind":"host"}"#.into());
        approve_device(&c, &url, "tok", "ABCD-2345", "機房乙", "t5-h", false).await.unwrap();
        let req = seen.lock().unwrap()[0].clone();
        assert!(!req.contains("bind") && req.contains(r#""name":"機房乙""#) && req.contains(r#""node_id":"t5-h""#));

        let (url, seen) = fake_server(400, r#"{"error":"invalid_code"}"#.into());
        let e = approve_device(&c, &url, "tok", "ABCD-2345", "", "", true).await.unwrap_err();
        assert!(e.contains("設備碼不對"), "{e}");
        assert!(approve_device(&c, &url, "tok", "AB", "", "", true).await.is_err());
        assert_eq!(seen.lock().unwrap().len(), 1, "設備碼不合格就不送出");
    }

    #[tokio::test]
    async fn 列出_只留顯示用欄位_撤銷_檢查代號格式() {
        let (url, seen) = fake_server(200, r#"{"nodes":[{"id":"t5-a","name":"小真","last_seen_at":null,"online":false,"key_hash":"LEAK","bell_topic":"LEAK"},{"name":"沒有代號"}]}"#.into());
        let c = reqwest::Client::new();
        let v = list(&c, &url, "tok").await.unwrap();
        assert_eq!(v, json!({ "nodes": [{ "id": "t5-a", "name": "小真", "last_seen_at": null, "online": false }] }));
        assert!(!v.to_string().contains("LEAK"));
        assert!(seen.lock().unwrap()[0].starts_with("POST /relay?action=cloud_node_list"));

        let (url, seen) = fake_server(200, r#"{"ok":true}"#.into());
        revoke(&c, &url, "tok", "t5-a").await.unwrap();
        let reqs = seen.lock().unwrap().clone();
        assert!(reqs[0].starts_with("POST /relay?action=cloud_node_revoke") && reqs[0].contains(r#""node":"t5-a""#));
        for bad in ["", "a b", "../x", &"x".repeat(33)] {
            assert!(revoke(&c, &url, "tok", bad).await.is_err(), "{bad}");
        }
        assert_eq!(seen.lock().unwrap().len(), 1, "代號不合格就不送出");
        let (nf, _) = fake_server(404, r#"{"error":"not_found"}"#.into());
        assert!(revoke(&c, &nf, "tok", "t5-a").await.unwrap_err().contains("已經撤銷"));
    }

    #[tokio::test]
    async fn 改名_送出節點與名字_格式不對不送_回後台確認的名字() {
        let (url, seen) = fake_server(200, r#"{"ok":true,"name":"新名字"}"#.into());
        let c = reqwest::Client::new();
        let n = rename(&c, &url, "tok", "t5-a", "  新名字 ").await.unwrap();
        assert_eq!(n, "新名字");
        let reqs = seen.lock().unwrap().clone();
        assert!(reqs[0].starts_with("POST /relay?action=cloud_node_rename"));
        assert!(reqs[0].contains(r#""node":"t5-a""#) && reqs[0].contains(r#""name":"新名字""#));
        assert!(rename(&c, &url, "tok", "t5-a", "   ").await.unwrap_err().contains("設備名"));
        assert!(rename(&c, &url, "tok", "../x", "好").await.is_err());
        assert_eq!(seen.lock().unwrap().len(), 1, "不合格就不送出");
        let (nf, _) = fake_server(404, r#"{"error":"not_found"}"#.into());
        assert!(rename(&c, &nf, "tok", "t5-a", "好").await.is_err());
    }

    #[tokio::test]
    async fn 頻道_3534_列出只留顯示用欄位_格式不對不送() {
        let (url, seen) = fake_server(200, r#"{"channels":[{"key":"main","name":"Claude","self":false,"joined":{"node":"t5-b","name":"小華","state":"joined","key_hash":"LEAK"}},{"key":"asn-dev","name":"asn開發","self":true,"joined":null},{"key":"a b","name":"壞"}]}"#.into());
        let c = reqwest::Client::new();
        let v = channels(&c, &url, "tok", "t5-a").await.unwrap();
        assert_eq!(v, json!({ "channels": [
            { "key": "main", "name": "Claude", "self": false, "joined": { "node": "t5-b", "name": "小華", "state": "joined" } },
            { "key": "asn-dev", "name": "asn開發", "self": true, "joined": null },
        ] }));
        let reqs = seen.lock().unwrap().clone();
        assert!(reqs[0].starts_with("POST /relay?action=cloud_channel_list") && reqs[0].contains(r#""node":"t5-a""#));
        assert!(channels(&c, &url, "tok", "../x").await.is_err());
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn 頻道_3534_帶入_送節點頻道名字_回加入碼_錯誤轉成白話() {
        let (url, seen) = fake_server(200, r#"{"ok":true,"id":"t5-c","name":"小華","join_code":"JOINCODE","expires_in":600}"#.into());
        let c = reqwest::Client::new();
        let v = invite_channel(&c, &url, "tok", "t5-a", "main", " 小華 ").await.unwrap();
        assert_eq!(v, json!({ "id": "t5-c", "name": "小華", "join_code": "JOINCODE", "expires_in": 600 }));
        let reqs = seen.lock().unwrap().clone();
        assert!(reqs[0].starts_with("POST /relay?action=cloud_channel_invite"));
        assert!(reqs[0].contains(r#""channel":"main""#) && reqs[0].contains(r#""label":"小華""#));
        assert!(invite_channel(&c, &url, "tok", "t5-a", "main", "  ").await.unwrap_err().contains("名字"));
        assert!(invite_channel(&c, &url, "tok", "t5-a", "a b", "小華").await.is_err());
        assert_eq!(seen.lock().unwrap().len(), 1, "不合格就不送出");
        let (aj, _) = fake_server(409, r#"{"error":"already_joined","name":"小華"}"#.into());
        assert!(invite_channel(&c, &aj, "tok", "t5-a", "main", "小明").await.unwrap_err().contains("已經加入"));
        let (sf, _) = fake_server(409, r#"{"error":"self"}"#.into());
        assert!(invite_channel(&c, &sf, "tok", "t5-a", "main", "小明").await.unwrap_err().contains("自己所在"));
        let (nc, _) = fake_server(200, r#"{"ok":true,"id":"t5-c","name":"小華"}"#.into());
        assert!(invite_channel(&c, &nc, "tok", "t5-a", "main", "小明").await.is_err(), "沒有加入碼不算成功");
    }

    #[test]
    fn 守門_金鑰不寫檔不寫log不快取() {
        let src = include_str!("cloud_invite.rs");
        let prod = &crate::settings::src_scan::prod_source(src);
        // 用拼接避免這個檢查把自己的字串當成命中
        for banned in [["std::", "fs"].concat(), ["write", "_atomic"].concat(), ["print", "ln!"].concat(), ["e", "println!"].concat(), ["e", "log!"].concat(), ["o", "log!"].concat(), ["log", "::"].concat(), ["tracing", "::"].concat(), ["static ", "mut"].concat(), ["lazy", "_static"].concat(), ["OnceLock"].concat(), ["store", "_save"].concat()] {
            assert!(!prod.contains(&banned), "cloud_invite.rs 不該出現 {banned}（金鑰不寫檔、不寫 log、不快取）");
        }
        assert!(prod.contains(r#"field("key", &"<不顯示>")"#), "Debug 要遮住金鑰");
    }
}
