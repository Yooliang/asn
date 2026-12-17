use super::*;
use super::fallback::quiet_if_fallback;
use crate::launch::wezterm::{locate_unix_ordered, RealFs, NOT_FOUND_UNIX};

fn put(dir: &Path, names: &[&str]) {
    std::fs::create_dir_all(dir).unwrap();
    for n in names {
        std::fs::write(dir.join(n), b"\x7fELF").unwrap();
    }
}

fn fetched_layout(base: &Path) -> PathBuf {
    let arch = Arch::parse(std::env::consts::ARCH).expect("測試機的處理器要在支援表裡");
    let dir = base.join("ASN").join("wezterm").join(format!("{}-ubuntu-22.04", install_stem(&pins().unwrap(), arch).unwrap()));
    put(&dir, &["wezterm", "wezterm-mux-server"]);
    dir
}

#[test]
fn _2460_取得過修補版時優先於_path_上本人裝的() {
    let base = tempfile::tempdir().unwrap();
    let user = tempfile::tempdir().unwrap();
    put(user.path(), &["wezterm", "wezterm-gui", "wezterm-mux-server"]);
    let fetched = fetched_layout(base.path());
    let path_var = user.path().to_string_lossy().into_owned();
    let found = locate_unix_ordered(None, Some(&path_var), &fetched_dirs(base.path()), &RealFs).unwrap();
    assert_eq!(found.cli, fetched.join("wezterm"), "取得版排在 PATH 前面");
    assert_eq!(found.gui, None);
}

#[test]
fn _2460_還沒取得或取得失敗時照舊用_path_上的() {
    let base = tempfile::tempdir().unwrap();
    let user = tempfile::tempdir().unwrap();
    put(user.path(), &["wezterm", "wezterm-gui", "wezterm-mux-server"]);
    let path_var = user.path().to_string_lossy().into_owned();
    let found = locate_unix_ordered(None, Some(&path_var), &fetched_dirs(base.path()), &RealFs).unwrap();
    assert_eq!(found.cli, user.path().join("wezterm"));
    assert_eq!(found.gui, Some(user.path().join("wezterm-gui")));
    assert_eq!(locate_unix_ordered(None, Some(""), &[], &RealFs).unwrap_err(), NOT_FOUND_UNIX);
}

#[test]
fn _2460_環境變數有設就只認它_不被取得版或_path_蓋過() {
    let base = tempfile::tempdir().unwrap();
    let user = tempfile::tempdir().unwrap();
    let dev = tempfile::tempdir().unwrap();
    put(user.path(), &["wezterm", "wezterm-mux-server"]);
    put(dev.path(), &["wezterm", "wezterm-mux-server"]);
    fetched_layout(base.path());
    let path_var = user.path().to_string_lossy().into_owned();
    let fetched = fetched_dirs(base.path());
    let found = locate_unix_ordered(Some(dev.path().to_path_buf()), Some(&path_var), &fetched, &RealFs).unwrap();
    assert_eq!(found.cli, dev.path().join("wezterm"));
    assert!(locate_unix_ordered(Some(base.path().join("nope")), Some(&path_var), &fetched, &RealFs).is_err(), "指到沒有的地方不能悄悄改用別的");
}

#[test]
fn _2460_取得失敗但_path_上有可用的_設定頁不顯示失敗() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("ASN").join("wezterm");
    std::fs::create_dir_all(&root).unwrap();
    write_fail_with(&root, FailKind::Network, now_ms(), None);
    static IDLE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let failed = || status_with(&IDLE, base.path());
    assert_eq!(failed().state, "failed");
    assert_eq!(quiet_if_fallback(failed(), true).state, "", "有後備可用就不嚇人");
    assert_eq!(quiet_if_fallback(failed(), false).state, "failed", "沒有後備照舊顯示失敗與重試");
}
