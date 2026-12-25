use super::super::claude_install::{inspect_found, safe_exe, Existing, NOT_NATIVE, NOT_SAFE};
use super::super::login::{Ask, Secret};
use super::super::verified_install::{BrokenKind, Exec};
use super::*;
use crate::login_phone::binary::{self, Rules};
use crate::login_phone::fake_claude::{self, GOOD_CODE, URL};
use std::cell::RefCell;
use std::os::unix::fs::PermissionsExt;

fn put(dir: &Path, body: &[u8], mode: u32) -> PathBuf {
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    let p = dir.join("claude");
    std::fs::write(&p, body).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(mode)).unwrap();
    p
}

fn under(floor: &Path, found: Option<PathBuf>) -> Result<PathBuf, Existing> {
    let euid = binary::service_uid();
    let gid = binary::service_gid();
    safe_exe(found, &|p| {
        binary::check(
            p,
            &Rules {
                euid,
                owner_of: &binary::real_owner,
                group_of: &binary::real_group,
                gid,
                user: &binary::service_name(euid),
                group_file: Path::new("/etc/group"),
                passwd_file: Path::new("/etc/passwd"),
                floor,
                refuse_script: true,
            },
        )
    })
}

#[test]
fn _7701_官方裝法的那支拿得到_別的裝法與別人能改的不用() {
    let d = tempfile::tempdir().unwrap();
    let root = std::fs::canonicalize(d.path()).unwrap();
    let native = put(&root, b"\x7fELF fake", 0o755);
    assert_eq!(under(&root, Some(native.clone())), Ok(native.clone()));
    let refused = |r: Result<PathBuf, Existing>| match r {
        Err(Existing::Refused(text, _)) => text,
        other => panic!("{other:?}"),
    };
    assert_eq!(refused(under(&root, Some(put(&root, b"#!/usr/bin/env node\n", 0o755)))), NOT_NATIVE);
    assert_eq!(refused(under(&root, Some(put(&root, b"\x7fELF fake", 0o777)))), NOT_SAFE);
    assert_eq!(under(&root, None), Err(Existing::Missing));
    assert!(matches!(under(&root, Some(put(&root, b"\x7fELF fake", 0o644))), Err(Existing::Broken(BrokenKind::CannotRun, _))));
}

struct Pastes<'a>(&'a RefCell<Vec<String>>, &'static str);
impl Phone for Pastes<'_> {
    fn ask_code(&self, url: &str, _wait: Duration) -> Ask {
        self.0.borrow_mut().push(url.to_string());
        Ask::Code(Secret::new(self.1.to_string()))
    }
    fn ask_code_again(&self, url: &str, wait: Duration) -> Ask {
        self.ask_code(url, wait)
    }
}

#[test]
fn _7701_網址送到手機_貼回授權碼就登入好_碼錯了照實說() {
    for (code, want) in [(GOOD_CODE, true), ("BAD#CODE", false)] {
        let d = tempfile::tempdir().unwrap();
        let fake = fake_claude::install(d.path());
        fake.set("mode", "wronghome");
        let sent = RefCell::new(vec![]);
        let out = login_with(fake.exe.clone(), d.path().join("login.pid"), &Pastes(&sent, code), &|_| {});
        assert_eq!(out == Outcome::Verified, want, "{out:?}");
        assert!(!sent.borrow().is_empty() && sent.borrow().iter().all(|u| u == URL), "手機拿到的是官方的完整網址");
        assert_eq!(fake.read("got_code"), code);
        assert!(fake.read("spawns.log").lines().all(|l| l == "auth login --claudeai"));
        assert!(!fake.read("login_cmdline").contains(code), "授權碼不放在命令列");
    }
}

#[test]
fn _7701_不能登入時講得出是哪一種() {
    assert_eq!(not_usable(Existing::Refused(NOT_NATIVE, "細節".into())), NOT_NATIVE);
    assert!(not_usable(Existing::Missing).contains("還沒有安裝"));
    assert!(not_usable(Existing::Broken(BrokenKind::CannotRun, "細節".into())).contains("跑不起來"));
}

struct Says(&'static str);
impl Exec for Says {
    fn run_installer(&self, _exe: &Path, _args: &[&str], _cwd: &Path, _timeout: Duration) -> Result<i32, String> {
        unreachable!("只問版本，不安裝")
    }
    fn version_output(&self, _exe: &Path, _timeout: Duration) -> Result<String, String> {
        Ok(self.0.to_string())
    }
}

#[test]
fn _7701_版本是真的問那支程式_不能用的原因照樣帶出來() {
    let exe = || Ok(PathBuf::from("/x/claude"));
    assert_eq!(inspect_found(exe(), &Says("2.1.358 (Claude Code)")), Existing::Healthy("2.1.358".into()));
    assert!(matches!(inspect_found(exe(), &Says("???")), Existing::Broken(BrokenKind::CannotRun, _)));
    assert_eq!(inspect_found(Err(Existing::Missing), &Says("2.1.358")), Existing::Missing);
}

#[cfg(target_os = "linux")]
#[test]
fn _7701_這台電腦的規則_系統的執行檔可以_腳本不行() {
    assert!(binary::check_here(Some("/usr/bin/env".into())).is_ok());
    assert_eq!(binary::check_here(Some("/usr/bin/ldd".into())).map(|_| ()).unwrap_err().0, binary::SCRIPT_INSTALL);
}
