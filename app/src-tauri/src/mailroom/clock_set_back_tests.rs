use crate::nowin::NoWindow;
use std::sync::atomic::{AtomicU64, Ordering};

const ALONE: &str = "TEST_CLOCK_SET_BACK_ALONE";
static BACK_MS: AtomicU64 = AtomicU64::new(0);

pub(crate) fn back_ms() -> u64 {
    BACK_MS.load(Ordering::SeqCst)
}

pub(crate) fn set_back() {
    assert!(std::env::var_os(ALONE).is_some(), "同一支程式裡別的測試也看得到這個時間：先用 alone 自己開一支來跑");
    BACK_MS.fetch_add(8 * 3_600_000, Ordering::SeqCst);
}

pub(crate) fn alone(module: &str, test: &str) -> bool {
    if std::env::var_os(ALONE).is_some() {
        return true;
    }
    let path = format!("{}::{test}", module.split_once("::").unwrap().1);
    let out = std::process::Command::new(std::env::current_exe().unwrap()).no_window().args(["--exact", &path, "--nocapture"]).env(ALONE, "1").output().unwrap();
    let said = String::from_utf8_lossy(&out.stdout);
    assert!(out.status.success() && said.contains("1 passed"), "{path}：{said}\n{}", String::from_utf8_lossy(&out.stderr));
    false
}
