use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

const START_JSON: &str = include_str!("../../../../supabase/functions/_shared/account_security_start.json");
pub const CACHE_FILE: &str = "account-security.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AccountSecurity {
    pub remote_launch: bool,
    pub mobile_view: bool,
    pub perm_phone: bool,
    pub remote_control: bool,
    pub allow_switch: bool,
}

impl AccountSecurity {
    pub const fn all(on: bool) -> Self {
        Self { remote_launch: on, mobile_view: on, perm_phone: on, remote_control: on, allow_switch: on }
    }
}

fn start_map() -> Map<String, Value> {
    serde_json::from_str::<Value>(START_JSON).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

fn resolve(stored: &Map<String, Value>) -> AccountSecurity {
    let start = start_map();
    let flag = |k: &str| stored.get(k).and_then(Value::as_bool).or_else(|| start.get(k).and_then(Value::as_bool)).unwrap_or(false);
    AccountSecurity { remote_launch: flag("remote_launch"), mobile_view: flag("mobile_view"), perm_phone: flag("perm_phone"), remote_control: flag("remote_control"), allow_switch: flag("allow_switch") }
}

pub fn start() -> AccountSecurity {
    resolve(&Map::new())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Known {
    Read,
    NotYet,
    Unreadable,
}

static BROKEN_LOGGED: AtomicBool = AtomicBool::new(false);
static ANSWERED_WITHOUT: AtomicBool = AtomicBool::new(false);

pub fn answered_without() -> bool {
    ANSWERED_WITHOUT.load(Ordering::SeqCst)
}

pub fn set_answered_without(on: bool) -> bool {
    ANSWERED_WITHOUT.swap(on, Ordering::SeqCst)
}

pub fn security_in(v: &Value) -> Option<Map<String, Value>> {
    v.get("security").and_then(Value::as_object).filter(|m| m.values().all(Value::is_boolean)).cloned()
}

pub fn cache_path(data_dir: &Path) -> PathBuf {
    data_dir.join(CACHE_FILE)
}

pub fn save(data_dir: &Path, security: &Map<String, Value>) -> Result<(), String> {
    let text = Value::Object(security.clone()).to_string();
    if std::fs::read_to_string(cache_path(data_dir)).is_ok_and(|old| old == text) {
        BROKEN_LOGGED.store(false, Ordering::SeqCst);
        return Ok(());
    }
    super::atomic::write(&cache_path(data_dir), text.as_bytes(), super::atomic::STATE).map(|()| BROKEN_LOGGED.store(false, Ordering::SeqCst)).map_err(|e| {
        elog!("[ASN] 帳號安全性設定存不進這台（{e}）");
        "帳號的安全性設定存不進這台電腦".to_string()
    })
}

pub fn save_from(data_dir: &Path, reply: &Value) -> bool {
    security_in(reply).is_some_and(|m| save(data_dir, &m).is_ok())
}

pub fn forget(data_dir: &Path) -> Result<(), String> {
    set_answered_without(false);
    match std::fs::remove_file(cache_path(data_dir)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => {
            elog!("[ASN] 帳號安全性設定的副本刪不掉（{e}）");
            Err("上一個帳號的安全性設定清不掉".to_string())
        }
    }
}

pub fn read(data_dir: &Path) -> (AccountSecurity, Known) {
    let text = match std::fs::read_to_string(cache_path(data_dir)) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (start(), Known::NotYet),
        Err(e) => return broken(&e.to_string()),
    };
    match serde_json::from_str::<Value>(&text).ok().as_ref().and_then(Value::as_object) {
        Some(m) if m.values().all(Value::is_boolean) => (resolve(m), Known::Read),
        _ => broken("格式不對"),
    }
}

pub fn screen_reading(data_dir: &Path) -> bool {
    const KEY: &str = "screen_reading";
    let on = |m: &Map<String, Value>| m.get(KEY).and_then(Value::as_bool);
    match std::fs::read_to_string(cache_path(data_dir)) {
        Ok(text) => serde_json::from_str::<Value>(&text).ok().as_ref().and_then(Value::as_object).is_some_and(|m| on(m).or_else(|| on(&start_map())).unwrap_or(false)),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound && on(&start_map()).unwrap_or(false),
    }
}

fn broken(why: &str) -> (AccountSecurity, Known) {
    if !BROKEN_LOGGED.swap(true, Ordering::SeqCst) {
        elog!("[ASN] 帳號安全性設定的副本讀不出來（{why}），先照這台原本的設定、不放寬，等向後台讀到再照帳號值");
    }
    (start(), Known::Unreadable)
}

#[cfg(test)]
pub fn current(data_dir: &Path) -> AccountSecurity {
    read(data_dir).0
}

pub fn no_looser(read: (AccountSecurity, Known), local: AccountSecurity) -> AccountSecurity {
    let (a, k) = read;
    if k == Known::Read {
        return a;
    }
    AccountSecurity { remote_launch: a.remote_launch && local.remote_launch, mobile_view: a.mobile_view && local.mobile_view, perm_phone: a.perm_phone && local.perm_phone, remote_control: a.remote_control && local.remote_control, allow_switch: a.allow_switch && local.allow_switch }
}

pub const LOCAL_ALL_ON: AccountSecurity = AccountSecurity::all(true);

pub fn known(data_dir: &Path) -> Known {
    read(data_dir).1
}

pub fn pending_note(k: Known) -> Option<&'static str> {
    match k {
        Known::Read => None,
        Known::NotYet => Some("還沒從帳號讀到安全性設定，這幾項先照這台原本的設定，原本關著的不會打開，連上後台讀到就照帳號的值。"),
        Known::Unreadable => Some("這台存的帳號安全性設定讀不出來，這幾項先照這台原本的設定，原本關著的不會打開，向後台重新讀到就照帳號的值。"),
    }
}

#[cfg(test)]
#[path = "account_security_tests.rs"]
mod tests;

#[cfg(test)]
pub fn put(data_dir: &Path, key: &str, on: bool) -> Result<(), String> {
    let mut m = std::fs::read_to_string(cache_path(data_dir)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default();
    m.insert(key.to_string(), Value::Bool(on));
    save(data_dir, &m)
}
