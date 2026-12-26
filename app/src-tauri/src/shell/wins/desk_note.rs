use gtk::gio;
use gtk::glib;
use gtk::prelude::*;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

const NAME: &str = "org.freedesktop.Notifications";
const PATH: &str = "/org/freedesktop/Notifications";
const OPEN: &str = "default";
const ASK_MS: i32 = 1000;

static BUS: OnceLock<Option<gio::DBusConnection>> = OnceLock::new();
static SHOWN: Mutex<Option<HashMap<u32, String>>> = Mutex::new(None);

pub(crate) struct Icon<'a> {
    pub(crate) rgba: &'a [u8],
    pub(crate) width: u32,
    pub(crate) height: u32,
}

pub fn init_notes(app: &tauri::AppHandle) {
    let app = app.clone();
    init(move |cid| super::ask_open(&app, cid));
}

fn init(open: impl Fn(String) + 'static) {
    if !gtk::gdk::Display::default().is_some_and(|d| d.backend().is_wayland()) {
        return;
    }
    let bus = match gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) {
        Ok(bus) => Some(bus),
        Err(e) => {
            elog!("連不上桌面的通知服務：{e}");
            None
        }
    };
    if let Some(bus) = &bus {
        bus.signal_subscribe(Some(NAME), Some(NAME), None, Some(PATH), None, gio::DBusSignalFlags::NONE, move |_, _, _, _, signal, args| {
            if let Some(cid) = on_signal(signal, args) {
                open(cid);
            }
        });
    }
    if BUS.set(bus).is_err() {
        elog!("桌面通知重複設定，沿用第一次的");
    }
}

pub(crate) fn in_use() -> bool {
    BUS.get().is_some()
}

pub(crate) fn show(cid: &str, title: &str, line: &str, icon: Option<Icon<'_>>, stay_ms: i32) -> Result<(), String> {
    let Some(Some(bus)) = BUS.get() else { return Ok(()) };
    let id = bus
        .call_sync(Some(NAME), PATH, NAME, "Notify", Some(&request(title, line, icon, stay_ms)), None, gio::DBusCallFlags::NONE, ASK_MS, gio::Cancellable::NONE)
        .map_err(|e| format!("桌面通知送不出去：{e}"))?
        .child_value(0)
        .get::<u32>()
        .ok_or("桌面的通知服務回了看不懂的內容")?;
    shown(|m| m.insert(id, cid.to_string()));
    Ok(())
}

fn shown<T>(f: impl FnOnce(&mut HashMap<u32, String>) -> T) -> T {
    f(SHOWN.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new))
}

fn on_signal(signal: &str, args: &glib::Variant) -> Option<String> {
    let id = args.try_child_value(0)?.get::<u32>()?;
    match signal {
        "ActionInvoked" => shown(|m| m.get(&id).cloned()),
        "NotificationClosed" => {
            shown(|m| m.remove(&id));
            None
        }
        _ => None,
    }
}

fn request(title: &str, line: &str, icon: Option<Icon<'_>>, stay_ms: i32) -> glib::Variant {
    let hints = glib::VariantDict::new(None);
    hints.insert("desktop-entry", "ASN");
    hints.insert("category", "im.received");
    hints.insert("suppress-sound", true);
    if let Some(i) = icon {
        let (w, h) = (i.width as i32, i.height as i32);
        hints.insert_value("image-data", &(w, h, w * 4, true, 8i32, 4i32, i.rgba.to_vec()).to_variant());
    }
    glib::Variant::tuple_from_iter([
        "ASN".to_variant(),
        0u32.to_variant(),
        "asn".to_variant(),
        title.to_variant(),
        plain(line).to_variant(),
        [OPEN, "打開"].as_slice().to_variant(),
        hints.end(),
        stay_ms.to_variant(),
    ])
}

fn plain(line: &str) -> String {
    line.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

#[cfg(test)]
#[path = "desk_note_tests.rs"]
mod tests;
