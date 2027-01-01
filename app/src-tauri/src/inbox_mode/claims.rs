use crate::inbox_ledger::CLAIM_MS;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

const DIR: &str = "processing";
const LOCK: &str = "processing.lock";

fn file(dir: &Path, id: &str) -> PathBuf {
    dir.join(DIR).join(format!("{:x}", Sha256::digest(id.as_bytes())))
}

fn fresh(path: &Path) -> bool {
    let Ok(at) = std::fs::metadata(path).and_then(|m| m.modified()) else { return false };
    let now = SystemTime::now();
    let apart = now.duration_since(at).or_else(|_| at.duration_since(now)).unwrap_or_default();
    apart < Duration::from_millis(CLAIM_MS as u64)
}

pub(crate) fn held(dir: &Path, id: &str) -> bool {
    fresh(&file(dir, id))
}

pub(crate) fn claim(dir: &Path, id: &str) -> std::io::Result<bool> {
    crate::private_fs::create_dir_all(&dir.join(DIR))?;
    let _alone = crate::file_lock::exclusive(&dir.join(LOCK))?;
    if held(dir, id) {
        return Ok(false);
    }
    for old in std::fs::read_dir(dir.join(DIR))?.flatten().map(|f| f.path()).filter(|p| !fresh(p)) {
        std::fs::remove_file(old)?;
    }
    crate::private_fs::write_private(&file(dir, id), id.as_bytes())?;
    Ok(true)
}

pub(crate) fn release(dir: &Path, id: &str) -> std::io::Result<bool> {
    match std::fs::remove_file(file(dir, id)) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}
