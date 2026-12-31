use std::sync::{Arc, Mutex, MutexGuard};
use webkit2gtk::glib::prelude::*;

const STILL_PX: i32 = 24;

#[derive(Default)]
struct Press(Option<(i32, i32)>);

impl Press {
    fn hides(&mut self, x: i32, y: i32) -> bool {
        let still = self.0.is_some_and(|(px, py)| (x - px).abs() <= STILL_PX && (y - py).abs() <= STILL_PX);
        if !still {
            self.0 = None;
        }
        still
    }
}

fn at(args: &[webkit2gtk::glib::Value]) -> Option<(i32, i32)> {
    let e = args.get(1).and_then(|a| a.get::<gtk::gdk::Event>().ok());
    e.and_then(|e| e.coords()).map(|(x, y)| (x as i32, y as i32))
}

pub(crate) fn hide_on_press(view: &webkit2gtk::WebView) {
    let press = Arc::new(Mutex::new(Press::default()));
    let (down, moved, shown) = (press.clone(), press.clone(), press);
    view.connect("button-press-event", false, move |args| {
        lock(&down).0 = at(args);
        if let Some(Ok(v)) = args.first().map(|a| a.get::<webkit2gtk::WebView>()) {
            v.set_property("has-tooltip", false);
        }
        Some(false.to_value())
    });
    view.connect("motion-notify-event", false, move |args| {
        if let Some((x, y)) = at(args) {
            lock(&moved).hides(x, y);
        }
        Some(false.to_value())
    });
    view.connect_notify(Some("has-tooltip"), move |v, _| {
        let hide = lock(&shown).0.is_some();
        if hide && v.property::<bool>("has-tooltip") {
            v.set_property("has-tooltip", false);
        }
    });
}

fn lock(p: &Mutex<Press>) -> MutexGuard<'_, Press> {
    p.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 按下之後滑鼠還在原處就不給提示字_移開才給() {
        let mut p = Press::default();
        assert!(!p.hides(10, 10));
        p.0 = Some((100, 50));
        assert!(p.hides(110, 60));
        assert!(p.hides(90, 40));
        assert!(!p.hides(160, 60));
        assert!(!p.hides(100, 50));
    }

    #[test]
    fn 按別處再移到按鈕上_提示字照常出來() {
        let mut p = Press(Some((600, 300)));
        assert!(!p.hides(200, 460));
        assert!(!p.hides(202, 461));
    }
}
