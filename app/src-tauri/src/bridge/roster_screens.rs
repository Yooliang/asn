use super::roster::{apply_screen_codes, is_busy_status, Window};
use std::path::Path;

pub(super) fn apply_engine_screens(windows: &mut [Window], dir: &Path, now_ms: u64) {
    for w in windows.iter_mut().filter(|w| w.engine != "claude" && is_busy_status(w.status.as_deref())) {
        apply_screen_codes(std::slice::from_mut(w), dir, now_ms);
    }
}

pub(super) fn asking_fingerprint(windows: &[Window], dir: &Path, now_ms: u64) -> String {
    let mut seen: Vec<Window> = windows.to_vec();
    apply_engine_screens(&mut seen, dir, now_ms);
    let asking = seen.iter().zip(windows).filter(|(now, was)| now.detail != was.detail);
    asking.map(|(w, _)| format!("\u{3}{}\u{1}{}", w.session_id.as_deref().unwrap_or(""), w.detail.as_deref().unwrap_or(""))).collect()
}
