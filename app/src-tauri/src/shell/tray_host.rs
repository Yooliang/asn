use gtk::gio;
use gtk::prelude::*;

const WATCHER: &str = "org.kde.StatusNotifierWatcher";
const ASK_MS: i32 = 1000;
const WAIT_SECS: u32 = 20;

pub(crate) fn shows_icons() -> bool {
    new_style() || old_style()
}

pub(crate) fn if_none_shows_up(then: impl Fn() + 'static) {
    let mut left = WAIT_SECS;
    gtk::glib::timeout_add_seconds_local(1, move || {
        left -= 1;
        if shows_icons() {
            return gtk::glib::ControlFlow::Break;
        }
        if left > 0 {
            return gtk::glib::ControlFlow::Continue;
        }
        then();
        gtk::glib::ControlFlow::Break
    });
}

fn new_style() -> bool {
    gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).is_ok_and(|bus| host_registered(&bus))
}

fn host_registered(bus: &gio::DBusConnection) -> bool {
    bus.call_sync(
        Some(WATCHER),
        "/StatusNotifierWatcher",
        "org.freedesktop.DBus.Properties",
        "Get",
        Some(&(WATCHER, "IsStatusNotifierHostRegistered").to_variant()),
        None,
        gio::DBusCallFlags::NO_AUTO_START,
        ASK_MS,
        gio::Cancellable::NONE,
    )
    .ok()
    .and_then(|v| v.child_value(0).as_variant())
    .and_then(|v| v.get::<bool>())
    .unwrap_or(false)
}

fn old_style() -> bool {
    if !gtk::gdk::Display::default().is_some_and(|d| d.backend().is_x11()) {
        return false;
    }
    let Ok(x) = x11_dl::xlib::Xlib::open() else { return false };
    unsafe {
        let display = (x.XOpenDisplay)(std::ptr::null());
        if display.is_null() {
            return false;
        }
        let atom = (x.XInternAtom)(display, c"_NET_SYSTEM_TRAY_S0".as_ptr(), x11_dl::xlib::False);
        let owner = (x.XGetSelectionOwner)(display, atom);
        (x.XCloseDisplay)(display);
        owner != 0
    }
}
