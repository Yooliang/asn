use crate::launch::wezterm_fetch::{FetchStatus, retry_on_open, status};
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
    "內建終端需要的 WezTerm 下載失敗，這次沒有開窗。原因在這台的 bridge.log；排除後過一分鐘再開一次夥伴會重新下載，或自行安裝 wezterm"
};
const FETCH_RETRYING: &str = if cfg!(feature = "gui") {
    "內建終端需要的 WezTerm 之前沒有下載成功，正在重新下載，這次沒有開窗。請過幾分鐘再試一次；一直不行的話，請到這台的設定「視窗與系統匣」看原因"
} else {
    "內建終端需要的 WezTerm 之前沒有下載成功，正在重新下載，這次沒有開窗。請過幾分鐘再試一次；一直不行的話，原因在這台的 bridge.log"
};
const HOW: &str = if cfg!(feature = "gui") { "請用套件管理員安裝 wezterm 後再開一次" } else { "請自行安裝 wezterm 後再開一次（也可以用環境變數 ASN_WEZTERM_DIR 指到它）" };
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

fn fetch_text(st: FetchStatus, base: &Path, now_ms: u64, spawn: &dyn Fn(bool)) -> String {
    match (st.state, st.kind) {
        ("fetching", _) => FETCHING.into(),
        ("failed", "unsupported") => format!("這台 Linux 還不能自動下載內建終端需要的 WezTerm，這次沒有開窗。{HOW}"),
        ("failed", "unrunnable") => {
            let why = if st.detail.is_empty() { String::new() } else { format!("（缺少系統元件 {}）", st.detail) };
            format!("內建終端需要的 WezTerm 下載好了，但在這台跑不起來{why}，這次沒有開窗。{HOW}")
        }
        ("failed", _) if retry_on_open(base, now_ms, spawn) => FETCH_RETRYING.into(),
        ("failed", _) => FETCH_FAILED.into(),
        _ => NO_WEZTERM.into(),
    }
}

fn blocked(host: Option<&dyn WinTermHost>, env_off: Option<&str>) -> Option<String> {
    if let Some(name) = env_off {
        return Some(format!("內建終端被環境變數 {name}=0 關掉了，這次沒有開窗。請拿掉它再{RESTART}"));
    }
    if host?.available() {
        return None;
    }
    let text = crate::launch::mux::default_base().map_or(NO_WEZTERM.into(), |b| fetch_text(status(&b), &b, crate::heartbeat::now_ms(), &crate::launch::wezterm_fetch::spawn_background));
    Some(text)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launch::wezterm_fetch::{FailKind, status_from};

    #[test]
    fn 開夥伴時缺終端程式_上次失敗過就重新下載並說明() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("ASN").join("wezterm");
        std::fs::create_dir_all(&root).unwrap();
        let calls = std::cell::Cell::new(0);
        let text = |failed: Option<FailKind>, now: u64| fetch_text(status_from(false, failed, false), base.path(), now, &|_| calls.set(calls.get() + 1));
        assert_eq!((text(None, 0), calls.get()), (NO_WEZTERM.into(), 0));
        std::fs::write(root.join("fetch-state.json"), r#"{"kind":"network","at_ms":1000000}"#).unwrap();
        assert_eq!((text(Some(FailKind::Network), 1_000_500), calls.get()), (FETCH_FAILED.into(), 0));
        assert_eq!((text(Some(FailKind::Network), 1_000_000 + crate::launch::wezterm_fetch::REOPEN_GAP_MS), calls.get()), (FETCH_RETRYING.into(), 1));
    }

    #[test]
    fn 不支援的_linux_和跑不起來_不說成下載失敗_也不重新下載() {
        for (kind, detail, want) in [
            (FailKind::Unsupported, "", "這台 Linux 還不能自動下載"),
            (FailKind::Unrunnable, "", "在這台跑不起來，這次沒有開窗"),
            (FailKind::Unrunnable, "libxkbcommon.so.0", "缺少系統元件 libxkbcommon.so.0"),
        ] {
            let base = tempfile::tempdir().unwrap();
            let st = FetchStatus { detail: detail.into(), ..status_from(false, Some(kind), false) };
            let text = fetch_text(st, base.path(), 9_000_000_000, &|_| panic!("再下載一次也沒有用"));
            assert!(text.contains(want) && text.contains("安裝 wezterm") && !text.contains("下載失敗"), "{text}");
        }
    }
}
