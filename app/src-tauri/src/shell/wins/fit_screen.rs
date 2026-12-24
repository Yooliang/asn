use crate::settings::screen_fit::{into_area, Rect};
use tauri::{Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

fn area_of(m: &Monitor) -> Option<Rect> {
    let a = m.work_area();
    let r = Rect { x: a.position.x, y: a.position.y, w: a.size.width as i32, h: a.size.height as i32 };
    (r.w > 0 && r.h > 0).then_some(r)
}

pub(super) fn place_on_screen(win: &WebviewWindow, (w, h): (f64, f64), recenter: bool) {
    let sf = win.scale_factor().unwrap_or(1.0);
    let want = PhysicalSize::new((w * sf).round() as u32, (h * sf).round() as u32);
    let monitor = win.current_monitor().ok().flatten().or_else(|| win.app_handle().primary_monitor().ok().flatten());
    let (Some(area), Ok(at), Ok(outer), Ok(inner)) = (monitor.as_ref().and_then(area_of), win.outer_position(), win.outer_size(), win.inner_size()) else {
        let _ = win.set_size(want);
        if recenter {
            let _ = win.center();
        }
        return;
    };
    let (bw, bh) = (outer.width.saturating_sub(inner.width) as i32, outer.height.saturating_sub(inner.height) as i32);
    let size = Rect { x: at.x, y: at.y, w: want.width as i32 + bw, h: want.height as i32 + bh };
    let start = if recenter { Rect { x: area.x + (area.w - size.w) / 2, y: area.y + (area.h - size.h) / 2, ..size } } else { size };
    let to = into_area(start, area);
    let _ = win.set_size(PhysicalSize::new((to.w - bw).max(1) as u32, (to.h - bh).max(1) as u32));
    if recenter || (to.x, to.y) != (at.x, at.y) {
        let _ = win.set_position(PhysicalPosition::new(to.x, to.y));
    }
}
