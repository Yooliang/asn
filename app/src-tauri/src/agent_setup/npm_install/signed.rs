use super::{Fail, HOST, LANG};
use crate::agent_setup::net::Fetch;
use crate::agent_setup::verified_install::hex;
use crate::i18n::text;
use base64::Engine as _;
use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_ASN1};
use serde::Deserialize;

const MAX: u64 = 1 << 20;
const KEY_ID: &str = "SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U";
const KEY: &str = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEY6Ya7W++7aUPzvMTrezH6Ycx3c+HOKYCcNGybJZSCJq/fd7Qa8uuAKtdIkUQtQiEKERhAmE5lMMJhP8OkDOa2g==";
const KEY_HEAD: usize = 26;

#[derive(Debug)]
pub struct Release {
    pub version: String,
    pub url: String,
    pub sum: String,
    pub node: String,
}

#[derive(Deserialize)]
struct Listing {
    #[serde(rename = "name")]
    package: String,
    version: String,
    #[serde(default)]
    engines: serde_json::Value,
    dist: Dist,
}

#[derive(Deserialize)]
struct Dist {
    integrity: String,
    #[serde(default)]
    signatures: Vec<Signature>,
}

#[derive(Deserialize)]
struct Signature {
    keyid: String,
    sig: String,
}

fn decode(s: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::STANDARD.decode(s).ok()
}

pub fn plain_version(v: &str) -> bool {
    v.len() <= 40 && v.starts_with(|c: char| c.is_ascii_digit()) && v.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-')) && !v.contains("..")
}

fn signed_by_npm(l: &Listing) -> bool {
    let said = format!("{}@{}:{}", l.package, l.version, l.dist.integrity);
    let key = decode(KEY).unwrap_or_default();
    let key = UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, key.get(KEY_HEAD..).unwrap_or_default());
    l.dist.signatures.iter().filter(|s| s.keyid == KEY_ID).filter_map(|s| decode(&s.sig)).any(|sig| key.verify(said.as_bytes(), &sig).is_ok())
}

pub fn latest(fetch: &dyn Fetch, package: &str) -> Result<Release, Fail> {
    at(fetch, package, "latest")
}

pub fn at(fetch: &dyn Fetch, package: &str, which: &str) -> Result<Release, Fail> {
    let strange = |raw: String| Fail::new(text(LANG, "npm.bad_answer", &[]), raw);
    let body = fetch.get_text(&format!("https://{HOST}/{package}/{which}"), MAX).map_err(|e| Fail::new(text(LANG, "npm.not_reached", &[]), e))?;
    let l: Listing = serde_json::from_str(&body).map_err(|e| strange(e.to_string()))?;
    let sum = l.dist.integrity.strip_prefix("sha512-").and_then(decode).filter(|sum| sum.len() == 64);
    let asked = which == "latest" || which == l.version;
    let (Some(sum), true, true) = (sum, l.package == package && asked, plain_version(&l.version)) else {
        return Err(strange(format!("asked for {package}@{which}, got {}@{} {}", l.package, l.version, l.dist.integrity)));
    };
    if !signed_by_npm(&l) {
        return Err(Fail::new(text(LANG, "npm.bad_signature", &[]), format!("{}@{} has no valid signature from {KEY_ID}", l.package, l.version)));
    }
    let file = package.rsplit('/').next().unwrap_or(package);
    let node = l.engines["node"].as_str().unwrap_or_default().to_string();
    Ok(Release { url: format!("https://{HOST}/{package}/-/{file}-{}.tgz", l.version), sum: hex(&sum), node, version: l.version })
}
