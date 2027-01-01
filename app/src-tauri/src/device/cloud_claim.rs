use crate::device_login::Started;
use crate::heartbeat::now_ms;
use crate::i18n::text;
use serde::{Deserialize, Serialize};
use std::path::Path;

pub const FILE: &str = "cloud-claim.json";
const LANG: &str = "zh-Hant";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ask<'a> {
    pub name: Option<&'a str>,
    pub wait: bool,
}

#[derive(Serialize, Deserialize)]
struct Kept {
    url: String,
    name: Option<String>,
    user_code: String,
    device_code: String,
    interval: u64,
    expires_at: u64,
}

pub fn waiting() -> String {
    text(LANG, "headless.cloud_waiting", &[])
}

pub fn expired() -> String {
    text(LANG, "headless.cloud_expired", &[])
}

pub fn kept(dir: &Path, url: &str, name: Option<&str>, say: &dyn Fn(&str)) -> Option<Started> {
    let kept: Kept = serde_json::from_slice(&std::fs::read(dir.join(FILE)).ok()?).ok()?;
    let left = kept.expires_at.saturating_sub(now_ms()) / 1000;
    if kept.url != url || left == 0 {
        return None;
    }
    say(&text(LANG, "headless.cloud_again", &[]));
    if let Some(name) = name.filter(|n| kept.name.as_deref() != Some(*n)) {
        say(&text(LANG, "headless.cloud_again_name", &[("name", name)]));
    }
    Some(Started { user_code: kept.user_code, device_code: kept.device_code, interval: kept.interval, expires_in: left })
}

pub fn keep(dir: &Path, url: &str, name: Option<&str>, st: &Started) {
    let kept = Kept { url: url.into(), name: name.map(String::from), user_code: st.user_code.clone(), device_code: st.device_code.clone(), interval: st.interval, expires_at: now_ms() + st.expires_in * 1000 };
    let saved = serde_json::to_vec(&kept).map_err(std::io::Error::from).and_then(|body| {
        crate::private_fs::create_dir_all(dir)?;
        crate::private_fs::write_private(&dir.join(FILE), &body)
    });
    if let Err(e) = saved {
        elog!("[ASN] {FILE} not kept: {e}");
    }
}

pub fn forget(dir: &Path) {
    match std::fs::remove_file(dir.join(FILE)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => elog!("[ASN] {FILE} not removed: {e}"),
        _ => {}
    }
}
