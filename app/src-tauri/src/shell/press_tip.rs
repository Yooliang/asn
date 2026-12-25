use webkit2gtk::glib::prelude::*;

pub(crate) fn hide_on_press(view: &webkit2gtk::WebView) {
    view.connect("button-press-event", false, |args| {
        if let Some(Ok(v)) = args.first().map(|a| a.get::<webkit2gtk::WebView>()) {
            v.set_property("has-tooltip", false);
        }
        Some(false.to_value())
    });
}
