use super::net::Fetch;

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
    let got: NpmLatest = serde_json::from_str(&text).map_err(|_| "npm 的套件資料讀不懂".to_string())?;
    if got.package != package {
        return Err(format!("npm 回的不是 {package} 這個套件"));
    }
    if !readable(&got.version) {
        return Err("npm 的套件資料沒有看得懂的版本號".into());
    }
    Ok(got.version)
}
