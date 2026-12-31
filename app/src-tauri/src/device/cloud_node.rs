use crate::i18n::text;
use crate::relay::Relay;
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

pub fn joined(work_dir: &Path, id: &str) -> Vec<String> {
    let mut said = vec![text(LANG, "headless.cloud_joined", &[("id", id)])];
    let marked = crate::private_fs::create_dir_all(work_dir).and_then(|()| crate::settings::atomic::write(&work_dir.join(FILE), b"1", crate::settings::atomic::SETTINGS));
    if let Err(e) = marked {
        elog!("[ASN] {FILE}: {e}");
        said.push(text(LANG, "headless.cloud_not_marked", &[]));
    }
    said
}

pub fn tell(relay: &Relay, work_dir: &Path, stays: bool) {
    if work_dir.join(FILE).is_file() {
        let caps = json!({ "cloud_presence": 1, "residency": if stays { 1 } else { 2 } });
        relay.set_caps_source(FILE, Arc::new(move || Some(caps.clone())));
    }
}
