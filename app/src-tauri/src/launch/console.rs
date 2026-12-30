//! 夥伴的主控台視窗：查「這個夥伴現在是不是開著黑視窗」與切換背景／前台。
//! 全程不啟動任何子程序（以前會跑 `claude agents --json`、tasklist、powershell，每個都閃一扇黑視窗）：
//! - 找 pid：讀 `~/.claude/sessions/<pid>.json`（欄位 pid、name、sessionId、status），比對名字；
//! - 確認還活著：Win32 OpenProcess＋GetExitCodeProcess；
//! - 找視窗與顯示／隱藏：Win32 EnumWindows／ShowWindow（必要時用 AttachConsole 取 GetConsoleWindow）。
use super::PartnerConsoleReq;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::PartnerId;
use serde_json::{json, Value};

pub(crate) fn pid_of_partner(directory: Option<&PartnerDirectory>, id: &PartnerId, started: &dyn Fn(u32) -> Option<u64>) -> Result<u32, String> {
    directory.and_then(|d| d.live_pid(id, started)).ok_or_else(|| super::console_resolve::NOT_FOUND.to_string())
}

#[derive(serde::Serialize)]
struct ConsoleQuery {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    can_toggle: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    visible: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hwnd: Option<i64>,
}

impl ConsoleQuery {
    fn no(reason: &str, pid: Option<u32>) -> Self {
        Self { ok: true, can_toggle: Some(false), visible: None, reason: Some(reason.into()), pid, hwnd: None }
    }
}

pub(crate) fn read_sessions(dirs: impl Into<crate::claude_dirs::Dirs>) -> Vec<Value> {
    let mut list = read_every_session(dirs);
    crate::bridge::own_windows::keep_records(&mut list);
    list
}

pub(crate) fn read_every_session(dirs: impl Into<crate::claude_dirs::Dirs>) -> Vec<Value> {
    let (records, _) = crate::claude_dirs::records(&dirs.into());
    records
        .into_iter()
        .map(|r| {
            let mut v = r.value;
            if v.get("pid").and_then(Value::as_u64).is_none() {
                if let Some(n) = r.path.file_stem().and_then(|s| s.to_str()).and_then(|s| s.parse::<u64>().ok()) {
                    if let Some(o) = v.as_object_mut() {
                        o.insert("pid".into(), json!(n));
                    }
                }
            }
            v
        })
        .collect()
}

/// 從工作階段記錄挑出名字相符、互動式、而且程序還活著的 pid；同名多筆取最近啟動的
pub(crate) fn pick_session_pid(sessions: &[Value], name: &str, alive: impl Fn(u32) -> bool) -> Option<u32> {
    sessions
        .iter()
        .filter(|s| s.get("name").and_then(Value::as_str) == Some(name))
        .filter(|s| s.get("kind").and_then(Value::as_str).map(|k| k == "interactive").unwrap_or(true))
        .filter_map(|s| {
            let pid = u32::try_from(s.get("pid").and_then(Value::as_u64)?).ok()?;
            Some((s.get("startedAt").and_then(Value::as_u64).unwrap_or(0), pid))
        })
        .filter(|(_, pid)| alive(*pid))
        .max()
        .map(|(_, pid)| pid)
}

/// 工作階段記錄裡這個程序編號那一筆（互動式的）的對話編號；沒有這一筆、不是互動式、沒寫編號都是 `None`
pub(crate) fn session_id_of_pid(sessions: &[Value], pid: u32) -> Option<String> {
    sessions
        .iter()
        .find(|s| s.get("pid").and_then(Value::as_u64) == Some(u64::from(pid)) && s.get("kind").and_then(Value::as_str).map(|k| k == "interactive").unwrap_or(true))
        .and_then(|s| s.get("sessionId").and_then(Value::as_str))
        .map(str::to_string)
}

/// 找得到夥伴程序卻找不到傳統主控台視窗時的原因。Windows Terminal 的分頁共用同一個終端機視窗，
/// 夥伴自己沒有視窗可收（隱藏整個終端機會連別的分頁一起消失），所以只說明、不硬切。
pub(crate) fn no_window_reason(in_windows_terminal: bool) -> &'static str {
    if in_windows_terminal {
        super::console_resolve::WT_SHARED_REASON
    } else {
        "找不到這個夥伴的主控台視窗（可能不是用傳統主控台開的）"
    }
}

#[cfg(windows)]
use win::pid_alive as alive_now;
#[cfg(linux_term)]
fn alive_now(pid: u32) -> bool {
    super::switch::Os::alive(&super::switch::RealOs, pid)
}

#[cfg(any(windows, linux_term))]
fn load_sources(req: &PartnerConsoleReq, sessions: Option<crate::claude_dirs::Dirs>) -> super::console_resolve::Sources {
    use super::console_resolve::Sources;
    let engine = req.engine.trim().to_lowercase();
    let mut src = Sources::default();
    let home = crate::identity::home_dir();
    if engine.is_empty() || engine == "claude" {
        if let Some(dir) = sessions {
            src.sessions = read_sessions(dir);
        }
    }
    if engine == "pi" {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let wins = crate::bridge::engines::pi::read_windows(&crate::bridge::engines::pi::windows_dir(&home), now, alive_now);
        src.pi_windows = wins.iter().map(|w| (w.name.clone(), w.pid)).collect();
    }
    if engine != "claude" && !engine.is_empty() && engine != "pi" {
        let agents = crate::identity::relay_home().join("agents.json");
        src.workers = crate::bridge::engines::acp_config::load_workers_config(&agents, &crate::identity::relay_home()).workers.iter().map(|w| w.name.clone()).collect();
    }
    src
}

#[cfg(windows)]
struct RealConsoleOs;

#[cfg(windows)]
impl super::console_resolve::ConsoleOs for RealConsoleOs {
    fn find_console(&self, pid: u32) -> Option<super::console_resolve::ConsoleWin> {
        win::find_console(pid).map(|w| super::console_resolve::ConsoleWin { hwnd: w.hwnd, visible: w.visible })
    }
    fn find_wt_windows(&self, wt_pid: u32) -> Vec<super::console_resolve::ConsoleWin> {
        win::find_wt_windows(wt_pid)
    }
    fn own_wezterm(&self) -> Vec<u32> {
        own_wezterm_pids()
    }
    fn find_wez_windows(&self, gui_pid: u32) -> Vec<super::console_resolve::ConsoleWin> {
        win::find_wez_windows(gui_pid)
    }
    fn table(&self) -> Vec<super::switch::Proc> {
        super::switch::winapi::process_table()
    }
    fn own_pid(&self) -> u32 {
        std::process::id()
    }
}

/// B2c：這個夥伴若開在共用終端服務（mux）裡，回對照表的終端編號。先照原本的方式找到程序，再照程序認它在哪一個夥伴窗格
/// （#2479：不看視窗叫什麼、不比終端標題）；認不到就照第 1 階段的做法（回 None）
#[cfg(windows)]
fn mux_target(req: &PartnerConsoleReq) -> Option<(u32, String)> {
    let src = load_sources(req, Some(crate::claude_dirs::session_dirs()));
    mux_target_in(req, &src, &win::pid_alive, &|pid| super::term::mux_row_of_process(&super::switch::RealOs, pid))
}

#[cfg_attr(not(windows), allow(dead_code))]
fn resolve_console_pid(req: &PartnerConsoleReq, src: &super::console_resolve::Sources, alive: &dyn Fn(u32) -> bool) -> Result<u32, String> {
    use super::console_resolve::{resolve_pid, Ask};
    resolve_pid(&Ask { engine: &req.engine, name: &req.name }, src, alive)
}

#[cfg_attr(not(windows), allow(dead_code))]
fn mux_target_in(
    req: &PartnerConsoleReq,
    src: &super::console_resolve::Sources,
    alive: &dyn Fn(u32) -> bool,
    row_of: &dyn Fn(u32) -> Option<String>,
) -> Option<(u32, String)> {
    let pid = resolve_console_pid(req, src, alive).ok()?;
    Some((pid, row_of(pid)?))
}

pub(crate) fn resolve_live_partner(engine: &str, name: &str, src: &super::console_resolve::Sources, alive: &dyn Fn(u32) -> bool, is_claude: &dyn Fn(u32) -> bool) -> Option<u32> {
    use super::console_resolve::{resolve_pid, Ask};
    let strict = |pid: u32| {
        if !alive(pid) {
            return false;
        }
        match src.sessions.iter().find(|s| s.get("pid").and_then(Value::as_u64) == Some(u64::from(pid))) {
            Some(_) => is_claude(pid),
            None => true,
        }
    };
    resolve_pid(&Ask { engine, name }, src, &strict).ok()
}

pub(crate) fn live_partner_pid(engine: &str, name: &str) -> Option<u32> {
    live_partner_pid_in(Some(crate::claude_dirs::session_dirs()), &PartnerConsoleReq { engine: engine.into(), name: name.into() })
}

pub(crate) fn live_partner_pid_in(sessions: Option<crate::claude_dirs::Dirs>, req: &PartnerConsoleReq) -> Option<u32> {
    #[cfg(windows)]
    {
        let src = load_sources(req, sessions);
        resolve_live_partner(&req.engine, &req.name, &src, &win::pid_alive, &super::live_process::real_is_claude)
    }
    #[cfg(linux_term)]
    {
        let src = load_sources(req, sessions);
        let os = super::switch::RealOs;
        let table = super::switch::Os::processes(&os);
        resolve_live_partner(&req.engine, &req.name, &src, &alive_now, &|p| super::live_process::live_claude_pid(&os, &table, p))
    }
    #[cfg(not(any(windows, linux_term)))]
    {
        let _ = (sessions, req);
        None
    }
}

pub(crate) fn show_partner_window(engine: &str, name: &str, pid: Option<u32>) -> bool {
    let req = PartnerConsoleReq { engine: engine.into(), name: name.into() };
    if set_console_visible(&req, true).ok().and_then(|v| v.get("ok").and_then(Value::as_bool)).unwrap_or(false) {
        return true;
    }
    pid.is_some_and(show_console_of_pid)
}

/// 用程序編號找它的（或它上面的殼擁有的）主控台視窗，顯示出來；回現在看不看得到。找不到視窗就是 false
fn show_console_of_pid(pid: u32) -> bool {
    #[cfg(windows)]
    {
        match super::console_resolve::find_for(pid, &RealConsoleOs) {
            Ok((_, w)) => win::set_visible(w.hwnd, true).is_ok() && win::is_visible(w.hwnd),
            Err(_) => false,
        }
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
        false
    }
}

pub(crate) fn stranded_partners(table: &[crate::bridge::procscan::ProcInfo], os: &dyn super::console_resolve::ConsoleOs) -> Vec<(String, u32)> {
    table
        .iter()
        .filter_map(|p| match crate::bridge::procscan::interactive_run(p)? {
            ("claude", args) => Some((super::live_process::name_in_args(&args)?, p.pid)),
            _ => None,
        })
        .filter(|(_, pid)| crate::bridge::own_windows::is_own(*pid, None))
        .filter(|(name, pid)| os.mux_visible(name).is_none() && crate::bridge::roster::hidden_of(os, *pid) == Some(true))
        .collect()
}

pub(crate) fn reveal_stranded(windows: &[crate::bridge::roster::Window], unlisted: &[(String, u32)], os: &dyn super::console_resolve::ConsoleOs, tried: &mut std::collections::HashSet<u32>, show: &dyn Fn(u32) -> bool) {
    let listed = windows.iter().filter(|w| w.pid != 0 && w.hidden == Some(true) && os.mux_visible(&w.name).is_none()).map(|w| (w.name.as_str(), w.pid));
    for (name, pid) in listed.chain(unlisted.iter().map(|(n, p)| (n.as_str(), *p))) {
        if tried.insert(pid) {
            let shown = show(pid);
            super::term::view_log(&format!("reveal hidden partner window name={name} pid={pid} shown={shown}"));
        }
    }
}

pub(crate) fn reveal_stranded_windows(windows: &[crate::bridge::roster::Window], unlisted: &[(String, u32)], os: &dyn super::console_resolve::ConsoleOs) {
    static TRIED: std::sync::LazyLock<std::sync::Mutex<std::collections::HashSet<u32>>> = std::sync::LazyLock::new(Default::default);
    if let Ok(mut tried) = TRIED.lock() {
        reveal_stranded(windows, unlisted, os, &mut tried, &show_console_of_pid);
    }
}

pub(crate) fn bring_partner_to_front(engine: &str, name: &str) -> Value {
    let req = PartnerConsoleReq { engine: engine.into(), name: name.into() };
    set_console_visible(&req, true).unwrap_or_else(|e| json!({ "ok": false, "reason": e }))
}

#[cfg(not(windows))]
fn service_pane(req: &PartnerConsoleReq) -> Option<String> {
    super::term::mux_partner_named(&req.name)
}

fn mux_answer(q: &Value, pid: Option<u32>) -> ConsoleQuery {
    ConsoleQuery { visible: q.get("visible").and_then(Value::as_bool), ..ConsoleQuery::no(q.get("reason").and_then(Value::as_str).unwrap_or("無法切換"), pid) }
}

fn query_console(req: &PartnerConsoleReq) -> Result<ConsoleQuery, String> {
    if req.name.is_empty() {
        return Ok(ConsoleQuery { ok: false, can_toggle: None, visible: None, reason: Some("缺少名字".into()), pid: None, hwnd: None });
    }
    #[cfg(not(windows))]
    {
        if let Some(id) = service_pane(req) {
            return Ok(mux_answer(&super::term::mux_console_query(&id), None));
        }
        return Ok(ConsoleQuery::no(NOT_IN_SERVICE, None));
    }
    #[cfg(windows)]
    {
        use super::console_resolve::find_for;
        if let Some((pid, id)) = mux_target(req) {
            return Ok(mux_answer(&super::term::mux_console_query(&id), Some(pid)));
        }
        let src = load_sources(req, Some(crate::claude_dirs::session_dirs()));
        let pid = match resolve_console_pid(req, &src, &win::pid_alive) {
            Ok(p) => p,
            Err(reason) => return Ok(ConsoleQuery::no(&reason, None)),
        };
        match find_for(pid, &RealConsoleOs) {
            Ok((owner, w)) => Ok(ConsoleQuery { ok: true, can_toggle: Some(true), visible: Some(w.visible), reason: None, pid: Some(owner), hwnd: Some(w.hwnd) }),
            Err(reason) => Ok(ConsoleQuery::no(&reason, Some(pid))),
        }
    }
}

/// Linux：不在共用終端服務裡的夥伴（各自開的終端視窗）不能從這裡切
#[cfg_attr(windows, allow(dead_code))]
const NOT_IN_SERVICE: &str = "這個夥伴不在共用終端服務裡，不能從這裡切換";

fn set_console_visible(req: &PartnerConsoleReq, visible: bool) -> Result<Value, String> {
    #[cfg(not(windows))]
    if !req.name.is_empty() {
        if let Some(id) = service_pane(req) {
            let r = super::term::mux_console_set(&id, visible);
            super::term::view_log(&format!("mux-view set name={} visible={visible} result={r}", req.name));
            return Ok(r);
        }
    }
    #[cfg(windows)]
    if !req.name.is_empty() {
        let target = mux_target(req);
        super::term::view_log(&format!("mux-view set name={} visible={visible} target={target:?}", req.name));
        if let Some((_, id)) = target {
            let r = super::term::mux_console_set(&id, visible);
            super::term::view_log(&format!("mux-view set result={r}"));
            return Ok(r);
        }
    }
    let q = query_console(req)?;
    if q.can_toggle != Some(true) || q.hwnd.is_none() {
        return Ok(json!({ "ok": false, "reason": q.reason.unwrap_or_else(|| "無法切換".into()) }));
    }
    #[cfg(not(windows))]
    {
        let _ = visible;
        return Ok(json!({ "ok": false, "reason": NOT_IN_SERVICE }));
    }
    #[cfg(windows)]
    {
        let hwnd = q.hwnd.unwrap();
        win::set_visible(hwnd, visible)?;
        Ok(json!({ "ok": true, "visible": win::is_visible(hwnd) }))
    }
}

/// 一輪名單用的視窗快照：視窗與程序表各列一次，實作 `ConsoleOs`，所以可以直接餵給 `console_resolve::find_for`
/// （「背景／前台切換」找視窗用的同一個函式：自己或往上的殼擁有主控台視窗、Windows Terminal 只有單一分頁才算專屬）。
/// 和切換用的真實作不同的只有一點：不用 AttachConsole（名單迴圈裡不能接上別人的主控台），找不到就是找不到。
/// 非 Windows、測試環境是空快照（什麼都找不到，名單斷言才穩）。
#[derive(Default)]
pub(crate) struct WindowSnapshot {
    /// ConsoleWindowClass 頂層視窗：(擁有者程序編號, 是否可見)
    pub console: Vec<(u32, bool)>,
    /// Windows Terminal 的頂層視窗：(擁有者程序編號, 是否可見)
    pub wt: Vec<(u32, bool)>,
    /// WezTerm 的頂層視窗：(擁有者程序編號, 是否可見)（#475）
    pub wez: Vec<(u32, bool)>,
    /// ASN 自己開的 WezTerm GUI 程序編號（#475）
    pub own_wez: Vec<u32>,
    pub procs: Vec<super::switch::Proc>,
    pub own: u32,
    pub mux_views: Vec<(String, bool)>,
}

impl super::console_resolve::ConsoleOs for WindowSnapshot {
    fn mux_visible(&self, name: &str) -> Option<bool> {
        self.mux_views.iter().find(|(n, _)| n == name).map(|(_, v)| *v)
    }
    fn find_console(&self, pid: u32) -> Option<super::console_resolve::ConsoleWin> {
        let mut it = self.console.iter().filter(|(p, _)| *p == pid);
        let (_, visible) = it.next()?;
        if it.next().is_some() {
            return None; // 同一個程序有多個視窗，不猜是哪個
        }
        Some(super::console_resolve::ConsoleWin { hwnd: 0, visible: *visible })
    }
    fn find_wt_windows(&self, wt_pid: u32) -> Vec<super::console_resolve::ConsoleWin> {
        self.wt.iter().filter(|(p, _)| *p == wt_pid).map(|(_, v)| super::console_resolve::ConsoleWin { hwnd: 0, visible: *v }).collect()
    }
    fn own_wezterm(&self) -> Vec<u32> {
        self.own_wez.clone()
    }
    fn find_wez_windows(&self, gui_pid: u32) -> Vec<super::console_resolve::ConsoleWin> {
        self.wez.iter().filter(|(p, _)| *p == gui_pid).map(|(_, v)| super::console_resolve::ConsoleWin { hwnd: 0, visible: *v }).collect()
    }
    fn table(&self) -> Vec<super::switch::Proc> {
        self.procs.clone()
    }
    fn own_pid(&self) -> u32 {
        self.own
    }
}

/// ASN 自己開的 WezTerm（自帶終端）的 GUI 程序編號：從終端服務的對照表來（#475）；沒有自帶終端的建置是空的
fn own_wezterm_pids() -> Vec<u32> {
    #[cfg(desktop)]
    {
        super::term::own_gui_pids()
    }
    #[cfg(not(desktop))]
    {
        Vec::new()
    }
}

#[cfg(all(windows, not(test)))]
fn mux_views() -> Vec<(String, bool)> {
    super::term::partner_rows()
        .into_iter()
        .filter(|p| p.mux)
        .filter_map(|p| view_flag(&super::term::mux_console_query(&p.id)).map(|v| (p.name, v)))
        .collect()
}

#[cfg_attr(not(all(windows, not(test))), allow(dead_code))]
fn view_flag(q: &Value) -> Option<bool> {
    q.get("visible_for_resume").or_else(|| q.get("visible")).and_then(Value::as_bool)
}

pub(crate) fn window_snapshot() -> WindowSnapshot {
    #[cfg(all(windows, not(test)))]
    {
        WindowSnapshot { console: win::console_windows(), wt: win::wt_windows(), wez: win::wez_windows(), own_wez: own_wezterm_pids(), procs: super::switch::winapi::process_table(), own: std::process::id(), mux_views: mux_views() }
    }
    #[cfg(not(all(windows, not(test))))]
    {
        WindowSnapshot::default()
    }
}

#[cfg(windows)]
pub(crate) mod win {
    use std::sync::Mutex;
    use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM};
    use windows_sys::Win32::System::Console::{AttachConsole, FreeConsole, GetConsoleWindow, GetStdHandle, SetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, GetWindowThreadProcessId, IsWindowVisible, SetForegroundWindow, ShowWindow, SW_HIDE, SW_SHOW};

    pub struct WinConsole {
        pub hwnd: i64,
        pub visible: bool,
    }

    const STILL_ACTIVE: u32 = 259;

    /// 這個 pid 的程序還在不在（不啟動 tasklist）
    pub fn pid_alive(pid: u32) -> bool {
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return false;
            }
            let mut code = 0u32;
            let ok = GetExitCodeProcess(h, &mut code) != 0;
            CloseHandle(h);
            ok && code == STILL_ACTIVE
        }
    }

    fn class_is(hwnd: HWND, want: &str) -> bool {
        let mut buf = [0u16; 64];
        let n = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        n > 0 && String::from_utf16_lossy(&buf[..n as usize]) == want
    }

    fn class_is_console(hwnd: HWND) -> bool {
        class_is(hwnd, "ConsoleWindowClass")
    }

    struct WtSearch {
        pid: u32,
        found: Vec<i64>,
    }

    unsafe extern "system" fn each_wt_window(hwnd: HWND, lp: LPARAM) -> i32 {
        let s = &mut *(lp as *mut WtSearch);
        let mut p = 0u32;
        GetWindowThreadProcessId(hwnd, &mut p);
        if p == s.pid && class_is(hwnd, "CASCADIA_HOSTING_WINDOW_CLASS") {
            s.found.push(hwnd as isize as i64);
        }
        1
    }

    /// 這個 Windows Terminal 程序擁有的頂層視窗（只列出，不動）
    pub fn find_wt_windows(wt_pid: u32) -> Vec<crate::launch::console_resolve::ConsoleWin> {
        let mut s = WtSearch { pid: wt_pid, found: vec![] };
        unsafe {
            EnumWindows(Some(each_wt_window), &mut s as *mut WtSearch as LPARAM);
        }
        s.found.into_iter().map(|h| crate::launch::console_resolve::ConsoleWin { hwnd: h, visible: is_visible(h) }).collect()
    }

    pub fn is_visible(hwnd: i64) -> bool {
        unsafe { IsWindowVisible(hwnd as isize as HWND) != 0 }
    }

    struct Search {
        pid: u32,
        found: HWND,
    }

    unsafe extern "system" fn each_window(hwnd: HWND, lp: LPARAM) -> i32 {
        let s = &mut *(lp as *mut Search);
        let mut p = 0u32;
        GetWindowThreadProcessId(hwnd, &mut p);
        if p == s.pid && class_is_console(hwnd) {
            s.found = hwnd;
            return 0; // 找到了，停止列舉
        }
        1
    }

    type Handles = (isize, isize, isize);

    /// `console-attach` 那行紀錄要不要寫。列名單每次都可能走到 `via_attach`，每次都寫會灌滿 ui.log：
    /// 同一次執行只記第一次（讓實機驗證看得到「走過」），之後只有接上前與還原後的標準代號不同（＝還原沒成功）才再記
    pub(crate) fn attach_log_line(pid: u32, before: Handles, after: Handles) -> Option<String> {
        static SEEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        attach_log_decide(&SEEN, pid, before, after)
    }

    pub(crate) fn attach_log_decide(seen: &std::sync::atomic::AtomicBool, pid: u32, before: Handles, after: Handles) -> Option<String> {
        let first = !seen.swap(true, std::sync::atomic::Ordering::SeqCst);
        if !first && before == after {
            return None;
        }
        Some(format!(
            "console-attach pid={pid} 已接上並卸掉；標準代號 接上前={before:?} 還原後={after:?}{}",
            if before == after { "" } else { "（不相同：還原沒成功）" }
        ))
    }

    /// 方法二：暫時接上該程序的主控台，問 GetConsoleWindow。整個程序同一時間只能接一個主控台，所以上鎖；
    /// 自己已經有主控台（例如開發時從終端機啟動）就不做，免得把自己的主控台卸掉。
    ///
    /// **接上之前要先存標準代號，卸掉之後還原**（#596，30家用 11-05 實測）：原本沒有主控台的程式（ASN 是 GUI 程式）`AttachConsole` 之後，
    /// Windows 會把標準輸入／輸出／錯誤換成那個主控台的代號；`FreeConsole` 之後代號還留在程序裡，卻已經失效。
    /// 之後所有沒指定 stdin 的子程序（`taskkill`…）都會因為複製到失效的代號而啟動失敗（錯誤 6「控制代碼無效」），
    /// 直到 ASN 重開：看畫面的 GUI 收不掉、空的 mux 結束不了。
    fn via_attach(pid: u32) -> Option<HWND> {
        static LOCK: Mutex<()> = Mutex::new(());
        let _g = LOCK.lock().ok()?;
        unsafe {
            if !GetConsoleWindow().is_null() {
                return None;
            }
            let saved = (GetStdHandle(STD_INPUT_HANDLE), GetStdHandle(STD_OUTPUT_HANDLE), GetStdHandle(STD_ERROR_HANDLE));
            if AttachConsole(pid) == 0 {
                return None;
            }
            // 只記有走過這條路的（不記一般查詢）：實機驗證要先在 ui.log 看到這行，才算走過 AttachConsole／FreeConsole；沒看到＝這次沒走過，通過不算數（#596）
            let h = GetConsoleWindow();
            FreeConsole();
            // 還原：原本沒有（NULL 或 INVALID）就設回 NULL，不留下 Attach 換進來的失效代號
            SetStdHandle(STD_INPUT_HANDLE, saved.0);
            SetStdHandle(STD_OUTPUT_HANDLE, saved.1);
            SetStdHandle(STD_ERROR_HANDLE, saved.2);
            let after = (GetStdHandle(STD_INPUT_HANDLE), GetStdHandle(STD_OUTPUT_HANDLE), GetStdHandle(STD_ERROR_HANDLE));
            let as_n = |h: (*mut core::ffi::c_void, *mut core::ffi::c_void, *mut core::ffi::c_void)| (h.0 as isize, h.1 as isize, h.2 as isize);
            if let Some(line) = attach_log_line(pid, as_n(saved), as_n(after)) {
                crate::launch::term::view_log(&line);
            }
            if h.is_null() || !class_is_console(h) {
                None
            } else {
                Some(h)
            }
        }
    }

    unsafe extern "system" fn each_console_window(hwnd: HWND, lp: LPARAM) -> i32 {
        let out = &mut *(lp as *mut Vec<(u32, bool)>);
        if class_is_console(hwnd) {
            let mut p = 0u32;
            GetWindowThreadProcessId(hwnd, &mut p);
            if p != 0 {
                out.push((p, IsWindowVisible(hwnd) != 0));
            }
        }
        1
    }

    unsafe extern "system" fn each_wt_top(hwnd: HWND, lp: LPARAM) -> i32 {
        let out = &mut *(lp as *mut Vec<(u32, bool)>);
        if class_is(hwnd, "CASCADIA_HOSTING_WINDOW_CLASS") {
            let mut p = 0u32;
            GetWindowThreadProcessId(hwnd, &mut p);
            if p != 0 {
                out.push((p, IsWindowVisible(hwnd) != 0));
            }
        }
        1
    }

    /// 所有 Windows Terminal 頂層視窗的（擁有者程序編號, 可見）；只列出、不動
    pub fn wt_windows() -> Vec<(u32, bool)> {
        let mut out: Vec<(u32, bool)> = Vec::new();
        unsafe {
            EnumWindows(Some(each_wt_top), &mut out as *mut Vec<(u32, bool)> as LPARAM);
        }
        out
    }

    unsafe extern "system" fn each_wez_top(hwnd: HWND, lp: LPARAM) -> i32 {
        let out = &mut *(lp as *mut Vec<(u32, bool, i64)>);
        if class_is(hwnd, WEZ_CLASS) {
            let mut p = 0u32;
            GetWindowThreadProcessId(hwnd, &mut p);
            if p != 0 {
                out.push((p, IsWindowVisible(hwnd) != 0, hwnd as isize as i64));
            }
        }
        1
    }

    /// WezTerm 的頂層視窗類別（#475 實測：一個 GUI 程序擁有一扇）
    const WEZ_CLASS: &str = "org.wezfurlong.wezterm";

    fn wez_all() -> Vec<(u32, bool, i64)> {
        let mut out: Vec<(u32, bool, i64)> = Vec::new();
        unsafe {
            EnumWindows(Some(each_wez_top), &mut out as *mut Vec<(u32, bool, i64)> as LPARAM);
        }
        out
    }

    /// 所有 WezTerm 頂層視窗的（擁有者程序編號, 可見）；只列出、不動
    pub fn wez_windows() -> Vec<(u32, bool)> {
        wez_all().into_iter().map(|(p, v, _)| (p, v)).collect()
    }

    /// 這個 WezTerm GUI 程序擁有的頂層視窗（只列出，不動）
    pub fn find_wez_windows(gui_pid: u32) -> Vec<crate::launch::console_resolve::ConsoleWin> {
        wez_all().into_iter().filter(|(p, _, _)| *p == gui_pid).map(|(_, visible, hwnd)| crate::launch::console_resolve::ConsoleWin { hwnd, visible }).collect()
    }

    /// 所有 ConsoleWindowClass 頂層視窗的（擁有者程序編號, 可見）；只列出、不動，不用 AttachConsole
    pub fn console_windows() -> Vec<(u32, bool)> {
        let mut out: Vec<(u32, bool)> = Vec::new();
        unsafe {
            EnumWindows(Some(each_console_window), &mut out as *mut Vec<(u32, bool)> as LPARAM);
        }
        out
    }

    pub fn find_console(pid: u32) -> Option<WinConsole> {
        let mut s = Search { pid, found: std::ptr::null_mut() };
        unsafe {
            EnumWindows(Some(each_window), &mut s as *mut Search as LPARAM);
        }
        let hwnd = if s.found.is_null() { via_attach(pid)? } else { s.found };
        Some(WinConsole { hwnd: hwnd as isize as i64, visible: unsafe { IsWindowVisible(hwnd) } != 0 })
    }

    pub fn set_visible(hwnd: i64, visible: bool) -> Result<(), String> {
        let h = hwnd as isize as HWND;
        unsafe {
            ShowWindow(h, if visible { SW_SHOW } else { SW_HIDE });
            if visible {
                SetForegroundWindow(h);
            }
            if (IsWindowVisible(h) != 0) == visible {
                Ok(())
            } else {
                Err("ShowWindow 失敗".into())
            }
        }
    }
}

#[cfg(test)]
mod tests;
