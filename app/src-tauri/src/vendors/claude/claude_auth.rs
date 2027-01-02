use super::{call, ctx, unix_now, CallErr};
use crate::auth::AuthState;
use crate::device_id::{self, DeviceKey, KnownPeers, Tofu};
use crate::device_relay::{self, Pending};
use crate::App;
use serde_json::{json, Value};
use std::path::Path;
use tauri::State;

pub const MODE: &str = "relogin_phone";
pub const STATE_UNSUPPORTED: &str = "unsupported";

pub enum Plan {
    Ready(Pending, String, String),
    Blocked(&'static str),
}

pub fn plan_request(key: &DeviceKey, known: &KnownPeers, node: &str, p_node: &str, pair_code: Option<&str>, now: i64) -> Result<Plan, String> {
    let Some(peer) = known.peer(node).filter(|p| p.confirmed_at.is_some()) else { return Ok(Plan::Blocked("untrusted")) };
    match pair_code.map(str::trim).filter(|c| !c.is_empty()) {
        Some(code) => {
            if device_relay::pair::normalise(code).is_none() {
                return Ok(Plan::Blocked("bad_code"));
            }
            let (pending, payload, sig) = device_relay::new_paired_request(key, node, &peer.sign_pub, p_node, code, now).map_err(str::to_string)?;
            Ok(Plan::Ready(pending, payload, sig))
        }
        None if peer.paired_at.is_some() => {
            let (pending, payload, sig) = device_relay::new_request(key, node, p_node, device_relay::PAIRED_VENDOR, now).map_err(str::to_string)?;
            Ok(Plan::Ready(pending, payload, sig))
        }
        None => Ok(Plan::Blocked("need_pair")),
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn send_request(client: &reqwest::Client, relay_url: &str, token: &str, known: &KnownPeers, key: &DeviceKey, node: &str, p_node: &str, pair_code: Option<&str>, now: i64) -> Result<Value, String> {
    let (pending, payload, sig) = match plan_request(key, known, node, p_node, pair_code, now)? {
        Plan::Ready(pending, payload, sig) => (pending, payload, sig),
        Plan::Blocked(state) => return Ok(json!({ "state": state })),
    };
    let body = json!({ "node": node, "kind": device_relay::PAIRED_VENDOR, "mode": MODE, "payload": payload, "sig": sig, "p_node": p_node });
    let v = call(client, relay_url, token, "node_setup_request", None, body).await.map_err(|e| if e.code.is_empty() { e.text } else { format!("setup:{}", e.code) })?;
    if v.get("already").and_then(Value::as_bool) == Some(true) {
        return Ok(json!({ "already": true, "kind": v.get("kind").and_then(Value::as_str).unwrap_or("") }));
    }
    let (rid, exp) = (pending.req.rid.clone(), pending.req.exp);
    let mut m = super::pending_logins().lock().unwrap_or_else(|e| e.into_inner());
    m.retain(|_, p| p.req.exp > now);
    m.insert(rid.clone(), pending);
    Ok(json!({ "rid": rid, "exp": exp }))
}

pub fn mark_paired_after_ready(dir: &Path, node: &str, vendor: &str, now: i64) {
    if vendor != device_relay::PAIRED_VENDOR {
        return;
    }
    if let Err(e) = device_id::live::set_node_paired(dir, node, true, now.max(0) as u64 * 1000) {
        elog!("[ASN] 手機授權：記不下這台已配對的標記：{e}");
    }
}

pub fn node_state(known: &KnownPeers, node: &str) -> Value {
    let peer = known.peer(node);
    json!({ "trusted": peer.is_some_and(|p| p.confirmed_at.is_some()), "paired": peer.is_some_and(|p| p.paired_at.is_some()) })
}

pub struct Adopted {
    pub view: Value,
    pub changed_pub: Option<String>,
}

pub fn adopt_key(dir: &Path, node: &str, label: &str, sign_pub: &str, now_ms: u64) -> Result<Adopted, String> {
    if !device_id::valid_sign_pub(sign_pub) {
        return Ok(Adopted { view: json!({ "state": "no_key" }), changed_pub: None });
    }
    let tofu = device_id::live::see(dir, node, &device_id::clean_owner_name(label), sign_pub, now_ms)?;
    if tofu == Tofu::Changed {
        elog!("[ASN] 手機授權：後台給的那台金鑰和本機記住的不同，已拒絕（節點 {node}）");
        return Ok(Adopted { view: json!({ "state": "changed" }), changed_pub: Some(sign_pub.to_string()) });
    }
    let known = device_id::live::known(dir)?;
    let st = node_state(&known, node);
    let trusted = st["trusted"].as_bool() == Some(true);
    Ok(Adopted { view: json!({ "state": if trusted { "trusted" } else { "candidate" }, "paired": st["paired"] }), changed_pub: None })
}

fn key_error(e: CallErr) -> Result<Value, String> {
    let kind = e.code.clone();
    elog!("[ASN] 手機授權：向後台取那台的金鑰沒有成功（後台回 {kind}）：{}", e.text);
    match e.code.as_str() {
        "no_key" => Ok(json!({ "state": "no_key" })),
        "forbidden" | "not_found" => Ok(json!({ "state": "not_found" })),
        "bad_request" => Ok(json!({ "state": STATE_UNSUPPORTED })),
        "" if e.text == super::error_text("") => Ok(json!({ "state": STATE_UNSUPPORTED })),
        "" => Err(e.text),
        code => Err(format!("setup:{code}")),
    }
}

pub async fn fetch_node_key(client: &reqwest::Client, relay_url: &str, token: &str, dir: &Path, node: &str, label: &str, now_ms: u64) -> Result<Adopted, String> {
    match call(client, relay_url, token, "node_device_key", None, json!({ "node": node })).await {
        Ok(v) => match v.get("sign_pub").and_then(Value::as_str) {
            Some(k) => {
                if v.get("signed").and_then(Value::as_bool) == Some(true) {
                    device_id::live::trust_signed(dir, node, label, k, now_ms)?;
                }
                adopt_key(dir, node, label, k, now_ms)
            }
            None => Ok(Adopted { view: json!({ "state": "no_key" }), changed_pub: None }),
        },
        Err(e) => key_error(e).map(|view| Adopted { view, changed_pub: None }),
    }
}

#[tauri::command]
pub fn setup_node_state(app: State<'_, App>, node: String) -> Result<Value, String> {
    Ok(node_state(&device_id::live::known(&app.data_dir)?, &node))
}

#[tauri::command]
pub async fn setup_node_key_fetch(app: State<'_, App>, auth: State<'_, AuthState>, node: String, label: Option<String>) -> Result<Value, String> {
    if app.shot.is_some() {
        return Err("--shot 模式不授權".into());
    }
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let now_ms = unix_now().max(0) as u64 * 1000;
    let out = fetch_node_key(&c.client, &c.relay_url, &token, &app.data_dir, &node, label.as_deref().unwrap_or(""), now_ms).await?;
    if let Some(changed) = &out.changed_pub {
        if let Err(e) = device_id::live::mark_blocked(&app.data_dir, &node, changed) {
            elog!("[ASN] 手機授權：記不下已擋下的標記：{e}");
        }
        if let Some(relay) = &app.relay {
            device_id::live::alert(relay, &node, "changed", changed).await;
        }
    }
    Ok(out.view)
}

#[tauri::command]
pub fn setup_node_pair_clear(app: State<'_, App>, node: String) -> Result<(), String> {
    device_id::live::set_node_paired(&app.data_dir, &node, false, 0).map(|_| ())
}
