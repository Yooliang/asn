use super::ui_scale_cmds::zoom_to;
use tauri::{Manager, Runtime, WebviewWindow, WebviewWindowBuilder};

const LOCK_SHRINKS: bool = cfg!(target_os = "linux");

pub fn fixed<'a, R: Runtime, M: Manager<R>>(b: WebviewWindowBuilder<'a, R, M>, k: f64, (w, h): (f64, f64)) -> WebviewWindowBuilder<'a, R, M> {
    let (w, h) = (w * k, h * k);
    let b = b.inner_size(w, h).resizable(LOCK_SHRINKS);
    if LOCK_SHRINKS { b.min_inner_size(w, h).max_inner_size(w, h) } else { b }
}

pub fn fill_fixed(w: &WebviewWindow, k: f64) {
    if k != 1.0 {
        zoom_to(w, k);
    }
}
