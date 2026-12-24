pub(crate) fn allowed(uri: &str, audio: bool, video: bool) -> bool {
    audio && !video && (uri == "tauri://localhost" || uri.starts_with("tauri://localhost/"))
}

#[cfg(feature = "gui")]
pub(crate) fn answer(view: &webkit2gtk::WebView) {
    use webkit2gtk::glib::prelude::Cast;
    use webkit2gtk::{PermissionRequestExt, UserMediaPermissionRequest, UserMediaPermissionRequestExt, WebViewExt};
    view.connect_permission_request(|view, request| {
        let Some(media) = request.downcast_ref::<UserMediaPermissionRequest>() else { return false };
        let ok = allowed(&view.uri().unwrap_or_default(), media.is_for_audio_device(), media.is_for_video_device());
        if ok {
            request.allow();
        }
        ok
    });
}

#[cfg(test)]
mod tests {
    use super::allowed;

    #[test]
    fn only_our_own_page_gets_only_the_microphone() {
        assert!(allowed("tauri://localhost", true, false) && allowed("tauri://localhost/pages/list/list.html?x=1", true, false));
        assert!(!allowed("tauri://localhost/pages/list/list.html", true, true), "連攝影機一起要");
        assert!(!allowed("tauri://localhost/pages/list/list.html", false, true), "攝影機");
        assert!(!allowed("tauri://localhost/pages/list/list.html", false, false), "分享螢幕");
        for other in ["", "https://example.com/", "tauri://localhost.example.com/", "http://tauri.localhost/"] {
            assert!(!allowed(other, true, false), "別的網頁：{other}");
        }
    }
}
