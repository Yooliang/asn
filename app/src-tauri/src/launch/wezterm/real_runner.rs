//! Runner 的真實實作：啟動子程序、等待、結束程序樹、組命令列引數與環境、脫離主控台啟動。
use super::*;

pub struct RealRunner;

impl Runner for RealRunner {
    fn run(&self, program: &Path, args: &[String], env: &BTreeMap<String, String>, timeout: Duration) -> Result<RunOutput, String> {
        let mut cmd = Command::new(program);
        cmd.no_window().args(args).envs(env).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        // 所有 wezterm cli 的統一出口（#2424 D）：排隊、逾時後暫停例行讀畫面、失敗寫 log
        super::cli_gate::gated(args, env, || exec_typed(cmd, program, timeout))
    }

    fn run_clean(&self, program: &Path, args: &[String], env: &BTreeMap<String, String>, timeout: Duration) -> Result<RunOutput, String> {
        let mut cmd = Command::new(program);
        cmd.no_window().env_clear().args(args).envs(env).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        super::cli_gate::gated(args, env, || exec_typed(cmd, program, timeout))
    }

    fn spawn(&self, program: &Path, args: &[String], env: &BTreeMap<String, String>) -> Result<u32, String> {
        let mut cmd = Command::new(program);
        cmd.no_window().args(args).envs(env).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        let child = cmd.spawn().map_err(|e| format!("無法啟動 {}：{e}", program.display()))?;
        Ok(child.id())
    }

    fn spawn_clean(&self, program: &Path, args: &[String], env: &BTreeMap<String, String>) -> Result<u32, String> {
        let mut cmd = Command::new(program);
        cmd.no_window().env_clear().args(args).envs(env).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        let child = cmd.spawn().map_err(|e| format!("無法啟動 {}：{e}", program.display()))?;
        Ok(child.id())
    }

    fn spawn_detached(&self, program: &Path, args: &[String], env: &BTreeMap<String, String>) -> Result<u32, String> {
        const NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        // ASN 若被放在不准脫離的 Job Object 裡，帶 BREAKAWAY 會被拒；退回只開新程序群組，並記下來（這種情況 ASN 結束時 mux 可能被帶走）
        create_detached(program, args, env, NEW_PROCESS_GROUP | BREAKAWAY_FROM_JOB)
            .or_else(|_| {
                elog!("終端服務：無法脫離 ASN 所在的工作群組，改用一般方式啟動（ASN 結束時可能一起結束）");
                create_detached(program, args, env, NEW_PROCESS_GROUP)
            })
            .map_err(|e| format!("無法啟動 {}：{e}", program.display()))
    }

    #[cfg(all(windows, feature = "gui"))]
    fn window_up(&self, pid: u32) -> bool {
        !super::console::win::find_wez_windows(pid).is_empty()
    }

    fn started_ms(&self, pid: u32) -> Option<u64> {
        crate::heartbeat::process_started_ms(pid)
    }

    fn can_see_windows(&self) -> bool {
        cfg!(windows)
    }

    /// Linux：/proc/<pid>/exe 指到的執行檔（結束不是剛起的程序前核對用）
    #[cfg(target_os = "linux")]
    fn exe_path(&self, pid: u32) -> Option<PathBuf> {
        std::fs::read_link(format!("/proc/{pid}/exe")).ok()
    }

    #[cfg(windows)]
    fn exe_path(&self, pid: u32) -> Option<PathBuf> {
        use std::os::windows::ffi::OsStringExt;
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return None;
            }
            let mut buf = vec![0u16; 1024];
            let mut n = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut n);
            CloseHandle(h);
            (ok != 0).then(|| PathBuf::from(std::ffi::OsString::from_wide(&buf[..n as usize])))
        }
    }

    fn alive(&self, pid: u32) -> bool {
        crate::heartbeat::pid_alive(pid)
    }

    fn gui_procs(&self) -> Vec<(u32, Vec<String>)> {
        crate::bridge::procscan::cmdlines_of_exe("wezterm-gui")
    }

    fn parent_of(&self, pid: u32) -> Option<u32> {
        crate::bridge::orphans::process_table().get(&pid).copied()
    }

    fn check_process_table(&self, mux: u32) -> Result<(), String> {
        // process_table 讀取失敗時回空表（分不出「失敗」與「空」，兩者都不可信）
        let pids: Vec<u32> = crate::bridge::orphans::process_table().keys().copied().collect();
        table_check(Some(&pids), std::process::id(), mux)
    }

    fn self_ancestors(&self) -> Vec<u32> {
        let table = crate::bridge::orphans::process_table();
        let mut out = vec![std::process::id()];
        let mut cur = out[0];
        while let Some(parent) = table.get(&cur).copied() {
            if parent == 0 || out.contains(&parent) {
                break;
            }
            out.push(parent);
            cur = parent;
        }
        out
    }

    fn descendants_of(&self, pid: u32) -> Vec<u32> {
        let table = crate::bridge::orphans::process_table();
        let mut out: Vec<u32> = vec![];
        let mut frontier = vec![pid];
        while let Some(p) = frontier.pop() {
            for (child, parent) in &table {
                if *parent == p && *child != pid && !out.contains(child) {
                    out.push(*child);
                    frontier.push(*child);
                }
            }
        }
        out
    }

    fn kill_tree(&self, pid: u32) {
        #[cfg(windows)]
        {
            let r = Command::new("taskkill").no_window().args(["/PID", &pid.to_string(), "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null()).status();
            super::term::view_log(&format!("mux-view taskkill pid={pid} result={:?}", r.map(|s| s.code()).map_err(|e| e.to_string())));
        }
        // Linux：自己找整棵樹，只收 ASN 開的終端和同一個使用者的子孫，先 TERM 再 KILL（規則見 proc_tree）
        #[cfg(target_os = "linux")]
        {
            let ok = super::proc_tree::live::kill_tree(pid);
            super::term::view_log(&format!("mux-view kill-tree pid={pid} ok={ok}"));
        }
        #[cfg(not(any(windows, target_os = "linux")))]
        {
            elog!("[ASN] 這個平台還不能結束終端的行程樹（{pid}）");
        }
    }

    fn sleep(&self, d: Duration) {
        std::thread::sleep(d);
    }
}

/// 逾時後結束整棵樹的 `taskkill` 最多等多久。它在排隊位子內執行：卡住就整個連線檔的指令都塞死，所以要有上限
pub(super) const KILL_TREE_LIMIT: Duration = Duration::from_secs(5);

/// 結束 `pid` 底下的整棵樹，最多等 `limit`；等不到就放棄那支 taskkill 並寫 log，絕不無限等
pub(super) fn kill_tree_bounded(pid: u32, limit: Duration) {
    let spawned = Command::new("taskkill").no_window().args(["/PID", &pid.to_string(), "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
    // 起不來（例如沒有 taskkill 的平台）：交給後面的 child.kill()
    let Ok(mut tk) = spawned else { return };
    if !wait_bounded(&mut tk, limit) {
        super::term::view_log(&format!("終端服務指令逾時後結束子程序樹的 taskkill 沒有在 {} 秒內完成，已放棄", limit.as_secs()));
    }
}

/// 最多等 `limit` 讓 `child` 自己結束：結束了回 true；等不到（或等待失敗）就結束它、收屍，回 false。絕不無限等
pub(super) fn wait_bounded(child: &mut std::process::Child, limit: Duration) -> bool {
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) if start.elapsed() < limit => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

/// RealRunner::run／run_clean 共用：啟動、讀兩條管道、逾時就連整棵樹結束
pub(super) fn exec_with_timeout(cmd: Command, program: &Path, timeout: Duration) -> Result<RunOutput, String> {
    exec_typed(cmd, program, timeout).map_err(super::cli_gate::ExecErr::into_message)
}

/// 同 [`exec_with_timeout`]，失敗分型別（起不來、逾時、其他），給閘門分類用
pub(super) fn exec_typed(mut cmd: Command, program: &Path, timeout: Duration) -> Result<RunOutput, super::cli_gate::ExecErr> {
    use super::cli_gate::ExecErr;
    let mut child = cmd.spawn().map_err(|e| ExecErr::CannotRun(format!("{CANNOT_RUN} {}：{e}", program.display())))?;
    // 兩條管道各用一條執行緒邊讀邊放進共用緩衝：子程序結束後，孫程序（例如 cli 自己拉起的 mux-server）可能還握著管道的寫入端，
    // 讀取永遠不會結束，所以結束後最多等 [`PIPE_DRAIN`]，讀不完就拿目前讀到的（執行緒留著，等孫程序放掉管道自然結束）
    let (buf_out, t_out) = drain_pipe(child.stdout.take());
    let (buf_err, t_err) = drain_pipe(child.stderr.take());
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(st)) => {
                let until = Instant::now() + PIPE_DRAIN;
                while !(t_out.is_finished() && t_err.is_finished()) && Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(10));
                }
                let so = buf_out.lock().map(|b| b.clone()).unwrap_or_default();
                let se = buf_err.lock().map(|b| b.clone()).unwrap_or_default();
                return Ok(RunOutput {
                    success: st.success(),
                    stdout: String::from_utf8_lossy(&so).into_owned(),
                    stderr: String::from_utf8_lossy(&se).into_owned(),
                    code: st.code(),
                });
            }
            Ok(None) => {
                if start.elapsed() >= timeout {
                    // cli 若在 socket 突然消失時自己拉起了 mux-server，那是它的子行程：連整棵樹一起結束（此刻 child 還活著，編號不會被回收）
                    kill_tree_bounded(child.id(), KILL_TREE_LIMIT);
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(ExecErr::Timeout(format!("WezTerm 指令逾時（{} 秒），已結束該子行程", timeout.as_secs())));
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(e) => {
                // 等待失敗也要結束並收屍，不留著孤兒程序
                let _ = child.kill();
                let _ = child.wait();
                return Err(ExecErr::Other(format!("等待子行程失敗：{e}")));
            }
        }
    }
}

/// 子程序結束後，最多再等多久讓讀管道的執行緒把剩下的讀完
pub(super) const PIPE_DRAIN: Duration = Duration::from_secs(1);

/// 開一條執行緒把管道讀進共用緩衝（一塊一塊放，讀到哪放到哪）
pub(super) fn drain_pipe<R: Read + Send + 'static>(pipe: Option<R>) -> (std::sync::Arc<std::sync::Mutex<Vec<u8>>>, std::thread::JoinHandle<()>) {
    let buf = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let shared = buf.clone();
    let t = std::thread::spawn(move || {
        let Some(mut p) = pipe else { return };
        let mut chunk = [0u8; 8192];
        loop {
            match p.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if let Ok(mut b) = shared.lock() {
                        b.extend_from_slice(&chunk[..n]);
                    }
                }
            }
        }
    });
    (buf, t)
}

/// Windows 命令列的單一參數引號（照 MSVC 的拆參數規則：引號前的反斜線加倍、結尾反斜線加倍）
pub(crate) fn quote_arg(a: &str) -> String {
    if !a.is_empty() && !a.contains([' ', '\t', '"']) {
        return a.to_string();
    }
    let mut out = String::from("\"");
    let mut bs = 0usize;
    for c in a.chars() {
        match c {
            '\\' => bs += 1,
            '"' => {
                out.push_str(&"\\".repeat(bs * 2 + 1));
                out.push('"');
                bs = 0;
            }
            _ => {
                out.push_str(&"\\".repeat(bs));
                out.push(c);
                bs = 0;
            }
        }
    }
    out.push_str(&"\\".repeat(bs * 2));
    out.push('"');
    out
}

/// 環境區塊：每個變數一段 `名=值` 以 0 結尾，最後再多一個 0（只有 env 裡的變數）
pub(crate) fn env_block(env: &BTreeMap<String, String>) -> Vec<u16> {
    let mut b: Vec<u16> = vec![];
    for (k, v) in env {
        b.extend(format!("{k}={v}").encode_utf16());
        b.push(0);
    }
    if b.is_empty() {
        b.push(0);
    }
    b.push(0);
    b
}

/// 脫離啟動：直接呼叫 CreateProcessW，**不繼承任何控制代碼**（std 的 Command 一律繼承，會讓長駐的 mux 一直握著
/// ASN 的標準輸出管道；實測從管道下測試時，測試程序結束了讀管道的那端還一直等不到結束）。
/// 環境只有 env；工作資料夾設成執行檔所在的資料夾（不占住 ASN 啟動時的資料夾）；不開視窗
#[cfg(windows)]
pub(super) fn create_detached(program: &Path, args: &[String], env: &BTreeMap<String, String>, flags: u32) -> std::io::Result<u32> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{CreateProcessW, CREATE_UNICODE_ENVIRONMENT, PROCESS_INFORMATION, STARTUPINFOW};
    let wide = |p: &std::ffi::OsStr| p.encode_wide().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let app = wide(program.as_os_str());
    let line = std::iter::once(quote_arg(&program.to_string_lossy())).chain(args.iter().map(|a| quote_arg(a))).collect::<Vec<_>>().join(" ");
    let mut line: Vec<u16> = line.encode_utf16().chain(std::iter::once(0)).collect();
    let envb = env_block(env);
    let cwd = program.parent().map(|d| wide(d.as_os_str()));
    unsafe {
        let mut si: STARTUPINFOW = std::mem::zeroed();
        si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
        let ok = CreateProcessW(
            app.as_ptr(),
            line.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0, // 不繼承控制代碼
            crate::nowin::NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | flags,
            envb.as_ptr() as *const std::ffi::c_void,
            cwd.as_ref().map_or(std::ptr::null(), |c| c.as_ptr()),
            &si,
            &mut pi,
        );
        if ok == 0 {
            return Err(std::io::Error::last_os_error());
        }
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        Ok(pi.dwProcessId)
    }
}

/// 其他平台（Linux）：新工作階段（setsid）脫離 ASN，ASN 結束或被殺時 mux 不會跟著走（CI 實測：殺掉啟動者後窗格還在）。
/// 標準輸入輸出全接 null；環境只有 env。注意這只管程序關係，systemd 的 cgroup 整組結束要靠服務單元設定，不在這裡
#[cfg(not(windows))]
pub(super) fn create_detached(program: &Path, args: &[String], env: &BTreeMap<String, String>, _flags: u32) -> std::io::Result<u32> {
    use std::os::unix::process::CommandExt;
    extern "C" {
        fn setsid() -> i32;
    }
    let mut cmd = Command::new(program);
    cmd.no_window().env_clear().args(args).envs(env).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // SAFETY: pre_exec 在 fork 之後、exec 之前跑；setsid 是 async-signal-safe，也沒有配置記憶體。失敗（已是組長）不影響啟動，所以不看回傳值
    unsafe {
        cmd.pre_exec(|| {
            setsid();
            Ok(())
        });
    }
    let mut child = cmd.spawn()?;
    let pid = child.id();
    // 收屍：mux 是 ASN 的子程序，結束後沒人 wait 就會變殭屍，/proc/<pid> 還在，會被誤判成沒停掉（CI 實測停 mux 失敗）。
    // 交給一條背景執行緒等它；ASN 先結束時 mux 會改由 init 收，不受影響
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(pid)
}
