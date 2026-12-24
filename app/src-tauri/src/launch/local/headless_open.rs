use crate::launch::win_term::{self, WinTermHost};
use std::path::Path;
use std::sync::Arc;

const NO_WEZTERM: &str = if cfg!(feature = "gui") {
    "這台找不到內建終端需要的 WezTerm，這次沒有開窗。請用套件管理員安裝 wezterm 後再開一次，或重開 ASN 讓它自動下載"
} else {
    concat!("這台找不到內建終端需要的 WezTerm，這次沒有開窗。請", headless_on_hint!(), "，等這台跟上（約一分鐘）再重新啟動 asn-bridge run 讓它自動下載，或自行安裝 wezterm（也可以用環境變數 ASN_WEZTERM_DIR 指到它）")
};
const FETCHING: &str = "內建終端需要的 WezTerm 還在下載中，這次沒有開窗。請過幾分鐘再試";
const FETCH_FAILED: &str = if cfg!(feature = "gui") {
    "內建終端需要的 WezTerm 下載失敗，這次沒有開窗。請到這台的設定「視窗與系統匣」看原因和怎麼辦，或用套件管理員安裝 wezterm"
} else {
    "內建終端需要的 WezTerm 下載失敗，這次沒有開窗。原因在這台的 bridge.log；排除後隔一天重新啟動 asn-bridge run 會再試，或自行安裝 wezterm"
};
const RESTART: &str = if cfg!(feature = "gui") { "重開 ASN" } else { "重新啟動 asn-bridge run" };

#[cfg(test)]
thread_local! {
    pub(crate) static TEST_HOST: std::cell::RefCell<Option<Arc<dyn WinTermHost>>> = const { std::cell::RefCell::new(None) };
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

fn missing_text(state: &str) -> &'static str {
    match state {
        "fetching" => FETCHING,
        "failed" => FETCH_FAILED,
        _ => NO_WEZTERM,
    }
}

fn blocked(host: Option<&dyn WinTermHost>, env_off: Option<&str>) -> Option<String> {
    if let Some(name) = env_off {
        return Some(format!("內建終端被環境變數 {name}=0 關掉了，這次沒有開窗。請拿掉它再{RESTART}"));
    }
    if host?.available() {
        return None;
    }
    let state = crate::launch::mux::default_base().map_or("", |b| crate::launch::wezterm_fetch::status(&b).state);
    Some(missing_text(state).into())
}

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

pub(super) fn no_console() -> String {
    blocked(host().as_deref(), env_off()).unwrap_or_else(|| win_term::HEADLESS_OPEN_FAILED.into())
}

pub(super) fn start_window_headless(title: &str, command: &str, args: &[String], cwd: &Path, env: &[(String, String)]) -> Result<u32, String> {
    let spec = win_term::spec_for(title, command, args, true, win_term::term_env(crate::launch::config::child_env(), env));
    let host = host();
    win_term::open_window_only(blocked(host.as_deref(), env_off()), host.as_deref(), cwd, &spec)
}
