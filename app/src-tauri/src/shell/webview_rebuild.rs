use super::{Action, ReloadGate};

#[cfg(windows)]
pub(crate) const BROWSER_EXITED: i32 = 0;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Rebuild {
    Main,
    Chat,
    Panel(&'static str),
    Close,
}

pub(crate) fn rebuild_of(label: &str) -> Rebuild {
    match label {
        "list" => Rebuild::Main,
        "panel-guide" => Rebuild::Panel("guide"),
        "panel-setting" => Rebuild::Panel("setting"),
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
pub(crate) fn keeps_app_alive(exit_code: Option<i32>) -> bool {
    exit_state().keeps_app_alive(exit_code)
}

#[cfg(all(windows, feature = "gui"))]
pub(crate) fn start(app: tauri::AppHandle, action: Action, pending: super::Pending) {
    let spawned = std::thread::Builder::new().name("asn-webview-rebuild".into()).spawn(move || {
        rebuild_all(&app, &action, &pending);
        exit_state().release();
    });
    if let Err(e) = spawned {
        exit_state().release();
        elog!("[ASN] 畫面視窗重建沒開始：{e}");
    }
}

#[cfg(all(windows, feature = "gui"))]
struct Snapshot {
    label: String,
    title: String,
    position: Option<tauri::PhysicalPosition<i32>>,
    size: Option<tauri::PhysicalSize<u32>>,
    scale: f64,
    maximized: bool,
    minimized: bool,
    visible: bool,
}

#[cfg(all(windows, feature = "gui"))]
const GONE_WAIT: std::time::Duration = std::time::Duration::from_secs(5);
#[cfg(all(windows, feature = "gui"))]
const GONE_POLL: std::time::Duration = std::time::Duration::from_millis(50);

#[cfg(all(windows, feature = "gui"))]
fn snapshot(label: String, w: &tauri::WebviewWindow) -> Snapshot {
    let maximized = w.is_maximized().unwrap_or(false);
    let minimized = w.is_minimized().unwrap_or(false);
    let settled = !maximized && !minimized;
    Snapshot {
        title: w.title().unwrap_or_default(),
        position: w.outer_position().ok().filter(|_| settled),
        size: w.inner_size().ok().filter(|_| settled),
        scale: w.scale_factor().unwrap_or(1.0),
        visible: w.is_visible().unwrap_or(true),
        maximized,
        minimized,
        label,
    }
}

#[cfg(all(windows, feature = "gui"))]
fn rebuild_all(app: &tauri::AppHandle, action: &Action, pending: &super::Pending) {
    use tauri::Manager;
    crate::shot::end_shot(app, GONE_WAIT);
    let mut old: Vec<Snapshot> = app.webview_windows().into_iter().map(|(label, w)| snapshot(label, &w)).collect();
    old.sort_by_key(|s| rebuild_of(&s.label) != Rebuild::Main);
    for s in &old {
        if let Some(Err(e)) = app.get_webview_window(&s.label).map(|w| w.destroy()) {
            elog!("[ASN] 畫面停了的視窗關不掉（視窗 {}）：{e}", s.label);
        }
    }
    let deadline = std::time::Instant::now() + GONE_WAIT;
    while old.iter().any(|s| app.get_webview_window(&s.label).is_some()) && std::time::Instant::now() < deadline {
        std::thread::sleep(GONE_POLL);
    }
    for s in &old {
        let kind = rebuild_of(&s.label);
        if kind == Rebuild::Close {
            continue;
        }
        if app.get_webview_window(&s.label).is_some() {
            elog!("[ASN] 畫面停了的視窗還沒關掉，沒有重建（視窗 {}）", s.label);
            continue;
        }
        if matches!(action, Action::Reload(_)) {
            if let Ok(mut p) = pending.lock() {
                p.note_reload(&s.label);
            }
        }
        if let Err(e) = build(app, s, kind) {
            elog!("[ASN] 畫面視窗重建失敗（視窗 {}）：{e}", s.label);
            continue;
        }
        let Some(w) = app.get_webview_window(&s.label) else {
            elog!("[ASN] 畫面視窗重建後找不到（視窗 {}）", s.label);
            continue;
        };
        if matches!(action, Action::StaticPage(_)) {
            super::act(w.as_ref(), &s.label, action, pending);
        }
        restore(&w, s);
        elog!("[ASN] 畫面視窗已重建（視窗 {}）", s.label);
    }
}

#[cfg(all(windows, feature = "gui"))]
fn build(app: &tauri::AppHandle, s: &Snapshot, kind: Rebuild) -> Result<(), String> {
    use tauri::Manager;
    let frame = app.state::<crate::wins::Frame>();
    match kind {
        Rebuild::Main => {
            let conf = app.config().app.windows.iter().find(|c| c.label == s.label).ok_or("設定檔裡沒有這個視窗")?;
            let b = tauri::WebviewWindowBuilder::from_config(app, conf).map_err(|e| e.to_string())?;
            let w = b.visible(s.visible).build().map_err(|e| e.to_string())?;
            let native = frame.0.load(std::sync::atomic::Ordering::Relaxed);
            w.set_decorations(crate::wins::decorations_for(&s.label, native)).map_err(|e| e.to_string())
        }
        Rebuild::Chat => {
            let id = crate::wins::chat_id_of(&s.label).ok_or("視窗標籤認不出是哪一位")?;
            tauri::async_runtime::block_on(crate::wins::open_chat(app.clone(), frame, id, s.title.clone()))
        }
        Rebuild::Panel(panel) => {
            let size = s.size.map_or((720.0, 600.0), |z| (f64::from(z.width) / s.scale, f64::from(z.height) / s.scale));
            tauri::async_runtime::block_on(crate::wins::open_panel(app.clone(), frame, panel.into(), s.title.clone(), size.0, size.1))
        }
        Rebuild::Close => Ok(()),
    }
}

#[cfg(all(windows, feature = "gui"))]
fn restore(w: &tauri::WebviewWindow, s: &Snapshot) {
    let mut failed = Vec::new();
    if let Some(p) = s.position {
        failed.extend(w.set_position(p).err());
    }
    if let Some(z) = s.size {
        failed.extend(w.set_size(z).err());
    }
    if s.maximized {
        failed.extend(w.maximize().err());
    }
    if s.minimized {
        failed.extend(w.minimize().err());
    }
    if !s.visible {
        failed.extend(w.hide().err());
    }
    for e in failed {
        elog!("[ASN] 畫面視窗的位置大小還原不了（視窗 {}）：{e}", s.label);
    }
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
