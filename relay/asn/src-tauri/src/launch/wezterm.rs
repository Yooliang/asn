//! WezTerm 控制模組（議題 #280 原型）：啟動視窗、用 `wezterm cli` 讀畫面與單行注入。
//! 只有控制邏輯，不接 UI、不進安裝包；不自動下載 WezTerm。
//! 作業系統介面（執行外部程式、檔案檢查）用 trait 注入，測試不會啟動真的 WezTerm。
#![cfg(desktop)]

use crate::nowin::NoWindow;
use serde::Deserialize;
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const DIR_ENV: &str = "ASN_WEZTERM_DIR";
pub const CLI_TIMEOUT: Duration = Duration::from_secs(15);
pub const SOCK_WAIT: Duration = Duration::from_secs(15);
pub const ENTER_DELAY: Duration = Duration::from_millis(150);
pub const MAX_LINE_CHARS: usize = 4000;
/// 執行檔本身起不來時錯誤訊息的開頭（呼叫端靠它分辨「根本沒執行」與「執行了但逾時」）
pub const CANNOT_RUN: &str = "無法執行";

/// 程序表夠不夠用來判斷「不殺 ASN 自己與祖先、不殺比 mux 早的程序」：讀不到、是空的、表裡找不到 ASN 自己、找不到 mux 本身，
/// 這兩道保護都會一起失效，所以都回錯（呼叫端取消處置）。`table`＝讀到的所有程序編號；讀取失敗給 None
pub fn table_check(table: Option<&[u32]>, me: u32, mux: u32) -> Result<(), String> {
    let Some(t) = table else { return Err("讀不到程序表".into()) };
    if t.is_empty() {
        return Err("程序表是空的".into());
    }
    if !t.contains(&me) {
        return Err("程序表裡找不到 ASN 自己".into());
    }
    if !t.contains(&mux) {
        return Err(format!("程序表裡找不到終端服務（程序 {mux}）"));
    }
    Ok(())
}
const TRUNC_MARK: &str = "…（已截斷）";
/// WezTerm 建不起視窗時 log 裡的那句（桌面斷線、OpenGL 太舊都是這句；英文原文只用來比對，不給人看）
const NO_WINDOW_MARK: &str = "Failed to create window";
/// 讀 GUI log 的大小上限（超過就不讀）
const LOG_READ_MAX: u64 = 256 * 1024;
/// 等通訊檔時，每隔多久才去看一次 GUI 的 log（log 可能有幾百 KB，不必每 100 毫秒讀一次）
/// 觀察要核對幾次。單元測試預設 0（既有測試都用排好的建立時間序列，不該被多出來的核對吃掉）；要測觀察的測試自己用 set_observe_ticks 開
#[cfg(not(test))]
fn observe_ticks() -> u32 {
    (SOCK_OBSERVE.as_millis() / SOCK_OBSERVE_STEP.as_millis()) as u32
}
#[cfg(test)]
thread_local! {
    pub(crate) static OBSERVE_TICKS: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}
#[cfg(test)]
fn observe_ticks() -> u32 {
    OBSERVE_TICKS.with(|c| c.get())
}
#[cfg(test)]
pub(crate) fn full_observe_ticks() -> u32 {
    (SOCK_OBSERVE.as_millis() / SOCK_OBSERVE_STEP.as_millis()) as u32
}
/// 通訊檔出現後，GUI 要再活過這麼久才算開成功（#595：OpenGL 建不起視窗是在通訊檔之後才報）
const SOCK_OBSERVE: Duration = Duration::from_secs(2);
const SOCK_OBSERVE_STEP: Duration = Duration::from_millis(200);
const LOG_POLL: Duration = Duration::from_millis(500);
/// 建不起視窗時給人看的一句話（#595）
pub const NO_WINDOW_MSG: &str = "這台電腦現在開不了圖形視窗（常見原因：遠端桌面已中斷），請先接回桌面再試";

/// 讀窗格畫面判斷程式結束了沒的結果
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaneProbe {
    /// 看到帶暗號的結束標記（結束碼）
    Exited(i32),
    /// 讀到畫面，沒有結束標記：確認還活著
    Alive,
    /// 沒讀到畫面（失敗、被暫停略過）或沒有暗號：不知道
    Unknown,
}

/// 外部程式的執行結果
#[derive(Debug, Clone, Default)]
pub struct RunOutput {
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
    /// 結束碼（被訊號結束或假的執行器沒給＝None）；只給 log 用
    pub code: Option<i32>,
}

/// 執行外部程式的介面
pub trait Runner {
    /// 執行並等待；逾時要結束子行程並回錯誤
    fn run(&self, program: &Path, args: &[String], env: &BTreeMap<String, String>, timeout: Duration) -> Result<RunOutput, String>;
    /// 同 run，但子行程只拿到 env 裡的變數（先清空環境再放白名單；B2b 的 mux cli spawn 用，設計 11.2-5）。
    /// 預設＝run（測試的假 runner 照樣記下 env）
    fn run_clean(&self, program: &Path, args: &[String], env: &BTreeMap<String, String>, timeout: Duration) -> Result<RunOutput, String> {
        self.run(program, args, env, timeout)
    }
    /// 啟動後不等待，回傳行程編號
    fn spawn(&self, program: &Path, args: &[String], env: &BTreeMap<String, String>) -> Result<u32, String>;
    /// 同 spawn，但子行程只拿到 env 裡的變數（不繼承 ASN 自己的環境；#475 經 pi 開在自帶終端用）。
    /// 預設＝spawn（測試的假 runner 照樣記下 env）
    fn spawn_clean(&self, program: &Path, args: &[String], env: &BTreeMap<String, String>) -> Result<u32, String> {
        self.spawn(program, args, env)
    }
    /// 同 spawn_clean，再加上脫離：新程序群組、盡量脫離 ASN 所在的 Job Object，ASN 結束時不會被帶走（B2 的 mux 用）。
    /// 預設＝spawn_clean（測試的假 runner 照樣記下 env）
    fn spawn_detached(&self, program: &Path, args: &[String], env: &BTreeMap<String, String>) -> Result<u32, String> {
        self.spawn_clean(program, args, env)
    }
    /// 結束一個自己剛啟動的行程與它的子行程樹（等 socket 逾時要清掉剛開的視窗，不留桌面孤兒）
    fn kill_tree(&self, pid: u32);
    /// 這個程序底下所有還活著的子孫（沿著父程序編號往下找；中間那層已經退出也找得到，因為父編號是登記在子程序上的）。
    /// 建立時間比 pid 早的要由呼叫端自己濾掉（編號可能被重用）。預設沒有（測試的假 runner 不用改）
    fn descendants_of(&self, _pid: u32) -> Vec<u32> {
        Vec::new()
    }
    /// 結束程序樹之前先確認程序表可信（見 [`table_check`]）。預設**不可信**：沒有明確實作的 runner 不能被拿來結束程序樹
    fn check_process_table(&self, _mux: u32) -> Result<(), String> {
        Err("沒有實作程序表檢查".into())
    }
    /// ASN 自己和它的祖先（沿著父程序編號往上，含自己）。結束一棵程序樹之前，確認這些都不在樹裡。預設只有自己
    fn self_ancestors(&self) -> Vec<u32> {
        vec![std::process::id()]
    }
    /// 行程的建立時間（毫秒，查不到＝None）：結束行程前用來確認還是當初啟動的那一個，防程式編號被回收後誤殺別人
    fn started_ms(&self, pid: u32) -> Option<u64>;
    /// 程序的執行檔完整路徑（查不到＝None）。結束不是剛起的程序前核對用。預設查不到
    fn exe_path(&self, _pid: u32) -> Option<PathBuf> {
        None
    }
    /// 這個程序還在不在。預設＝在（測試的假 runner 不用改）
    fn alive(&self, _pid: u32) -> bool {
        true
    }
    /// 這個程序的父程序編號（程序表裡沒有這個程序、或讀不到＝None；父程序已經結束時編號仍記在子程序上）。
    /// 建立時間由呼叫端自己核對（編號可能被重用）。預設沒有（#2464：認領掃描判斷看畫面視窗是誰開的）
    fn parent_of(&self, _pid: u32) -> Option<u32> {
        None
    }
    /// 本機正在跑的 `wezterm-gui` 程序與命令列（#2309 重開 ASN 後認回看畫面的 GUI）。預設沒有
    fn gui_procs(&self) -> Vec<(u32, Vec<String>)> {
        Vec::new()
    }
    fn sleep(&self, d: Duration);
    /// 這個平台查得到「看畫面的 GUI 的視窗出現了沒」。查不到（Linux：X11／Wayland 沒有可靠的方法）就不等視窗，
    /// 活過最短時間就算開好了。預設＝查得到（測試的假 runner 照舊）
    fn can_see_windows(&self) -> bool {
        true
    }
    /// 這個程序（看畫面的 GUI）的視窗已經出現。預設＝false（測試、沒有畫面的建置）
    fn window_up(&self, _pid: u32) -> bool {
        false
    }
}

/// 檔案檢查介面
pub trait Fs {
    fn exists(&self, p: &Path) -> bool;
    /// 檔案大小（不是檔案或不存在＝None）。找 WezTerm 時大小為 0 的占位檔當找不到（build.rs 沒取過檔時放的空檔）。
    /// 預設：存在就當有內容（測試的假檔案系統不用改）
    fn file_len(&self, p: &Path) -> Option<u64> {
        self.exists(p).then_some(1)
    }
    /// 讀一個小文字檔（讀不到、太大＝None）。只用來看 WezTerm 自己的 log；預設讀不到（測試的假檔案系統不用改）
    fn read_text(&self, _p: &Path) -> Option<String> {
        None
    }
    /// 檔案的最後修改時間（Unix 毫秒；量不到＝None）
    fn modified_ms(&self, _p: &Path) -> Option<u64> {
        None
    }
    /// 刪一個檔（只用在清自己剛啟動、已退出的 GUI 留下的通訊檔）；預設不做事
    fn remove_file(&self, _p: &Path) {}
}

pub struct RealFs;
impl Fs for RealFs {
    fn exists(&self, p: &Path) -> bool {
        p.exists()
    }
    fn file_len(&self, p: &Path) -> Option<u64> {
        std::fs::metadata(p).ok().filter(|m| m.is_file()).map(|m| m.len())
    }
    fn read_text(&self, p: &Path) -> Option<String> {
        let m = std::fs::metadata(p).ok().filter(|m| m.is_file())?;
        if m.len() > LOG_READ_MAX {
            return None;
        }
        std::fs::read(p).ok().map(|b| String::from_utf8_lossy(&b).into_owned())
    }
    fn modified_ms(&self, p: &Path) -> Option<u64> {
        let t = std::fs::metadata(p).ok()?.modified().ok()?;
        t.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
    }
    fn remove_file(&self, p: &Path) {
        let _ = std::fs::remove_file(p);
    }
}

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
const KILL_TREE_LIMIT: Duration = Duration::from_secs(5);

/// 結束 `pid` 底下的整棵樹，最多等 `limit`；等不到就放棄那支 taskkill 並寫 log，絕不無限等
fn kill_tree_bounded(pid: u32, limit: Duration) {
    let spawned = Command::new("taskkill").no_window().args(["/PID", &pid.to_string(), "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
    // 起不來（例如沒有 taskkill 的平台）：交給後面的 child.kill()
    let Ok(mut tk) = spawned else { return };
    if !wait_bounded(&mut tk, limit) {
        super::term::view_log(&format!("終端服務指令逾時後結束子程序樹的 taskkill 沒有在 {} 秒內完成，已放棄", limit.as_secs()));
    }
}

/// 最多等 `limit` 讓 `child` 自己結束：結束了回 true；等不到（或等待失敗）就結束它、收屍，回 false。絕不無限等
fn wait_bounded(child: &mut std::process::Child, limit: Duration) -> bool {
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
fn exec_with_timeout(cmd: Command, program: &Path, timeout: Duration) -> Result<RunOutput, String> {
    exec_typed(cmd, program, timeout).map_err(super::cli_gate::ExecErr::into_message)
}

/// 同 [`exec_with_timeout`]，失敗分型別（起不來、逾時、其他），給閘門分類用
fn exec_typed(mut cmd: Command, program: &Path, timeout: Duration) -> Result<RunOutput, super::cli_gate::ExecErr> {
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
const PIPE_DRAIN: Duration = Duration::from_secs(1);

/// 開一條執行緒把管道讀進共用緩衝（一塊一塊放，讀到哪放到哪）
fn drain_pipe<R: Read + Send + 'static>(pipe: Option<R>) -> (std::sync::Arc<std::sync::Mutex<Vec<u8>>>, std::thread::JoinHandle<()>) {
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
fn create_detached(program: &Path, args: &[String], env: &BTreeMap<String, String>, flags: u32) -> std::io::Result<u32> {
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
fn create_detached(program: &Path, args: &[String], env: &BTreeMap<String, String>, _flags: u32) -> std::io::Result<u32> {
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

/// 找到的 WezTerm 資料夾
#[derive(Debug, Clone)]
pub struct WezTermDir {
    /// 桌面版（wezterm-gui）。無畫面的 Linux 主機沒有它：None。Windows 一定是 Some
    pub gui: Option<PathBuf>,
    pub cli: PathBuf,
}

/// 沒有桌面版卻要開 GUI 時給使用者看的話
pub const NO_GUI: &str = "這台電腦沒有安裝 WezTerm 桌面版，無法開啟終端畫面";

impl WezTermDir {
    /// 開 GUI 用：沒有桌面版就回清楚的錯
    pub fn gui_path(&self) -> Result<&Path, String> {
        self.gui.as_deref().ok_or_else(|| NO_GUI.to_string())
    }
}

const NOT_FOUND: &str = "找不到 WezTerm（安裝資料夾裡的 wezterm 不見了，請重新安裝 ASN；開發時可用 ASN_WEZTERM_DIR 指到別的副本）";

/// 隨安裝檔附帶的 WezTerm：安裝資料夾（ASN 本體旁）的 wezterm 資料夾
pub fn bundled_dir() -> Option<PathBuf> {
    Some(std::env::current_exe().ok()?.parent()?.join("wezterm"))
}

/// Linux 等其他平台：ASN 不附 WezTerm，要本人先裝（#0.2.9）
pub const NOT_FOUND_UNIX: &str = "找不到 WezTerm。要用夥伴共用終端服務，請先用套件管理員安裝 wezterm（例如 sudo apt install wezterm），再重開 ASN";
const UNIX_GUI: &str = "wezterm-gui";
const UNIX_CLI: &str = "wezterm";
const UNIX_MUX: &str = "wezterm-mux-server";

/// 先看環境變數 ASN_WEZTERM_DIR（開發或測試指到別的副本；設了就只認它）。沒設時：Windows 用安裝檔附帶的；
/// 其他平台從 PATH 找本人裝的。不自動下載
pub fn locate(fs: &dyn Fs) -> Result<WezTermDir, String> {
    locate_in(fs, super::mux::default_base())
}

/// `locate` 的本體：ASN 自己取得的那份從哪個上層資料夾找（正式版＝`mux::default_base()`）由呼叫的人給。
/// 測試（例如 CI 真的下載的 `linux_real_fetch_wezterm`）用它指定暫存的位置，不經過測試中的 `default_base`
pub fn locate_in(fs: &dyn Fs, fetched_base: Option<PathBuf>) -> Result<WezTermDir, String> {
    let env = crate::flags::path(DIR_ENV);
    if cfg!(windows) {
        locate_with(env, bundled_dir(), fs)
    } else {
        // ASN_WEZTERM_DIR（設了就只認它）→ PATH 上本人裝的 → ASN 自己按需取得的（wezterm_fetch）
        let found = locate_unix(env.clone(), std::env::var("PATH").ok().as_deref(), fs);
        if found.is_ok() || env.as_ref().is_some_and(|d| !d.as_os_str().is_empty()) {
            return found;
        }
        fetched_base
            .and_then(|base| super::wezterm_fetch::fetched_dirs(&base).into_iter().find_map(|d| locate_unix(Some(d), None, fs).ok()))
            .ok_or_else(|| found.unwrap_err())
    }
}

/// 其他平台：env 有設就只看它；沒設就照 PATH 的順序找 wezterm 和（wezterm-gui 或 wezterm-mux-server）都在的資料夾。
/// **只認絕對路徑的 PATH 項目：** 空字串、「.」、其他相對路徑一律跳過，免得目前資料夾被放一支同名的就被拿去用。
/// 回的路徑都是絕對路徑
pub fn locate_unix(env: Option<PathBuf>, path_var: Option<&str>, fs: &dyn Fs) -> Result<WezTermDir, String> {
    let usable = |p: &Path| fs.file_len(p).is_some_and(|n| n > 0);
    // 無畫面主機（沒有桌面）只裝 wezterm（cli）和 wezterm-mux-server，沒有 wezterm-gui：兩者有一支就算找到，
    // 沒有 gui 就是 None，要開 GUI 的地方會回「沒有安裝桌面版」
    let pick = |dir: &Path| {
        let (gui, cli) = (dir.join(UNIX_GUI), dir.join(UNIX_CLI));
        let server = dir.join(UNIX_MUX);
        (usable(&cli) && (usable(&gui) || usable(&server))).then(|| WezTermDir { gui: usable(&gui).then_some(gui), cli })
    };
    if let Some(dir) = env.filter(|d| !d.as_os_str().is_empty()) {
        return pick(&dir).ok_or_else(|| NOT_FOUND_UNIX.to_string());
    }
    path_var
        .unwrap_or("")
        .split(':')
        .filter(|d| d.starts_with('/'))
        .find_map(|d| pick(Path::new(d)))
        .ok_or_else(|| NOT_FOUND_UNIX.to_string())
}

pub fn locate_from(dir: Option<PathBuf>, fs: &dyn Fs) -> Result<WezTermDir, String> {
    locate_with(dir, None, fs)
}

/// env＝環境變數指的資料夾（空字串當沒設），bundled＝安裝檔附帶的資料夾。env 有設就只看它，不悄悄換成附帶的。
pub fn locate_with(env: Option<PathBuf>, bundled: Option<PathBuf>, fs: &dyn Fs) -> Result<WezTermDir, String> {
    let env = env.filter(|d| !d.as_os_str().is_empty());
    let dir = env.or(bundled).ok_or_else(|| NOT_FOUND.to_string())?;
    let gui = dir.join("wezterm-gui.exe");
    let cli = dir.join("wezterm.exe");
    // 大小為 0 的檔（build.rs 的占位空檔、被防毒清空的檔）當找不到，免得開到一半才失敗
    let usable = |p: &Path| fs.file_len(p).is_some_and(|n| n > 0);
    if !usable(&gui) || !usable(&cli) {
        return Err(NOT_FOUND.to_string());
    }
    Ok(WezTermDir { gui: Some(gui), cli })
}

/// 啟動後的視窗資訊
#[derive(Debug, Clone, PartialEq)]
pub struct Window {
    pub gui_pid: u32,
    pub sock: PathBuf,
    /// 視窗程序啟動當下量到的建立時間；stop 靠它確認還是同一個程序（量不到＝None，stop 會拒絕動手）
    pub started_ms: Option<u64>,
    /// 窗格在共用的 mux 裡（B2b）：`gui_pid` 是 mux 的程序編號、`sock` 是 mux 的連線檔，絕對不能拿來 kill_tree
    /// （會把所有夥伴一起結束）。`WezTerm::stop` 看到這個就拒絕；關窗格只能走 `kill_pane`
    pub mux: bool,
}

/// 等通訊檔失敗的兩種（#595）
#[derive(Debug, Clone, PartialEq)]
pub enum SockFail {
    /// GUI 已退出、建不起視窗：沒有任何視窗，裡面的程式也不會留在跑，可以換方式再開。內容是給人看的一句話
    NoWindow(String),
    /// 其他（逾時等）：維持原本的處理，視為視窗可能已開
    Other(String),
}

impl SockFail {
    pub fn into_message(self) -> String {
        match self {
            SockFail::NoWindow(m) | SockFail::Other(m) => m,
        }
    }
}

pub fn sock_path(home: &Path, gui_pid: u32) -> PathBuf {
    home.join(".local").join("share").join("wezterm").join(format!("gui-sock-{gui_pid}"))
}

/// `list-clients --format json` 裡的時間長度。
#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
pub struct WezDuration {
    #[serde(default)]
    pub secs: u64,
    #[serde(default)]
    pub nanos: u64,
}

impl WezDuration {
    pub fn as_secs_f64(&self) -> f64 {
        self.secs as f64 + self.nanos as f64 / 1_000_000_000.0
    }
}

/// `wezterm cli list-clients --format json` 的一列。
#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
pub struct WezClientInfo {
    #[serde(default)]
    pub pid: u64,
    #[serde(default)]
    pub idle_time: WezDuration,
    #[serde(default)]
    pub focused_pane_id: u64,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct PaneInfo {
    pub pane_id: u64,
    pub tab_id: u64,
    #[serde(default)]
    pub title: String,
    /// `wezterm cli list` 的分頁標題。set-tab-title 寫的是這個欄位（與行程標題 `title` 分開）。
    #[serde(default)]
    pub tab_title: String,
    /// `wezterm start --workspace` 設下的工作區名稱。認領時只用它與分頁標題，不看行程標題。
    #[serde(default)]
    pub workspace: String,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub cursor_x: i64,
    #[serde(default)]
    pub cursor_y: i64,
    #[serde(default)]
    pub is_active: bool,
    #[serde(default)]
    pub size: PaneSize,
}

/// `wezterm cli list` 的窗格大小
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
pub struct PaneSize {
    #[serde(default)]
    pub cols: u32,
    #[serde(default)]
    pub rows: u32,
}

/// 判斷窗格結束用：`get-text --start-line=-N` 的 N。
/// 語意（https://wezterm.org/cli/cli/get-text.html）：0 是終端畫面的第一行（最上面），負數往回進入捲動紀錄；結束行預設是畫面底部。
/// 所以 -400 讀的是「畫面頂端往上 400 行的捲動紀錄＋整個畫面」，不是「從畫面底部往回 400 行」。
/// 正在跑的舊 mux 還是用舊的 mux.lua 起的（沒有 exit_behavior_messaging = "None"），包裝殼結束時 WezTerm 的 Hold 訊息會把整串
/// `-EncodedCommand <base64>` 印出來，6000 字的指令約 200 多行，會把標記擠出最後 20 行。這一列沒有記指令長度，
/// 所以用固定的保守值 400（#897 評估後維持不改：舊 mux 可能還在跑，標記被擠到哪裡無法保證；實測 6000 字夠用，仍在 term::MAX_READ_LINES 內）；新起的 mux 不印那段訊息，畫面很短，多讀無妨。
pub(crate) const PANE_PROBE_LINES: i32 = 400;

/// 窗格畫面裡有沒有 ASN 自己留的結束標記 `[asn-exit <暗號> <結束碼>]`（見 `local::exit_marker`、`local::mux_wrapped_argv`）。
/// 先把換行全部拿掉再找：get-text 照欄寬折行，標記可能被拆成兩行；包裝殼結束時 WezTerm 的 Hold 訊息也會跟它搶著寫，
/// 標記可能被插進別的字串中間或前後黏著字。所以不要求整行，只要暗號對得上。
/// 暗號是開窗時隨機產生的（32 位十六進位），夥伴猜不到，偽造不了。同一個暗號出現多次取最後一個。
/// 沒有 → None（還在跑，或讀不到）。
pub(crate) fn pane_exit_from_screen(text: &str, nonce: &str) -> Option<i32> {
    if nonce.is_empty() {
        return None;
    }
    let flat: String = text.chars().filter(|c| *c != '\n' && *c != '\r').collect();
    let head = format!("[asn-exit {nonce} ");
    let mut end = flat.len();
    while let Some(i) = flat[..end].rfind(&head) {
        let rest = &flat[i + head.len()..];
        if let Some(close) = rest.find(']') {
            if let Ok(code) = rest[..close].parse::<i32>() {
                return Some(code);
            }
        }
        end = i;
    }
    None
}

/// workspace 名稱：非空，且沒有空白與控制字元（要能安全放進一個參數）。
pub(crate) fn workspace_name_ok(name: &str) -> bool {
    !name.is_empty() && !name.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// 把訊息壓成單行：換行（含 \r\n）與製表字元換成一個空格（連續的合併成一個），去掉其他控制字元（含 ESC），超過 4000 字截斷。
/// 方向鍵不得改這裡來放行 ESC。那條走專用的按鍵送出。
pub fn flatten_line(text: &str) -> String {
    let mut out = String::new();
    let mut prev_nl = false;
    for c in text.chars() {
        if c == '\n' || c == '\r' || c == '\t' {
            // 製表字元和換行一樣換成空格，免得 ls\t-la 變 ls-la
            if !prev_nl {
                out.push(' ');
            }
            prev_nl = true;
        } else if c.is_control() {
            // 丟棄；不影響換行合併狀態
        } else {
            prev_nl = false;
            out.push(c);
        }
    }
    if out.chars().count() > MAX_LINE_CHARS {
        let mut t: String = out.chars().take(MAX_LINE_CHARS).collect();
        t.push_str(TRUNC_MARK);
        t
    } else {
        out
    }
}

/// 控制器：持有注入的 Runner、Fs 與延遲設定
pub struct WezTerm<'a> {
    pub dir: WezTermDir,
    pub config_file: PathBuf,
    pub home: PathBuf,
    pub runner: &'a dyn Runner,
    pub fs: &'a dyn Fs,
    pub cli_timeout: Duration,
    pub sock_wait: Duration,
    pub enter_delay: Duration,
}

impl<'a> WezTerm<'a> {
    pub fn new(dir: WezTermDir, config_file: PathBuf, home: PathBuf, runner: &'a dyn Runner, fs: &'a dyn Fs) -> Self {
        Self {
            dir,
            config_file,
            home,
            runner,
            fs,
            cli_timeout: CLI_TIMEOUT,
            sock_wait: SOCK_WAIT,
            enter_delay: ENTER_DELAY,
        }
    }

    /// 家目錄用 identity::home_dir
    pub fn with_default_home(dir: WezTermDir, config_file: PathBuf, runner: &'a dyn Runner, fs: &'a dyn Fs) -> Self {
        Self::new(dir, config_file, crate::identity::home_dir(), runner, fs)
    }

    fn config_env(&self) -> BTreeMap<String, String> {
        let mut m = BTreeMap::new();
        m.insert("WEZTERM_CONFIG_FILE".to_string(), self.config_file.to_string_lossy().into_owned());
        m
    }

    /// 啟動新視窗並等 socket 檔出現。不帶 workspace；命令層要做認領標記時用 start_in_workspace。
    pub fn start(&self, cwd: &Path, command: &[String]) -> Result<Window, String> {
        if command.is_empty() {
            return Err("沒有指定要執行的指令".to_string());
        }
        let mut args: Vec<String> = vec!["start".into(), "--always-new-process".into(), "--cwd".into(), cwd.to_string_lossy().into_owned(), "--".into()];
        args.extend(command.iter().cloned());
        self.spawn_gui(args)
    }

    /// 啟動並指定 workspace（`wezterm start --workspace`，20240203 的 gui 就有）。
    /// 名稱在視窗出現前就設好，重啟後認領不必先靠 cli。名稱不得為空、不得含空白或控制字元。
    pub fn start_in_workspace(&self, cwd: &Path, workspace: &str, command: &[String]) -> Result<Window, String> {
        if command.is_empty() {
            return Err("沒有指定要執行的指令".to_string());
        }
        if !workspace_name_ok(workspace) {
            return Err("workspace 名稱不合法".to_string());
        }
        let mut args: Vec<String> = vec![
            "start".into(),
            "--always-new-process".into(),
            "--cwd".into(),
            cwd.to_string_lossy().into_owned(),
            "--workspace".into(),
            workspace.to_string(),
            "--".into(),
        ];
        args.extend(command.iter().cloned());
        self.spawn_gui(args)
    }

    /// 同 start_in_workspace，但 GUI（與裡面的程式）只拿到 env 加上隔離設定檔的路徑，不繼承 ASN 自己的環境（#475 經 pi）。
    /// env 由呼叫端先照 child_env 濾掉金鑰類變數
    pub fn start_in_workspace_clean(&self, cwd: &Path, workspace: &str, command: &[String], env: &BTreeMap<String, String>) -> Result<Window, String> {
        let gui_pid = self.spawn_in_workspace_clean(cwd, workspace, command, env)?;
        self.wait_sock(gui_pid)
    }

    /// start_in_workspace_clean 的前半：只啟動 GUI、回程序編號，不等通訊檔。
    /// 回 Err＝GUI 根本沒啟動（參數不合法、執行檔起不來），呼叫端可以放心改走別的路；回 Ok 之後的失敗就不能再另外開一份
    pub fn spawn_in_workspace_clean(&self, cwd: &Path, workspace: &str, command: &[String], env: &BTreeMap<String, String>) -> Result<u32, String> {
        if command.is_empty() {
            return Err("沒有指定要執行的指令".to_string());
        }
        if !workspace_name_ok(workspace) {
            return Err("workspace 名稱不合法".to_string());
        }
        let mut args: Vec<String> = vec![
            "start".into(),
            "--always-new-process".into(),
            "--cwd".into(),
            cwd.to_string_lossy().into_owned(),
            "--workspace".into(),
            workspace.to_string(),
            "--".into(),
        ];
        args.extend(command.iter().cloned());
        let mut merged = env.clone();
        merged.extend(self.config_env());
        self.runner.spawn_clean(self.dir.gui_path()?, &args, &merged)
    }

    fn spawn_gui(&self, args: Vec<String>) -> Result<Window, String> {
        let gui_pid = self.runner.spawn(self.dir.gui_path()?, &args, &self.config_env())?;
        self.wait_sock(gui_pid)
    }

    /// 等新開的 GUI 的通訊檔出現；逾時就結束剛開的視窗（只在建立時間跟剛開時量到的相同才結束，量不到或不同就不動、照實說）
    pub fn wait_sock(&self, gui_pid: u32) -> Result<Window, String> {
        self.wait_sock_classified(gui_pid).map_err(SockFail::into_message)
    }

    /// 同 wait_sock，但把「GUI 已經退出、log 寫建不起視窗」獨立出來（#595）：這時沒有視窗，呼叫端可以換方式再試。
    /// 判斷要三件都成立才算：GUI 的 log 有那句、通訊檔從沒出現、GUI 程序已經不在（建立時間量得到才比；量不到就不下結論，照舊等到逾時）
    pub fn wait_sock_classified(&self, gui_pid: u32) -> Result<Window, SockFail> {
        let started_ms = self.runner.started_ms(gui_pid);
        let sock = sock_path(&self.home, gui_pid);
        let start = Instant::now();
        let step = Duration::from_millis(100);
        let mut log_checked: Option<Instant> = None;
        loop {
            if self.fs.exists(&sock) {
                return self.observe_after_sock(gui_pid, started_ms, sock);
            }
            if let Some(gui_started) = started_ms {
                if log_checked.map_or(true, |t| t.elapsed() >= LOG_POLL) {
                    log_checked = Some(Instant::now());
                    if self.gui_log_says_no_window(gui_pid, gui_started) && self.runner.started_ms(gui_pid) != started_ms {
                        return self.no_window(gui_pid, gui_started, &sock);
                    }
                }
            }
            if start.elapsed() >= self.sock_wait {
                // 剛開的視窗連同子行程一起清掉，不留桌面孤兒視窗；但只動建立時間相符的那個（編號可能已被回收）
                let waited = self.sock_wait.as_secs();
                return match (started_ms, self.runner.started_ms(gui_pid)) {
                    (Some(was), Some(now)) if was == now => {
                        self.runner.kill_tree(gui_pid);
                        Err(SockFail::Other(format!("等了 {waited} 秒，WezTerm 的通訊檔仍未出現：{}（已結束剛啟動的視窗）", sock.display())))
                    }
                    (_, None) => Err(SockFail::Other(format!("等了 {waited} 秒，WezTerm 的通訊檔仍未出現：{}（剛啟動的視窗已經不在）", sock.display()))),
                    _ => Err(SockFail::Other(format!("等了 {waited} 秒，WezTerm 的通訊檔仍未出現：{}（確認不了是同一個程序，沒有結束它）", sock.display()))),
                };
            }
            self.runner.sleep(step);
        }
    }

    /// 通訊檔出現不等於視窗開成功：GUI 會先建好通訊檔，之後才報建不起視窗而退出（B4 工作機實測，#595）。
    /// 所以再觀察 SOCK_OBSERVE（每 SOCK_OBSERVE_STEP 一次核對建立時間）：
    /// 期間 GUI 退出且 log 有那句 → 照 NoWindow 路走（清子孫、刪通訊檔）；退出但 log 沒那句 → Other（當作已啟動，不重開）；活過 → 成功。
    /// 量不到 GUI 的建立時間就沒辦法觀察，照舊看到通訊檔即成功
    fn observe_after_sock(&self, gui_pid: u32, started_ms: Option<u64>, sock: PathBuf) -> Result<Window, SockFail> {
        let ok = Window { gui_pid, sock: sock.clone(), started_ms, mux: false };
        let Some(gui_started) = started_ms else {
            return Ok(ok);
        };
        let ticks = observe_ticks();
        for _ in 0..ticks {
            self.runner.sleep(SOCK_OBSERVE_STEP);
            if self.runner.started_ms(gui_pid) != started_ms {
                if self.gui_log_says_no_window(gui_pid, gui_started) {
                    return self.no_window(gui_pid, gui_started, &sock);
                }
                return Err(SockFail::Other("WezTerm 視窗開起來後又退出了，原因不明，為免同一段對話重複開，沒有重開".to_string()));
            }
        }
        Ok(ok)
    }

    /// GUI 的 log 檔路徑：WezTerm 把 log 寫在通訊檔旁邊，檔名是 `wezterm-gui.exe-log-<程序編號>.txt`
    fn gui_log_path(&self, gui_pid: u32) -> PathBuf {
        self.home.join(".local").join("share").join("wezterm").join(format!("wezterm-gui.exe-log-{gui_pid}.txt"))
    }

    /// log 有那句，而且是這個 GUI 寫的：log 檔不會自己清，程序編號可能被重用，所以修改時間不能早於 GUI 的建立時間（量不到修改時間就不擋）
    fn gui_log_says_no_window(&self, gui_pid: u32, gui_started_ms: u64) -> bool {
        let path = self.gui_log_path(gui_pid);
        if self.fs.modified_ms(&path).is_some_and(|m| m < gui_started_ms) {
            return false;
        }
        self.fs.read_text(&path).is_some_and(|t| t.contains(NO_WINDOW_MARK))
    }

    /// 判為建不起視窗之前，先確認 GUI 底下沒有留下還在跑的程式（GUI 自己退出時，它開的主控台與裡面的 claude 不一定跟著結束；
    /// 留著再重開，同一段對話會有兩個 claude 在接）。只動「建立時間不早於 GUI」的子孫（編號被重用的不是它的）。
    /// 結束不了、或量不到它的建立時間而確認不了：回 Other，當作已啟動，呼叫端不重開
    fn no_window(&self, gui_pid: u32, gui_started_ms: u64, sock: &Path) -> Result<Window, SockFail> {
        let mut stuck: Vec<u32> = vec![];
        for pid in self.runner.descendants_of(gui_pid) {
            match self.runner.started_ms(pid) {
                Some(c) if c >= gui_started_ms => {
                    self.runner.kill_tree(pid);
                    if self.runner.started_ms(pid) == Some(c) {
                        stuck.push(pid);
                    } else {
                        elog!("WezTerm 建不起視窗：結束了留下的子程序 {pid}");
                    }
                }
                Some(_) => {}
                None => stuck.push(pid),
            }
        }
        if !stuck.is_empty() {
            elog!("WezTerm 建不起視窗，但底下還有程序沒能確認結束：{stuck:?}，不重開");
            return Err(SockFail::Other(format!("視窗沒開起來，但底下還有 {} 個程式沒能確認結束，為免同一段對話重複開，沒有重開", stuck.len())));
        }
        elog!("WezTerm 建不起視窗（GUI 已退出，log 寫 {NO_WINDOW_MARK}）");
        self.fs.remove_file(sock);
        Err(SockFail::NoWindow(NO_WINDOW_MSG.to_string()))
    }

    /// `wezterm cli set-tab-title --pane-id <id> <標題>`。
    /// 20240203-110809-5046fc22 有這個子命令（20230408-112425-69ae8472 起）。標題是一個參數，不經 shell。
    /// 空字串與控制字元在這裡就拒絕，不會執行 cli。長度由命令層再限制。
    pub fn set_tab_title(&self, sock: &Path, pane_id: u64, title: &str) -> Result<(), String> {
        if title.is_empty() || title.chars().any(|c| c.is_control()) {
            return Err("分頁標題是空的或含有控制字元，已拒絕".to_string());
        }
        let args = vec!["set-tab-title".to_string(), "--pane-id".into(), pane_id.to_string(), title.to_string()];
        self.cli(sock, &args).map(|_| ())
    }

    /// 執行 `wezterm.exe cli ...`。socket 不存在時絕不執行（否則 cli 會卡住並悄悄啟動 mux-server）。
    /// 這裡（list、get-text、send-text、set-tab-title、kill-pane…）用一般的 run、不清空環境：這些指令不開窗格，
    /// 下指令的程序的環境不會進到任何夥伴那邊。只有開窗格的 spawn 才走 run_clean（見 term.rs::open_mux）
    fn cli(&self, sock: &Path, args: &[String]) -> Result<String, String> {
        if !self.fs.exists(sock) {
            return Err(format!("WezTerm 通訊檔不存在（視窗可能已關閉）：{}", sock.display()));
        }
        let mut env = self.config_env();
        env.insert("WEZTERM_UNIX_SOCKET".to_string(), sock.to_string_lossy().into_owned());
        // 一律帶 --no-auto-start：cli 連不上時預設會自己拉起一個 mux-server（開在預設 sock，cli 照樣連不上就退出，mux 留著沒人管，
        // 每輪畫面輪詢就多一個）。通訊檔留著但視窗已經死掉就是這種情況。不依賴自動啟動：需要 mux 時由 mux::ensure 明確起
        let mut full: Vec<String> = vec!["cli".into(), "--no-auto-start".into()];
        full.extend(args.iter().cloned());
        let out = self.runner.run(&self.dir.cli, &full, &env, self.cli_timeout)?;
        if !out.success {
            return Err(format!("WezTerm cli 失敗：{}", out.stderr.trim()));
        }
        Ok(out.stdout)
    }

    pub fn list(&self, sock: &Path) -> Result<Vec<PaneInfo>, String> {
        let s = self.cli(sock, &["list".into(), "--format".into(), "json".into()])?;
        serde_json::from_str(&s).map_err(|e| format!("無法解析 WezTerm 清單：{e}"))
    }

    pub fn list_clients_text(&self, sock: &Path) -> Result<String, String> {
        self.cli(sock, &["list-clients".into(), "--format".into(), "json".into()])
    }

    /// 執行 `wezterm.exe --version`（不走 socket）。
    pub fn version_string(&self) -> Result<String, String> {
        let out = self.runner.run(&self.dir.cli, &["--version".to_string()], &self.config_env(), self.cli_timeout)?;
        if !out.success {
            return Err(format!("WezTerm 版本查詢失敗：{}", out.stderr.trim()));
        }
        Ok(out.stdout)
    }

    /// 在視窗內開新分頁，回傳新 pane 編號
    pub fn spawn(&self, sock: &Path, cwd: &Path, command: &[String]) -> Result<u64, String> {
        let mut args: Vec<String> = vec!["spawn".into(), "--cwd".into(), cwd.to_string_lossy().into_owned()];
        if !command.is_empty() {
            args.push("--".into());
            args.extend(command.iter().cloned());
        }
        let s = self.cli(sock, &args)?;
        s.trim().parse::<u64>().map_err(|_| format!("無法解析新 pane 編號：{}", s.trim()))
    }

    /// 關掉共用 mux 裡的一個窗格（只結束那個窗格，不動 mux 與其他夥伴）
    pub fn kill_pane(&self, sock: &Path, pane_id: u64) -> Result<(), String> {
        let r = self.cli(sock, &["kill-pane".to_string(), "--pane-id".into(), pane_id.to_string()]).map(|_| ());
        if let Err(e) = &r {
            // 失敗不能靜默：窗格可能還留著（呼叫端多半忽略這個結果）
            super::term::view_log(&format!("終端服務：關閉窗格 {pane_id} 失敗：{e}"));
        }
        r
    }

    /// 整幅畫面，帶顏色。這是 WezTerm 重新產生的，不是程式的原始輸出；內容還是外部資料，用之前要過濾（`term_view::filter_frame`）
    pub fn get_text_escapes(&self, sock: &Path, pane_id: u64) -> Result<String, String> {
        self.cli(sock, &["get-text".to_string(), "--escapes".into(), "--pane-id".into(), pane_id.to_string()])
    }

    /// 帶顏色、連同往上 `lines` 行的捲動紀錄（`--start-line=-lines`）。只給「讀歷史」一次性用，每幅輪詢不走這支。
    /// 回的文字最後 rows 行是目前畫面，之前是歷史；內容同樣是外部資料，用之前要過濾
    pub fn get_text_escapes_history(&self, sock: &Path, pane_id: u64, lines: i32) -> Result<String, String> {
        self.cli(sock, &["get-text".to_string(), "--escapes".into(), "--pane-id".into(), pane_id.to_string(), format!("--start-line=-{lines}")])
    }

    pub fn get_text(&self, sock: &Path, pane_id: u64, start_line: Option<i32>) -> Result<String, String> {
        let mut args: Vec<String> = vec!["get-text".into(), "--pane-id".into(), pane_id.to_string()];
        if let Some(n) = start_line {
            args.push(format!("--start-line={n}"));
        }
        self.cli(sock, &args)
    }

    /// 這個窗格的程式是不是已經結束（窗格因 Hold 還留著）。回結束碼（見 [`pane_exit_from_screen`]）；
    /// 還在跑、讀不到畫面、或沒有 nonce（0.2.0 先前開的窗格，判斷不出來）＝None（當作還活著；沒有 nonce 就不讀畫面）
    pub fn pane_exit(&self, sock: &Path, pane_id: u64, nonce: Option<&str>) -> Option<i32> {
        match self.pane_probe(sock, pane_id, nonce) {
            PaneProbe::Exited(code) => Some(code),
            PaneProbe::Alive | PaneProbe::Unknown => None,
        }
    }

    /// 同 [`Self::pane_exit`]，另外把讀到的整段畫面一起回（一開就結束要把畫面最後幾行寫進 log）。
    /// 還在跑、讀不到、沒有 nonce＝None
    pub fn pane_exit_screen(&self, sock: &Path, pane_id: u64, nonce: Option<&str>) -> Option<(i32, String)> {
        let nonce = nonce?;
        let text = self.get_text(sock, pane_id, Some(-PANE_PROBE_LINES)).ok()?;
        pane_exit_from_screen(&text, nonce).map(|code| (code, text))
    }

    /// 同 [`Self::pane_exit`]，但分得出「確認還活著」與「沒讀到畫面（失敗、被暫停略過、沒有暗號）」：
    /// 後者不能當成「剛確認過還活著」（重開認領用它決定監看第一輪要不要重讀）。
    /// 是不是「例行」由呼叫端決定（背景掃描用 `cli_gate::routine` 包起來；開窗後的早退偵測是使用者動作，不能包）
    pub fn pane_probe(&self, sock: &Path, pane_id: u64, nonce: Option<&str>) -> PaneProbe {
        let Some(nonce) = nonce else { return PaneProbe::Unknown };
        match self.get_text(sock, pane_id, Some(-PANE_PROBE_LINES)) {
            Ok(text) => pane_exit_from_screen(&text, nonce).map_or(PaneProbe::Alive, PaneProbe::Exited),
            Err(_) => PaneProbe::Unknown,
        }
    }

    /// 送一行文字（不含 Enter）：先壓成單行，用 --no-paste
    pub fn send_line(&self, sock: &Path, pane_id: u64, text: &str) -> Result<(), String> {
        let line = flatten_line(text);
        self.send_raw(sock, pane_id, &line)
    }

    /// Enter 另外單獨送（--no-paste 送 "\r"）
    pub fn send_enter(&self, sock: &Path, pane_id: u64) -> Result<(), String> {
        self.send_raw(sock, pane_id, "\r")
    }

    /// 方向鍵專用送出。只接受固定對照表組好的位元組（ESC [ A、ESC [ B、\r、ESC、單一英數字元），不壓行。
    /// 一般送字會把 ESC 當控制字元丟掉，那個保護留在那裡，這裡不放寬。
    /// 20240203-110809-5046fc22 的 `send-text --no-paste` 把參數位元組原樣寫進窗格，自己不解釋跳脫字元。
    pub fn send_bytes(&self, sock: &Path, pane_id: u64, text: &str) -> Result<(), String> {
        if text.is_empty() {
            return Err("沒有要送的按鍵".to_string());
        }
        self.send_raw(sock, pane_id, text)
    }

    /// 畫面裡打字（#597 D）：打字原樣送（`--no-paste`）；貼上不帶 `--no-paste`，讓 WezTerm 依窗格程式的模式決定要不要包 bracketed paste。
    /// 一次的字數由呼叫的人先切段（命令列有長度上限）；字的內容檢查在 `term_view::check_input`
    pub fn send_input(&self, sock: &Path, pane_id: u64, text: &str, paste: bool) -> Result<(), String> {
        if text.is_empty() {
            return Err("沒有要送的字".to_string());
        }
        let mut args = vec!["send-text".to_string(), "--pane-id".into(), pane_id.to_string()];
        if !paste {
            args.push("--no-paste".into());
        }
        // 字開頭是 - 時 `wezterm cli send-text` 會當成參數（-h／--help 印說明、-x 報錯，字沒送進去）：前面一律加 --
        args.push("--".into());
        args.push(text.to_string());
        self.cli(sock, &args).map(|_| ())
    }

    fn send_raw(&self, sock: &Path, pane_id: u64, text: &str) -> Result<(), String> {
        let args = vec!["send-text".to_string(), "--pane-id".into(), pane_id.to_string(), "--no-paste".into(), text.to_string()];
        self.cli(sock, &args).map(|_| ())
    }

    /// 送一行文字，等一下再單獨送 Enter
    pub fn send_line_and_enter(&self, sock: &Path, pane_id: u64, text: &str) -> Result<(), String> {
        self.send_line(sock, pane_id, text)?;
        self.runner.sleep(self.enter_delay);
        self.send_enter(sock, pane_id)
    }

    /// 結束自己啟動的視窗（含子行程樹）。程式編號可能在視窗自己關掉後被系統回收給別的程式，所以：
    /// - 啟動當下沒量到建立時間 → 拒絕（不能確認是同一個）；
    /// - 現在查不到這個編號 → 視窗早就沒了，視為完成；
    /// - 現在的建立時間和當初不同 → 編號已被別的程式用了，拒絕且不動它；
    /// - 相同才結束。
    /// 窗格在共用 mux 裡的（`win.mux`）一律拒絕：gui_pid 是 mux 的編號，kill_tree 會把所有夥伴一起結束。
    pub fn stop(&self, win: &Window) -> Result<(), String> {
        if win.mux {
            return Err("這個窗格在共用的終端服務裡，不能用結束程序的方式關（會連其他夥伴一起結束）".to_string());
        }
        let Some(was) = win.started_ms else {
            return Err("沒有記下視窗程序的建立時間，無法確認是同一個程序，不結束它".to_string());
        };
        match self.runner.started_ms(win.gui_pid) {
            None => Ok(()),
            Some(now) if now == was => {
                self.runner.kill_tree(win.gui_pid);
                Ok(())
            }
            Some(_) => Err("這個程式編號現在是別的程序（建立時間不同），不結束它".to_string()),
        }
    }

    /// 送「請讀 <路徑> 的內容並照辦」一行提示；路徑不得有換行與控制字元。**不帶 Enter**（Enter 要另外送，見 send_file_pointer_and_enter）
    pub fn send_file_pointer(&self, sock: &Path, pane_id: u64, file: &Path) -> Result<(), String> {
        let p = file.to_string_lossy();
        if p.is_empty() || p.chars().any(|c| c.is_control()) {
            return Err("檔案路徑含有換行或控制字元，已拒絕".to_string());
        }
        self.send_line(sock, pane_id, &format!("請讀 {p} 的內容並照辦"))
    }

    /// 同 send_file_pointer，之後等一小段再另外送 Enter（送出整個提示）
    pub fn send_file_pointer_and_enter(&self, sock: &Path, pane_id: u64, file: &Path) -> Result<(), String> {
        self.send_file_pointer(sock, pane_id, file)?;
        self.runner.sleep(self.enter_delay);
        self.send_enter(sock, pane_id)
    }
}

#[cfg(test)]
mod tests;
