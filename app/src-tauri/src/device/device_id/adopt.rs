use super::*;

pub struct PendingKey {
    doc: zeroize::Zeroizing<Vec<u8>>,
    public: String,
}

impl PendingKey {
    pub fn public_b64(&self) -> &str {
        &self.public
    }
}

impl std::fmt::Debug for PendingKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PendingKey").field("public", &self.public).field("secret", &"<不顯示>").finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Adopted {
    Written,
    Kept,
}

pub fn generate_pending() -> Result<PendingKey, String> {
    let doc = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).map_err(|_| "產生設備金鑰失敗".to_string())?;
    let public = DeviceKey::from_pkcs8(doc.as_ref())?.public_b64();
    Ok(PendingKey { doc: zeroize::Zeroizing::new(doc.as_ref().to_vec()), public })
}

pub fn adopt(dir: &Path, pending: &PendingKey, prot: &dyn crate::auth::Protector) -> Result<Adopted, String> {
    crate::private_fs::create_dir_all(dir).map_err(|e| format!("建不了資料夾：{e}"))?;
    let path = dir.join(KEY_FILE);
    if path.exists() {
        return Ok(Adopted::Kept);
    }
    let sealed = prot.protect(&pending.doc)?;
    if !write_private_new(&path, B64.encode(sealed).as_bytes()).map_err(|e| format!("存設備金鑰失敗：{e}"))? {
        return Ok(Adopted::Kept);
    }
    if load_or_create(dir, prot)?.public_b64() != pending.public {
        return Err("設備金鑰存完讀回不一致".to_string());
    }
    Ok(Adopted::Written)
}

#[cfg(test)]
#[path = "adopt_tests.rs"]
mod adopt_tests;
