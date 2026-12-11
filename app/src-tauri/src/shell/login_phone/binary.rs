use std::path::{Path, PathBuf};

pub const MISSING: &str = "那台還沒安裝 Claude Code，請先在那台安裝";
pub const NOT_SERVICE: &str = "那台的 Claude Code 不是用這台的服務帳號安裝的，為了安全沒有開始授權。請用服務帳號重新安裝";
pub const WRITABLE: &str = "那台的 Claude Code 檔案別人也能改寫，為了安全沒有開始授權。請到那台收緊檔案權限";

#[derive(Debug, PartialEq, Eq)]
pub struct Checked {
    pub path: PathBuf,
}

#[cfg(unix)]
pub fn service_uid() -> u32 {
    unsafe { libc::geteuid() }
}

#[cfg(not(unix))]
pub fn service_uid() -> u32 {
    0
}

#[cfg(unix)]
pub fn check(found: Option<PathBuf>, euid: u32, owner_of: &dyn Fn(&std::fs::Metadata) -> u32, floor: &Path) -> Result<Checked, (&'static str, String)> {
    use std::os::unix::fs::PermissionsExt;
    let found = found.ok_or((MISSING, "claude not found".to_string()))?;
    let path = std::fs::canonicalize(&found).map_err(|e| (MISSING, format!("cannot resolve {}: {e}", found.display())))?;
    let meta = std::fs::metadata(&path).map_err(|e| (MISSING, format!("cannot stat {}: {e}", path.display())))?;
    if !meta.is_file() || meta.permissions().mode() & 0o111 == 0 {
        return Err((MISSING, format!("{} is not an executable file", path.display())));
    }
    if meta.permissions().mode() & 0o022 != 0 {
        return Err((WRITABLE, format!("{} is writable by others", path.display())));
    }
    let file_owner = owner_of(&meta);
    if file_owner != euid && file_owner != 0 {
        return Err((NOT_SERVICE, format!("{} owned by uid {file_owner}", path.display())));
    }
    let lexical_parent = found.parent().map(Path::to_path_buf);
    let chains = path.ancestors().skip(1).chain(lexical_parent.iter().flat_map(|p| p.ancestors()));
    for dir in chains.filter(|d| d.starts_with(floor)) {
        let m = std::fs::metadata(dir).map_err(|e| (MISSING, format!("cannot stat {}: {e}", dir.display())))?;
        let mode = m.permissions().mode();
        if mode & 0o022 != 0 && mode & 0o1000 == 0 {
            return Err((WRITABLE, format!("{} is writable by others", dir.display())));
        }
        let owner = owner_of(&m);
        if owner != euid && owner != 0 {
            return Err((NOT_SERVICE, format!("{} owned by uid {owner}", dir.display())));
        }
    }
    Ok(Checked { path })
}

#[cfg(not(unix))]
pub fn check(found: Option<PathBuf>, _euid: u32, _owner_of: &dyn Fn(&std::fs::Metadata) -> u32, _floor: &Path) -> Result<Checked, (&'static str, String)> {
    found.map(|path| Checked { path }).ok_or((MISSING, "claude not found".to_string()))
}

#[cfg(unix)]
pub fn real_owner(m: &std::fs::Metadata) -> u32 {
    use std::os::unix::fs::MetadataExt;
    m.uid()
}

#[cfg(not(unix))]
pub fn real_owner(_m: &std::fs::Metadata) -> u32 {
    0
}
