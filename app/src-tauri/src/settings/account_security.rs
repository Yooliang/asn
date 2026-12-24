use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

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

pub fn security_in(v: &Value) -> Option<Map<String, Value>> {
    v.get("security").and_then(Value::as_object).filter(|m| m.values().all(Value::is_boolean)).cloned()
}

pub fn cache_path(data_dir: &Path) -> PathBuf {
    data_dir.join(CACHE_FILE)
}

pub fn save(data_dir: &Path, security: &Map<String, Value>) -> Result<(), String> {
    let text = Value::Object(security.clone()).to_string();
    super::atomic::write(&cache_path(data_dir), text.as_bytes(), super::atomic::STATE).map_err(|e| {
        elog!("[ASN] 帳號安全性設定存不進這台（{e}）");
        "帳號的安全性設定存不進這台電腦".to_string()
    })
}

pub fn save_from(data_dir: &Path, reply: &Value) -> bool {
    security_in(reply).is_some_and(|m| save(data_dir, &m).is_ok())
}

pub fn forget(data_dir: &Path) -> Result<(), String> {
    match std::fs::remove_file(cache_path(data_dir)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => {
            elog!("[ASN] 帳號安全性設定的副本刪不掉（{e}）");
            Err("上一個帳號的安全性設定清不掉".to_string())
        }
    }
}

pub fn current(data_dir: &Path) -> AccountSecurity {
    let cached = std::fs::read_to_string(cache_path(data_dir)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
    match cached.as_ref().and_then(Value::as_object) {
        Some(m) if m.values().all(Value::is_boolean) => resolve(m),
        _ => start(),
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
