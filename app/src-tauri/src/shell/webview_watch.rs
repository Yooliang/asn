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
pub(crate) const RELOAD_COOLDOWN_MS: i64 = 60_000;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Action {
    LogOnly,
    Reload(u32),
    StaticPage(u32),
}

#[derive(Default)]
pub(crate) struct ReloadGate {
    last_reload_ms: Option<i64>,
    exits: u32,
}

impl ReloadGate {
    pub(crate) fn decide(&mut self, render_exit: bool, now_ms: i64) -> Action {
        if !render_exit {
            return Action::LogOnly;
        }
        self.exits += 1;
        let n = self.exits;
        if self.last_reload_ms.is_some_and(|t| now_ms - t < RELOAD_COOLDOWN_MS) {
            return Action::StaticPage(n);
        }
        self.last_reload_ms = Some(now_ms);
        Action::Reload(n)
    }
}

pub(crate) fn failed_line(label: &str, kind: &str, reason: Option<&str>, exit_code: Option<i32>, nth: Option<u32>) -> String {
    let reason = reason.unwrap_or("無");
    let code = exit_code.map_or_else(|| "無".to_string(), |c| c.to_string());
    let nth = nth.map_or_else(String::new, |n| format!("，第 {n} 次"));
    format!("[ASN] 畫面程序掛掉：視窗 {label}，種類 {kind}，原因 {reason}，結束代碼 {code}{nth}")
}

pub(crate) fn static_page_url(retry_url: &str) -> String {
    let href = retry_url.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;");
    let html = format!(
        "<!doctype html><meta charset=utf-8><title>ASN</title><body style='font-family:sans-serif;padding:2em;line-height:1.7'><h2>畫面剛剛停了</h2><p>自動重新載入後又停了，先停在這裡，避免一直重載。</p><p><a href=\"{href}\">重試</a></p><p>記錄檔：ASN 資料夾裡的 ui.log</p></body>"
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
type Pending = std::sync::Arc<std::sync::Mutex<std::collections::HashSet<String>>>;

#[cfg(feature = "gui")]
fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

#[cfg(feature = "gui")]
fn act(webview: &tauri::Webview<tauri::Wry>, label: &str, action: &Action, pending: &Pending) {
    match action {
        Action::LogOnly => {}
        Action::Reload(_) => {
            if let Ok(mut p) = pending.lock() {
                p.insert(label.to_string());
            }
            if let Err(e) = webview.reload() {
                elog!("[ASN] 畫面重新載入失敗（視窗 {label}）：{e}");
            }
        }
        Action::StaticPage(_) => {
            let retry = webview.url().map_or_else(|_| "about:blank".to_string(), |u| u.to_string());
            let page = static_page_url(&retry);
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
    tauri::plugin::Builder::<tauri::Wry>::new("webview-watch")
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
            let hit = pending.lock().map(|mut p| p.remove(&label)).unwrap_or(false);
            if hit {
                if let Err(e) = webview.eval("window.dispatchEvent(new CustomEvent('asn-webview-reloaded'))") {
                    elog!("[ASN] 畫面重新載入提示送不出去（視窗 {label}）：{e}");
                }
            }
        })
        .build()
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
        let action = gate.decide(kind.0 == RENDER_EXITED, now_ms());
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

#[cfg(all(target_os = "linux", feature = "gui"))]
fn hook(pw: tauri::webview::PlatformWebview, label: String, webview: tauri::Webview<tauri::Wry>, pending: Pending) {
    use webkit2gtk::WebViewExt;
    let mut gate = ReloadGate::default();
    pw.inner().connect_web_process_terminated(move |_, reason| {
        let action = gate.decide(true, now_ms());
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
        assert_eq!(g.decide(true, 0), Action::Reload(1));
        assert_eq!(g.decide(true, 30_000), Action::StaticPage(2));
        assert_eq!(g.decide(true, 59_999), Action::StaticPage(3));
        assert_eq!(g.decide(true, 60_000), Action::Reload(4));
    }

    #[test]
    fn _2968_不是畫面程序結束只記錄_不重載也不算次數() {
        let mut g = ReloadGate::default();
        assert_eq!(g.decide(false, 0), Action::LogOnly);
        assert_eq!(g.decide(false, 1_000), Action::LogOnly);
        assert_eq!(g.decide(true, 2_000), Action::Reload(1));
    }

    #[test]
    fn _2968_每個視窗各算各的() {
        let mut a = ReloadGate::default();
        let mut b = ReloadGate::default();
        assert_eq!(a.decide(true, 0), Action::Reload(1));
        assert_eq!(b.decide(true, 1_000), Action::Reload(1));
        assert_eq!(a.decide(true, 2_000), Action::StaticPage(2));
        assert_eq!(b.decide(true, 61_000), Action::Reload(2));
    }

    #[test]
    fn _2968_提示頁有重試與記錄檔位置_網址不會跳出屬性() {
        let u = static_page_url("tauri://localhost/list.html?a=1&b=\"x\"");
        assert!(u.starts_with("data:text/html;charset=utf-8,"));
        let decoded = percent_decode(&u);
        assert!(decoded.contains("重試"));
        assert!(decoded.contains("ui.log"));
        assert!(decoded.contains("a=1&amp;b=&quot;x&quot;"));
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
