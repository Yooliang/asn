use std::process::Command;

#[cfg(unix)]
use crate::launch::proc_tree::GRACE;
#[cfg(unix)]
use std::time::{Duration, Instant};

#[cfg(unix)]
const POLL: Duration = Duration::from_millis(50);
#[cfg(unix)]
const AFTER_KILL: Duration = Duration::from_secs(1);

#[cfg(unix)]
pub(super) fn lead_own_group(cmd: &mut Command) {
    use std::os::unix::process::CommandExt;
    unsafe {
        cmd.pre_exec(|| if libc::setsid() < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) });
    }
}

#[cfg(not(unix))]
pub(super) fn lead_own_group(_cmd: &mut Command) {}

#[cfg(unix)]
pub(super) fn leads_own_group(pid: u32) -> Option<i32> {
    let pgid = i32::try_from(pid).ok().filter(|p| *p > 1)?;
    let (its, mine, me) = unsafe { (libc::getpgid(pgid), libc::getpgrp(), libc::getpid()) };
    (its == pgid && pgid != mine && pgid != me).then_some(pgid)
}

#[cfg(unix)]
fn send(pgid: i32, sig: i32) {
    if unsafe { libc::killpg(pgid, sig) } != 0 {
        let e = std::io::Error::last_os_error();
        if e.raw_os_error() != Some(libc::ESRCH) {
            elog!("[ASN] 結束登入子程序群組 {pgid} 送信號 {sig} 失敗：{e}");
        }
    }
}

#[cfg(target_os = "linux")]
fn members_left(pgid: i32) -> bool {
    crate::launch::proc_tree::live::group_running(pgid)
}

#[cfg(all(unix, not(target_os = "linux")))]
fn members_left(pgid: i32) -> bool {
    unsafe { libc::killpg(pgid, 0) == 0 }
}

#[cfg(unix)]
fn drained(pgid: i32, limit: Duration) -> bool {
    let end = Instant::now() + limit;
    loop {
        if !members_left(pgid) {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        std::thread::sleep(POLL);
    }
}

#[cfg(unix)]
pub(super) fn kill_tree_of(pid: u32) {
    let Some(pgid) = leads_own_group(pid) else {
        if pid > 1 {
            unsafe { libc::kill(pid as i32, libc::SIGKILL) };
        }
        return;
    };
    send(pgid, libc::SIGTERM);
    if drained(pgid, GRACE) {
        return;
    }
    send(pgid, libc::SIGKILL);
    if !drained(pgid, AFTER_KILL) {
        elog!("[ASN] 登入子程序群組 {pgid} 送了 SIGKILL 之後還有程序沒結束");
    }
}

#[cfg(windows)]
pub(super) fn kill_tree_of(pid: u32) {
    use crate::nowin::NoWindow;
    if let Err(e) = Command::new("taskkill").no_window().args(["/PID", &pid.to_string(), "/T", "/F"]).output() {
        elog!("[ASN] 結束程序樹 {pid} 失敗：{e}");
    }
}

#[cfg(not(any(unix, windows)))]
pub(super) fn kill_tree_of(_pid: u32) {}

#[cfg(target_os = "linux")]
pub(super) fn runs_exe(pid: u32, expect: &std::path::Path) -> bool {
    std::fs::read_link(format!("/proc/{pid}/exe")).is_ok_and(|actual| actual == expect)
}

#[cfg(not(target_os = "linux"))]
pub(super) fn runs_exe(_pid: u32, _expect: &std::path::Path) -> bool {
    true
}
