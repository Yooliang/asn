//! 自己開的引擎子程序各自一個 process group，停止時整組收（#2374、#2376）。只有 Linux／macOS 有作用；
//! Windows 這裡全部是空的，照舊靠 `taskkill /T`（Job Object 還沒做，見 #2376）。
//!
//! 送群組信號的條件（缺一不送）：
//! - 群組是這次 spawn 時自己建的（[`lead_own_group`] 加 [`OwnGroup::of`] 當場核對組長就是這個子程序）；
//! - 編號大於 1，而且不是自己的群組、不是自己的 pid；
//! - 組長還沒被回收（[`OwnGroup::release`] 之前）。組長沒回收，這個編號就不會被別的程序拿去用。
//!   所以等行程要用 [`OwnGroup::exit`]（只看不回收），不能直接 `child.wait()`。
//!
//! 另開 session 的子孫（終端服務、tmux、夥伴視窗、刻意脫離的程序）不在群組裡，不會被收。
use std::time::Duration;
use tokio::process::{Child, Command};

#[cfg(unix)]
use std::sync::atomic::{AtomicUsize, Ordering};
#[cfg(unix)]
use std::sync::{Arc, Mutex};

/// SIGTERM 之後等多久才 SIGKILL（與結束終端服務同一個寬限）
#[cfg(unix)]
const GRACE: Duration = crate::launch::proc_tree::GRACE;
#[cfg(unix)]
const POLL: Duration = Duration::from_millis(50);

/// 正在停、群組還沒收完的個數（程序要結束前等它歸零）
#[cfg(unix)]
static STOPPING: AtomicUsize = AtomicUsize::new(0);

/// 讓這個子程序自己開一個 session（也就自己當 group 組長）。開不成就讓 spawn 失敗，不會悄悄留在 ASN 的群組裡
pub fn lead_own_group(cmd: &mut Command) {
    #[cfg(unix)]
    // SAFETY：pre_exec 在 fork 之後、exec 之前跑；setsid 是 async-signal-safe，也不配置記憶體
    unsafe {
        cmd.pre_exec(|| if libc::setsid() < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) });
    }
    #[cfg(not(unix))]
    let _ = cmd;
}

/// 這個群組編號能不能送信號：0（自己的群組）、1（init）、自己的群組、自己的 pid 都不行
#[cfg(unix)]
fn signalable(pgid: i32, own_group: i32, own_pid: i32) -> bool {
    pgid > 1 && pgid != own_group && pgid != own_pid
}

#[cfg(unix)]
struct State {
    /// None＝沒有群組，或組長已經回收（之後一律不送信號）
    pgid: Option<i32>,
    stopping: bool,
}

#[cfg(unix)]
struct Shared {
    /// 建立時有沒有拿到自己的群組（之後不變）
    led: bool,
    state: Mutex<State>,
}

#[cfg(unix)]
impl Drop for Shared {
    fn drop(&mut self) {
        if self.state.get_mut().is_ok_and(|s| s.stopping) {
            STOPPING.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

/// 一個自己開的子程序群組
#[derive(Clone)]
pub struct OwnGroup {
    #[cfg(unix)]
    sh: Arc<Shared>,
}

#[cfg(unix)]
impl OwnGroup {
    /// 只收剛 spawn、還沒回收的子程序；它不是自己群組的組長就當作沒有群組
    pub fn of(child: &Child) -> OwnGroup {
        let pgid = child.id().and_then(|p| i32::try_from(p).ok()).filter(|p| {
            // SAFETY：只查詢，不碰記憶體
            let (its, mine, me) = unsafe { (libc::getpgid(*p), libc::getpgrp(), libc::getpid()) };
            its == *p && signalable(*p, mine, me)
        });
        OwnGroup { sh: Arc::new(Shared { led: pgid.is_some(), state: Mutex::new(State { pgid, stopping: false }) }) }
    }

    /// 有沒有自己的群組。沒有的話呼叫端照舊只處理單一 pid
    pub fn is_group(&self) -> bool {
        self.sh.led
    }

    fn pgid(&self) -> Option<i32> {
        self.sh.state.lock().unwrap().pgid
    }

    /// 登記「要停了」：收完（[`release`](Self::release)）之前 [`wait_stopping`] 不會回來
    pub fn begin_stop(&self) {
        let mut s = self.sh.state.lock().unwrap();
        if s.pgid.is_some() && !s.stopping {
            s.stopping = true;
            STOPPING.fetch_add(1, Ordering::SeqCst);
        }
    }

    fn signal(&self, sig: i32) {
        // 鎖握到送完：release 不會夾在中間
        let s = self.sh.state.lock().unwrap();
        // SAFETY：只查詢與送信號
        let (mine, me) = unsafe { (libc::getpgrp(), libc::getpid()) };
        let Some(pgid) = s.pgid.filter(|p| signalable(*p, mine, me)) else { return };
        if unsafe { libc::killpg(pgid, sig) } != 0 {
            let e = std::io::Error::last_os_error();
            // 群組裡已經沒有程序：目的達成
            if e.raw_os_error() != Some(libc::ESRCH) {
                elog!("結束子程序群組 {pgid} 送信號 {sig} 失敗：{e}");
            }
        }
    }

    pub fn terminate(&self) {
        self.signal(libc::SIGTERM);
    }

    /// 等組長結束，但**不回收**它。沒有群組就照舊 `child.wait()`
    pub async fn exit(&self, child: &mut Child) {
        let Some(pid) = self.pgid() else {
            let _ = child.wait().await; // 結果由呼叫端再 wait 一次拿（tokio 會記住）
            return;
        };
        while !exited_unreaped(pid) {
            tokio::time::sleep(POLL).await;
        }
    }

    /// SIGTERM 整組，寬限內還有活著的就 SIGKILL。要在回收組長之前呼叫
    pub async fn finish(&self) {
        let Some(pgid) = self.pgid() else { return };
        self.begin_stop();
        self.terminate();
        if self.drained(pgid, GRACE).await {
            return;
        }
        self.signal(libc::SIGKILL);
        if !self.drained(pgid, Duration::from_secs(1)).await {
            elog!("子程序群組 {pgid} 送了 SIGKILL 之後還有程序沒結束");
        }
    }

    async fn drained(&self, pgid: i32, limit: Duration) -> bool {
        let end = tokio::time::Instant::now() + limit;
        loop {
            if !has_live_member(pgid) {
                return true;
            }
            if tokio::time::Instant::now() >= end {
                return false;
            }
            tokio::time::sleep(POLL).await;
        }
    }

    /// 呼叫端接著要回收組長了：之後不再送任何信號
    pub fn release(&self) {
        let mut s = self.sh.state.lock().unwrap();
        s.pgid = None;
        if std::mem::take(&mut s.stopping) {
            STOPPING.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

/// 子程序結束了沒（只看不回收）。出錯（已經沒有這個子程序）也算結束，交給呼叫端的 wait 回報
#[cfg(unix)]
fn exited_unreaped(pid: i32) -> bool {
    // SAFETY：info 先清零；WNOWAIT 只看不回收，WNOHANG 不擋
    let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
    let r = unsafe { libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, libc::WEXITED | libc::WNOHANG | libc::WNOWAIT) };
    if r != 0 {
        return std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted;
    }
    unsafe { info.si_pid() == pid }
}

/// 群組裡還有沒有沒結束的程序（殭屍不算）
#[cfg(target_os = "linux")]
fn has_live_member(pgid: i32) -> bool {
    crate::launch::proc_tree::live::group_running(pgid)
}

/// 沒有 /proc（macOS）：分不出來，一律等滿寬限再 SIGKILL
#[cfg(all(unix, not(target_os = "linux")))]
fn has_live_member(_pgid: i32) -> bool {
    true
}

#[cfg(not(unix))]
impl OwnGroup {
    pub fn of(_child: &Child) -> OwnGroup {
        OwnGroup {}
    }
    pub fn is_group(&self) -> bool {
        false
    }
    pub fn begin_stop(&self) {}
    pub fn terminate(&self) {}
    pub async fn exit(&self, child: &mut Child) {
        let _ = child.wait().await;
    }
    pub async fn finish(&self) {}
    pub fn release(&self) {}
}

/// 等正在停的群組收完（程序要結束前呼叫，不然寬限後的 SIGKILL 沒機會送）。逾時回 false
#[cfg_attr(feature = "gui", allow(dead_code))]
pub async fn wait_stopping(limit: Duration) -> bool {
    #[cfg(unix)]
    {
        let end = tokio::time::Instant::now() + limit;
        while STOPPING.load(Ordering::SeqCst) > 0 {
            if tokio::time::Instant::now() >= end {
                return false;
            }
            tokio::time::sleep(POLL).await;
        }
    }
    #[cfg(not(unix))]
    let _ = limit;
    true
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::nowin::NoWindow;

    #[test]
    fn _2376_群組編號是_0_1_自己的群組或自己的_pid_一律不送() {
        for bad in [-5, -1, 0, 1, 700, 800] {
            assert!(!signalable(bad, 700, 800), "{bad}");
        }
        assert!(signalable(701, 700, 800));
    }

    /// 沒走 `lead_own_group` 的子程序留在測試程序自己的群組裡：不能把它當群組
    #[tokio::test]
    async fn _2376_沒有自己開群組的子程序_不送群組信號() {
        let mut c = Command::new("sleep").no_window().arg("30").kill_on_drop(true).spawn().unwrap();
        let g = OwnGroup::of(&c);
        assert!(!g.is_group() && g.pgid().is_none());
        g.terminate();
        g.finish().await;
        assert!(c.try_wait().unwrap().is_none(), "什麼信號都不該送到");
        c.kill().await.unwrap();
    }

    #[tokio::test]
    async fn _2376_自己開的群組_回收組長之後不再送信號() {
        let mut cmd = Command::new("sleep");
        cmd.no_window().arg("30").kill_on_drop(true);
        lead_own_group(&mut cmd);
        let mut c = cmd.spawn().unwrap();
        let g = OwnGroup::of(&c);
        assert_eq!(g.pgid(), c.id().map(|p| p as i32), "組長就是這個子程序");
        g.release();
        assert!(g.pgid().is_none() && g.is_group());
        g.terminate();
        g.finish().await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(c.try_wait().unwrap().is_none(), "release 之後不該送到");
        c.kill().await.unwrap();
    }
}
