//! 夥伴的主控台視窗：查「這個夥伴現在是不是開著黑視窗」與切換背景／前台。
//! 全程不啟動任何子程序（以前會跑 `claude agents --json`、tasklist、powershell，每個都閃一扇黑視窗）：
//! - 找 pid：讀 `~/.claude/sessions/<pid>.json`（欄位 pid、name、sessionId、status），比對名字；
//! - 確認還活著：Win32 OpenProcess＋GetExitCodeProcess；
//! - 找視窗與顯示／隱藏：Win32 EnumWindows／ShowWindow（必要時用 AttachConsole 取 GetConsoleWindow）。
use super::PartnerConsoleReq;
use crate::partner::directory::PartnerDirectory;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

impl PartnerConsoleReq {
    /// 命令入口定下要切哪一位（#2479），之後只認這個結果、不拿名字找人。
    /// 帶夥伴代號：問目錄那一位現在的程序；橋沒在跑、目錄沒有這一位的程序、程序已經不在＝找不到。
    /// 沒帶代號：只有帶程序編號（由掃描結果核對）與剛開、還沒有代號（`launching`）兩種往下找，其他回找不到
    pub(crate) fn addressed(self, directory: Option<&PartnerDirectory>, started: &dyn Fn(u32) -> Option<u64>) -> Self {
        use super::console_resolve::{NOT_FOUND, WORKER_REASON};
        let window = match &self.partner_id {
            _ if self.engine.trim().eq_ignore_ascii_case("acp") => Some(Err(WORKER_REASON.to_string())),
            Some(id) => Some(directory.and_then(|d| d.live_pid(id, started)).ok_or_else(|| NOT_FOUND.to_string())),
            None if self.pid.is_some() || self.launching => None,
            None => Some(Err(NOT_FOUND.to_string())),
        };
        Self { window, ..self }
    }

    /// 這個請求指得出一位：入口認過了（含找不到的原因），或帶了名字
    fn identifies(&self) -> bool {
        self.window.is_some() || !self.name.is_empty()
    }
}

pub fn partner_console_query(req: PartnerConsoleReq) -> Result<Value, String> {
    Ok(json!(query_console(&req)?))
}

pub fn partner_console_set(req: PartnerConsoleReq) -> Result<Value, String> {
    let vis = req.visible.unwrap_or(true);
    set_console_visible(&req, vis)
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

/// Claude 放工作階段記錄的資料夾：`CLAUDE_CONFIG_DIR\sessions`，沒設就是 `~/.claude/sessions`
pub(crate) fn sessions_dir() -> Option<PathBuf> {
    if let Some(d) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()) {
        return Some(PathBuf::from(d).join("sessions"));
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).filter(|h| !h.is_empty())?;
    Some(PathBuf::from(home).join(".claude").join("sessions"))
}

/// 讀資料夾裡每個 `<pid>.json`；壞檔略過。檔名的 pid 補進沒有 pid 欄位的記錄
pub(crate) fn read_sessions(dir: &Path) -> Vec<Value> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out = Vec::new();
    for e in rd.flatten() {
        let p = e.path();
        if p.extension().map(|x| x != "json").unwrap_or(true) {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&p) else { continue };
        let Ok(mut v) = serde_json::from_str::<Value>(&text) else { continue };
        if v.get("pid").and_then(Value::as_u64).is_none() {
            if let Some(n) = p.file_stem().and_then(|s| s.to_str()).and_then(|s| s.parse::<u64>().ok()) {
                if let Some(o) = v.as_object_mut() {
                    o.insert("pid".into(), json!(n));
                }
            }
        }
        out.push(v);
    }
    out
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

/// 找得到夥伴程序卻找不到傳統主控台視窗時的原因。Windows Terminal 的分頁共用同一個終端機視窗，
/// 夥伴自己沒有視窗可收（隱藏整個終端機會連別的分頁一起消失），所以只說明、不硬切。
pub(crate) fn no_window_reason(in_windows_terminal: bool) -> &'static str {
    if in_windows_terminal {
        super::console_resolve::WT_SHARED_REASON
    } else {
        "找不到這個夥伴的主控台視窗（可能不是用傳統主控台開的）"
    }
}

/// 依請求載入需要的本機資料（只載需要的：Claude 讀 sessions、pi 讀登記檔、其他才掃程序、工作者讀設定）
#[cfg(windows)]
fn load_sources(req: &PartnerConsoleReq) -> super::console_resolve::Sources {
    use super::console_resolve::Sources;
    let engine = req.engine.trim().to_lowercase();
    let is_process = req.kind.as_deref() == Some("process") || req.pid.is_some();
    let mut src = Sources::default();
    let home = crate::identity::home_dir();
    if (engine.is_empty() || engine == "claude") && (!is_process || req.pid.is_some()) {
        if let Some(dir) = sessions_dir() {
            src.sessions = read_sessions(&dir);
        }
    }
    if engine == "pi" || is_process {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let wins = crate::bridge::engines::pi::read_windows(&crate::bridge::engines::pi::windows_dir(&home), now, win::pid_alive);
        src.pi_windows = wins.iter().map(|w| (w.name.clone(), w.pid)).collect();
    }
    if is_process {
        let skip: Vec<u32> = src.pi_windows.iter().map(|(_, p)| *p).collect();
        src.procs = crate::bridge::procscan::scan_system_excluding(&skip);
    }
    if engine != "claude" && !engine.is_empty() && engine != "pi" && !is_process {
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
    let src = load_sources(req);
    mux_target_in(req, &src, &win::pid_alive, &|pid| super::term::mux_row_of_process(&super::switch::RealOs, pid))
}

/// 找主控台請求指的程序。入口認過的（`window`）只認那個程序；程序掃描列出的條目再核對掃描結果（在背景執行的照舊拒絕）。
/// 其他（開窗流程的呼叫、剛開的夥伴、帶程序編號的）照請求找，比 sessions 檔用入口換好的現名（`session_name()`，H4b）。
/// `mux_target`、`query_console` 都只經這一支，「找程序」只有這一份
#[cfg_attr(not(windows), allow(dead_code))]
fn resolve_console_pid(req: &PartnerConsoleReq, src: &super::console_resolve::Sources, alive: &dyn Fn(u32) -> bool) -> Result<u32, String> {
    use super::console_resolve::{resolve_pid, Ask, NOT_FOUND};
    let kind = req.kind.as_deref().unwrap_or("");
    let ask = match &req.window {
        Some(found) => {
            let pid = found.clone()?;
            if kind != "process" {
                return if alive(pid) { Ok(pid) } else { Err(NOT_FOUND.to_string()) };
            }
            Ask { engine: &req.engine, name: "", kind, pid: Some(pid) }
        }
        None => Ask { engine: &req.engine, name: req.session_name(), kind, pid: req.pid },
    };
    resolve_pid(&ask, src, alive)
}

/// `mux_target` 的判斷本體（不碰系統，測試直接走這一支）：找到程序之後，`row_of` 照程序回它所在的夥伴窗格編號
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

/// 純邏輯：同名而且還活著的夥伴 pid。和 `partner_console_query` 同一個 `resolve_pid`，
/// 只是把「活著」收緊成「程序在，而且（有 session 記錄的）是互動中的 Claude 程序」。
/// 判斷用共用規則（`live_process`，不看 startedAt，手開、接回舊對話的視窗也算活）；`is_claude` 由外面傳進來，正式接 `real_is_claude`、測試接假環境。
/// 沒有 session 記錄的來源（pi 登記檔）只看程序在不在。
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
    resolve_pid(&Ask { engine, name, kind: "", pid: None }, src, &strict).ok()
}

/// 同名而且還活著的夥伴 pid，現名、ASN 用的名字任一個相同都算同名（#2498 H4b）。
/// 名單顯示開關打開後，使用者拿「現名不合規的視窗」的 ASN 用的名字開新夥伴，只比現名會比不到它、開出第二個同名視窗。
/// `raw_of` 把名字換成視窗現名（正式接共用對照表 `NameMap::raw_of`，開關關著時對照表是空的、原樣回傳，行為與以前相同）；換算只有這一份，不另寫
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn resolve_live_partner_any(engine: &str, name: &str, raw_of: &dyn Fn(&str) -> String, src: &super::console_resolve::Sources, alive: &dyn Fn(u32) -> bool, is_claude: &dyn Fn(u32) -> bool) -> Option<u32> {
    if let Some(pid) = resolve_live_partner(engine, name, src, alive, is_claude) {
        return Some(pid);
    }
    let raw = raw_of(name);
    if raw == name {
        return None;
    }
    resolve_live_partner(engine, &raw, src, alive, is_claude)
}

/// 這台電腦上同名而且還活著的夥伴 pid（開新夥伴前先查，避免開出兩個同名的）。
/// 辨識和 `partner_console_query` 同一套（`resolve_pid`），再核對是互動中的 Claude 程序防 pid 重用（見 [`resolve_live_partner`]）。
/// mux 窗格裡的 claude 也走這條：窗格已結束、程序不在就不算活著。非 Windows 查不到＝None。
/// `partner_console_query` 本身沒有收緊：它只用來找視窗，pid 被重用最多是找不到視窗，不會害人開不出來。
pub(crate) fn live_partner_pid(engine: &str, name: &str) -> Option<u32> {
    #[cfg(windows)]
    {
        let req = PartnerConsoleReq { engine: engine.into(), name: name.into(), ..Default::default() };
        let src = load_sources(&req);
        // 名單顯示開關打開後 `name` 可能是 ASN 用的名字，視窗現名換算只問共用對照表（H4b）
        resolve_live_partner_any(engine, name, &super::term::raw_name_of, &src, &win::pid_alive, &super::live_process::real_is_claude)
    }
    #[cfg(not(windows))]
    {
        let _ = (engine, name);
        None
    }
}

/// 自動接回用（#767）：把剛開出來、還沒上線（沒有 session 檔，名單裡沒有它）的隱藏視窗顯示出來。
/// 有開出來的程序編號就用它找（找視窗前一定會再和本機的程序掃描結果比對）；回有沒有顯示成功
pub(crate) fn show_partner_window(engine: &str, name: &str, pid: Option<u32>) -> bool {
    // 先走和名單「前台」同一條（共用終端服務的窗格、已經上線的視窗）；還沒上線的視窗名單找不到它，再用開窗時的程序編號直接找它的主控台視窗
    let req = PartnerConsoleReq { engine: engine.into(), name: name.into(), visible: Some(true), ..Default::default() };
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

/// 把已在跑的同名夥伴切到前景（和夥伴清單的「前台」同一條：mux 開畫面、傳統主控台顯示視窗）。回傳 `{ok, reason?}`
pub(crate) fn bring_partner_to_front(engine: &str, name: &str) -> Value {
    let req = bring_req(engine, name, &super::term::raw_name_of);
    set_console_visible(&req, true).unwrap_or_else(|e| json!({ "ok": false, "reason": e }))
}

/// 切前景的請求（H4b）：`name` 可能是 ASN 用的名字，找程序要用現名（`session_name`）
fn bring_req(engine: &str, name: &str, raw_of: &dyn Fn(&str) -> String) -> PartnerConsoleReq {
    PartnerConsoleReq { engine: engine.into(), name: name.into(), visible: Some(true), ..Default::default() }.with_session_name(raw_of(name))
}

/// Linux：這個請求指的夥伴在共用終端服務裡的哪個窗格。入口認出程序的照程序認；
/// 其他（開窗流程的呼叫、剛開的夥伴）仍比終端標題上的名字
#[cfg(not(windows))]
fn service_pane(req: &PartnerConsoleReq) -> Option<String> {
    match &req.window {
        Some(found) => super::term::mux_row_of_process(&super::term::term_ident::ProcOs::new(), *found.as_ref().ok()?),
        None => super::term::mux_partner_named(&req.name),
    }
}

fn query_console(req: &PartnerConsoleReq) -> Result<ConsoleQuery, String> {
    if !req.identifies() {
        return Ok(ConsoleQuery { ok: false, can_toggle: None, visible: None, reason: Some("缺少名字".into()), pid: None, hwnd: None });
    }
    // 入口就找不到的：原因照回
    if let Some(Err(reason)) = &req.window {
        return Ok(ConsoleQuery::no(reason, None));
    }
    // Linux：只有共用終端服務裡的夥伴能切：前台＝開看畫面的視窗、背景＝收掉它（夥伴照常跑）
    #[cfg(not(windows))]
    {
        if let Some(id) = service_pane(req) {
            let q = super::term::mux_console_query(&id);
            return Ok(match q.get("visible").and_then(Value::as_bool) {
                Some(v) => ConsoleQuery { ok: true, can_toggle: Some(true), visible: Some(v), reason: None, pid: None, hwnd: None },
                None => ConsoleQuery::no(q.get("reason").and_then(Value::as_str).unwrap_or("無法切換"), None),
            });
        }
        return Ok(ConsoleQuery::no(NOT_IN_SERVICE, None));
    }
    #[cfg(windows)]
    {
        use super::console_resolve::find_for;
        if let Some((pid, id)) = mux_target(req) {
            let q = super::term::mux_console_query(&id);
            return Ok(match q.get("visible").and_then(Value::as_bool) {
                Some(v) => ConsoleQuery { ok: true, can_toggle: Some(true), visible: Some(v), reason: None, pid: Some(pid), hwnd: None },
                None => ConsoleQuery::no(q.get("reason").and_then(Value::as_str).unwrap_or("無法切換"), Some(pid)),
            });
        }
        let src = load_sources(req);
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
    if req.identifies() {
        if let Some(id) = service_pane(req) {
            let r = super::term::mux_console_set(&id, visible);
            super::term::view_log(&format!("mux-view set name={} visible={visible} result={r}", req.name));
            return Ok(r);
        }
    }
    // B2c：開在共用終端服務裡的夥伴沒有自己的視窗：前台＝開看畫面的 GUI、背景＝收掉它（窗格照常跑）
    #[cfg(windows)]
    if req.identifies() {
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
    /// 開在共用終端服務（mux）裡的夥伴：(名字, 看畫面的 GUI 是否開著)（#2307）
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

/// 開在共用終端服務裡的夥伴：(名字, 看畫面的 GUI 是否開著)。對照表裡 mux 的夥伴列逐一問 `mux_console_query`；問不到的不列（呼叫端當不知道）
#[cfg(all(windows, not(test)))]
fn mux_views() -> Vec<(String, bool)> {
    super::term::partner_rows()
        .into_iter()
        .filter(|p| p.mux)
        .filter_map(|p| view_flag(&super::term::mux_console_query(&p.id)).map(|v| (p.name, v)))
        .collect()
}

/// 名單的 hidden 看 `visible_for_resume`（重啟收掉的舊畫面在列被拿掉前仍算開著，#2464）；沒有這欄才看 `visible`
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
mod tests {
    use super::*;

    /// #2464：名單的 hidden 優先讀 visible_for_resume（重啟收掉的舊畫面仍算開著）；沒有這欄才讀 visible
    #[test]
    fn _2464_名單的看畫面旗標_優先讀_visible_for_resume() {
        assert_eq!(view_flag(&json!({ "visible": false, "visible_for_resume": true })), Some(true));
        assert_eq!(view_flag(&json!({ "visible": true, "visible_for_resume": false })), Some(false));
        assert_eq!(view_flag(&json!({ "visible": true })), Some(true), "舊格式沒有這欄就看 visible");
        assert_eq!(view_flag(&json!({ "ok": false })), None);
    }

    /// 接線：mux_views 一定經 view_flag 取旗標（不能自己只讀 visible）
    #[test]
    fn _2464_守門_mux_views_經_view_flag_取旗標() {
        let src = include_str!("console.rs").replace("\r\n", "\n");
        let body = src.split("fn mux_views() -> Vec<(String, bool)> {").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(body.contains("view_flag(&super::term::mux_console_query("), "mux_views 要經 view_flag：{body}");
        assert!(!body.contains("\"visible\""), "mux_views 不能自己只讀 visible");
    }

    /// #596：列名單每次都可能走到 via_attach，`console-attach` 紀錄同一次執行只記第一次，之後只有前後代號不同才再記，不灌滿 ui.log
    #[cfg(windows)]
    #[test]
    fn console_attach_紀錄_只記第一次_之後只有前後代號不同才再記() {
        use std::sync::atomic::AtomicBool;
        let seen = AtomicBool::new(false);
        let same = (0isize, 0isize, 0isize);
        let first = win::attach_log_decide(&seen, 100, same, same).expect("第一次要記（實機驗證要看到走過）");
        assert!(first.contains("console-attach pid=100") && !first.contains("不相同"), "{first}");
        for pid in [101, 102, 103] {
            assert!(win::attach_log_decide(&seen, pid, same, same).is_none(), "之後前後相同就不再記，免得每次列名單都寫");
        }
        // 還原沒成功（前後不同）才再記，而且要講清楚
        let bad = win::attach_log_decide(&seen, 104, same, (168, 172, 200)).expect("前後不同要記");
        assert!(bad.contains("不相同：還原沒成功") && bad.contains("168"), "{bad}");
    }

    /// 真機手動驗收（#476）：走 ASN 開夥伴的同一條路（明確用 conhost.exe），在 Windows Terminal 開著別的視窗時，
    /// 開出來的是一個程序一扇的原生主控台視窗，現有的切換找得到它、能隱藏、能叫回來。只結束自己開的那一個（記下的 PID）。
    /// 執行：cargo test --lib -- --ignored 真機_原生主控台 --nocapture
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn 真機_原生主控台開的夥伴_能隱藏能叫回來() {
        let dir = std::env::temp_dir();
        let pid = super::super::local::start_window("ASN-雯驗收", "ping.exe", &["-n".into(), "120".into(), "127.0.0.1".into()], &dir, false).expect("開得起來");
        println!("ASN_TEST_PID={pid}");
        std::thread::sleep(std::time::Duration::from_secs(2));
        let found = super::super::console_resolve::find_for(pid, &RealConsoleOs);
        let result = (|| -> Result<(), String> {
            let (owner, w) = found.clone()?;
            println!("視窗擁有者={owner} hwnd={} visible={}", w.hwnd, w.visible);
            win::set_visible(w.hwnd, false)?;
            std::thread::sleep(std::time::Duration::from_millis(500));
            if win::is_visible(w.hwnd) {
                return Err("隱藏後還看得到".into());
            }
            win::set_visible(w.hwnd, true)?;
            std::thread::sleep(std::time::Duration::from_millis(500));
            if !win::is_visible(w.hwnd) {
                return Err("叫回後還是看不到".into());
            }
            Ok(())
        })();
        use crate::nowin::NoWindow;
        let _ = std::process::Command::new("taskkill").no_window().args(["/PID", &pid.to_string(), "/T", "/F"]).output();
        result.unwrap();
    }

    fn sess(pid: u64, name: &str, started: u64, kind: &str) -> Value {
        json!({ "pid": pid, "name": name, "sessionId": "s", "status": "idle", "startedAt": started, "kind": kind })
    }

    #[test]
    fn 依名字挑活著的互動式工作階段_同名取最近啟動() {
        let all = vec![sess(10, "甲", 100, "interactive"), sess(11, "甲", 200, "interactive"), sess(12, "乙", 50, "interactive"), sess(13, "甲", 300, "background")];
        assert_eq!(pick_session_pid(&all, "甲", |_| true), Some(11));
        assert_eq!(pick_session_pid(&all, "甲", |p| p != 11), Some(10), "最近那筆程序已不在就退到次近的");
        assert_eq!(pick_session_pid(&all, "甲", |_| false), None);
        assert_eq!(pick_session_pid(&all, "丙", |_| true), None);
        assert_eq!(pick_session_pid(&all, "乙", |_| true), Some(12));
    }

    #[test]
    fn 沒有kind欄位也算_pid缺欄位時用檔名() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("77.json"), r#"{"name":"丁","status":"idle"}"#).unwrap();
        std::fs::write(d.path().join("88.json"), "壞掉的 json").unwrap();
        std::fs::write(d.path().join("99.txt"), r#"{"pid":99,"name":"丁"}"#).unwrap();
        let s = read_sessions(d.path());
        assert_eq!(s.len(), 1);
        assert_eq!(pick_session_pid(&s, "丁", |_| true), Some(77));
    }

    #[test]
    fn 沒有記錄資料夾_回空() {
        assert!(read_sessions(Path::new("Z:/不存在的資料夾/sessions")).is_empty());
    }

    #[test]
    fn 找不到視窗的原因_Windows_Terminal_要講清楚() {
        let wt = no_window_reason(true);
        assert!(wt.contains("Windows Terminal") && wt.contains("分頁"));
        assert_ne!(wt, no_window_reason(false));
        assert!(!no_window_reason(false).contains("Windows Terminal"));
    }

    #[test]
    fn 空名字_回說明_不當成找不到() {
        let q = query_console(&PartnerConsoleReq { engine: "claude".into(), ..Default::default() }).unwrap();
        assert!(!q.ok);
    }

    // ---- H4b：主控台請求的兩個名字、開新夥伴前的同名檢查（都走正式碼，不在測試裡自己組） ----

    const H4B_RAW: &str = "my partner";

    fn h4b_src() -> super::super::console_resolve::Sources {
        super::super::console_resolve::Sources { sessions: vec![json!({ "pid": 5000, "name": H4B_RAW, "kind": "interactive", "startedAt": 1 })], ..Default::default() }
    }

    fn h4b_req() -> PartnerConsoleReq {
        PartnerConsoleReq { engine: "claude".into(), name: "T-甲".into(), ..Default::default() }
    }

    /// #2479：畫面來的請求沒帶代號時不照名字找；只有剛開的（`launching`）與帶程序編號的往下找；內建通道照舊回沒有視窗
    #[test]
    fn _2479_主控台_入口沒帶代號_只有剛開的與帶程序編號的往下找() {
        use super::super::console_resolve::{NOT_FOUND, WORKER_REASON};
        let at = |r: PartnerConsoleReq| r.addressed(None, &|_| None).window;
        assert_eq!(at(h4b_req()), Some(Err(NOT_FOUND.to_string())));
        assert_eq!(at(PartnerConsoleReq { launching: true, ..h4b_req() }), None);
        assert_eq!(at(PartnerConsoleReq { pid: Some(5000), ..h4b_req() }), None);
        assert_eq!(at(PartnerConsoleReq { engine: "acp".into(), launching: true, ..h4b_req() }), Some(Err(WORKER_REASON.to_string())));
    }

    /// #2479：入口認出程序之後只認它，同名的工作階段不影響；程序掃描列出的條目仍要在掃描結果裡
    #[test]
    fn _2479_主控台_入口認出程序後只認它() {
        let src = h4b_src();
        let with = |window: Result<u32, String>| PartnerConsoleReq { window: Some(window), ..h4b_req().with_session_name(H4B_RAW.into()) };
        assert_eq!(resolve_console_pid(&with(Ok(6000)), &src, &|_| true), Ok(6000));
        assert!(resolve_console_pid(&with(Ok(6000)), &src, &|_| false).is_err(), "程序已經不在");
        assert_eq!(resolve_console_pid(&with(Err("原因".into())), &src, &|_| true), Err("原因".to_string()));
        let scanned = PartnerConsoleReq { kind: Some("process".into()), ..with(Ok(6000)) };
        assert!(resolve_console_pid(&scanned, &src, &|_| true).is_err(), "掃描結果裡沒有這個程序");
        let q = query_console(&with(Err("原因".into()))).unwrap();
        assert_eq!((q.ok, q.can_toggle, q.reason.as_deref()), (true, Some(false), Some("原因")));
    }

    /// 找程序比 sessions 的現名：入口記下現名（session_name）就找得到，沒記（修正前）找不到
    #[test]
    fn h4b_主控台_找程序用入口換好的現名() {
        let src = h4b_src();
        assert_eq!(resolve_console_pid(&h4b_req().with_session_name(H4B_RAW.into()), &src, &|_| true), Ok(5000));
        assert!(resolve_console_pid(&h4b_req(), &src, &|_| true).is_err(), "沒有現名就拿 ASN 用的名字去比 sessions：找不到");
    }

    /// 共用終端窗格照程序認（#2479）：拿找到的那個程序去問窗格；找不到程序、或那個程序不在任何窗格裡都回沒有
    #[test]
    fn _2479_主控台_共用終端窗格照程序認() {
        let src = h4b_src();
        let req = h4b_req().with_session_name(H4B_RAW.into());
        let row_of = |p: u32| (p == 5000).then(|| "term-5000".to_string());
        assert_eq!(mux_target_in(&req, &src, &|_| true, &row_of), Some((5000, "term-5000".to_string())));
        assert_eq!(mux_target_in(&req, &src, &|_| true, &|_| None), None, "不在共用終端的夥伴窗格裡");
        assert_eq!(mux_target_in(&req, &src, &|_| false, &row_of), None, "程序已經不在");
    }

    /// 只在入口記現名：`mux_target`、`query_console` 兩處都要經 `resolve_console_pid`、不能各自組 Ask（拿掉任何一處會紅）
    #[test]
    fn h4b_主控台_兩個入口都經同一個找程序函式() {
        let src = include_str!("console.rs").replace("\r\n", "\n");
        let body = |sig: &str| -> String {
            let at = src.find(sig).unwrap_or_else(|| panic!("找不到 {sig}"));
            let end = src[at..].find("\n}\n").unwrap_or_else(|| panic!("{sig} 沒有結尾"));
            src[at..at + end].to_string()
        };
        let mux = body("fn mux_target(");
        assert!(mux.contains("mux_target_in("), "mux_target 要經 mux_target_in");
        let query = body("fn query_console(");
        assert!(query.contains("resolve_console_pid("), "query_console 要經 resolve_console_pid");
        assert!(!query.contains("Ask {") && !mux.contains("Ask {"), "不准各自組 Ask（找程序用現名只有 resolve_console_pid 一份）");
        assert!(body("fn mux_target_in(").contains("resolve_console_pid("), "mux_target_in 要經 resolve_console_pid");
        assert!(body("fn resolve_console_pid(").contains("req.session_name()"), "找程序用的名字是 session_name()");
    }

    /// 開新夥伴前的同名檢查：現名、ASN 用的名字任一個相同都算同名；開關關著（對照是空的）行為不變
    #[test]
    fn h4b_同名檢查_現名與_asn_名任一個相同都算() {
        let src = h4b_src();
        let mapped = |n: &str| if n == "T-甲" { H4B_RAW.to_string() } else { n.to_string() };
        let any = |name: &str, raw_of: &dyn Fn(&str) -> String| resolve_live_partner_any("claude", name, raw_of, &src, &|_| true, &|_| true);
        assert_eq!(any("T-甲", &mapped), Some(5000), "用 ASN 用的名字開新夥伴：要找到既有的視窗（修正前比不到、會開出第二個）");
        assert_eq!(any(H4B_RAW, &mapped), Some(5000), "用現名也找得到");
        assert_eq!(any("別人", &mapped), None);
        let identity = |n: &str| n.to_string();
        assert_eq!(any("T-甲", &identity), None, "開關關著對照表是空的：ASN 用的名字比不到，與以前相同");
        assert_eq!(any(H4B_RAW, &identity), Some(5000));
    }

    /// 切前景的請求：`name` 是 ASN 用的名字，找程序用現名
    #[test]
    fn h4b_切前景_請求帶現名() {
        let req = bring_req("claude", "T-甲", &|n| if n == "T-甲" { H4B_RAW.to_string() } else { n.to_string() });
        assert_eq!((req.name.as_str(), req.session_name(), req.visible), ("T-甲", H4B_RAW, Some(true)));
        let plain = bring_req("claude", H4B_RAW, &|n| n.to_string());
        assert_eq!((plain.name.as_str(), plain.session_name()), (H4B_RAW, H4B_RAW), "對照是空的：原樣");
    }

    /// 正式的 `live_partner_pid`、`bring_partner_to_front` 要經上面兩支（真的找 sessions 的部分碰系統，只能守接線）
    #[test]
    fn h4b_同名檢查與切前景_接上共用對照表() {
        let src = include_str!("console.rs").replace("\r\n", "\n");
        let body = |sig: &str| -> String {
            let at = src.find(sig).unwrap_or_else(|| panic!("找不到 {sig}"));
            let end = src[at..].find("\n}\n").unwrap_or_else(|| panic!("{sig} 沒有結尾"));
            src[at..at + end].to_string()
        };
        let live = body("pub(crate) fn live_partner_pid(");
        assert!(live.contains("resolve_live_partner_any(") && live.contains("term::raw_name_of"), "live_partner_pid 要經 resolve_live_partner_any，換算接共用對照表");
        let front = body("pub(crate) fn bring_partner_to_front(");
        assert!(front.contains("bring_req(") && front.contains("term::raw_name_of"), "bring_partner_to_front 要經 bring_req，換算接共用對照表");
    }

    #[cfg(windows)]
    #[test]
    fn 自己的程序算活著_不存在的pid不算() {
        assert!(win::pid_alive(std::process::id()));
        assert!(!win::pid_alive(0x7fff_fff0));
    }


    /// 真的開一個隱藏的主控台子程序（跟 App 開夥伴同一招：powershell Start-Process -WindowStyle Hidden），
    /// 查詢、顯示一下、再隱藏、結束。只結束自己啟動並記下 PID 的那一個。
    /// 手動跑：cargo test --manifest-path src-tauri/Cargo.toml console_real -- --ignored --nocapture
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn console_real_假主控台子程序查詢與切換() {
        // 會在桌面上冒出主控台視窗（預設終端機是 Windows Terminal 時藏不住），只准人手動跑
        if std::env::var("ASN_MANUAL_TEST").as_deref() != Ok("1") { eprintln!("略過：要手動跑請設 ASN_MANUAL_TEST=1"); return; }
        use crate::nowin::NoWindow;
        let script = "$p = Start-Process -FilePath ping.exe -ArgumentList '-n','60','127.0.0.1' -WindowStyle Hidden -PassThru; [Console]::Out.Write($p.Id)";
        let out = std::process::Command::new("powershell").no_window().args(["-NoProfile", "-NonInteractive", "-Command", script]).output().unwrap();
        let pid: u32 = String::from_utf8_lossy(&out.stdout).trim().parse().expect("拿到 PID");
        struct Reap(u32);
        impl Drop for Reap {
            fn drop(&mut self) {
                let _ = std::process::Command::new("taskkill").no_window().args(["/PID", &self.0.to_string(), "/F"]).output();
            }
        }
        let reap = Reap(pid);
        std::thread::sleep(std::time::Duration::from_millis(800));
        assert!(win::pid_alive(pid));
        let w = win::find_console(pid).expect("應該找得到主控台視窗");
        eprintln!("pid={pid} hwnd={} 一開始可見={}", w.hwnd, w.visible);
        assert!(!w.visible, "Hidden 啟動的");
        win::set_visible(w.hwnd, true).unwrap();
        assert!(win::find_console(pid).unwrap().visible);
        win::set_visible(w.hwnd, false).unwrap();
        assert!(!win::find_console(pid).unwrap().visible);
        drop(reap);
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(!win::pid_alive(pid));
    }
}
