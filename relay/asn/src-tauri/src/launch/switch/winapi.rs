//! 對話中切換模型的 Windows 實作：讀別的程序的命令列、列程序、送關閉訊息（只在 Windows 編譯）。
use super::{console, Proc};
use std::ffi::c_void;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::Debug::ReadProcessMemory;
use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_QUERY_INFORMATION, PROCESS_TERMINATE, PROCESS_VM_READ};
use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};

#[repr(C)]
struct ProcessBasicInformation {
    exit_status: isize,
    peb_base: *mut c_void,
    affinity_mask: usize,
    base_priority: isize,
    unique_pid: usize,
    parent_pid: usize,
}

#[link(name = "ntdll")]
extern "system" {
    fn NtQueryInformationProcess(h: HANDLE, class: u32, info: *mut c_void, len: u32, ret_len: *mut u32) -> i32;
}

unsafe fn read<T: Copy + Default>(h: HANDLE, addr: usize) -> Option<T> {
    let mut v = T::default();
    let mut got = 0usize;
    let ok = ReadProcessMemory(h, addr as *const c_void, &mut v as *mut T as *mut c_void, std::mem::size_of::<T>(), &mut got);
    if ok != 0 && got == std::mem::size_of::<T>() {
        Some(v)
    } else {
        None
    }
}

/// 讀別的程序的命令列：NtQueryInformationProcess 拿 PEB 位址 → PEB.ProcessParameters → CommandLine（UNICODE_STRING）。
/// 只支援 64 位元程序（Claude 是）；讀不到、長度不合理都回 None。
#[cfg(target_pointer_width = "64")]
pub fn cmdline_of(pid: u32) -> Option<String> {
    const PEB_PROCESS_PARAMETERS: usize = 0x20;
    const PARAMS_COMMAND_LINE: usize = 0x70;
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, 0, pid);
        if h.is_null() {
            return None;
        }
        let r = (|| {
            let mut pbi: ProcessBasicInformation = std::mem::zeroed();
            let mut ret = 0u32;
            let st = NtQueryInformationProcess(h, 0, &mut pbi as *mut _ as *mut c_void, std::mem::size_of::<ProcessBasicInformation>() as u32, &mut ret);
            if st < 0 || pbi.peb_base.is_null() {
                return None;
            }
            let params: usize = read::<usize>(h, pbi.peb_base as usize + PEB_PROCESS_PARAMETERS)?;
            if params == 0 {
                return None;
            }
            let len: u16 = read::<u16>(h, params + PARAMS_COMMAND_LINE)?;
            let buf_ptr: usize = read::<usize>(h, params + PARAMS_COMMAND_LINE + 8)?;
            if len == 0 || len % 2 != 0 || len > 32_000 || buf_ptr == 0 {
                return None;
            }
            let mut buf = vec![0u16; (len / 2) as usize];
            let mut got = 0usize;
            let ok = ReadProcessMemory(h, buf_ptr as *const c_void, buf.as_mut_ptr() as *mut c_void, len as usize, &mut got);
            if ok == 0 || got != len as usize {
                return None;
            }
            String::from_utf16(&buf).ok()
        })();
        CloseHandle(h);
        r
    }
}

#[cfg(not(target_pointer_width = "64"))]
pub fn cmdline_of(_pid: u32) -> Option<String> {
    None
}

/// 讀別的程序目前的工作資料夾：同 cmdline_of 的路徑，讀 ProcessParameters.CurrentDirectory.DosPath（UNICODE_STRING，偏移 0x38）。
/// 只讀、同一個使用者的程序不需要提權；讀不到、長度不合理都回 None。結果已正規化（見 normalize_cwd）
#[cfg(target_pointer_width = "64")]
pub fn cwd_of(pid: u32) -> Option<String> {
    const PEB_PROCESS_PARAMETERS: usize = 0x20;
    const PARAMS_CURRENT_DIRECTORY: usize = 0x38;
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, 0, pid);
        if h.is_null() {
            return None;
        }
        let r = (|| {
            let mut pbi: ProcessBasicInformation = std::mem::zeroed();
            let mut ret = 0u32;
            let st = NtQueryInformationProcess(h, 0, &mut pbi as *mut _ as *mut c_void, std::mem::size_of::<ProcessBasicInformation>() as u32, &mut ret);
            if st < 0 || pbi.peb_base.is_null() {
                return None;
            }
            let params: usize = read::<usize>(h, pbi.peb_base as usize + PEB_PROCESS_PARAMETERS)?;
            if params == 0 {
                return None;
            }
            let len: u16 = read::<u16>(h, params + PARAMS_CURRENT_DIRECTORY)?;
            let buf_ptr: usize = read::<usize>(h, params + PARAMS_CURRENT_DIRECTORY + 8)?;
            if len == 0 || len % 2 != 0 || len > 4096 || buf_ptr == 0 {
                return None;
            }
            let mut buf = vec![0u16; (len / 2) as usize];
            let mut got = 0usize;
            let ok = ReadProcessMemory(h, buf_ptr as *const c_void, buf.as_mut_ptr() as *mut c_void, len as usize, &mut got);
            if ok == 0 || got != len as usize {
                return None;
            }
            String::from_utf16(&buf).ok().map(|p| super::normalize_cwd(&p)).filter(|p| !p.is_empty())
        })();
        CloseHandle(h);
        r
    }
}

#[cfg(not(target_pointer_width = "64"))]
pub fn cwd_of(_pid: u32) -> Option<String> {
    None
}

pub fn process_table() -> Vec<Proc> {
    let mut out = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return out;
        }
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut ok = Process32FirstW(snap, &mut e);
        while ok != 0 {
            let n = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
            out.push(Proc { pid: e.th32ProcessID, ppid: e.th32ParentProcessID, name: String::from_utf16_lossy(&e.szExeFile[..n]).to_lowercase() });
            ok = Process32NextW(snap, &mut e);
        }
        CloseHandle(snap);
    }
    out
}

/// 程序目前的工作集大小（位元組，只讀）；開不了程序或查不到回 None
pub fn working_set_of(pid: u32) -> Option<u64> {
    use windows_sys::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows_sys::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION;
    if pid == 0 {
        return None;
    }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let mut c: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
        c.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let ok = GetProcessMemoryInfo(h, &mut c, c.cb) != 0;
        CloseHandle(h);
        ok.then_some(c.WorkingSetSize as u64)
    }
}

/// 結束單一程序（呼叫端負責只傳允許清單內的 pid）
pub fn terminate(pid: u32) -> Result<(), String> {
    unsafe {
        let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if h.is_null() {
            return Err(format!("開不了程序 {pid}"));
        }
        let ok = TerminateProcess(h, 1);
        CloseHandle(h);
        if ok == 0 {
            Err(format!("TerminateProcess 失敗（{pid}）"))
        } else {
            Ok(())
        }
    }
}

/// 對該 pid 的傳統主控台視窗（ConsoleWindowClass）送 WM_CLOSE；找不到視窗（例如在 Windows Terminal 裡）回 false
pub fn post_close(pid: u32) -> bool {
    let Some(w) = console::win::find_console(pid) else { return false };
    unsafe { PostMessageW(w.hwnd as isize as *mut c_void, WM_CLOSE, 0, 0) != 0 }
}
