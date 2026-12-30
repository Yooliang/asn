use super::{resume_entries_why, resume_lock, RealDeps, ResumeWhy};
use crate::launch::logout_list::{self, State};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

pub const WHY_LOGIN: ResumeWhy = ResumeWhy { cause: "", notice: false, reboot: false };

static RUNNING: AtomicBool = AtomicBool::new(false);

struct Running;

impl Drop for Running {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

fn open_pi(now: u64) -> Vec<String> {
    use crate::bridge::engines::pi;
    let dir = pi::windows_dir(&crate::identity::home_dir());
    pi::read_windows(&dir, now, crate::heartbeat::pid_alive).into_iter().filter_map(|w| w.session_id).collect()
}

pub fn after_login(work_dir: &Path, data_dir: &Path, log: crate::launch::mux_watch::LogFn) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let running = Running;
    let now = crate::heartbeat::now_ms();
    let after_boot_off = crate::bridge::read_settings(data_dir).auto_resume_off;
    let mut back = logout_list::signed_in(work_dir, super::boot_ms(now), after_boot_off, now);
    let open = open_pi(now);
    back.retain(|e| e.engine != "pi" || !open.contains(&e.facts.session));
    if back.is_empty() {
        logout_list::clear_if(work_dir, State::Restoring);
        return;
    }
    log(&format!("login: reopening {} partner(s) from the logout list", back.len()));
    let deps = RealDeps {
        data_dir: data_dir.to_path_buf(),
        work_dir: work_dir.to_path_buf(),
        sessions: crate::claude_dirs::session_dirs(),
        launched: Default::default(),
        cause: WHY_LOGIN.cause,
        native: Default::default(),
        reset: Default::default(),
        settled: Default::default(),
        boot: None,
    };
    let dir = work_dir.to_path_buf();
    let spawned = std::thread::Builder::new().name("asn-login-resume".into()).spawn(move || {
        let _running = running;
        resume_entries_why(&dir, back, true, WHY_LOGIN, &deps, resume_lock, &*log);
        logout_list::clear_if(&dir, State::Restoring);
    });
    if let Err(e) = spawned {
        elog!("[logout] reopening not started: {e}");
    }
}

#[cfg(test)]
#[path = "logged_out_tests.rs"]
mod tests;
