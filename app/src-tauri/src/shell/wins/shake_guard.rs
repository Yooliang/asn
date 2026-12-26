use std::collections::HashSet;
use std::sync::Mutex;

#[derive(Default)]
pub struct Shaking(Mutex<HashSet<String>>);

impl Shaking {
    pub fn begin(&self, label: &str) -> bool {
        self.0.lock().unwrap().insert(label.to_string())
    }
    pub fn end(&self, label: &str) {
        self.0.lock().unwrap().remove(label);
    }
}

pub static SHAKING: std::sync::LazyLock<Shaking> = std::sync::LazyLock::new(Shaking::default);

pub fn movable(minimized: bool, maximized: bool, fullscreen: bool) -> bool {
    !(minimized || maximized || fullscreen)
}
