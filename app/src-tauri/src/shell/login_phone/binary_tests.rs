use super::binary::*;
use crate::agent_setup::proc::{LoginProc, Spawner};
use crate::agent_setup::proc::{PartnerSpawner, EXE_SWAPPED};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

fn tmp() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    mode(d.path(), 0o755);
    d
}

fn mode(p: &Path, m: u32) {
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
}

fn exe_in(dir: &Path, mode_bits: u32) -> PathBuf {
    mode(dir, std::fs::metadata(dir).unwrap().permissions().mode() & 0o7777 & !0o022 | 0o700);
    let p = dir.join("claude");
    std::fs::write(&p, "#!/bin/sh\n").unwrap();
    mode(&p, mode_bits);
    p
}

fn mine() -> u32 {
    service_uid()
}

fn floor_of(p: &Option<PathBuf>) -> PathBuf {
    p.as_ref().and_then(|p| p.ancestors().find(|a| a.file_name().is_some_and(|n| n.to_string_lossy().starts_with(".tmp"))).map(Path::to_path_buf)).unwrap_or_else(|| PathBuf::from("/nonexistent-floor"))
}

fn check_with(p: Option<PathBuf>, euid: u32, owner: &dyn Fn(&std::fs::Metadata) -> u32) -> Result<Checked, (&'static str, String)> {
    let floor = floor_of(&p);
    check(p, euid, owner, &floor)
}

fn check_real(p: Option<PathBuf>) -> Result<Checked, &'static str> {
    check_with(p, mine(), &real_owner).map_err(|(t, _)| t)
}

#[test]
fn 找不到_不是檔案_沒有執行權限_都算沒安裝() {
    let d = tmp();
    assert_eq!(check_real(None), Err(MISSING));
    assert_eq!(check_real(Some(d.path().join("nope"))), Err(MISSING));
    assert_eq!(check_real(Some(d.path().to_path_buf())), Err(MISSING));
    let p = exe_in(d.path(), 0o644);
    assert_eq!(check_real(Some(p)), Err(MISSING));
}

#[test]
fn 自己的檔案_自己的資料夾_通過_回傳解開連結後的真實路徑() {
    let d = tmp();
    let real_dir = d.path().join("versions");
    std::fs::create_dir(&real_dir).unwrap();
    let real = exe_in(&real_dir, 0o755);
    let link = d.path().join("bin-claude");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    let ok = check_real(Some(link)).unwrap();
    assert_eq!(ok.path, std::fs::canonicalize(&real).unwrap());
}

#[test]
fn 所有人可寫的檔案_群組可寫的檔案_都擋() {
    let d = tmp();
    for bits in [0o757, 0o775, 0o777] {
        let p = exe_in(d.path(), bits);
        assert_eq!(check_real(Some(p)), Err(WRITABLE), "{bits:o}");
    }
}

#[test]
fn 上層資料夾別人可寫_擋_有黏性位元的才放行() {
    let d = tmp();
    let sub = d.path().join("open");
    std::fs::create_dir(&sub).unwrap();
    let p = exe_in(&sub, 0o755);
    mode(&sub, 0o777);
    assert_eq!(check_real(Some(p.clone())), Err(WRITABLE));
    mode(&sub, 0o1777);
    assert!(check_real(Some(p)).is_ok());
}

#[test]
fn 連結放在別人可寫的資料夾_即使目標很安全也擋() {
    let d = tmp();
    let safe = exe_in(d.path(), 0o755);
    let open = d.path().join("open");
    std::fs::create_dir(&open).unwrap();
    let link = open.join("claude");
    std::os::unix::fs::symlink(&safe, &link).unwrap();
    mode(&open, 0o777);
    assert_eq!(check_real(Some(link)), Err(WRITABLE));
}

#[test]
fn 擁有者不是服務帳號_擋() {
    let d = tmp();
    let p = exe_in(d.path(), 0o755);
    let r = check_with(Some(p), 1, &|_| 4242).map_err(|(t, _)| t);
    assert_eq!(r, Err(NOT_SERVICE));
}

#[test]
fn 只有檔案的擁有者不是服務帳號_資料夾都正常_也擋() {
    let d = tmp();
    let p = exe_in(d.path(), 0o755);
    let me = mine();
    let r = check_with(Some(p), me, &|m| if m.is_file() { 4242 } else { me }).map_err(|(t, _)| t);
    assert_eq!(r, Err(NOT_SERVICE));
}

#[test]
fn 上層資料夾是別人的_擋() {
    let d = tmp();
    let p = exe_in(d.path(), 0o755);
    let me = mine();
    let r = check_with(Some(p), me, &|m| if m.is_dir() { 4242 } else { me }).map_err(|(t, _)| t);
    assert_eq!(r, Err(NOT_SERVICE));
}

#[test]
fn 系統層安裝_檔案屬於_root_整條路徑別人不能寫_接受() {
    let d = tmp();
    let p = exe_in(d.path(), 0o755);
    assert!(check_with(Some(p.clone()), 1000, &|_| 0).is_ok());
    mode(d.path(), 0o777);
    let r = check_with(Some(p), 1000, &|_| 0).map_err(|(t, _)| t);
    assert_eq!(r, Err(WRITABLE), "路徑上有別人可寫的資料夾就不接受");
}

#[test]
fn 原因寫進記錄的字串有路徑_給人看的字串沒有() {
    let d = tmp();
    let p = exe_in(d.path(), 0o777);
    let (text, why) = check_with(Some(p.clone()), mine(), &real_owner).unwrap_err();
    assert!(why.contains(&p.display().to_string()));
    assert!(!text.contains('/'));
}

fn copy_of_sleep(dir: &Path) -> PathBuf {
    let src = std::fs::canonicalize("/bin/sleep").unwrap();
    let dst = dir.join("claude");
    std::fs::copy(src, &dst).unwrap();
    mode(&dst, 0o755);
    dst
}

fn running_with(arg: &str) -> bool {
    std::fs::read_dir("/proc").unwrap().flatten().any(|e| {
        std::fs::read(e.path().join("cmdline")).map(|c| String::from_utf8_lossy(&c).contains(arg)).unwrap_or(false)
    })
}

#[test]
fn 開起來的程式和檢查過的不同_整組殺掉並回白話錯誤() {
    let d = tmp();
    let exe = copy_of_sleep(d.path());
    let other = d.path().join("other");
    std::fs::write(&other, "x").unwrap();
    let sp = PartnerSpawner { pid_file: d.path().join("p.pid"), env: vec![("PATH".into(), "/usr/bin:/bin".into())], expect_exe: other };
    let err = sp.spawn(&exe, &["31337.25"]).err().unwrap();
    assert_eq!(err, EXE_SWAPPED);
    std::thread::sleep(std::time::Duration::from_millis(200));
    assert!(!running_with("31337.25"), "不符的程式不能留著");
    assert!(!d.path().join("p.pid").exists());
}

#[test]
fn 開起來的程式就是檢查過的_保留_收尾時整組收乾淨() {
    let d = tmp();
    let exe = std::fs::canonicalize(copy_of_sleep(d.path())).unwrap();
    let sp = PartnerSpawner { pid_file: d.path().join("p.pid"), env: vec![("PATH".into(), "/usr/bin:/bin".into())], expect_exe: exe.clone() };
    let mut proc: Box<dyn LoginProc> = sp.spawn(&exe, &["31338.25"]).ok().unwrap();
    assert!(running_with("31338.25"));
    assert!(d.path().join("p.pid").exists());
    proc.kill_tree();
    std::thread::sleep(std::time::Duration::from_millis(200));
    assert!(!running_with("31338.25"));
}
