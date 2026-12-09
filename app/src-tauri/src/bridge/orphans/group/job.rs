//! Windows 版的「自己開的子程序群組」，用 Job Object 做（#2376、#2374）；對外介面和上層的 Linux／macOS 版相同。
//! - 用 spawn 拿到的子程序控制代碼放進自己的 Job，不用 pid、不比名稱：裡面只有它和它之後開的子孫
//! - 允許脫離（帶 `CREATE_BREAKAWAY_FROM_JOB` 開的程序不在裡面）
//! - **不加** `KILL_ON_JOB_CLOSE`：只有叫停或重啟才收；ASN 當掉、更新重啟、引擎自己結束都不連帶結束任何程序
//! - Windows 沒有「請你自己結束」的信號：叫停時組長照舊立刻結束，子孫給寬限，還活著的才整個收掉
use super::{OwnGroup, GRACE, POLL, STOPPING};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::process::Child;
use windows_sys::Win32::Foundation::{CloseHandle, DuplicateHandle, DUPLICATE_SAME_ACCESS, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_BREAKAWAY_OK,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, TerminateProcess};

/// 系統控制代碼，放掉時關閉。用整數存，才能跨執行緒帶著走
struct Handle(isize);

impl Handle {
    fn raw(&self) -> HANDLE {
        self.0 as HANDLE
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY：只關自己開的控制代碼
        unsafe { CloseHandle(self.raw()) };
    }
}

fn last_error(what: &str) -> String {
    format!("{what}：{}", std::io::Error::last_os_error())
}

fn new_job() -> Result<Handle, String> {
    // SAFETY：不帶安全屬性與名稱；info 先清零、長度照實給
    unsafe {
        let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if h.is_null() {
            return Err(last_error("建立 Job Object 失敗"));
        }
        let job = Handle(h as isize);
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK;
        if SetInformationJobObject(job.raw(), JobObjectExtendedLimitInformation, &info as *const _ as *const _, std::mem::size_of_val(&info) as u32) == 0 {
            return Err(last_error("設定 Job Object 失敗"));
        }
        Ok(job)
    }
}

struct Members {
    job: Handle,
    /// 組長（我們開的那支）
    leader: Handle,
}

impl Members {
    fn hold(child: &Child) -> Result<Members, String> {
        let process = child.raw_handle().ok_or("子程序已經回收")? as HANDLE;
        let job = new_job()?;
        // SAFETY：process 是 child 握著的控制代碼，這個函式執行期間 child 還在
        unsafe {
            let mut copy: HANDLE = std::ptr::null_mut();
            if DuplicateHandle(GetCurrentProcess(), process, GetCurrentProcess(), &mut copy, 0, 0, DUPLICATE_SAME_ACCESS) == 0 {
                return Err(last_error("複製子程序控制代碼失敗"));
            }
            let leader = Handle(copy as isize);
            if AssignProcessToJobObject(job.raw(), process) == 0 {
                return Err(last_error("放進 Job Object 失敗"));
            }
            Ok(Members { job, leader })
        }
    }

    /// Job 裡還沒結束的程序數。查不到當 0（寧可不收）
    fn active(&self) -> u32 {
        // SAFETY：info 先清零、長度照實給
        unsafe {
            let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = std::mem::zeroed();
            if QueryInformationJobObject(self.job.raw(), JobObjectBasicAccountingInformation, &mut info as *mut _ as *mut _, std::mem::size_of_val(&info) as u32, std::ptr::null_mut()) == 0 {
                elog!("{}", last_error("查 Job Object 裡的程序數失敗"));
                return 0;
            }
            info.ActiveProcesses
        }
    }

    async fn drained(&self, limit: Duration) -> bool {
        let end = tokio::time::Instant::now() + limit;
        loop {
            if self.active() == 0 {
                return true;
            }
            if tokio::time::Instant::now() >= end {
                return false;
            }
            tokio::time::sleep(POLL).await;
        }
    }
}

struct State {
    /// 呼叫端已經放手：之後不再結束任何東西
    released: bool,
    stopping: bool,
}

pub(super) struct Shared {
    /// None＝放不進 Job：照舊只靠呼叫端結束單一 pid
    members: Option<Members>,
    state: Mutex<State>,
}

impl Drop for Shared {
    fn drop(&mut self) {
        if self.state.get_mut().is_ok_and(|s| s.stopping) {
            STOPPING.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

impl OwnGroup {
    /// 只收剛 spawn、還沒回收的子程序
    pub fn of(child: &Child) -> OwnGroup {
        let members = Members::hold(child).map_err(|e| elog!("子程序停止時只能照舊收單一程序：{e}")).ok();
        OwnGroup { sh: Arc::new(Shared { members, state: Mutex::new(State { released: false, stopping: false }) }) }
    }

    pub fn is_group(&self) -> bool {
        self.sh.members.is_some()
    }

    fn live(&self) -> Option<&Members> {
        let released = self.sh.state.lock().unwrap().released;
        self.sh.members.as_ref().filter(|_| !released)
    }

    /// 登記「要停了」：收完（[`release`](Self::release)）之前 `wait_stopping` 不會回來
    pub fn begin_stop(&self) {
        let mut s = self.sh.state.lock().unwrap();
        if self.sh.members.is_some() && !s.released && !s.stopping {
            s.stopping = true;
            STOPPING.fetch_add(1, Ordering::SeqCst);
        }
    }

    /// 只結束組長（和以前一樣是立刻的）；子孫由 [`finish`](Self::finish) 收
    pub fn terminate(&self) {
        if let Some(m) = self.live() {
            // SAFETY：leader 是自己複製的控制代碼；已經結束的話這一下沒有作用
            unsafe { TerminateProcess(m.leader.raw(), 1) };
        }
    }

    pub async fn exit(&self, child: &mut Child) {
        let _ = child.wait().await;
    }

    /// 給寬限，還有活著的才把整個 Job 結束掉
    pub async fn finish(&self) {
        let Some(m) = self.live() else { return };
        self.begin_stop();
        if m.drained(GRACE).await {
            return;
        }
        let left = m.active();
        // SAFETY：job 是自己建的
        if unsafe { TerminateJobObject(m.job.raw(), 1) } == 0 {
            elog!("{}", last_error("結束 Job Object 失敗"));
            return;
        }
        elog!("停止子程序：寬限後還有 {left} 個沒結束，已整個收掉");
        if !m.drained(Duration::from_secs(1)).await {
            elog!("結束 Job Object 之後還有程序沒結束");
        }
    }

    pub fn release(&self) {
        let mut s = self.sh.state.lock().unwrap();
        s.released = true;
        if std::mem::take(&mut s.stopping) {
            STOPPING.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

#[cfg(test)]
mod tests;
