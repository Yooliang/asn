use super::{bind_this, create_node, created, ctx, restart_now, restrict_file, with_restart_result, write_node_files, BindOutcome, CallErr};
use crate::auth::AuthState;
use crate::{identity, App};
use crate::own_data::shared;
use crate::settings::atomic;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::future::Future;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const OWNER_FILE: &str = "login_owner.json";
const SWITCH_FILE: &str = "account_switch.json";
const DATA_FILES: [&str; 14] = ["desktop-owner", "asn-chats", "asn-me", "asn-onboard", "settings.", "acct-", "account-security.", "agent-setup-prefs", "bridge.json", "device_key", "device_known", "device-key", "view_seen", "term-remote"];
const DATA_DIRS: [&str; 2] = ["consent", "received"];
const KEPT: [&str; 6] = ["workers", "cwd", "ledger", "handoff", "agents.json", "launcher.json"];

const NOT_ASKED_TEXT: &str = "這台不需要換帳號，請重新開啟 ASN";
const ENV_ID_TEXT: &str = "這台的 ASN 身分是用環境變數指定的，不能在這裡改";

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(tag = "state", rename_all = "lowercase")]
enum Owner {
    Mine { who: String },
    Other,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
struct Switch {
    from: String,
    to: String,
}

fn read<T: serde::de::DeserializeOwned>(file: &Path) -> Option<T> {
    serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()
}

fn save<T: Serialize>(file: &Path, v: &T) -> Result<(), String> {
    let text = serde_json::to_string(v).map_err(|e| format!("存不了設定：{e}"))?;
    atomic::write(file, text.as_bytes(), atomic::SETTINGS).map_err(|e| format!("存不了設定：{e}"))
}

fn drop_file(file: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(file) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

pub fn blocked(data_dir: &Path) -> bool {
    read::<Owner>(&shared(data_dir).join(OWNER_FILE)) == Some(Owner::Other)
}

fn forget(data_dir: &Path) -> Result<(), String> {
    drop_file(&shared(data_dir).join(OWNER_FILE)).map_err(|e| format!("清不掉設定：{e}"))
}

pub fn held(data_dir: &Path, auth: &AuthState) -> bool {
    let now = auth.status();
    blocked(data_dir) || (now.signed_in && last_is_other(data_dir, &crate::attach_cache::owner_key(now.email.as_deref())))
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

pub fn after_claim(data_dir: &Path, who: &str, r: Result<Value, CallErr>) -> Result<BindOutcome, String> {
    let file = shared(data_dir).join(OWNER_FILE);
    match &r {
        Ok(_) => save(&file, &Owner::Mine { who: who.into() })?,
        Err(e) if e.code == "already_claimed" => save(&file, &Owner::Other)?,
        Err(e) => match read::<Owner>(&file) {
            None => {}
            Some(Owner::Mine { who: w }) if w == who => {}
            Some(_) => return Err(e.text.clone()),
        },
    }
    Ok(super::claim_outcome(r))
}

pub fn begin(data_dir: &Path, from: &str, to: &str, write_node: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    let file = shared(data_dir).join(SWITCH_FILE);
    save(&file, &Switch { from: from.into(), to: to.into() })?;
    if let Err(e) = write_node() {
        if let Err(left) = drop_file(&file) {
            elog!("[ASN] 換帳號的記號清不掉：{left}");
        }
        return Err(e);
    }
    forget(data_dir)
}

pub fn finish_at_startup(data_dir: &Path, relay_home: &Path, node: &str) {
    let file = shared(data_dir).join(SWITCH_FILE);
    let Some(s) = read::<Switch>(&file) else { return };
    if s.to == node && s.from != node && identity::valid_id(&s.from) {
        let left = clear(data_dir, relay_home, &s.from);
        if !left.is_empty() {
            elog!("[ASN] 換帳號：還有 {} 個檔案刪不掉，下次開啟再刪", left.len());
            return;
        }
    }
    if let Err(e) = drop_file(&file) {
        elog!("[ASN] 換帳號的記號清不掉：{e}");
    }
}

fn clear(data_dir: &Path, relay_home: &Path, from: &str) -> Vec<PathBuf> {
    let mut left = vec![];
    let mut gone = |p: PathBuf| {
        let r = if p.is_dir() { std::fs::remove_dir_all(&p) } else { drop_file(&p) };
        if r.is_err() {
            left.push(p);
        }
    };
    for (name, path) in entries(data_dir) {
        if DATA_FILES.iter().any(|f| name.starts_with(f)) || DATA_DIRS.contains(&name.as_str()) {
            gone(path);
        }
    }
    let work = identity::work_dir(relay_home, from);
    for (file, path) in entries(&work) {
        if !KEPT.contains(&file.as_str()) && !file.starts_with("agents.json.bak-") {
            gone(path);
        }
    }
    gone(relay_home.join("inbox"));
    if entries(&work).is_empty() {
        gone(work);
    }
    if crate::secret_file::remove_node_key(relay_home, from).is_err() {
        left.push(relay_home.into());
    }
    left
}

fn entries(dir: &Path) -> Vec<(String, PathBuf)> {
    std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| (e.file_name().to_string_lossy().into_owned(), e.path())).collect()
}

pub fn owner_of(auth: &AuthState) -> String {
    crate::attach_cache::owner_key(auth.status().email.as_deref())
}

pub async fn take_over(app: &App, auth: &AuthState, handle: AppHandle) -> Result<BindOutcome, String> {
    if app.shot.is_some() || !blocked(&app.data_dir) {
        return Err(NOT_ASKED_TEXT.into());
    }
    if identity::from_env() {
        return Err(ENV_ID_TEXT.into());
    }
    let old = identity::resolve()?.node;
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let (id, key) = create_node(app, &c, &token).await?;
    begin(&app.data_dir, &old, &id, || write_node_files(&identity::relay_home(), &id, &key, restrict_file))?;
    crate::clear_attach_cache(&handle);
    let restart = restart_now(app, handle).await;
    Ok(with_restart_result(created(), restart))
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
