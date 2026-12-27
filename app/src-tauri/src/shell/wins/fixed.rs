use tauri::{Manager, Runtime, WebviewWindowBuilder};

const LOCK_SHRINKS: bool = cfg!(target_os = "linux");

pub fn fixed<'a, R: Runtime, M: Manager<R>>(b: WebviewWindowBuilder<'a, R, M>, (w, h): (f64, f64)) -> WebviewWindowBuilder<'a, R, M> {
    let b = b.inner_size(w, h).resizable(LOCK_SHRINKS);
    if LOCK_SHRINKS { b.min_inner_size(w, h).max_inner_size(w, h) } else { b }
}
