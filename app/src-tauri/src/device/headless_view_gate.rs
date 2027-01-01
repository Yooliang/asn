#![cfg_attr(feature = "gui", allow(dead_code))]
use std::path::Path;

#[cfg(unix)]
const OWNER_READ_WRITE_ONLY: u32 = 0o400 | 0o200;

#[derive(Debug, PartialEq, Eq, Clone)]
pub enum Refusal {
    WindowBuild,
    RemoteOff,
    KeyMissing,
    KeyUnreadable(String),
    KeyNotPlainFile,
    KeyLoose(u32),
    KeyOwner(u32),
    DirUnreadable(String),
    DirOpen(u32),
    DirOwner(u32),
    NotUnix,
}

impl Refusal {
    pub fn line(&self) -> String {
        match self {
            Refusal::WindowBuild => "這是有畫面的版本，被看與遠端打字走電腦版自己的規則".into(),
            Refusal::RemoteOff => concat!("遠端管理關著（要開，", headless_on_hint!(), "）").into(),
            Refusal::KeyMissing => "找不到設備金鑰檔".into(),
            Refusal::KeyUnreadable(e) => format!("讀不了設備金鑰檔的屬性：{e}"),
            Refusal::KeyNotPlainFile => "設備金鑰檔不是一般檔案（是連結或別的種類）".into(),
            Refusal::KeyLoose(mode) => format!("設備金鑰檔的權限不合格（要只有本人可讀寫，現在是 {mode:o}）"),
            Refusal::KeyOwner(uid) => format!("設備金鑰檔的擁有者不是目前執行的帳號（擁有者 {uid}）"),
            Refusal::DirUnreadable(e) => format!("讀不了設備金鑰所在資料夾的屬性：{e}"),
            Refusal::DirOpen(mode) => format!("設備金鑰所在的資料夾別人也能寫入（現在是 {mode:o}，要去掉同群組與其他人的寫入權限）"),
            Refusal::DirOwner(uid) => format!("設備金鑰所在資料夾的擁有者不是目前執行的帳號（擁有者 {uid}）"),
            Refusal::NotUnix => "這個系統沒有檔案權限可檢查".into(),
        }
    }
}

pub struct World<'a> {
    pub windowless: bool,
    pub remote_on: bool,
    pub legacy_ok: bool,
    pub euid: u32,
    pub owner_of: &'a dyn Fn(&std::fs::Metadata) -> u32,
}

pub fn check_in(dir: &Path, w: &World) -> Result<(), Refusal> {
    if !w.windowless {
        return Err(Refusal::WindowBuild);
    }
    if !w.remote_on {
        return Err(Refusal::RemoteOff);
    }
    if w.legacy_ok {
        return Ok(());
    }
    file_permission_check(dir, w)
}

#[cfg(unix)]
fn file_permission_check(dir: &Path, w: &World) -> Result<(), Refusal> {
    use std::os::unix::fs::PermissionsExt;
    let key = match std::fs::symlink_metadata(dir.join(crate::device_id::KEY_FILE)) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(Refusal::KeyMissing),
        Err(e) => return Err(Refusal::KeyUnreadable(e.to_string())),
    };
    if !key.is_file() {
        return Err(Refusal::KeyNotPlainFile);
    }
    let mode = key.permissions().mode() & 0o777;
    if mode != OWNER_READ_WRITE_ONLY {
        return Err(Refusal::KeyLoose(mode));
    }
    let owner = (w.owner_of)(&key);
    if owner != w.euid {
        return Err(Refusal::KeyOwner(owner));
    }
    let folder = std::fs::metadata(dir).map_err(|e| Refusal::DirUnreadable(e.to_string()))?;
    let folder_mode = folder.permissions().mode() & 0o777;
    if folder_mode & 0o022 != 0 {
        return Err(Refusal::DirOpen(folder_mode));
    }
    let folder_owner = (w.owner_of)(&folder);
    if folder_owner != w.euid {
        return Err(Refusal::DirOwner(folder_owner));
    }
    Ok(())
}

#[cfg(not(unix))]
fn file_permission_check(_dir: &Path, _w: &World) -> Result<(), Refusal> {
    Err(Refusal::NotUnix)
}

pub fn check(dir: &Path) -> Result<(), Refusal> {
    check_in(
        dir,
        &World { windowless: !cfg!(feature = "gui"), remote_on: crate::bridge::remote_management_on(dir), legacy_ok: crate::device_id::can_be_viewed_here(dir), euid: crate::login_phone::binary::service_uid(), owner_of: &crate::login_phone::binary::real_owner },
    )
}

pub fn can_be_viewed_headless(dir: &Path) -> bool {
    check(dir).is_ok()
}

pub fn verdict(dir: &Path) -> Result<(), String> {
    check(dir).map_err(|r| r.line())
}

#[cfg(test)]
#[path = "headless_view_gate_tests.rs"]
mod tests;
