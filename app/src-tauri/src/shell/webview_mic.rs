pub(crate) fn allowed(uri: &str, audio: bool, video: bool, display: bool) -> bool {
    audio && !video && !display && (uri == "tauri://localhost" || uri.starts_with("tauri://localhost/"))
}

#[cfg(feature = "gui")]
pub(crate) fn answer(view: &webkit2gtk::WebView) {
    use webkit2gtk::glib::{prelude::Cast, translate::{from_glib, ToGlibPtr}};
    use webkit2gtk::{PermissionRequestExt, UserMediaPermissionRequest, UserMediaPermissionRequestExt, WebViewExt};
    view.connect_permission_request(|view, request| {
        let Some(media) = request.downcast_ref::<UserMediaPermissionRequest>() else { return false };
        let display = unsafe { from_glib(webkit2gtk::ffi::webkit_user_media_permission_is_for_display_device(media.to_glib_none().0)) };
        let ok = allowed(&view.uri().unwrap_or_default(), media.is_for_audio_device(), media.is_for_video_device(), display);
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
        assert!(allowed("tauri://localhost", true, false, false) && allowed("tauri://localhost/pages/list/list.html?x=1", true, false, false));
        assert!(!allowed("tauri://localhost/pages/list/list.html", true, true, false), "連攝影機一起要");
        assert!(!allowed("tauri://localhost/pages/list/list.html", false, true, false), "攝影機");
        assert!(!allowed("tauri://localhost/pages/list/list.html", false, false, true), "分享螢幕");
        assert!(!allowed("tauri://localhost/pages/list/list.html", true, false, true), "分享螢幕連聲音一起要，引擎不會說它要攝影機");
        for other in ["", "https://example.com/", "tauri://localhost.example.com/", "http://tauri.localhost/"] {
            assert!(!allowed(other, true, false, false), "別的網頁：{other}");
        }
    }
}
