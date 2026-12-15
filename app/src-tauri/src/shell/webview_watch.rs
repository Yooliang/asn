//! 畫面程序掛掉時在 ui.log 留一行（asn#2968）：畫面程序消失後視窗還開著、背景照常跑，沒有這一行就查不出
//! 畫面是什麼時候、為什麼停的。畫面程序結束就自動重新載入該視窗，載回來跳一句「畫面剛剛停了，已重新載入」；
//! 60 秒內第二次結束改停在不靠前端程式的靜態提示頁，避免反覆重載鎖死畫面。
//!
//! Windows 接 WebView2 的 ProcessFailed，Linux 接 WebKitGTK 的 web-process-terminated。手機版不接：
//! 那邊畫面程序沒了整個 App 會跟著結束，不是「看起來還開著」。
//! 寫記錄走 `elog!`（電腦版同一行也寫進 ui.log）。

/// WebView2「畫面沒有回應」的種類代號；恢復前系統會一直重複通知
#[cfg(any(windows, test))]
const UNRESPONSIVE: i32 = 2;
#[cfg(any(windows, test))]
const RENDER_EXITED: i32 = 1;
pub(crate) const RELOAD_COOLDOWN: std::time::Duration = std::time::Duration::from_millis(60_000);

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Action {
    LogOnly,
    Reload(u32),
    StaticPage(u32),
}

#[derive(Default)]
pub(crate) struct ReloadGate {
    last_reload: Option<std::time::Instant>,
    exits: u32,
}

impl ReloadGate {
    pub(crate) fn decide(&mut self, render_exit: bool, now: std::time::Instant) -> Action {
        if !render_exit {
            return Action::LogOnly;
        }
        self.exits += 1;
        let n = self.exits;
        if self.last_reload.is_some_and(|t| now.duration_since(t) < RELOAD_COOLDOWN) {
            return Action::StaticPage(n);
        }
        self.last_reload = Some(now);
        Action::Reload(n)
    }
}

pub(crate) fn failed_line(label: &str, kind: &str, reason: Option<&str>, exit_code: Option<i32>, nth: Option<u32>) -> String {
    let reason = reason.unwrap_or("無");
    let code = exit_code.map_or_else(|| "無".to_string(), |c| c.to_string());
    let nth = nth.map_or_else(String::new, |n| format!("，第 {n} 次"));
    format!("[ASN] 畫面程序掛掉：視窗 {label}，種類 {kind}，原因 {reason}，結束代碼 {code}{nth}")
}

pub(crate) fn static_page_url(retry_url: Option<&str>) -> String {
    let retry = match retry_url {
        Some(u) => {
            let href = u.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;");
            format!("<p><a href=\"{href}\">重試</a></p>")
        }
        None => "<p>請關掉這個視窗，再重新打開。</p>".to_string(),
    };
    let html = format!(
        "<!doctype html><meta charset=utf-8><title>ASN</title><body style='font-family:sans-serif;padding:2em;line-height:1.7'><h2>畫面剛剛停了</h2><p>自動重新載入後又停了，先停在這裡，避免一直重載。</p>{retry}<p>記錄檔：ASN 資料夾裡的 ui.log</p></body>"
    );
    let mut out = String::from("data:text/html;charset=utf-8,");
    for b in html.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn retryable(url: &str) -> bool {
    !url.starts_with("data:") && url != "about:blank"
}

#[derive(Default)]
pub(crate) struct WatchState {
    pending: std::collections::HashSet<String>,
    origins: std::collections::HashMap<String, String>,
    framed: std::collections::HashSet<String>,
}

#[cfg(any(windows, test))]
#[path = "webview_rebuild.rs"]
mod rebuild;

pub(crate) struct Loaded {
    pub(crate) toast: bool,
    pub(crate) restore_frame: bool,
}

impl WatchState {
    pub(crate) fn note_reload(&mut self, label: &str) {
        self.pending.insert(label.to_string());
    }

    pub(crate) fn note_loaded(&mut self, label: &str, url: &str) -> Loaded {
        if !retryable(url) {
            return Loaded { toast: false, restore_frame: false };
        }
        self.origins.insert(label.to_string(), url.to_string());
        Loaded { toast: self.pending.remove(label), restore_frame: self.framed.remove(label) }
    }

    pub(crate) fn static_retry(&mut self, label: &str, current: Option<&str>) -> Option<String> {
        if let Some(u) = current.filter(|u| retryable(u)) {
            self.origins.insert(label.to_string(), u.to_string());
        }
        self.origins.get(label).cloned()
    }

    pub(crate) fn note_static(&mut self, label: &str, was_decorated: bool) -> bool {
        !was_decorated && self.framed.insert(label.to_string())
    }
}

/// 代號換成名字；系統以後多出來的寫數字
#[cfg(any(windows, test))]
fn name_of(names: &[&str], code: i32) -> String {
    usize::try_from(code).ok().and_then(|i| names.get(i)).map_or_else(|| code.to_string(), |s| (*s).to_string())
}

/// COREWEBVIEW2_PROCESS_FAILED_KIND（照代號順序）
#[cfg(any(windows, test))]
pub(crate) fn kind_name(code: i32) -> String {
    name_of(
        &[
            "browser_process_exited",
            "render_process_exited",
            "render_process_unresponsive",
            "frame_render_process_exited",
            "utility_process_exited",
            "sandbox_helper_process_exited",
            "gpu_process_exited",
            "ppapi_plugin_process_exited",
            "ppapi_broker_process_exited",
            "unknown_process_exited",
        ],
        code,
    )
}

/// COREWEBVIEW2_PROCESS_FAILED_REASON（照代號順序）
#[cfg(any(windows, test))]
pub(crate) fn reason_name(code: i32) -> String {
    name_of(&["unexpected", "unresponsive", "terminated", "crashed", "launch_failed", "out_of_memory", "profile_deleted"], code)
}

/// 連續的「沒有回應」只記第一次，免得把記錄檔裡別的內容洗掉；其他種類每次都記
#[cfg(any(windows, test))]
pub(crate) fn skip_repeat(last: &mut Option<i32>, kind: i32) -> bool {
    last.replace(kind) == Some(kind) && kind == UNRESPONSIVE
}

#[cfg(feature = "gui")]
type Pending = std::sync::Arc<std::sync::Mutex<WatchState>>;

#[cfg(feature = "gui")]
fn act(webview: &tauri::Webview<tauri::Wry>, label: &str, action: &Action, pending: &Pending) {
    match action {
        Action::LogOnly => {}
        Action::Reload(_) => {
            if let Ok(mut p) = pending.lock() {
                p.note_reload(label);
            }
            if let Err(e) = webview.reload() {
                elog!("[ASN] 畫面重新載入失敗（視窗 {label}）：{e}");
            }
        }
        Action::StaticPage(_) => {
            let current = webview.url().ok().map(|u| u.to_string());
            let retry = pending.lock().ok().and_then(|mut p| p.static_retry(label, current.as_deref()));
            let window = webview.window();
            let enable_frame = pending
                .lock()
                .map(|mut p| p.note_static(label, window.is_decorated().unwrap_or(false)))
                .unwrap_or(false);
            if enable_frame {
                if let Err(e) = window.set_decorations(true) {
                    elog!("[ASN] 畫面提示頁的外框開不起來（視窗 {label}）：{e}");
                }
            }
            let page = static_page_url(retry.as_deref());
            let parsed = page.parse::<tauri::Url>();
            match parsed {
                Ok(u) => {
                    if let Err(e) = webview.navigate(u) {
                        elog!("[ASN] 畫面提示頁開不起來（視窗 {label}）：{e}");
                    }
                }
                Err(e) => elog!("[ASN] 畫面提示頁開不起來（視窗 {label}）：{e}"),
            }
        }
    }
}

#[cfg(feature = "gui")]
fn nth_of(action: &Action) -> Option<u32> {
    match action {
        Action::LogOnly => None,
        Action::Reload(n) | Action::StaticPage(n) => Some(*n),
    }
}

/// 每個視窗的畫面一建好就掛上監看
#[cfg(feature = "gui")]
pub(crate) fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    let pending: Pending = Default::default();
    let ready_pending = pending.clone();
    let builder = tauri::plugin::Builder::<tauri::Wry>::new("webview-watch")
        .on_webview_ready(move |webview| {
            let label = webview.label().to_string();
            let name = label.clone();
            let view = webview.clone();
            let p = ready_pending.clone();
            if let Err(e) = webview.with_webview(move |pw| hook(pw, name, view, p)) {
                elog!("[ASN] 畫面程序監看沒裝上（視窗 {label}）：{e}");
            }
        })
        .on_page_load(move |webview, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            let label = webview.label().to_string();
            let loaded = pending
                .lock()
                .map(|mut p| p.note_loaded(&label, payload.url().as_str()))
                .unwrap_or(Loaded { toast: false, restore_frame: false });
            if loaded.restore_frame {
                use tauri::Manager;
                let native = webview.try_state::<crate::wins::Frame>().map(|f| f.0.load(std::sync::atomic::Ordering::Relaxed)).unwrap_or(false);
                if let Err(e) = webview.window().set_decorations(crate::wins::decorations_for(&label, native)) {
                    elog!("[ASN] 畫面外框收不回來（視窗 {label}）：{e}");
                }
            }
            if loaded.toast {
                if let Err(e) = webview.eval("window.dispatchEvent(new CustomEvent('asn-webview-reloaded'))") {
                    elog!("[ASN] 畫面重新載入提示送不出去（視窗 {label}）：{e}");
                }
            }
        });
    #[cfg(windows)]
    let builder = builder.on_event(|_, event| {
        if let tauri::RunEvent::ExitRequested { code, api, .. } = event {
            if rebuild::keeps_app_alive(*code) {
                api.prevent_exit();
            }
        }
    });
    builder.build()
}

#[cfg(all(windows, feature = "gui"))]
fn hook(pw: tauri::webview::PlatformWebview, label: String, webview: tauri::Webview<tauri::Wry>, pending: Pending) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_REASON, ICoreWebView2ProcessFailedEventArgs2,
    };
    use webview2_com::ProcessFailedEventHandler;
    use windows::core::Interface;

    let name = label.clone();
    let mut last = None;
    let mut gate = ReloadGate::default();
    let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
        unsafe { args.ProcessFailedKind(&mut kind)? };
        if skip_repeat(&mut last, kind.0) {
            return Ok(());
        }
        let (mut reason, mut code) = (None, None);
        if let Ok(more) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
            let mut r = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
            if unsafe { more.Reason(&mut r) }.is_ok() {
                reason = Some(reason_name(r.0));
            }
            let mut c = 0i32;
            if unsafe { more.ExitCode(&mut c) }.is_ok() {
                code = Some(c);
            }
        }
        if kind.0 == rebuild::BROWSER_EXITED {
            let claimed = rebuild::claim(std::time::Instant::now());
            elog!("{}", failed_line(&name, &kind_name(kind.0), reason.as_deref(), code, claimed.as_ref().and_then(nth_of)));
            if let Some(action) = claimed {
                use tauri::Manager;
                start_rebuild(webview.app_handle().clone(), action, pending.clone());
            }
            return Ok(());
        }
        let action = gate.decide(kind.0 == RENDER_EXITED, std::time::Instant::now());
        elog!("{}", failed_line(&name, &kind_name(kind.0), reason.as_deref(), code, nth_of(&action)));
        act(&webview, &name, &action, &pending);
        Ok(())
    }));
    let mut token = 0i64;
    let added = unsafe { pw.controller().CoreWebView2().and_then(|core| core.add_ProcessFailed(&handler, &mut token)) };
    if let Err(e) = added {
        elog!("[ASN] 畫面程序監看沒裝上（視窗 {label}）：{e}");
    }
}

#[cfg(all(windows, feature = "gui"))]
fn start_rebuild(app: tauri::AppHandle, action: Action, pending: Pending) {
    let spawned = std::thread::Builder::new().name("asn-webview-rebuild".into()).spawn(move || {
        rebuild_all(&app, &action, &pending);
        rebuild::release();
    });
    if let Err(e) = spawned {
        rebuild::release();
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
fn rebuild_all(app: &tauri::AppHandle, action: &Action, pending: &Pending) {
    use rebuild::{rebuild_of, Rebuild};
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
        if let Err(e) = build_window(app, s, kind) {
            elog!("[ASN] 畫面視窗重建失敗（視窗 {}）：{e}", s.label);
            continue;
        }
        let Some(w) = app.get_webview_window(&s.label) else {
            elog!("[ASN] 畫面視窗重建後找不到（視窗 {}）", s.label);
            continue;
        };
        if matches!(action, Action::StaticPage(_)) {
            act(w.as_ref(), &s.label, action, pending);
        }
        restore(&w, s);
        elog!("[ASN] 畫面視窗已重建（視窗 {}）", s.label);
    }
}

#[cfg(all(windows, feature = "gui"))]
fn build_window(app: &tauri::AppHandle, s: &Snapshot, kind: rebuild::Rebuild) -> Result<(), String> {
    use rebuild::Rebuild;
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

#[cfg(all(target_os = "linux", feature = "gui"))]
fn hook(pw: tauri::webview::PlatformWebview, label: String, webview: tauri::Webview<tauri::Wry>, pending: Pending) {
    use webkit2gtk::WebViewExt;
    let gate = std::sync::Mutex::new(ReloadGate::default());
    pw.inner().connect_web_process_terminated(move |_, reason| {
        let action = gate.lock().unwrap_or_else(|e| e.into_inner()).decide(true, std::time::Instant::now());
        elog!("{}", failed_line(&label, "web_process_terminated", Some(&format!("{reason:?}")), None, nth_of(&action)));
        act(&webview, &label, &action, &pending);
    });
}

/// 其他電腦平台（沒有發行）：不監看
#[cfg(all(not(any(windows, target_os = "linux")), feature = "gui"))]
fn hook(_pw: tauri::webview::PlatformWebview, _label: String, _webview: tauri::Webview<tauri::Wry>, _pending: Pending) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_carries_window_kind_reason_and_exit_code() {
        assert_eq!(
            failed_line("list", &kind_name(1), Some(&reason_name(3)), Some(-1073741819), Some(2)),
            "[ASN] 畫面程序掛掉：視窗 list，種類 render_process_exited，原因 crashed，結束代碼 -1073741819，第 2 次"
        );
        assert_eq!(
            failed_line("chat-1", "web_process_terminated", None, None, None),
            "[ASN] 畫面程序掛掉：視窗 chat-1，種類 web_process_terminated，原因 無，結束代碼 無"
        );
    }

    #[test]
    fn unknown_codes_are_written_as_numbers() {
        assert_eq!(kind_name(0), "browser_process_exited");
        assert_eq!(kind_name(9), "unknown_process_exited");
        assert_eq!(kind_name(10), "10");
        assert_eq!(reason_name(5), "out_of_memory");
        assert_eq!(reason_name(-1), "-1");
    }

    #[test]
    fn only_consecutive_unresponsive_is_skipped() {
        let mut last = None;
        let seen: Vec<bool> = [2, 2, 2, 1, 1, 2].into_iter().map(|k| skip_repeat(&mut last, k)).collect();
        assert_eq!(seen, [false, true, true, false, false, false]);
    }

    #[test]
    fn _2968_畫面程序結束自動重載_六十秒內第二次停提示頁_過了再重載() {
        let mut g = ReloadGate::default();
        let t0 = std::time::Instant::now();
        let at = |ms| t0 + std::time::Duration::from_millis(ms);
        assert_eq!(g.decide(true, at(0)), Action::Reload(1));
        assert_eq!(g.decide(true, at(30_000)), Action::StaticPage(2));
        assert_eq!(g.decide(true, at(59_999)), Action::StaticPage(3));
        assert_eq!(g.decide(true, at(60_000)), Action::Reload(4));
    }

    #[test]
    fn _2968_不是畫面程序結束只記錄_不重載也不算次數() {
        let mut g = ReloadGate::default();
        let t0 = std::time::Instant::now();
        let at = |ms| t0 + std::time::Duration::from_millis(ms);
        assert_eq!(g.decide(false, at(0)), Action::LogOnly);
        assert_eq!(g.decide(false, at(1_000)), Action::LogOnly);
        assert_eq!(g.decide(true, at(2_000)), Action::Reload(1));
    }

    #[test]
    fn _2968_每個視窗各算各的() {
        let mut a = ReloadGate::default();
        let mut b = ReloadGate::default();
        let t0 = std::time::Instant::now();
        let at = |ms| t0 + std::time::Duration::from_millis(ms);
        assert_eq!(a.decide(true, at(0)), Action::Reload(1));
        assert_eq!(b.decide(true, at(1_000)), Action::Reload(1));
        assert_eq!(a.decide(true, at(2_000)), Action::StaticPage(2));
        assert_eq!(b.decide(true, at(61_000)), Action::Reload(2));
    }

    #[test]
    fn _2968_提示頁有重試與記錄檔位置_網址不會跳出屬性() {
        let u = static_page_url(Some("tauri://localhost/list.html?a=1&b=\"x\""));
        assert!(u.starts_with("data:text/html;charset=utf-8,"));
        let decoded = percent_decode(&u);
        assert!(decoded.contains("重試"));
        assert!(decoded.contains("ui.log"));
        assert!(decoded.contains("a=1&amp;b=&quot;x&quot;"));
    }

    #[test]
    fn _2968_提示頁再掛重試仍指原網址_取不到原網址不給死路() {
        let mut st = WatchState::default();
        st.note_loaded("list", "tauri://localhost/pages/list/list.html");
        let page = static_page_url(st.static_retry("list", Some("tauri://localhost/pages/list/list.html")).as_deref());
        assert_eq!(st.static_retry("list", Some(&page)), Some("tauri://localhost/pages/list/list.html".to_string()));
        assert_eq!(st.static_retry("list", Some("about:blank")), Some("tauri://localhost/pages/list/list.html".to_string()));
        assert_eq!(st.static_retry("chat-1", Some("about:blank")), None);
        let decoded = percent_decode(&static_page_url(None));
        assert!(decoded.contains("關掉這個視窗"));
        assert!(!decoded.contains("href"));
    }

    #[test]
    fn _2968_提示頁開原生外框_回原頁才收_本來有外框不動() {
        let mut st = WatchState::default();
        assert!(st.note_static("list", false));
        assert!(!st.note_static("list", false));
        let on_page = st.note_loaded("list", "data:text/html,x");
        assert!(!on_page.restore_frame);
        assert!(st.note_loaded("list", "tauri://localhost/pages/list/list.html").restore_frame);
        assert!(!st.note_loaded("list", "tauri://localhost/pages/list/list.html").restore_frame);
        assert!(!st.note_static("chat-1", true));
        assert!(!st.note_loaded("chat-1", "tauri://localhost/pages/chat/chat.html").restore_frame);
    }

    #[test]
    fn _2968_重載後回原頁只提示一次() {
        let mut st = WatchState::default();
        assert!(!st.note_loaded("list", "tauri://localhost/pages/list/list.html").toast);
        st.note_reload("list");
        assert!(!st.note_loaded("list", "data:text/html,x").toast);
        assert!(st.note_loaded("list", "tauri://localhost/pages/list/list.html").toast);
        assert!(!st.note_loaded("list", "tauri://localhost/pages/list/list.html").toast);
    }

    fn percent_decode(s: &str) -> String {
        let bytes = s.as_bytes();
        let mut out = Vec::new();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' && i + 2 < bytes.len() {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap();
                out.push(u8::from_str_radix(hex, 16).unwrap());
                i += 3;
            } else {
                out.push(bytes[i]);
                i += 1;
            }
        }
        String::from_utf8(out).unwrap()
    }
}
