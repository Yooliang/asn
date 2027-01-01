use super::{bind_this, call, create_node, ctx, restart_now, restrict_file, write_node_files, BindOutcome, CallErr};
use crate::auth::AuthState;
use crate::{identity, own_data, people, App};
use crate::own_data::shared;
use crate::settings::atomic;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::future::Future;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};

const OWNER_FILE: &str = "login_owner.json";

const ENV_ID_TEXT: &str = "這台的 ASN 身分是用環境變數指定的，不能在這裡改";

static LEFT: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(tag = "state", rename_all = "lowercase")]
enum Owner {
    Mine { who: String },
    Other,
}

fn unsaved(e: impl std::fmt::Display) -> String {
    format!("存不了設定：{e}")
}

fn read<T: serde::de::DeserializeOwned>(file: &Path) -> Option<T> {
    serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()
}

fn save<T: Serialize>(file: &Path, v: &T) -> Result<(), String> {
    let text = serde_json::to_string(v).map_err(unsaved)?;
    atomic::write(file, text.as_bytes(), atomic::SETTINGS).map_err(unsaved)
}

pub fn blocked(data_dir: &Path) -> bool {
    read::<Owner>(&shared(data_dir).join(OWNER_FILE)) == Some(Owner::Other)
}

pub fn held(data_dir: &Path, auth: &AuthState) -> bool {
    let now = auth.status();
    LEFT.load(Ordering::SeqCst) || blocked(data_dir) || (now.signed_in && last_is_other(data_dir, &crate::attach_cache::owner_key(now.email.as_deref())))
}

pub fn own(data_dir: &Path, auth: &AuthState) -> Result<(), String> {
    if held(data_dir, auth) { Err(super::error_text("already_claimed")) } else { Ok(()) }
}

pub fn back_to_login(data_dir: &Path, auth: &AuthState, out: &Result<BindOutcome, String>) -> bool {
    match out {
        Ok(o) => o.state == "other_account",
        Err(_) => held(data_dir, auth),
    }
}

pub async fn settle<F: Future<Output = ()>>(data_dir: &Path, auth: &AuthState, bound: Result<BindOutcome, String>, reopen: Option<bool>, reopen_at_login: impl FnOnce() -> F) -> Result<BindOutcome, String> {
    if reopen == Some(true) && back_to_login(data_dir, auth, &bound) {
        reopen_at_login().await;
    }
    bound
}

fn last_is_other(data_dir: &Path, who: &str) -> bool {
    matches!(read::<Owner>(&shared(data_dir).join(OWNER_FILE)), Some(Owner::Mine { who: last }) if last != who)
}

pub fn claimed(data_dir: &Path, home: &Path, auth: &AuthState, node: &str, r: Result<Value, CallErr>) -> Result<BindOutcome, String> {
    let login = owner_of(auth);
    let gone = |e: &CallErr| e.code == "invalid_key" && (blocked(data_dir) || last_is_other(data_dir, &login));
    let r = r.map_err(|e| if gone(&e) { CallErr { code: "already_claimed".into(), text: e.text } } else { e });
    match &r {
        Ok(_) => note_node(auth, home, node),
        Err(e) if e.code == "already_claimed" => note_last(data_dir, home, node)?,
        Err(_) => {}
    }
    after_claim(data_dir, &login, r)
}

pub fn after_claim(data_dir: &Path, who: &str, r: Result<Value, CallErr>) -> Result<BindOutcome, String> {
    let file = shared(data_dir).join(OWNER_FILE);
    let arrived = r.is_ok() && (blocked(data_dir) || last_is_other(data_dir, who));
    match &r {
        Ok(_) => save(&file, &Owner::Mine { who: who.into() })?,
        Err(e) if e.code == "already_claimed" => save(&file, &Owner::Other)?,
        Err(e) => match read::<Owner>(&file) {
            None => {}
            Some(Owner::Mine { who: w }) if w == who => {}
            Some(_) => return Err(e.text.clone()),
        },
    }
    let out = super::claim_outcome(r);
    Ok(if arrived { BindOutcome { state: "arrived", ..out } } else { out })
}

pub fn owner_of(auth: &AuthState) -> String {
    crate::attach_cache::owner_key(auth.status().email.as_deref())
}

fn who(auth: &AuthState) -> Option<String> {
    auth.status().email.map(|email| crate::attach_cache::owner_key(Some(&email)))
}

pub fn note_node(auth: &AuthState, home: &Path, node: &str) {
    if let Err(e) = people::note(home, who(auth).as_deref(), node) {
        elog!("[ASN] {e}");
    }
}

fn note_last(data_dir: &Path, home: &Path, node: &str) -> Result<(), String> {
    match read::<Owner>(&shared(data_dir).join(OWNER_FILE)) {
        Some(Owner::Mine { who }) if who != crate::attach_cache::owner_key(None) => people::note(home, Some(&who), node).map_err(unsaved),
        _ => Ok(()),
    }
}

async fn kept_node<F: Future<Output = Result<Value, CallErr>>>(nodes: &[String], key: impl Fn(&str) -> Option<String>, claim: impl Fn(String) -> F) -> Result<Option<String>, String> {
    for node in nodes {
        let Some(key) = key(node) else { continue };
        match claim(key).await {
            Ok(_) => return Ok(Some(node.clone())),
            Err(e) if ["", "internal", "rate_limited", "unauthorized", "tenant_inactive"].contains(&e.code.as_str()) => return Err(e.text),
            Err(e) => elog!("[ASN] a kept node of this login is not usable: {}", e.code),
        }
    }
    Ok(None)
}

async fn switch_to<C, N>(data_dir: &Path, home: &Path, now: &str, auth: &AuthState, claim: impl Fn(String) -> C, create: impl FnOnce() -> N) -> Result<(), String>
where
    C: Future<Output = Result<Value, CallErr>>,
    N: Future<Output = Result<(String, String), String>>,
{
    let first = own_data::first_owner(&shared(data_dir), now).map_err(unsaved)?;
    let mut nodes = people::nodes_of(home, who(auth).as_deref());
    if !nodes.contains(&first) {
        nodes.push(first);
    }
    nodes.retain(|n| n != now);
    match kept_node(&nodes, |n| identity::read_key(home, n, None).ok(), claim).await? {
        Some(node) => {
            note_node(auth, home, &node);
            atomic::write(&home.join("node"), node.as_bytes(), atomic::SETTINGS).map_err(unsaved)?;
        }
        None => {
            let (id, key) = create().await?;
            note_node(auth, home, &id);
            write_node_files(home, &id, &key, restrict_file)?;
        }
    }
    Ok(())
}

struct Now {
    left: bool,
    shot: bool,
    held: bool,
    from_env: bool,
    apart: bool,
}

fn stop(now: &Now, bound: Result<BindOutcome, String>) -> Option<Result<BindOutcome, String>> {
    if now.left {
        return Some(Ok(moved()));
    }
    match bound {
        Ok(o) if o.state == "pending" && now.held => Some(Err(o.note)),
        Ok(o) if o.state != "other_account" || now.shot => Some(Ok(o)),
        Ok(_) if now.from_env => Some(Err(ENV_ID_TEXT.into())),
        Ok(_) if !now.apart => Some(Err(crate::i18n::text("zh-Hant", "login.other_kept", &[]))),
        Ok(_) => None,
        Err(e) => Some(Err(e)),
    }
}

fn moved() -> BindOutcome {
    BindOutcome { state: "created", note: String::new(), restart_failed: None }
}

pub async fn into_own(app: &App, auth: &AuthState, bound: Result<BindOutcome, String>) -> Result<BindOutcome, String> {
    let now = Now { left: LEFT.load(Ordering::SeqCst), shot: app.shot.is_some(), held: held(&app.data_dir, auth), from_env: identity::from_env(), apart: own_data::active() };
    if let Some(done) = stop(&now, bound) {
        return done;
    }
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let (c, token) = (&c, token.as_str());
    let claim = |key: String| async move { call(&c.client, &c.relay_url, token, "node_claim", Some(&key), serde_json::json!({})).await };
    switch_to(&app.data_dir, &identity::relay_home(), &identity::resolve()?.node, auth, claim, || create_node(app, c, token)).await?;
    LEFT.store(true, Ordering::SeqCst);
    Ok(moved())
}

pub async fn bind_at_startup(app: &App, auth: &AuthState, handle: &AppHandle) {
    if held(&app.data_dir, auth) {
        return;
    }
    if bind_this(app, auth).await.is_ok_and(|o| o.state == "other_account") {
        reopen_at_login(app, handle).await;
    }
}

pub async fn reopen_at_login(app: &App, handle: &AppHandle) {
    let failed = restart_now(app, handle.clone()).await.is_err();
    if let Some(w) = handle.get_webview_window("list").filter(|_| failed || cfg!(target_os = "android")) {
        if let Err(e) = w.eval("location.reload()") {
            elog!("[ASN] 回不了登入畫面：{e}");
        }
    }
}

#[path = "switch_tests.rs"]
#[cfg(test)]
mod tests;
