use super::net::Fetch;
use crate::i18n;

const LANG: &str = "zh-Hant";

const MAX_METADATA_BYTES: u64 = 256 * 1024;

#[derive(serde::Deserialize)]
struct NpmLatest {
    #[serde(rename = "name")]
    package: String,
    version: String,
}

pub fn url_of(package: &str) -> String {
    format!("https://registry.npmjs.org/{package}/latest")
}

pub fn latest_version(fetch: &dyn Fetch, package: &str, readable: fn(&str) -> bool) -> Result<String, String> {
    let text = fetch.get_text(&url_of(package), MAX_METADATA_BYTES)?;
    let got: NpmLatest = serde_json::from_str(&text).map_err(|_| i18n::text(LANG, "npm.latest_unread", &[]))?;
    if got.package != package {
        return Err(i18n::text(LANG, "npm.latest_mismatch", &[("package", package)]));
    }
    if !readable(&got.version) {
        return Err(i18n::text(LANG, "npm.latest_no_version", &[]));
    }
    Ok(got.version)
}
