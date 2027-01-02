use super::{ask_installed, Door, Newest, PLAIN};
use crate::agent_setup::device_login::{codex_login_check, Check};
use crate::agent_tools::status::{login_of, Login, LOGIN_TIMEOUT, NOT_NEEDED};
use crate::codex_install;
use std::path::{Path, PathBuf};

pub const DOOR: Door = Door {
    program: "codex",
    desktop_copy: |local| desktop_codex_in(&DESKTOP_CODEX_BIN.iter().fold(local.to_path_buf(), |p, s| p.join(s))),
    asn_copy: |local| codex_install::installed_in(&codex_install::tools_in(local)),
    newest: Some(Newest::Page(codex_install::latest_version)),
    login,
    ..PLAIN
};

const DESKTOP_CODEX_BIN: [&str; 3] = ["OpenAI", "Codex", "bin"];

fn desktop_codex_in(bin_dir: &Path) -> Option<PathBuf> {
    let mut best: Option<(std::time::SystemTime, std::ffi::OsString, PathBuf)> = None;
    for entry in std::fs::read_dir(bin_dir).ok()?.flatten() {
        let dir = entry.path();
        let Some(exe) = ["codex.exe", "codex"].iter().map(|f| dir.join(f)).find(|p| p.is_file()) else { continue };
        let at = std::fs::metadata(&exe).and_then(|m| m.modified()).unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        let key = (at, entry.file_name());
        if best.as_ref().is_none_or(|(t, n, _)| key > (*t, n.clone())) {
            best = Some((key.0, key.1, exe));
        }
    }
    best.map(|(_, _, p)| p)
}

fn login(force: bool) -> Login {
    ask_installed("codex", |exe| login_or_own(codex_login_check(exe, LOGIN_TIMEOUT), || crate::launch::codex_open::own_provider::codex_needs_no_login(force)))
}

fn login_or_own(answer: Check, needs_no_login: impl FnOnce() -> bool) -> Login {
    match login_view(answer) {
        ("out", _) if needs_no_login() => (NOT_NEEDED, 0),
        view => view,
    }
}

fn login_view(c: Check) -> Login {
    login_of(match c { Check::Yes => Some(true), Check::No => Some(false), Check::Unknown(_) => None })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 登入狀態對照() {
        assert_eq!(login_view(Check::Yes), ("in", 0));
        assert_eq!(login_view(Check::No), ("out", 0));
        assert_eq!(login_view(Check::Unknown("x".into())), ("unknown", 0));
        assert_eq!((login_or_own(Check::No, || true), login_or_own(Check::No, || false)), (("not_needed", 0), ("out", 0)));
        for (sure, shown) in [(Check::Yes, "in"), (Check::Unknown("x".into()), "unknown")] {
            assert_eq!(login_or_own(sure, || panic!("沒說沒登入就不用再問")), (shown, 0));
        }
    }

    fn touch(p: &Path, secs: u64) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, b"x").unwrap();
        let t = std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs);
        std::fs::File::options().write(true).open(p).unwrap().set_modified(t).unwrap();
    }

    #[test]
    fn 桌面版_codex_沒有資料夾或沒有執行檔_找不到() {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("OpenAI").join("Codex").join("bin");
        assert_eq!(desktop_codex_in(&bin), None, "資料夾不存在");
        std::fs::create_dir_all(bin.join("aaaa1111")).unwrap();
        std::fs::write(bin.join("aaaa1111").join("readme.txt"), b"x").unwrap();
        assert_eq!(desktop_codex_in(&bin), None, "雜湊資料夾裡沒有 codex 執行檔");
    }

    #[test]
    fn _9545_桌面版_codex_從登記的那一格找得到() {
        let local = tempfile::tempdir().unwrap();
        let exe = local.path().join("OpenAI").join("Codex").join("bin").join("a-hash").join("codex.exe");
        assert_eq!((DOOR.desktop_copy)(local.path()), None);
        touch(&exe, 1_000);
        assert_eq!((DOOR.desktop_copy)(local.path()), Some(exe));
    }

    #[test]
    fn 桌面版_codex_多個雜湊資料夾_挑執行檔修改時間最新且真的有執行檔的() {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("bin");
        touch(&bin.join("old-hash").join("codex.exe"), 1_000);
        touch(&bin.join("new-hash").join("codex.exe"), 5_000);
        std::fs::create_dir_all(bin.join("newest-but-empty")).unwrap();
        assert_eq!(desktop_codex_in(&bin), Some(bin.join("new-hash").join("codex.exe")));
        touch(&bin.join("zz-hash").join("codex.exe"), 5_000);
        assert_eq!(desktop_codex_in(&bin), Some(bin.join("zz-hash").join("codex.exe")));
        touch(&bin.join("aa-hash").join("codex.exe"), 9_000);
        assert_eq!(desktop_codex_in(&bin), Some(bin.join("aa-hash").join("codex.exe")));
    }
}
