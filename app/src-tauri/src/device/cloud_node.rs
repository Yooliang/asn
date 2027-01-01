use crate::i18n::text;
use crate::relay::Relay;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::Path;
use std::sync::Arc;

pub const FILE: &str = "cloud-node";
const LANG: &str = "zh-Hant";

pub fn name(raw: &str) -> Result<String, String> {
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) || name.starts_with("--") {
        return Err(text(LANG, "headless.cloud_name_bad", &[]));
    }
    Ok(name.to_string())
}

pub fn instructions(user_code: &str, minutes: u64) -> Vec<String> {
    vec![
        text(LANG, "headless.cloud_code", &[("code", user_code)]),
        text(LANG, "headless.cloud_code_where", &[]),
        text(LANG, "headless.cloud_code_check", &[("minutes", &minutes.to_string())]),
    ]
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Account {
    vendor: String,
    email: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Joined {
    account: Option<Account>,
}

pub fn joined(work_dir: &Path, id: &str, account: Option<Account>) -> Vec<String> {
    let mut said = vec![text(LANG, "headless.cloud_joined", &[("id", id)])];
    if let Some(who) = &account {
        said.push(text(LANG, "headless.cloud_account", &[("vendor", &who.vendor), ("email", &who.email)]));
    }
    let note = json!(Joined { account }).to_string();
    let marked = crate::private_fs::create_dir_all(work_dir).and_then(|()| crate::settings::atomic::write(&work_dir.join(FILE), note.as_bytes(), crate::settings::atomic::SETTINGS));
    if let Err(e) = marked {
        elog!("[ASN] {FILE}: {e}");
        said.push(text(LANG, "headless.cloud_not_marked", &[("dir", &work_dir.display().to_string())]));
    }
    said
}

pub fn env_hint(home: Option<&str>, url: Option<&str>) -> Option<String> {
    let set: Vec<String> = [("ASN_HOME", home), ("ASN_RELAY_URL", url)].iter().filter_map(|(k, v)| Some(format!("{k}={}", (*v)?))).collect();
    (!set.is_empty()).then(|| text(LANG, "headless.cloud_env", &[("env", &set.join(" "))]))
}

pub fn login_with_cloud(said: &str) -> String {
    said.replace("asn-bridge login --cloud", "asn-bridge login").replace("asn-bridge login", "asn-bridge login --cloud")
}

pub fn login_words(work_dir: &Path, said: &str) -> String {
    if work_dir.join(FILE).is_file() {
        return login_with_cloud(said);
    }
    said.to_string()
}

pub fn relay_words(relay: &Relay, said: &str) -> String {
    if relay.has_caps_source(FILE) {
        return login_with_cloud(said);
    }
    said.to_string()
}

pub fn tell(relay: &Relay, work_dir: &Path, stays: bool) {
    if work_dir.join(FILE).is_file() {
        let caps = json!({ "cloud_presence": 1, "residency": if stays { 1 } else { 2 } });
        relay.set_caps_source(FILE, Arc::new(move || Some(caps.clone())));
    }
}

#[cfg(desktop)]
pub fn keep_account(work_dir: &Path, inbox: &Path) {
    use crate::inbox_mode::report;
    let note = std::fs::read(work_dir.join(FILE)).unwrap_or_default();
    let Some(who) = serde_json::from_slice::<Joined>(&note).ok().and_then(|j| j.account) else { return };
    if report::read(inbox).is_ok_and(|r| r.account.is_none()) {
        if let Err(e) = report::change(inbox, |r| r.owned_by(who.vendor, Some(who.email), String::new())) {
            elog!("[ASN] {FILE}: account not kept: {e}");
        }
    }
}
