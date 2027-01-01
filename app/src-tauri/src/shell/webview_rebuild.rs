use super::{Action, ReloadGate};

#[cfg(windows)]
pub(crate) const BROWSER_EXITED: i32 = 0;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Rebuild {
    Main,
    Chat,
    Panel(&'static str),
    Widget,
    Close,
}

pub(crate) fn rebuild_of(label: &str) -> Rebuild {
    match label {
        "list" => Rebuild::Main,
        "panel-guide" => Rebuild::Panel("guide"),
        "panel-setting" => Rebuild::Panel("setting"),
        "quota-widget" => Rebuild::Widget,
        l if l.starts_with("chat-") => Rebuild::Chat,
        _ => Rebuild::Close,
    }
}

pub(crate) struct BrowserExit {
    busy: bool,
    gate: ReloadGate,
}

impl BrowserExit {
    pub(crate) const fn new() -> Self {
        Self { busy: false, gate: ReloadGate { last_reload: None, exits: 0 } }
    }

    pub(crate) fn claim(&mut self, now: std::time::Instant) -> Option<Action> {
        if self.busy {
            return None;
        }
        self.busy = true;
        Some(self.gate.decide(true, now))
    }

    pub(crate) fn release(&mut self) {
        self.busy = false;
    }

    pub(crate) fn keeps_app_alive(&self, exit_code: Option<i32>) -> bool {
        self.busy && exit_code.is_none()
    }
}

#[cfg(all(windows, feature = "gui"))]
static EXIT: std::sync::Mutex<BrowserExit> = std::sync::Mutex::new(BrowserExit::new());

#[cfg(all(windows, feature = "gui"))]
fn exit_state() -> std::sync::MutexGuard<'static, BrowserExit> {
    EXIT.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(all(windows, feature = "gui"))]
pub(crate) fn claim(now: std::time::Instant) -> Option<Action> {
    exit_state().claim(now)
}

#[cfg(all(windows, feature = "gui"))]
pub(crate) fn release() {
    exit_state().release();
}

#[cfg(all(windows, feature = "gui"))]
pub(crate) fn keeps_app_alive(exit_code: Option<i32>) -> bool {
    exit_state().keeps_app_alive(exit_code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _2968_整個引擎結束_名單對話指引設定重建_一次性視窗只關掉() {
        assert_eq!(rebuild_of("list"), Rebuild::Main);
        assert_eq!(rebuild_of("chat-6162"), Rebuild::Chat);
        assert_eq!(rebuild_of("panel-guide"), Rebuild::Panel("guide"));
        assert_eq!(rebuild_of("panel-setting"), Rebuild::Panel("setting"));
        for once in ["panel-fpshow", "panel-fpshow-2", "askpass-1", "toast-0", "setup-progress", "shot-0"] {
            assert_eq!(rebuild_of(once), Rebuild::Close, "{once}");
        }
    }

    #[test]
    fn 整個引擎結束_額度小工具也重建_不會選單打勾卻不見() {
        assert_eq!(rebuild_of("quota-widget"), Rebuild::Widget);
    }

    #[test]
    fn _2968_每扇視窗都收到同一次結束_只重建一次() {
        let mut e = BrowserExit::new();
        let t0 = std::time::Instant::now();
        assert_eq!(e.claim(t0), Some(Action::Reload(1)));
        assert_eq!(e.claim(t0), None);
        assert_eq!(e.claim(t0), None);
    }

    #[test]
    fn _2968_引擎六十秒內第二次結束改停提示頁_過了再重載() {
        let mut e = BrowserExit::new();
        let t0 = std::time::Instant::now();
        let at = |ms| t0 + std::time::Duration::from_millis(ms);
        assert_eq!(e.claim(at(0)), Some(Action::Reload(1)));
        e.release();
        assert_eq!(e.claim(at(30_000)), Some(Action::StaticPage(2)));
        e.release();
        assert_eq!(e.claim(at(61_000)), Some(Action::Reload(3)));
    }

    #[test]
    fn _2968_重建中關光視窗不讓程式結束_本人要結束照樣結束() {
        let mut e = BrowserExit::new();
        assert!(!e.keeps_app_alive(None));
        e.claim(std::time::Instant::now());
        assert!(e.keeps_app_alive(None));
        assert!(!e.keeps_app_alive(Some(0)));
        e.release();
        assert!(!e.keeps_app_alive(None));
    }
}
