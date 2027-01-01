use super::ui_scale_cmds::zoom_to;
use super::fit_screen::did;
use tauri::{Manager, PhysicalSize, Runtime, WebviewWindow, WebviewWindowBuilder};

const LOCK_SHRINKS: bool = cfg!(target_os = "linux");

pub fn fixed<'a, R: Runtime, M: Manager<R>>(b: WebviewWindowBuilder<'a, R, M>, k: f64, (w, h): (f64, f64)) -> WebviewWindowBuilder<'a, R, M> {
    let (w, h) = (w * k, h * k);
    let b = b.inner_size(w, h).resizable(LOCK_SHRINKS);
    if LOCK_SHRINKS { b.min_inner_size(w, h).max_inner_size(w, h) } else { b }
}

pub fn refit(w: &WebviewWindow, (width, height): (u32, u32)) {
    let size = PhysicalSize::new(width, height);
    if LOCK_SHRINKS {
        did("quota widget: release min size", w.set_min_size(None::<PhysicalSize<u32>>));
        did("quota widget: set max size", w.set_max_size(Some(size)));
    }
    did("quota widget: resize", w.set_size(size));
    if LOCK_SHRINKS {
        did("quota widget: set min size", w.set_min_size(Some(size)));
    }
}

pub fn fill_fixed(w: &WebviewWindow, k: f64) {
    if k != 1.0 {
        zoom_to(w, k);
    }
}
