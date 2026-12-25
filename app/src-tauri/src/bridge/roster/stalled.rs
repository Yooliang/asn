use super::Window;
use crate::key_tables::SessionIdTable;

pub fn apply_stalled(windows: &mut [Window], stalled: &SessionIdTable<u64>) {
    for w in windows.iter_mut().filter(|w| w.engine == "claude" && w.is_busy()) {
        w.progress_at = w.session_id.as_ref().and_then(|sid| stalled.get(sid)).copied();
    }
}
