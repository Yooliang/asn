const SIMPLE: &str = "gtk-im-context-simple";
const XIM: &str = "xim";

fn listed(v: Option<&str>) -> Vec<String> {
    v.unwrap_or_default().split(':').map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect()
}

fn from_modifiers(v: Option<&str>) -> Option<String> {
    let im = v?.split('@').find_map(|p| p.strip_prefix("im="))?.trim();
    (!im.is_empty() && im != "none" && im != "local").then(|| im.to_string())
}

fn order(env: Option<&str>, setting: Option<&str>, modifiers: Option<&str>) -> String {
    let mut out: Vec<String> = Vec::new();
    let wanted = listed(env).into_iter().chain(listed(setting)).chain(from_modifiers(modifiers));
    for id in wanted.filter(|id| id != XIM && id != SIMPLE).chain([SIMPLE.to_string()]) {
        if !out.contains(&id) {
            out.push(id);
        }
    }
    out.join(":")
}

fn asks_for_xim(env: Option<&str>) -> bool {
    listed(env).iter().any(|id| id == XIM)
}

#[cfg(feature = "gui")]
pub(crate) fn keep_off_xim() {
    use gtk::prelude::*;
    let x11 = gtk::gdk::Display::default().is_some_and(|d| d.backend().is_x11());
    let Some(settings) = gtk::Settings::default().filter(|_| x11) else { return };
    let env = std::env::var("GTK_IM_MODULE").ok();
    let modifiers = std::env::var("XMODIFIERS").ok();
    let ids = order(env.as_deref(), settings.gtk_im_module().as_deref(), modifiers.as_deref());
    settings.set_gtk_im_module(Some(&ids));
    if asks_for_xim(env.as_deref()) {
        std::env::set_var("GTK_IM_MODULE", &ids);
    }
}

#[cfg(test)]
#[path = "input_method_tests.rs"]
mod tests;
