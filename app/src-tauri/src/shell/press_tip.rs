use std::sync::Mutex;
use webkit2gtk::glib::{prelude::*, signal::signal_stop_emission_by_name as stop_signal};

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

pub(crate) fn hide_on_press(view: &webkit2gtk::WebView) {
    let press = std::sync::Arc::new(Mutex::new(Press::default()));
    let down = press.clone();
    view.connect("button-press-event", false, move |args| {
        let at = args.get(1).and_then(|a| a.get::<gtk::gdk::Event>().ok()).and_then(|e| e.coords());
        down.lock().unwrap_or_else(|e| e.into_inner()).0 = at.map(|(x, y)| (x as i32, y as i32));
        if let Some(Ok(v)) = args.first().map(|a| a.get::<webkit2gtk::WebView>()) {
            v.set_property("has-tooltip", false);
        }
        Some(false.to_value())
    });
    view.connect("query-tooltip", false, move |args| {
        let at = |i: usize| args.get(i).and_then(|a| a.get::<i32>().ok()).unwrap_or(0);
        if press.lock().unwrap_or_else(|e| e.into_inner()).hides(at(1), at(2)) {
            if let Some(Ok(v)) = args.first().map(|a| a.get::<webkit2gtk::WebView>()) {
                stop_signal(&v, "query-tooltip");
            }
        }
        Some(false.to_value())
    });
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
