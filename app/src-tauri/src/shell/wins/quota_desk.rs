use super::fit_screen::{area_of, did};
use super::fixed_size::{fill_fixed, fixed, refit};
use super::ui_scale_cmds;
use crate::settings::screen_fit::{Corner, Rect};
use crate::settings::QuotaWidgetDoc;
use crate::{App, BROWSER_ARGS};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::menu::CheckMenuItem;
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent, Wry};

pub const LABEL: &str = "quota-widget";
const FIRST_SIZE: (f64, f64) = (364.0, 240.0);
const SMALLEST: (f64, f64) = (120.0, 40.0);
const LARGEST: (f64, f64) = (900.0, 900.0);
const OWN_MOVE: Duration = Duration::from_millis(500);
const SETTLE: Duration = Duration::from_millis(600);

#[derive(Default)]
pub struct QuotaDesk {
    corner: Mutex<Option<Corner>>,
    own_move: Mutex<Option<Instant>>,
    moves: AtomicU64,
    menu: Mutex<Option<CheckMenuItem<Wry>>>,
}

fn locked<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn saved(dir: &Path) -> QuotaWidgetDoc {
    crate::settings::peek_in::<QuotaWidgetDoc>(dir).value
}

fn remember(app: &AppHandle, change: impl FnOnce(&mut QuotaWidgetDoc)) {
    did("quota widget: save settings", crate::settings::update_in::<QuotaWidgetDoc, _>(&app.state::<App>().data_dir, change));
}

fn check_menu(app: &AppHandle, on: bool) {
    if let Some(item) = locked(&app.state::<QuotaDesk>().menu).as_ref() {
        did("quota widget: menu check", item.set_checked(on));
    }
}

pub fn menu_item(app: &AppHandle) -> tauri::Result<CheckMenuItem<Wry>> {
    let on = saved(&app.state::<App>().data_dir).open;
    let item = CheckMenuItem::with_id(app, LABEL, crate::i18n::text("zh-Hant", "widget.tray", &[]), true, on, None::<&str>)?;
    *locked(&app.state::<QuotaDesk>().menu) = Some(item.clone());
    Ok(item)
}

fn home_of(app: &AppHandle, corner: Option<Corner>) -> Option<(Corner, Rect, f64)> {
    let screens = did("quota widget: monitors", app.available_monitors()).unwrap_or_default();
    let kept = corner.and_then(|c| screens.iter().find_map(|m| area_of(m).filter(|a| c.within(*a)).map(|a| (c, a, m.scale_factor()))));
    kept.or_else(|| {
        let main = did("quota widget: primary monitor", app.primary_monitor()).flatten();
        main.as_ref().or(screens.first()).and_then(|m| area_of(m).map(|a| (Corner::resting(a), a, m.scale_factor())))
    })
}

fn put(w: &WebviewWindow, desk: &QuotaDesk, size: (f64, f64)) -> bool {
    let k = ui_scale_cmds::current(w.app_handle());
    let Some((corner, area, sf)) = home_of(w.app_handle(), *locked(&desk.corner)) else {
        did("quota widget: resize", w.set_size(LogicalSize::new(size.0 * k, size.1 * k)));
        return false;
    };
    let want = ((size.0 * k * sf).ceil() as i32, (size.1 * k * sf).ceil() as i32);
    let to = corner.spread(want, area);
    *locked(&desk.own_move) = Some(Instant::now());
    refit(w, (to.w as u32, to.h as u32));
    did("quota widget: move", w.set_position(PhysicalPosition::new(to.x, to.y)));
    corner.bottom
}

pub fn open(app: &AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(LABEL) {
        return w.show().map_err(|e| e.to_string());
    }
    let desk = app.state::<QuotaDesk>();
    let prefs = saved(&app.state::<App>().data_dir);
    *locked(&desk.corner) = prefs.corner;
    let k = ui_scale_cmds::current(app);
    let mut builder = fixed(WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("pages/quota-widget/quota-widget.html".into())), k, FIRST_SIZE)
        .title(format!("ASN {}", crate::i18n::text("zh-Hant", "widget.tray", &[])))
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(prefs.pinned)
        .skip_taskbar(true)
        .focused(false)
        .maximizable(false)
        .minimizable(false)
        .visible(cfg!(windows))
        .disable_drag_drop_handler()
        .additional_browser_args(BROWSER_ARGS);
    if let Some((corner, area, sf)) = home_of(app, prefs.corner) {
        let at = corner.spread(((FIRST_SIZE.0 * k * sf) as i32, (FIRST_SIZE.1 * k * sf) as i32), area);
        builder = builder.position(f64::from(at.x) / sf, f64::from(at.y) / sf);
    }
    let w = builder.build().map_err(|e| e.to_string())?;
    fill_fixed(&w, k);
    put(&w, &desk, FIRST_SIZE);
    if !cfg!(windows) {
        did("quota widget: show", w.show());
    }
    remember(app, |d| d.open = true);
    check_menu(app, true);
    Ok(())
}

pub fn toggle(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        did("quota widget: close", w.close());
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = open(&app) {
            elog!("quota widget: cannot open: {e}");
            check_menu(&app, false);
        }
    });
}

pub fn open_if_kept(app: &AppHandle) {
    if saved(&app.state::<App>().data_dir).open {
        toggle(app);
    }
}

pub fn on_event(w: &Window, ev: &WindowEvent) {
    if w.label() != LABEL {
        return;
    }
    match ev {
        WindowEvent::CloseRequested { .. } => {
            remember(w.app_handle(), |d| d.open = false);
            check_menu(w.app_handle(), false);
        }
        WindowEvent::Moved(_) => moved(w),
        _ => {}
    }
}

fn moved(w: &Window) {
    let app = w.app_handle();
    let desk = app.state::<QuotaDesk>();
    if locked(&desk.own_move).is_some_and(|at| at.elapsed() < OWN_MOVE) {
        return;
    }
    let area = did("quota widget: current monitor", w.current_monitor()).flatten().as_ref().and_then(area_of);
    let (Some(area), Ok(at), Ok(size)) = (area, w.outer_position(), w.outer_size()) else { return };
    let corner = Corner::of(Rect { x: at.x, y: at.y, w: size.width as i32, h: size.height as i32 }, area);
    *locked(&desk.corner) = Some(corner);
    let turn = desk.moves.fetch_add(1, Ordering::Relaxed) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SETTLE).await;
        if app.state::<QuotaDesk>().moves.load(Ordering::Relaxed) == turn {
            remember(&app, |d| d.corner = Some(corner));
        }
    });
}

#[tauri::command]
pub fn quota_widget_prefs(app: State<'_, App>) -> serde_json::Value {
    let d = saved(&app.data_dir);
    serde_json::json!({ "pinned": d.pinned, "folded": d.folded })
}

#[tauri::command]
pub fn quota_widget_pin(window: WebviewWindow, on: bool) -> Result<(), String> {
    window.set_always_on_top(on).map_err(|e| e.to_string())?;
    remember(window.app_handle(), |d| d.pinned = on);
    Ok(())
}

#[tauri::command]
pub fn quota_widget_fold(app: AppHandle, on: bool) {
    remember(&app, |d| d.folded = on);
}

#[tauri::command]
pub fn quota_widget_fit(window: WebviewWindow, desk: State<'_, QuotaDesk>, w: f64, h: f64) -> bool {
    if window.label() != LABEL {
        return false;
    }
    put(&window, &desk, (w.clamp(SMALLEST.0, LARGEST.0), h.clamp(SMALLEST.1, LARGEST.1)))
}

#[tauri::command]
pub fn quota_widget_drag(window: WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}
