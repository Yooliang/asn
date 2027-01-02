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
    std::fs::write(&p, "plain-binary-bytes\n").unwrap();
    mode(&p, mode_bits);
    p
}

fn mine() -> u32 {
    service_uid()
}

fn floor_of(p: &Option<PathBuf>) -> PathBuf {
    p.as_ref().and_then(|p| p.ancestors().find(|a| a.file_name().is_some_and(|n| n.to_string_lossy().starts_with(".tmp"))).map(Path::to_path_buf)).unwrap_or_else(|| PathBuf::from("/nonexistent-floor"))
}

fn check_full(p: Option<PathBuf>, euid: u32, owner: &dyn Fn(&std::fs::Metadata) -> u32, group_of: &dyn Fn(&std::fs::Metadata) -> u32, gid: u32, group_file: &Path, passwd_file: &Path, user: &str, refuse_script: bool) -> Result<Checked, (&'static str, String)> {
    let floor = floor_of(&p);
    check(p, &Rules { euid, owner_of: owner, group_of, gid, user, group_file, passwd_file, floor: &floor, refuse_script })
}

fn check_with(p: Option<PathBuf>, euid: u32, owner: &dyn Fn(&std::fs::Metadata) -> u32) -> Result<Checked, (&'static str, String)> {
    check_full(p, euid, owner, &real_group, service_gid(), Path::new("/nonexistent-group-file"), Path::new("/nonexistent-passwd-file"), "svc", false)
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

const PRIVATE_GID: u32 = 4242;

fn group_dir_case(group_line: &str, dir_group: u32, dir_mode: u32) -> Result<Checked, &'static str> {
    group_dir_with("svc:x:1000:4242:::\n", "svc", group_line, dir_group, dir_mode)
}

fn group_dir_with(passwd_text: &str, user: &str, group_line: &str, dir_group: u32, dir_mode: u32) -> Result<Checked, &'static str> {
    let d = tmp();
    let sub = d.path().join("versions");
    std::fs::create_dir(&sub).unwrap();
    let p = exe_in(&sub, 0o755);
    mode(&sub, dir_mode);
    let gf = d.path().join("group");
    std::fs::write(&gf, group_line).unwrap();
    let pf = d.path().join("passwd");
    std::fs::write(&pf, passwd_text).unwrap();
    let me = mine();
    check_full(Some(p), me, &real_owner, &|m| if m.is_dir() && m.permissions().mode() & 0o777 == dir_mode { dir_group } else { 0 }, PRIVATE_GID, &gf, &pf, user, false).map_err(|(t, _)| t)
}

#[test]
fn 資料夾群組可寫_群組是服務帳號自己的私人群組且沒有別的成員_接受() {
    assert!(group_dir_case("svc:x:4242:\n", PRIVATE_GID, 0o775).is_ok());
    assert!(group_dir_case("svc:x:4242:svc\n", PRIVATE_GID, 0o775).is_ok());
    assert!(group_dir_case("root:x:0:\nsvc:x:4242:\n", PRIVATE_GID, 0o775).is_ok());
}

#[test]
fn 資料夾群組可寫_群組還有別的成員_擋() {
    assert_eq!(group_dir_case("svc:x:4242:svc,other\n", PRIVATE_GID, 0o775), Err(WRITABLE));
    assert_eq!(group_dir_case("svc:x:4242:other\n", PRIVATE_GID, 0o775), Err(WRITABLE));
}

#[test]
fn 資料夾群組可寫_群組不是服務帳號的主要群組_擋() {
    assert_eq!(group_dir_case("staff:x:5555:\n", 5555, 0o775), Err(WRITABLE));
}

#[test]
fn 資料夾群組可寫_群組檔讀不到或沒有這個群組_擋() {
    assert_eq!(group_dir_case("other:x:1:\n", PRIVATE_GID, 0o775), Err(WRITABLE));
    assert_eq!(group_dir_case("", PRIVATE_GID, 0o775), Err(WRITABLE));
    let d = tmp();
    assert!(!group_is_private(&d.path().join("missing"), &d.path().join("missing"), PRIVATE_GID, "svc"));
}

#[test]
fn 資料夾別人可寫_就算群組是私人的也擋() {
    assert_eq!(group_dir_case("svc:x:4242:\n", PRIVATE_GID, 0o777), Err(WRITABLE));
    assert_eq!(group_dir_case("svc:x:4242:\n", PRIVATE_GID, 0o757), Err(WRITABLE));
}

#[test]
fn 群組檔解析_重複的群組行_任何一行有別人就不算私人() {
    let d = tmp();
    let gf = d.path().join("group");
    let pf = d.path().join("passwd");
    std::fs::write(&pf, "svc:x:1000:7:::\n").unwrap();
    std::fs::write(&gf, "a:x:7:svc\nb:x:7:svc,x\n").unwrap();
    assert!(!group_is_private(&gf, &pf, 7, "svc"));
    std::fs::write(&gf, "a:x:7:svc\nb:x:7\n").unwrap();
    assert!(group_is_private(&gf, &pf, 7, "svc"));
}

#[test]
fn 腳本式安裝_開頭是井號驚嘆號_固定句子_不往下檢查() {
    let d = tmp();
    let p = d.path().join("claude");
    std::fs::write(&p, "#!/usr/bin/env node\nconsole.log(1)\n").unwrap();
    mode(&p, 0o755);
    let (text, why) = check_full(Some(p.clone()), mine(), &real_owner, &real_group, service_gid(), Path::new("/x"), Path::new("/y"), "svc", true).unwrap_err();
    assert_eq!(text, SCRIPT_INSTALL);
    assert!(why.contains("script-style") && !text.contains("登入") && text.ends_with("請改用官方安裝方式"), "{text}");
    let ok = check_full(Some(p), mine(), &real_owner, &real_group, service_gid(), Path::new("/x"), Path::new("/y"), "svc", false);
    assert!(ok.is_ok(), "關掉腳本檢查時照舊");
}

#[test]
fn 不是腳本的檔案_不受腳本檢查影響() {
    let d = tmp();
    let p = exe_in(d.path(), 0o755);
    assert!(check_full(Some(p), mine(), &real_owner, &real_group, service_gid(), Path::new("/x"), Path::new("/y"), "svc", true).is_ok());
}

#[test]
fn 服務帳號名字查不到_空的成員欄不算私人() {
    assert_eq!(group_dir_with("other:x:1001:100:::\n", "", "svc:x:4242:\n", PRIVATE_GID, 0o775), Err(WRITABLE));
    assert!(group_dir_with("svc:x:1000:4242:::\n", "svc", "svc:x:4242:\n", PRIVATE_GID, 0o775).is_ok());
}

#[test]
fn 別的帳號也把這個群組當主要群組_不算私人() {
    let others = "svc:x:1000:4242:::\nother:x:1001:4242:::\n";
    assert_eq!(group_dir_with(others, "svc", "users:x:4242:\n", PRIVATE_GID, 0o775), Err(WRITABLE));
    assert!(group_dir_with("svc:x:1000:4242:::\nother:x:1001:100:::\n", "svc", "svc:x:4242:\n", PRIVATE_GID, 0o775).is_ok());
}

#[test]
fn 帳號檔讀不到_不算私人() {
    let d = tmp();
    let gf = d.path().join("group");
    std::fs::write(&gf, "svc:x:4242:\n").unwrap();
    assert!(!group_is_private(&gf, &d.path().join("missing"), 4242, "svc"));
}
