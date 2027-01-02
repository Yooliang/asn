use super::pi_adopt::{list_session_files, norm, read_header, session_arg, sessions_dir, split_cmdline, Found, Header, Via};
use crate::bridge::roster::Window;
use crate::launch::switch::{exe_stem, Os};
use std::path::{Path, PathBuf};

pub const PI_PROC_STEMS: [&str; 3] = ["node", "pi", "bun"];

pub fn never_talked() -> &'static str {
    crate::i18n::fixed("zh-Hant", "pi.never_talked")
}

pub fn no_agent_dir() -> &'static str {
    crate::i18n::fixed("zh-Hant", "pi.no_settings_dir")
}

pub fn agent_dir() -> PathBuf {
    crate::launch::pi_setup::agent_dir(std::env::var("PI_CODING_AGENT_DIR").ok().as_deref(), &crate::identity::home_dir())
}

pub fn looks_like_pi_sid(sid: &str) -> bool {
    let p: Vec<&str> = sid.split('-').collect();
    sid.len() == 36 && p.iter().map(|x| x.len()).eq([8, 4, 4, 4, 12]) && p[2].starts_with('7') && sid.chars().all(|c| c == '-' || c.is_ascii_hexdigit())
}

pub fn find(agent_dir: &Path, sid: &str) -> Option<Found> {
    let hits: Vec<(PathBuf, Header)> = list_session_files(&sessions_dir(agent_dir))
        .into_iter()
        .filter(|f| f.file_id == sid)
        .filter_map(|f| read_header(&f.path).filter(|h| h.id == sid).map(|h| (f.path, h)))
        .collect();
    match hits.as_slice() {
        [(path, h)] => Some(Found { path: path.clone(), session_id: h.id.clone(), cwd: h.cwd.clone(), via: Via::Arg }),
        _ => None,
    }
}

pub fn written_at(agent_dir: &Path, sid: &str) -> Option<std::time::SystemTime> {
    find(agent_dir, sid)?.path.metadata().ok()?.modified().ok()
}

pub fn no_record_reason(agent_dir: &Path, sid: &str) -> Option<&'static str> {
    if !looks_like_pi_sid(sid) {
        return None;
    }
    let dir = sessions_dir(agent_dir);
    if !dir.is_dir() {
        return Some(no_agent_dir());
    }
    if list_session_files(&dir).iter().any(|f| f.file_id == sid) {
        return None;
    }
    Some(never_talked())
}

pub fn file_arg(found: &Found) -> String {
    crate::launch::local::strip_verbatim_prefix(&found.path.to_string_lossy())
}

pub(crate) fn open_windows(os: &dyn Os, home: &Path, now_ms: u64) -> Vec<Window> {
    let mut all = super::pi::read_windows(&super::pi::windows_dir(home), now_ms, |p| os.alive(p));
    all.retain(|w| os.started_ms(w.pid).is_some_and(|at| at <= w.updated_at));
    all
}

pub(crate) fn registered(os: &dyn Os, home: &Path, sid: &str, now_ms: u64) -> Option<Window> {
    open_windows(os, home, now_ms).into_iter().find(|w| w.session_id.as_deref() == Some(sid))
}

pub(crate) fn held_by_process(os: &dyn Os, file: &str) -> bool {
    os.processes()
        .iter()
        .filter(|p| PI_PROC_STEMS.contains(&exe_stem(&p.name).as_str()) && os.alive(p.pid))
        .any(|p| os.cmdline(p.pid).and_then(|line| session_arg(&split_cmdline(&line))).is_some_and(|arg| norm(&arg) == norm(file)))
}

#[cfg(test)]
#[path = "pi_session/tests.rs"]
mod tests;
