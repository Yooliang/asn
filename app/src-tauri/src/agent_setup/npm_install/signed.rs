use super::{Fail, LANG, REGISTRY};
use crate::agent_setup::net::Fetch;
use crate::agent_setup::npm_latest;
use crate::i18n;
use base64::Engine as _;
use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_ASN1};
use serde::Deserialize;

const MAX: u64 = 1 << 20;
const P256_HEAD: [u8; 26] = [0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00];

pub struct Release {
    pub version: String,
    pub integrity: String,
    pub node: String,
    pub provenance: bool,
}

#[derive(Deserialize)]
struct Package {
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
    attestations: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct Signature {
    keyid: String,
    sig: String,
}

#[derive(Deserialize)]
struct Keys {
    keys: Vec<Key>,
}

#[derive(Deserialize)]
struct Key {
    keyid: String,
    key: String,
    scheme: String,
    expires: Option<String>,
}

fn unreachable(raw: String) -> Fail {
    Fail::new(i18n::text(LANG, "npm.not_reached", &[]), raw)
}

fn strange(raw: impl Into<String>) -> Fail {
    Fail::new(i18n::text(LANG, "npm.bad_answer", &[]), raw)
}

fn unsigned(raw: impl Into<String>) -> Fail {
    Fail::new(i18n::text(LANG, "npm.bad_signature", &[]), raw)
}

fn plain_version(v: &str) -> bool {
    v.len() <= 40 && v.starts_with(|c: char| c.is_ascii_digit()) && v.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
}

fn decode(s: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::STANDARD.decode(s).ok()
}

fn current(key: &Key, now: i64) -> bool {
    match &key.expires {
        None => true,
        Some(at) => crate::timeutil::parse_ts_ms(at).is_some_and(|at| at > now),
    }
}

fn verified(p: &Package, keys: &Keys, now: i64) -> Result<(), Fail> {
    let signed = format!("{}@{}:{}", p.package, p.version, p.dist.integrity);
    let mut passed = false;
    for key in keys.keys.iter().filter(|k| current(k, now) && k.scheme == "ecdsa-sha2-nistp256") {
        for s in p.dist.signatures.iter().filter(|s| s.keyid == key.keyid) {
            let der = decode(&key.key).ok_or_else(|| unsigned("cannot read the npm public key"))?;
            let point = der.strip_prefix(&P256_HEAD[..]).ok_or_else(|| unsigned("the npm public key is not the expected kind"))?;
            let sig = decode(&s.sig).ok_or_else(|| unsigned("cannot read the signature"))?;
            UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, point).verify(signed.as_bytes(), &sig).map_err(|_| unsigned(format!("{signed} signature does not match ({})", key.keyid)))?;
            passed = true;
        }
    }
    if passed { Ok(()) } else { Err(unsigned(format!("{signed} has no signature that is still valid"))) }
}

pub fn latest(fetch: &dyn Fetch, package: &str) -> Result<Release, Fail> {
    latest_at(fetch, package, crate::heartbeat::now_ms() as i64)
}

pub fn latest_at(fetch: &dyn Fetch, package: &str, now: i64) -> Result<Release, Fail> {
    let text = fetch.get_text(&npm_latest::url_of(package), MAX).map_err(unreachable)?;
    let p: Package = serde_json::from_str(&text).map_err(|e| strange(e.to_string()))?;
    if p.package != package || !plain_version(&p.version) || !p.dist.integrity.starts_with("sha512-") {
        return Err(strange(format!("asked for {package}, got {}@{} {}", p.package, p.version, p.dist.integrity)));
    }
    let keys = fetch.get_text(&format!("{REGISTRY}-/npm/v1/keys"), MAX).map_err(unreachable)?;
    let keys: Keys = serde_json::from_str(&keys).map_err(|e| strange(e.to_string()))?;
    verified(&p, &keys, now)?;
    Ok(Release { node: p.engines["node"].as_str().unwrap_or_default().to_string(), provenance: p.dist.attestations.is_some_and(|a| a["provenance"].is_object()), version: p.version, integrity: p.dist.integrity })
}
