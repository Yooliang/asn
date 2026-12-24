use super::{is_busy_status, screen_code, screen_label, Window};
use crate::launch::screen_catalog::CODEX_APPROVAL;
use std::path::Path;

pub(crate) fn apply_open_turn_screen(w: &mut Window, dir: &Path, now_ms: u64) {
    let asked = is_busy_status(w.status.as_deref()) && w.session_id.as_deref().and_then(|sid| screen_code(dir, sid, now_ms)).as_deref() == Some(CODEX_APPROVAL);
    if asked {
        w.status = Some("waiting".into());
        w.detail = screen_label(CODEX_APPROVAL).map(String::from);
    }
}
