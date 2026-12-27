use super::net::Fetch;
use super::verified_install::valid_version;

const PACKAGE: &str = "@earendil-works/pi-coding-agent";
pub const URL: &str = "https://registry.npmjs.org/@earendil-works/pi-coding-agent/latest";
const MAX_METADATA_BYTES: u64 = 256 * 1024;

#[derive(serde::Deserialize)]
struct NpmLatest {
    #[serde(rename = "name")]
    package: String,
    version: String,
}

pub fn latest_version(fetch: &dyn Fetch) -> Result<String, String> {
    let text = fetch.get_text(URL, MAX_METADATA_BYTES)?;
    let got: NpmLatest = serde_json::from_str(&text).map_err(|_| "npm 的套件資料讀不懂".to_string())?;
    if got.package != PACKAGE {
        return Err("npm 回的不是 pi 這個套件".into());
    }
    if !valid_version(&got.version) {
        return Err("npm 的套件資料沒有看得懂的版本號".into());
    }
    Ok(got.version)
}
