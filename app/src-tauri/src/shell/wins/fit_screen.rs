use crate::settings::screen_fit::{into_area, Rect};
use tauri::{Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

pub(super) fn did<T, E: std::fmt::Display>(what: &str, r: Result<T, E>) -> Option<T> {
    match r {
        Ok(v) => Some(v),
        Err(e) => {
            elog!("[ASN] 視窗放進螢幕：{what}失敗：{e}");
            None
        }
    }
}

pub(super) fn area_of(m: &Monitor) -> Option<Rect> {
    let a = m.work_area();
    let r = Rect { x: a.position.x, y: a.position.y, w: a.size.width as i32, h: a.size.height as i32 };
    (r.w > 0 && r.h > 0).then_some(r)
}

pub(super) fn place_on_screen(win: &WebviewWindow, (w, h): (f64, f64), recenter: bool) {
    let sf = win.scale_factor().unwrap_or(1.0);
    let want = PhysicalSize::new((w * sf).round() as u32, (h * sf).round() as u32);
    let monitor = did("找視窗所在的螢幕", win.current_monitor()).flatten().or_else(|| did("找主要螢幕", win.app_handle().primary_monitor()).flatten());
    let (Some(area), Ok(at), Ok(outer), Ok(inner)) = (monitor.as_ref().and_then(area_of), win.outer_position(), win.outer_size(), win.inner_size()) else {
        did("改大小", win.set_size(want));
        if recenter {
            did("置中", win.center());
        }
        return;
    };
    let (bw, bh) = (outer.width.saturating_sub(inner.width) as i32, outer.height.saturating_sub(inner.height) as i32);
    let size = Rect { x: at.x, y: at.y, w: want.width as i32 + bw, h: want.height as i32 + bh };
    let start = if recenter { Rect { x: area.x + (area.w - size.w) / 2, y: area.y + (area.h - size.h) / 2, ..size } } else { size };
    let to = into_area(start, area);
    did("改大小", win.set_size(PhysicalSize::new((to.w - bw).max(1) as u32, (to.h - bh).max(1) as u32)));
    if recenter || (to.x, to.y) != (at.x, at.y) {
        did("移動", win.set_position(PhysicalPosition::new(to.x, to.y)));
    }
}
