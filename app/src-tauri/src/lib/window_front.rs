//! 「自己的視窗是不是在最前面」唯一的判斷（asn#3005）：終端打字（本機、看別台）與抓圖後還焦點都走這裡。
//! Windows 上鍵盤焦點在裡面的網頁（WebView2 子視窗），外框會收到失焦，`is_focused()` 一直回否，打的字全被擋；
//! 所以改問系統「最前面的視窗」是不是這一扇的外框。其他系統照舊用 `is_focused()`。

/// 兩個視窗代碼比對：自己的取不到、是空的、或和最前面的不同，一律不算在前面
#[allow(dead_code)] // 無畫面版和非 Windows 只有測試用到
fn same_front(ours: Option<usize>, front: usize) -> bool {
    ours.is_some_and(|h| h != 0 && h == front)
}

#[cfg(all(feature = "gui", desktop))]
pub(crate) fn window_in_front(window: &tauri::WebviewWindow) -> bool {
    #[cfg(windows)]
    {
        // SAFETY: 沒有參數，只回系統目前最前面的視窗代碼（沒有就是空的）
        let front = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
        same_front(window.hwnd().ok().map(|h| h.0 as usize), front as usize)
    }
    #[cfg(not(windows))]
    {
        window.is_focused().unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::same_front;

    #[test]
    fn only_our_own_front_window_counts() {
        assert!(same_front(Some(7), 7));
        assert!(!same_front(Some(7), 8), "別的視窗在最前面");
        assert!(!same_front(Some(7), 0), "系統沒有最前面的視窗");
        assert!(!same_front(None, 7), "取不到自己的代碼");
        assert!(!same_front(Some(0), 0), "兩邊都是空的不算");
    }
}
