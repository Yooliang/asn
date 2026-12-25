use crate::settings::ui_scale::{normalize, scaled_min, stepped};
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, State, WebviewWindow};

pub struct UiScale(pub AtomicU32);

pub fn init_ui_scale(app: &AppHandle, pct: u32) {
    app.manage(UiScale(AtomicU32::new(normalize(pct))));
}

fn factor(pct: u32) -> f64 {
    f64::from(pct) / 100.0
}

fn logged<T, E: std::fmt::Display>(what: &str, label: &str, r: Result<T, E>) {
    if let Err(e) = r {
        elog!("[ASN] 介面大小：{what}失敗（{label}）：{e}");
    }
}

pub fn current(app: &AppHandle) -> f64 {
    app.try_state::<UiScale>().map_or(1.0, |s| factor(s.0.load(Ordering::Relaxed)))
}

pub fn zoom_to(w: &WebviewWindow, k: f64) {
    logged("套縮放", w.label(), w.set_zoom(k));
}

pub fn keeps_size(label: &str) -> bool {
    label.starts_with("toast-") || label.starts_with("askpass-") || label == super::PROG_LABEL
}

fn fit(w: &WebviewWindow, pct: u32) {
    if keeps_size(w.label()) {
        return;
    }
    zoom_to(w, factor(pct));
    let Some((min_w, min_h)) = scaled_min(w.label(), pct) else { return };
    logged("設最小尺寸", w.label(), w.set_min_size(Some(LogicalSize::new(min_w, min_h))));
    if let (Ok(size), Ok(sf)) = (w.inner_size(), w.scale_factor()) {
        let now: LogicalSize<f64> = size.to_logical(sf);
        if now.width < min_w || now.height < min_h {
            logged("補到最小尺寸", w.label(), w.set_size(LogicalSize::new(now.width.max(min_w), now.height.max(min_h))));
        }
    }
}

fn apply_all(app: &AppHandle, pct: u32) {
    for w in app.webview_windows().values() {
        fit(w, pct);
    }
    logged("通知各視窗", "全部", app.emit("asn:ui-scale", pct));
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
