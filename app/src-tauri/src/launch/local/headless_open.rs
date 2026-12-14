//! Linux 無視窗版的開窗（#2863）：取代視窗版的「找圖形終端、沒有就直接開」。
//! 開新夥伴、接回、喚醒、換模型重開、換班都經 `local::start_window…` 到這裡，一律開在內建終端服務；
//! 開不成就回白話錯誤，絕不退回圖形終端或沒有終端地直接啟動程式。
use crate::launch::win_term::{self, WinTermHost};
use std::path::Path;
use std::sync::Arc;

const NO_WEZTERM: &str = "這台找不到內建終端需要的 WezTerm，這次沒有開窗。請執行 asn-bridge remote on 後重新啟動 asn-bridge run 讓它自動下載，或自行安裝 wezterm（也可以用環境變數 ASN_WEZTERM_DIR 指到它）";
const FETCHING: &str = "內建終端需要的 WezTerm 還在下載中，這次沒有開窗。請過幾分鐘再試";
const FETCH_FAILED: &str = "內建終端需要的 WezTerm 下載失敗，這次沒有開窗。原因在這台的 bridge.log；排除後隔一天重新啟動 asn-bridge run 會再試，或自行安裝 wezterm";

#[cfg(test)]
thread_local! {
    /// 測試換上假的終端服務（正式的全域服務在測試一律沒有）
    pub(crate) static TEST_HOST: std::cell::RefCell<Option<Arc<dyn WinTermHost>>> = const { std::cell::RefCell::new(None) };
    /// 測試給的開關環境變數（只在建立它的執行緒看得到，不碰程序環境）
    pub(crate) static TEST_ENV: std::cell::RefCell<Vec<(&'static str, &'static str)>> = const { std::cell::RefCell::new(Vec::new()) };
}

fn host() -> Option<Arc<dyn WinTermHost>> {
    #[cfg(test)]
    {
        TEST_HOST.with(|h| h.borrow().clone())
    }
    #[cfg(not(test))]
    {
        crate::launch::term::win_host()
    }
}

/// 缺終端程式時要講哪一句（`state`＝`wezterm_fetch::status` 的 state）
fn missing_text(state: &str) -> &'static str {
    match state {
        "fetching" => FETCHING,
        "failed" => FETCH_FAILED,
        _ => NO_WEZTERM,
    }
}

/// 開之前就知道開不成的原因；開得成回 None。服務沒啟動（None）由 `open_window_only` 講
fn blocked(host: Option<&dyn WinTermHost>, env_off: Option<&str>) -> Option<String> {
    if let Some(name) = env_off {
        return Some(format!("內建終端被環境變數 {name}=0 關掉了，這次沒有開窗。請拿掉它再重新啟動 asn-bridge run"));
    }
    if host?.available() {
        return None;
    }
    let state = crate::launch::mux::default_base().map_or("", |b| crate::launch::wezterm_fetch::status(&b).state);
    Some(missing_text(state).into())
}

/// 哪個環境變數把內建終端關掉了
fn env_off() -> Option<&'static str> {
    let off = |v: Option<String>| v.as_deref() == Some("0");
    if off(injected(win_term::ENV_WEZTERM).or_else(|| crate::flags::switch_raw(win_term::ENV_WEZTERM))) {
        Some(win_term::ENV_WEZTERM)
    } else if off(injected(win_term::ENV_MUX).or_else(|| crate::flags::switch_raw(win_term::ENV_MUX))) {
        Some(win_term::ENV_MUX)
    } else {
        None
    }
}

/// 測試給的開關值（不碰程序環境，才不會影響並行的其他測試）；正式版沒有
fn injected(_var: &str) -> Option<String> {
    #[cfg(test)]
    {
        TEST_ENV.with(|e| e.borrow().iter().find(|(k, _)| *k == _var).map(|(_, v)| v.to_string()))
    }
    #[cfg(not(test))]
    {
        None
    }
}

/// 不開窗，但把終端服務真的起好，確認現在開得成（先關舊的再開新的之前用，#2863）
pub(super) fn preflight() -> Option<String> {
    let host = host();
    if let Some(why) = blocked(host.as_deref(), env_off()) {
        return Some(why);
    }
    let Some(host) = host else { return Some(win_term::HEADLESS_NOT_READY.into()) };
    host.ensure_ready().err().map(|e| {
        crate::launch::term::view_log(&format!("重開前確認終端服務沒成功：{e}"));
        win_term::HEADLESS_OPEN_FAILED.into()
    })
}

/// pi 的退路走到這裡：沒有「一般視窗」可退
pub(super) fn no_console() -> String {
    blocked(host().as_deref(), env_off()).unwrap_or_else(|| win_term::HEADLESS_OPEN_FAILED.into())
}

/// 參數和回傳值跟視窗版那支一樣（回的程序編號在這裡是終端服務）
pub(super) fn start_window_headless(title: &str, command: &str, args: &[String], cwd: &Path, env: &[(String, String)]) -> Result<u32, String> {
    // 無頭機沒有畫面可看：一律當背景開，不去試看畫面的視窗
    let spec = win_term::spec_for(title, command, args, true, win_term::term_env(crate::launch::config::child_env(), env));
    let host = host();
    win_term::open_window_only(blocked(host.as_deref(), env_off()), host.as_deref(), cwd, &spec)
}
