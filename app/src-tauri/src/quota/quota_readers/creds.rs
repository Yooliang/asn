//! MiniMax 金鑰的存放：Windows 憑證管理員的讀寫與其他系統的退路。
use super::*;

// ---------- MiniMax key：Windows 憑證管理員 ----------
/// 憑證管理員裡正式項目的名稱前綴
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) const CRED_PREFIX: &str = "ASN/quota-minimax/";

/// 測試版一律用這個前綴（永遠不會等於正式前綴）；cred 層在測試版也只認這個前綴，其餘直接 panic
#[cfg(test)]
pub(super) const CRED_TEST_PREFIX: &str = "ASN-TEST/quota-minimax/";

#[cfg(not(test))]
pub(super) fn cred_target(email: &str) -> String {
    format!("{CRED_PREFIX}{email}")
}

#[cfg(test)]
pub(super) fn cred_target(email: &str) -> String {
    format!("{CRED_TEST_PREFIX}{email}")
}

pub(super) fn no_key() -> String {
    crate::i18n::text("zh-Hant", "quota.no_key", &[])
}

pub(super) fn no_keyring() -> String {
    crate::i18n::text("zh-Hant", "quota.no_keyring", &[])
}

pub(super) const STORED_AGAIN_MS: i64 = 60_000;

pub(super) fn key_help(why: &str) -> String {
    if why == crate::keystore::LOCKED {
        crate::i18n::text("zh-Hant", "quota.key_locked_read", &[])
    } else if why == no_keyring() {
        crate::i18n::text("zh-Hant", "quota.key_no_ring", &[])
    } else {
        crate::i18n::text("zh-Hant", "quota.key_unreadable", &[])
    }
}

#[cfg(windows)]
mod place {
    use super::*;

    pub fn read(_home: &Path, email: &str) -> Result<String, String> {
        cred::read(&cred_target(email)).ok_or_else(no_key)
    }

    pub fn write(_home: &Path, email: &str, key: &str) -> Result<(), String> {
        cred::write(&cred_target(email), key)
    }

    pub fn delete(_home: &Path, email: &str) -> Result<(), String> {
        cred::delete(&cred_target(email));
        Ok(())
    }

    pub fn has(home: &Path, email: &str) -> bool {
        read(home, email).is_ok()
    }

    pub fn supported(_home: &Path) -> bool {
        true
    }
}

#[cfg(target_os = "linux")]
mod place {
    use super::*;
    #[cfg(not(test))]
    use crate::keystore::linux::LinuxStore;
    #[cfg(test)]
    use super::minimax_tests::minimax_key_on_linux::TestRing as LinuxStore;

    pub fn read(home: &Path, email: &str) -> Result<String, String> {
        read_sealed(LinuxStore, home, email)
    }

    pub fn write(home: &Path, email: &str, key: &str) -> Result<(), String> {
        write_sealed(LinuxStore, home, email, key)
    }

    pub fn delete(home: &Path, email: &str) -> Result<(), String> {
        delete_sealed(home, email)
    }

    pub fn has(home: &Path, email: &str) -> bool {
        sealed_path(home, email).is_file()
    }

    pub fn supported(home: &Path) -> bool {
        keyring_guards(LinuxStore, home)
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod place {
    use super::*;

    pub fn read(_home: &Path, _email: &str) -> Result<String, String> {
        Err(no_key())
    }

    pub fn write(_home: &Path, _email: &str, _key: &str) -> Result<(), String> {
        Err(no_keyring())
    }

    pub fn delete(_home: &Path, _email: &str) -> Result<(), String> {
        Ok(())
    }

    pub fn has(_home: &Path, _email: &str) -> bool {
        false
    }

    pub fn supported(_home: &Path) -> bool {
        false
    }
}

pub(super) use place::{delete as delete_minimax_key, has as has_minimax_key, read as minimax_key, supported as minimax_supported, write as store_minimax_key};

#[cfg(target_os = "linux")]
mod sealed {
    use super::*;
    use crate::auth::Protector;
    use crate::keystore::{is_sealed, wrap_with, Purpose, SecretStore, SecretWrap, LOCKED};
    use sha2::{Digest, Sha256};

    fn file_of(email: &str) -> String {
        format!("quota-minimax-{}.bin", crate::hex_lower::hex_of(&Sha256::digest(email.as_bytes())[..16]))
    }

    pub fn sealed_path(home: &Path, email: &str) -> PathBuf {
        dir_of(home).join(file_of(email))
    }

    fn wrap<S: SecretStore>(store: S, home: &Path, email: &str) -> Result<SecretWrap<S>, String> {
        wrap_with(store, &dir_of(home), Purpose::MiniMaxKey, &file_of(email)).ok_or_else(no_keyring)
    }

    pub fn keyring_guards<S: SecretStore>(store: S, home: &Path) -> bool {
        wrap(store, home, "").is_ok()
    }

    pub fn write_sealed<S: SecretStore>(store: S, home: &Path, email: &str, key: &str) -> Result<(), String> {
        let bytes = wrap(store, home, email)?.protect(key.as_bytes()).map_err(|why| if why == LOCKED { format!("[settings:key_locked] {why}") } else { why })?;
        crate::private_fs::write_private(&sealed_path(home, email), &bytes).map_err(|e| e.to_string())
    }

    pub fn read_sealed<S: SecretStore>(store: S, home: &Path, email: &str) -> Result<String, String> {
        let bytes = std::fs::read(sealed_path(home, email)).map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { no_key() } else { crate::i18n::text("zh-Hant", "quota.key_file_unreadable", &[("why", &e.to_string())]) })?;
        if !is_sealed(&bytes) {
            return Err(no_key());
        }
        String::from_utf8(wrap(store, home, email)?.unprotect(&bytes)?).map_err(|_| no_key())
    }

    pub fn delete_sealed(home: &Path, email: &str) -> Result<(), String> {
        match std::fs::remove_file(sealed_path(home, email)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}
#[cfg(target_os = "linux")]
pub(super) use sealed::{delete_sealed, keyring_guards, read_sealed, sealed_path, write_sealed};
