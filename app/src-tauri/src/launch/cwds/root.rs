use super::super::config::canonical_launch_cwd;
use super::super::prefs::launch_prefs_get_sync;
use super::{dedupe_key, norm_path, str_list};
use serde_json::Value;
use std::path::Path;

pub fn is_disk_root(p: &str) -> bool {
    let Some(t) = norm_path(p) else { return false };
    if t == "/" || (cfg!(windows) && t == "\\") {
        return true;
    }
    let b = t.as_bytes();
    b.len() == 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
}

pub fn resolved_is_disk_root(p: &str) -> bool {
    is_disk_root(p) || canonical_launch_cwd(p).ok().is_some_and(|c| is_disk_root(&c.to_string_lossy()))
}

pub fn in_prefs_allow(data_dir: &Path, cwd: &str) -> bool {
    let Some(p) = norm_path(cwd) else { return false };
    let prefs = launch_prefs_get_sync(data_dir).unwrap_or(Value::Null);
    str_list(&prefs, "cwdAllow").iter().any(|x| norm_path(x).map(|y| dedupe_key(&y) == dedupe_key(&p)).unwrap_or(false))
}

