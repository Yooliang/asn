//! 結束前的收尾：結束原因、清理、登入失效事件。
use super::*;

/// 這次結束的原因：一般結束要留「正常結束」記號；重新啟動不留，守護才救得回新程序沒起來的情況（#2204）
#[cfg(feature = "gui")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ExitKind {
    Quit,
    Relaunch,
}

#[cfg(feature = "gui")]
pub(crate) fn cleanup(app: &AppHandle) {
    cleanup_with(app, ExitKind::Quit);
}

/// 結束前的收尾；`kind` 決定要不要留「正常結束」記號（重新啟動不留，#2204）
#[cfg(feature = "gui")]
pub(crate) fn cleanup_with(app: &AppHandle, kind: ExitKind) {
    // 正常結束（按結束、關視窗、更新安裝、登出關機都會走這裡）：留記號，守護就不會把 ASN 重開（todo-next-191 B1）
    #[cfg(desktop)]
    if let Some(gd) = guard::guard_dir() {
        guard::note_exit(&gd, kind == ExitKind::Relaunch);
    }
    #[cfg(not(desktop))]
    let _ = kind;
    // 內建橋：只關自己啟動的收發室 worker、釋放收信鎖（手機版沒有內建橋）
    #[cfg(desktop)]
    app.state::<bridge::Manager>().shutdown();
    let st = app.state::<App>();
    if let Some(r) = &st.relay {
        for n in r.active_names() {
            heartbeat::clear_heartbeat(&st.work_dir, &n, std::process::id());
        }
        // 關閉時盡力回報一次離線（請求逾時 3 秒、總共最多等 5 秒，失敗不擋關閉；只送一次）
        r.report_offline_blocking(env!("CARGO_PKG_VERSION"));
    }
}

/// 發「登入有問題」事件給畫面（清掉登入時、或連續好幾次不確定的錯誤時）
#[cfg(feature = "gui")]
pub(super) fn emit_auth_lost() {
    if let Some(h) = AUTH_APP.get() {
        let _ = h.emit(auth_notice::AUTH_LOST_EVENT, ());
    }
}

/// 清掉登入的事件要用到的視窗控制把手（setup 時設一次）
#[cfg(feature = "gui")]
pub(super) static AUTH_APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();
