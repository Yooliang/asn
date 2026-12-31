use super::{labels, queue_notice, Incident, NOTICE_MAX_COUNT, RESUME_GAP_MS};
use serde::{Deserialize, Serialize};
use std::path::Path;

pub const CRASH_NOTICE_FILE: &str = "partner-crash-notice.json";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CrashNotice {
    pub names: Vec<String>,
    pub resumed: bool,
    pub at: u64,
}

pub fn queue_incident_notice(work_dir: &Path, inc: &Incident, now_ms: u64) {
    if inc.crash_only {
        queue_crash_notice(work_dir, labels(&inc.partners), inc.resume, now_ms);
    } else {
        queue_notice(work_dir, inc.partners.len(), inc.resume, now_ms);
    }
}

pub fn queue_crash_notice(work_dir: &Path, crashed: Vec<String>, resumed: bool, now_ms: u64) {
    if work_dir.as_os_str().is_empty() {
        return;
    }
    let waiting = read_crash_notice(work_dir).filter(|w| now_ms.saturating_sub(w.at) < RESUME_GAP_MS);
    if resumed && waiting.as_ref().is_some_and(|w| !w.resumed) {
        return;
    }
    let mut names = waiting.filter(|w| w.resumed == resumed).map(|w| w.names).unwrap_or_default();
    for label in crashed {
        if !names.contains(&label) {
            names.push(label);
        }
    }
    names.truncate(NOTICE_MAX_COUNT);
    let body = serde_json::to_vec(&CrashNotice { names, resumed, at: now_ms }).unwrap_or_default();
    if let Err(e) = crate::settings::atomic::write(&work_dir.join(CRASH_NOTICE_FILE), &body, crate::settings::atomic::STATE) {
        elog!("[mux-watch] cannot queue partner crash notice: {e}");
    }
}

pub fn read_crash_notice(work_dir: &Path) -> Option<CrashNotice> {
    serde_json::from_slice(&std::fs::read(work_dir.join(CRASH_NOTICE_FILE)).ok()?).ok()
}

pub fn clear_crash_notice(work_dir: &Path, done: &CrashNotice) {
    if read_crash_notice(work_dir).as_ref() != Some(done) {
        return;
    }
    if let Err(e) = std::fs::remove_file(work_dir.join(CRASH_NOTICE_FILE)) {
        elog!("[mux-watch] cannot clear partner crash notice: {e}");
    }
}
