//! #2722：測試用的終端服務不可以改整個程序共用的開關，不然「沒人設定時預設關」看跑的順序時紅時綠。
#![cfg(feature = "gui")]
use super::super::*;
use crate::nowin::NoWindow;

/// 另開一個只跑下面那支的測試程序：開關用環境變數固定成開（Windows 的預設值），結果不受平台、也不受別支測試影響
#[test]
fn _2722_測試用的終端服務不改程序共用的開關() {
    let out = std::process::Command::new(std::env::current_exe().unwrap())
        .no_window()
        .args(["--exact", "launch::win_term::tests::live_2722::child_2722_live_for_test"])
        .env("ASN_CHILD_2722", "1")
        .env(ENV_WEZTERM, "1")
        .env(ENV_MUX, "1")
        .output()
        .expect("啟動子測試程序");
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(out.status.success(), "子程序失敗：\n{text}");
    assert!(text.contains("1 passed"), "子程序要真的跑到那一支（改名後 --exact 對不到會 0 支照樣成功）：\n{text}");
    // 正式啟動（background＝true）照舊要寫
    let term = crate::settings::src_scan::module_source("launch/term.rs");
    assert!(term.contains("if background { super::win_term::set_wezterm_windows(wez); }"));
    assert!(term.contains("if background { super::win_term::set_term_server_state(mux, locked); }"));
}

/// 只給上面那支在子程序裡跑；平常整批跑到時什麼都不做
#[test]
fn child_2722_live_for_test() {
    if std::env::var_os("ASN_CHILD_2722").is_none() {
        return;
    }
    let data = tempfile::tempdir().unwrap();
    let _terms = crate::launch::term::live_for_test(data.path());
    assert!(!wezterm_windows(), "開窗開關被改掉了");
    assert!(!term_config_loaded() && !term_server_active(), "伺服器終端的狀態被改掉了");
}
