use crate::settings::ui_scale::{normalize, scaled_min, stepped, UI_SCALE_DEFAULT};
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, State, WebviewWindow};

pub struct UiScale(pub AtomicU32);

impl Default for UiScale {
    fn default() -> Self {
        UiScale(AtomicU32::new(UI_SCALE_DEFAULT))
    }
}

pub fn init_ui_scale(app: &AppHandle, pct: u32) {
    app.state::<UiScale>().0.store(normalize(pct), Ordering::Relaxed);
}

fn factor(pct: u32) -> f64 {
    f64::from(pct) / 100.0
}

fn fit(w: &WebviewWindow, pct: u32) {
    if let Err(e) = w.set_zoom(factor(pct)) {
        eprintln!("[ASN] 介面大小套不上 {}：{e}", w.label());
    }
    let Some((min_w, min_h)) = scaled_min(w.label(), pct) else { return };
    let _ = w.set_min_size(Some(LogicalSize::new(min_w, min_h)));
    if let (Ok(size), Ok(sf)) = (w.inner_size(), w.scale_factor()) {
        let now: LogicalSize<f64> = size.to_logical(sf);
        if now.width < min_w || now.height < min_h {
            let _ = w.set_size(LogicalSize::new(now.width.max(min_w), now.height.max(min_h)));
        }
    }
}

fn apply_all(app: &AppHandle, pct: u32) {
    for w in app.webview_windows().values() {
        fit(w, pct);
    }
    let _ = app.emit("asn:ui-scale", pct);
}

#[tauri::command]
pub fn ui_scale_apply(window: WebviewWindow, scale: State<'_, UiScale>) -> u32 {
    let pct = scale.0.load(Ordering::Relaxed);
    fit(&window, pct);
    pct
}

#[tauri::command]
pub fn ui_scale_set(app: AppHandle, scale: State<'_, UiScale>, pct: u32) -> u32 {
    let pct = normalize(pct);
    scale.0.store(pct, Ordering::Relaxed);
    apply_all(&app, pct);
    pct
}

#[tauri::command]
pub fn ui_scale_step(app: AppHandle, scale: State<'_, UiScale>, delta: i32) -> u32 {
    let pct = stepped(scale.0.load(Ordering::Relaxed), delta);
    scale.0.store(pct, Ordering::Relaxed);
    apply_all(&app, pct);
    pct
}
