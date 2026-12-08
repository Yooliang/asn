//! 畫面程序掛掉時在 ui.log 留一行（asn#2968）：畫面程序消失後視窗還開著、背景照常跑，沒有這一行就查不出
//! 畫面是什麼時候、為什麼停的。只記錄，不重新載入畫面也不重開（要不要做另外決定）。
//!
//! Windows 接 WebView2 的 ProcessFailed，Linux 接 WebKitGTK 的 web-process-terminated。手機版不接：
//! 那邊畫面程序沒了整個 App 會跟著結束，不是「看起來還開著」。
//! 寫記錄走 `elog!`（電腦版同一行也寫進 ui.log）。

/// WebView2「畫面沒有回應」的種類代號；恢復前系統會一直重複通知
#[cfg(any(windows, test))]
const UNRESPONSIVE: i32 = 2;

/// 記錄裡的那一行。拿不到的欄位寫「無」
pub(crate) fn failed_line(label: &str, kind: &str, reason: Option<&str>, exit_code: Option<i32>) -> String {
    let reason = reason.unwrap_or("無");
    let code = exit_code.map_or_else(|| "無".to_string(), |c| c.to_string());
    format!("[ASN] 畫面程序掛掉：視窗 {label}，種類 {kind}，原因 {reason}，結束代碼 {code}")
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

/// 每個視窗的畫面一建好就掛上監看
#[cfg(feature = "gui")]
pub(crate) fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::<tauri::Wry>::new("webview-watch")
        .on_webview_ready(|webview| {
            let label = webview.label().to_string();
            let name = label.clone();
            if let Err(e) = webview.with_webview(move |pw| hook(pw, name)) {
                elog!("[ASN] 畫面程序監看沒裝上（視窗 {label}）：{e}");
            }
        })
        .build()
}

#[cfg(all(windows, feature = "gui"))]
fn hook(pw: tauri::webview::PlatformWebview, label: String) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_REASON, ICoreWebView2ProcessFailedEventArgs2,
    };
    use webview2_com::ProcessFailedEventHandler;
    use windows::core::Interface;

    let name = label.clone();
    let mut last = None;
    let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
        unsafe { args.ProcessFailedKind(&mut kind)? };
        if skip_repeat(&mut last, kind.0) {
            return Ok(());
        }
        // 原因與結束代碼要新一點的 WebView2 執行階段才拿得到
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
        elog!("{}", failed_line(&name, &kind_name(kind.0), reason.as_deref(), code));
        Ok(())
    }));
    let mut token = 0i64;
    let added = unsafe { pw.controller().CoreWebView2().and_then(|core| core.add_ProcessFailed(&handler, &mut token)) };
    if let Err(e) = added {
        elog!("[ASN] 畫面程序監看沒裝上（視窗 {label}）：{e}");
    }
}

#[cfg(all(target_os = "linux", feature = "gui"))]
fn hook(pw: tauri::webview::PlatformWebview, label: String) {
    use webkit2gtk::WebViewExt;
    pw.inner().connect_web_process_terminated(move |_, reason| {
        elog!("{}", failed_line(&label, "web_process_terminated", Some(&format!("{reason:?}")), None));
    });
}

/// 其他電腦平台（沒有發行）：不監看
#[cfg(all(not(any(windows, target_os = "linux")), feature = "gui"))]
fn hook(_pw: tauri::webview::PlatformWebview, _label: String) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_carries_window_kind_reason_and_exit_code() {
        assert_eq!(
            failed_line("list", &kind_name(1), Some(&reason_name(3)), Some(-1073741819)),
            "[ASN] 畫面程序掛掉：視窗 list，種類 render_process_exited，原因 crashed，結束代碼 -1073741819"
        );
        assert_eq!(
            failed_line("chat-1", "web_process_terminated", None, None),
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
}
