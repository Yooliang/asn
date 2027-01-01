use crate::device_login::{Started, CODE_TTL_SECS};
use crate::heartbeat::now_ms;
use crate::i18n::text;
use crate::settings::atomic;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const FILE: &str = "cloud-claim.json";
const LANG: &str = "zh-Hant";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ask<'a> {
    pub name: Option<&'a str>,
    pub wait: bool,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Kept {
    url: String,
    called: Option<String>,
    user_code: String,
    device_code: String,
    interval: u64,
    expires_at: u64,
}

fn file(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

pub fn waiting(st: &Started) -> String {
    text(LANG, "headless.cloud_waiting", &[("minutes", &(st.expires_in / 60).max(1).to_string())])
}

pub fn expired() -> String {
    text(LANG, "headless.cloud_expired", &[])
}

pub fn already(id: &str) -> String {
    text(LANG, "headless.cloud_already", &[("id", id)])
}

pub fn rejoin(id: &str) -> String {
    text(LANG, "headless.cloud_rejoin", &[("id", id)])
}

fn read(dir: &Path, url: &str) -> Option<(Kept, u64)> {
    let kept: Kept = crate::json_state::load_or_default(&file(dir), "not valid JSON", "unreadable").unwrap_or_else(|e| {
        elog!("[ASN] pending cloud login: {e}");
        Kept::default()
    });
    let left = (kept.expires_at.saturating_sub(now_ms()) / 1000).min(CODE_TTL_SECS);
    (kept.url == url).then_some((kept, left))
}

pub fn alive(dir: &Path, url: &str) -> bool {
    read(dir, url).is_some_and(|(_, left)| left > 0)
}

pub fn kept(dir: &Path, url: &str, called: Option<&str>, say: &dyn Fn(&str)) -> Option<Started> {
    let (kept, left) = read(dir, url)?;
    if left == 0 {
        say(&text(LANG, "headless.cloud_last_expired", &[]));
        return None;
    }
    if let Some(name) = called.filter(|n| kept.called.as_deref() != Some(*n)) {
        say(&text(LANG, "headless.cloud_again_name", &[("name", name)]));
    }
    Some(Started { user_code: kept.user_code, device_code: kept.device_code, interval: kept.interval, expires_in: left })
}

pub fn keep(dir: &Path, url: &str, called: Option<&str>, st: &Started) -> Result<(), String> {
    let kept = Kept { url: url.into(), called: called.map(String::from), user_code: st.user_code.clone(), device_code: st.device_code.clone(), interval: st.interval, expires_at: now_ms() + st.expires_in * 1000 };
    write(dir, &serde_json::to_vec(&kept).map_err(|e| e.to_string())?)
}

pub fn room(dir: &Path) -> Result<(), String> {
    write(dir, b"{}")
}

fn write(dir: &Path, body: &[u8]) -> Result<(), String> {
    crate::private_fs::create_dir_all(dir).and_then(|()| atomic::write(&file(dir), body, atomic::QUEUE)).map_err(|e| {
        elog!("[ASN] {FILE} not kept: {e}");
        text(LANG, "headless.cloud_not_kept", &[("dir", &dir.display().to_string())])
    })
}

pub async fn still_in(dir: &Path, url: &str, id: &str) -> Result<bool, String> {
    let Ok(key) = crate::identity::read_key(dir, id, None) else { return Ok(false) };
    let relay = crate::relay::Relay::new(url.trim_end_matches('/').to_string(), key, id.to_string(), String::new());
    match relay.list().await {
        Err(e) if crate::relay::is_tenant_inactive(&e) => Err(crate::relay::TENANT_INACTIVE_TEXT.to_string()),
        Err(e) => Ok(!e.contains(crate::key_bind::UNAUTHORIZED_MARK)),
        Ok(_) => Ok(true),
    }
}

pub fn forget(dir: &Path) {
    match std::fs::remove_file(file(dir)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => elog!("[ASN] {FILE} not removed: {e}"),
        _ => {}
    }
}
