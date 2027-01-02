#[cfg(unix)]
use std::path::Path;
use std::path::PathBuf;

pub const MISSING: &str = "那台還沒安裝 Claude Code，請先在那台安裝，再按重來";
#[cfg(unix)]
pub const NOT_SERVICE: &str = "那台的 Claude Code 不是用那台的服務帳號安裝的，為了安全沒有開始授權。請用那台的服務帳號重新安裝，再按重來";
#[cfg(unix)]
pub const SCRIPT_INSTALL: &str = "這台的 Claude 是腳本式安裝，目前不支援遠端授權，請改用官方安裝方式";
#[cfg(unix)]
pub const WRITABLE: &str = "那台的 Claude Code 檔案別人也能改寫，為了安全沒有開始授權。請到那台收緊檔案權限，再按重來";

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

pub struct Rules<'a> {
    #[cfg(unix)]
    pub euid: u32,
    #[cfg(unix)]
    pub owner_of: &'a dyn Fn(&std::fs::Metadata) -> u32,
    #[cfg(unix)]
    pub group_of: &'a dyn Fn(&std::fs::Metadata) -> u32,
    #[cfg(unix)]
    pub gid: u32,
    #[cfg(unix)]
    pub user: &'a str,
    #[cfg(unix)]
    pub group_file: &'a Path,
    #[cfg(unix)]
    pub passwd_file: &'a Path,
    #[cfg(unix)]
    pub floor: &'a Path,
    #[cfg(unix)]
    pub refuse_script: bool,
    #[cfg(not(unix))]
    pub _unused: std::marker::PhantomData<&'a ()>,
}

#[cfg(unix)]
pub fn group_is_private(group_file: &Path, passwd_file: &Path, gid: u32, user: &str) -> bool {
    if user.is_empty() {
        return false;
    }
    let Ok(text) = std::fs::read_to_string(group_file) else { return false };
    let mut found = false;
    for line in text.lines() {
        let f: Vec<&str> = line.split(':').collect();
        if f.len() < 3 || f[2].trim().parse::<u32>().ok() != Some(gid) {
            continue;
        }
        found = true;
        let members = f.get(3).copied().unwrap_or("");
        if members.split(',').map(str::trim).any(|m| !m.is_empty() && m != user) {
            return false;
        }
    }
    found && primary_users_of(passwd_file, gid).is_some_and(|names| names.iter().all(|n| n == user))
}

#[cfg(unix)]
fn primary_users_of(passwd_file: &Path, gid: u32) -> Option<Vec<String>> {
    let text = std::fs::read_to_string(passwd_file).ok()?;
    Some(
        text.lines()
            .filter_map(|line| {
                let f: Vec<&str> = line.split(':').collect();
                (f.len() >= 4 && f[3].trim().parse::<u32>().ok() == Some(gid)).then(|| f[0].to_string())
            })
            .collect(),
    )
}

#[cfg(unix)]
pub fn service_name(uid: u32) -> String {
    let mut buf = vec![0u8; 4096];
    let mut pw: libc::passwd = unsafe { std::mem::zeroed() };
    let mut out: *mut libc::passwd = std::ptr::null_mut();
    let rc = unsafe { libc::getpwuid_r(uid, &mut pw, buf.as_mut_ptr() as *mut libc::c_char, buf.len(), &mut out) };
    if rc != 0 || out.is_null() {
        return String::new();
    }
    unsafe { std::ffi::CStr::from_ptr(pw.pw_name) }.to_string_lossy().to_string()
}

#[cfg(unix)]
pub fn service_gid() -> u32 {
    unsafe { libc::getegid() }
}

#[cfg(unix)]
pub fn real_group(m: &std::fs::Metadata) -> u32 {
    use std::os::unix::fs::MetadataExt;
    m.gid()
}

#[cfg(unix)]
fn starts_with_shebang(path: &Path) -> std::io::Result<bool> {
    use std::io::Read;
    let mut head = [0u8; 2];
    let n = std::fs::File::open(path)?.read(&mut head)?;
    Ok(n == 2 && &head == b"#!")
}

#[cfg(unix)]
pub fn check(found: Option<PathBuf>, r: &Rules) -> Result<Checked, (&'static str, String)> {
    use std::os::unix::fs::PermissionsExt;
    let found = found.ok_or((MISSING, "claude not found".to_string()))?;
    let path = std::fs::canonicalize(&found).map_err(|e| (MISSING, format!("cannot resolve {}: {e}", found.display())))?;
    let meta = std::fs::metadata(&path).map_err(|e| (MISSING, format!("cannot stat {}: {e}", path.display())))?;
    if !meta.is_file() || meta.permissions().mode() & 0o111 == 0 {
        return Err((MISSING, format!("{} is not an executable file", path.display())));
    }
    if r.refuse_script {
        match starts_with_shebang(&path) {
            Ok(true) => return Err((SCRIPT_INSTALL, format!("{} starts with #!, script-style install", path.display()))),
            Ok(false) => {}
            Err(e) => return Err((MISSING, format!("cannot read {}: {e}", path.display()))),
        }
    }
    if meta.permissions().mode() & 0o022 != 0 {
        return Err((WRITABLE, format!("{} is writable by others", path.display())));
    }
    let file_owner = (r.owner_of)(&meta);
    if file_owner != r.euid && file_owner != 0 {
        return Err((NOT_SERVICE, format!("{} owned by uid {file_owner}", path.display())));
    }
    let lexical_parent = found.parent().map(Path::to_path_buf);
    let chains = path.ancestors().skip(1).chain(lexical_parent.iter().flat_map(|p| p.ancestors()));
    for dir in chains.filter(|d| d.starts_with(r.floor)) {
        let m = std::fs::metadata(dir).map_err(|e| (MISSING, format!("cannot stat {}: {e}", dir.display())))?;
        let mode = m.permissions().mode();
        let sticky = mode & 0o1000 != 0;
        if mode & 0o002 != 0 && !sticky {
            return Err((WRITABLE, format!("{} is writable by others", dir.display())));
        }
        if mode & 0o020 != 0 && !sticky {
            let gid = (r.group_of)(&m);
            if gid != r.gid || !group_is_private(r.group_file, r.passwd_file, gid, r.user) {
                return Err((WRITABLE, format!("{} is writable by group {gid}, not the service account's own private group", dir.display())));
            }
        }
        let owner = (r.owner_of)(&m);
        if owner != r.euid && owner != 0 {
            return Err((NOT_SERVICE, format!("{} owned by uid {owner}", dir.display())));
        }
    }
    Ok(Checked { path })
}

#[cfg(unix)]
pub fn check_here(found: Option<PathBuf>) -> Result<Checked, (&'static str, String)> {
    let euid = service_uid();
    let rules = Rules {
        euid,
        owner_of: &real_owner,
        group_of: &real_group,
        gid: service_gid(),
        user: &service_name(euid),
        group_file: Path::new("/etc/group"),
        passwd_file: Path::new("/etc/passwd"),
        floor: Path::new("/"),
        refuse_script: true,
    };
    check(found, &rules)
}

#[cfg(not(unix))]
pub fn check(found: Option<PathBuf>, _r: &Rules) -> Result<Checked, (&'static str, String)> {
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
