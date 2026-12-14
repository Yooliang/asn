#![cfg(unix)]
use super::*;
use std::os::unix::fs::{symlink, PermissionsExt};

const ME: u32 = 4242;

fn chmod(p: &Path, mode: u32) {
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(mode)).unwrap();
}

fn ready() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    let key = d.path().join(crate::device_id::KEY_FILE);
    std::fs::write(&key, "key-bytes").unwrap();
    chmod(&key, 0o600);
    chmod(d.path(), 0o700);
    d
}

fn mine(_: &std::fs::Metadata) -> u32 {
    ME
}

fn world(owner_of: &dyn Fn(&std::fs::Metadata) -> u32) -> World<'_> {
    World { windowless: true, remote_on: true, legacy_ok: false, euid: ME, owner_of }
}

fn verdict(d: &Path) -> Result<(), Refusal> {
    check_in(d, &world(&mine))
}

#[test]
fn 三條件齊備才可被看() {
    let d = ready();
    assert_eq!(verdict(d.path()), Ok(()));
}

#[test]
fn 有畫面的版本不走這支() {
    let d = ready();
    let w = World { windowless: false, ..world(&mine) };
    assert_eq!(check_in(d.path(), &w), Err(Refusal::WindowBuild));
}

#[test]
fn 遠端管理關著不能被看() {
    let d = ready();
    let w = World { remote_on: false, ..world(&mine) };
    assert_eq!(check_in(d.path(), &w), Err(Refusal::RemoteOff));
}

#[cfg(not(feature = "gui"))]
#[test]
fn 真的設定檔_遠端管理開關決定能不能被看() {
    let d = ready();
    crate::bridge::update_settings(d.path(), |s| s.allow_remote_launch = false).unwrap();
    assert_eq!(check(d.path()), Err(Refusal::RemoteOff));
    assert!(!can_be_viewed_headless(d.path()));
    crate::bridge::update_settings(d.path(), |s| s.allow_remote_launch = true).unwrap();
    assert_eq!(check(d.path()), Ok(()));
    assert!(can_be_viewed_headless(d.path()));
}

#[test]
fn 金鑰檔權限寬於_0600_不能被看() {
    for mode in [0o644, 0o640, 0o660, 0o604, 0o666, 0o700] {
        let d = ready();
        chmod(&d.path().join(crate::device_id::KEY_FILE), mode);
        assert_eq!(verdict(d.path()), Err(Refusal::KeyLoose(mode)), "{mode:o}");
    }
}

#[test]
fn 金鑰檔是符號連結_就算指到合格的檔也不能被看() {
    let d = ready();
    let real = d.path().join("real.bin");
    std::fs::write(&real, "key-bytes").unwrap();
    chmod(&real, 0o600);
    let link = d.path().join(crate::device_id::KEY_FILE);
    std::fs::remove_file(&link).unwrap();
    symlink(&real, &link).unwrap();
    assert_eq!(verdict(d.path()), Err(Refusal::KeyNotPlainFile));
}

#[test]
fn 金鑰檔是資料夾也不行() {
    let d = tempfile::tempdir().unwrap();
    std::fs::create_dir(d.path().join(crate::device_id::KEY_FILE)).unwrap();
    assert_eq!(verdict(d.path()), Err(Refusal::KeyNotPlainFile));
}

#[test]
fn 金鑰檔擁有者不是目前帳號_不能被看() {
    let d = ready();
    let others = |m: &std::fs::Metadata| if m.is_file() { ME + 1 } else { ME };
    assert_eq!(check_in(d.path(), &world(&others)), Err(Refusal::KeyOwner(ME + 1)));
}

#[test]
fn 資料夾同群組或其他人可寫_不能被看() {
    for mode in [0o775, 0o777, 0o770 | 0o002, 0o720] {
        let d = ready();
        chmod(d.path(), mode);
        assert_eq!(verdict(d.path()), Err(Refusal::DirOpen(mode)), "{mode:o}");
    }
}

#[test]
fn 資料夾擁有者不是目前帳號_不能被看() {
    let d = ready();
    let others = |m: &std::fs::Metadata| if m.is_dir() { ME + 7 } else { ME };
    assert_eq!(check_in(d.path(), &world(&others)), Err(Refusal::DirOwner(ME + 7)));
}

#[test]
fn 金鑰檔不存在_不能被看_原因講明() {
    let d = tempfile::tempdir().unwrap();
    let r = verdict(d.path()).unwrap_err();
    assert_eq!(r, Refusal::KeyMissing);
    assert!(r.line().contains("找不到設備金鑰檔"));
}

#[test]
fn 可被看之後權限改鬆_下一次檢查就不能被看() {
    let d = ready();
    assert_eq!(verdict(d.path()), Ok(()));
    chmod(&d.path().join(crate::device_id::KEY_FILE), 0o644);
    assert_eq!(verdict(d.path()), Err(Refusal::KeyLoose(0o644)));
    chmod(&d.path().join(crate::device_id::KEY_FILE), 0o600);
    assert_eq!(verdict(d.path()), Ok(()));
    chmod(d.path(), 0o777);
    assert_eq!(verdict(d.path()), Err(Refusal::DirOpen(0o777)));
}

#[test]
fn 原因講白話_不含路徑與金鑰內容() {
    let d = ready();
    chmod(&d.path().join(crate::device_id::KEY_FILE), 0o644);
    let line = verdict(d.path()).unwrap_err().line();
    assert!(line.contains("權限不合格（要只有本人可讀寫"), "{line}");
    assert!(!line.contains(d.path().to_str().unwrap()) && !line.contains("key-bytes"), "{line}");
}

fn sealed_key(dir: &Path) {
    use base64::Engine;
    let body = [crate::keystore::PREFIX, &[7u8; 40][..]].concat();
    let key = dir.join(crate::device_id::KEY_FILE);
    std::fs::write(&key, base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(body)).unwrap();
}

#[test]
fn 有金鑰庫保護的金鑰_權限寬鬆也照舊可被看() {
    let d = ready();
    sealed_key(d.path());
    assert!(crate::keystore::device_key_sealed(d.path()));
    chmod(&d.path().join(crate::device_id::KEY_FILE), 0o644);
    chmod(d.path(), 0o777);
    assert_eq!(verdict(d.path()), Err(Refusal::KeyLoose(0o644)), "沒有舊判斷時只看新檢查");
    let w = World { legacy_ok: crate::device_id::can_be_viewed_here(d.path()), ..world(&mine) };
    assert!(w.legacy_ok);
    assert_eq!(check_in(d.path(), &w), Ok(()));
}

#[test]
fn 舊判斷成立也要遠端管理開著() {
    let d = ready();
    let w = World { legacy_ok: true, remote_on: false, ..world(&mine) };
    assert_eq!(check_in(d.path(), &w), Err(Refusal::RemoteOff));
}

#[test]
fn 舊判斷成立時不看檔案權限_這也是非_unix_的走法() {
    let d = tempfile::tempdir().unwrap();
    let w = World { legacy_ok: true, ..world(&mine) };
    assert_eq!(check_in(d.path(), &w), Ok(()));
    let src = include_str!("headless_view_gate.rs");
    let prod = &src[..src.find("#[cfg(test)]").unwrap()];
    let tail = prod.split("#[cfg(not(unix))]").nth(1).unwrap();
    assert!(tail.contains("fn file_permission_check") && tail.contains("Refusal::NotUnix"));
    let head = prod.split("fn file_permission_check").next().unwrap();
    assert!(head.contains("if w.legacy_ok {") && head.matches("file_permission_check(").count() == 1);
}

#[test]
fn 沒有保護過的金鑰_有畫面的判斷照舊不放行() {
    let d = ready();
    assert_eq!(verdict(d.path()), Ok(()));
    assert!(!crate::device_id::can_be_viewed_here(d.path()));
    let src = include_str!("device_id.rs");
    let body = src.split("pub fn can_be_viewed_here(").nth(1).unwrap().split("\n}").next().unwrap();
    assert!(body.contains("!cfg!(target_os = \"android\") && (cfg!(windows) || crate::keystore::device_key_sealed(dir))"), "{body}");
}

#[test]
fn 檢查只用共用的帳號與擁有者讀法_不另寫() {
    let src = include_str!("headless_view_gate.rs");
    let prod = &src[..src.find("#[cfg(test)]").unwrap()];
    assert!(prod.contains("login_phone::binary::service_uid") && prod.contains("login_phone::binary::real_owner"));
    assert!(prod.contains("crate::device_id::KEY_FILE") && prod.contains("bridge::remote_management_on"));
    assert!(prod.contains("symlink_metadata"));
}
