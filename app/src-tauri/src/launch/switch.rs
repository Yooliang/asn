//! 對話中切換模型（含使用者自己開的 Claude 視窗）：
//! 讀 `~/.claude/sessions/<pid>.json`（pid、sessionId、cwd、name、status）＋該 pid 的啟動參數（Win32 直接讀程序記憶體，
//! 不啟動 powershell／wmic），目前模型從 `--model` 判斷；切換＝結束那一個已確認的 pid，照原參數重開
//! （去掉舊的 --model／--resume／--continue／-n，加 --resume <sessionId> --model <新模型> -n <名字>），
//! 再確認舊 pid 已消失、新工作階段出現且名字相同才算成功。
//!
//! 作業系統相關動作（讀命令列、列程序、結束、送關閉訊息）都收在 `Os` 介面後面，
//! 單元測試用假的實作驗證流程與守門，真機手動測試用假主控台程式（見最下面的 #[ignore] 測試）。
use super::{console, local};
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::PartnerId;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

// ---------------------------------------------------------------- 程序表與守門

#[derive(Clone, Debug)]
pub(crate) struct Proc {
    pub pid: u32,
    pub ppid: u32,
    /// 小寫的執行檔名，例如 windowsterminal.exe
    pub name: String,
}

pub(crate) fn parent_of(table: &[Proc], pid: u32) -> Option<&Proc> {
    let ppid = table.iter().find(|p| p.pid == pid)?.ppid;
    table.iter().find(|p| p.pid == ppid && p.pid != pid)
}

pub(crate) fn ancestors(table: &[Proc], pid: u32) -> Vec<u32> {
    let mut v = Vec::new();
    let mut cur = pid;
    while let Some(p) = parent_of(table, cur) {
        if v.contains(&p.pid) || v.len() > 32 {
            break;
        }
        v.push(p.pid);
        cur = p.pid;
    }
    v
}

/// 往上最多幾層內有沒有 Windows Terminal（有就代表這個 Claude 在 WT 分頁裡）
pub(crate) fn in_windows_terminal(table: &[Proc], pid: u32) -> bool {
    ancestors(table, pid).iter().take(6).any(|a| table.iter().any(|p| p.pid == *a && p.name == "windowsterminal.exe"))
}

/// 守門：算出「這次允許結束的 pid」。只含已確認的 root、它的後代（子先孫後）、以及（若有）它的直接父殼 `host`。
/// 永遠不含自己（ASN）、自己的祖先、pid 0／4，也不含其他同輩程序。
pub(crate) fn kill_set(table: &[Proc], root: u32, host: Option<u32>, own: u32) -> Vec<u32> {
    kill_set_with(table, root, host, own, &|_| None)
}

/// 同 `kill_set`，多一份建立時間：Windows 的程序表在父程序結束後不會清掉子程序的 ppid，舊 pid 被重用時，
/// 舊父親的孤兒會被誤當成新程序的後代。所以兩邊建立時間都查得到、而子程序比父程序早建立時，就不算後代（連同它底下的）。
/// 任何一邊查不到就維持原樣（只在能確認時才排除，不會因此多殺）。
pub(crate) fn kill_set_with(table: &[Proc], root: u32, host: Option<u32>, own: u32, started: &dyn Fn(u32) -> Option<u64>) -> Vec<u32> {
    let mut forbidden: HashSet<u32> = ancestors(table, own).into_iter().collect();
    forbidden.insert(own);
    forbidden.insert(0);
    forbidden.insert(4);
    if forbidden.contains(&root) {
        return Vec::new();
    }
    // 後代：廣度走訪，之後反過來（葉先）
    let mut order = vec![root];
    let mut idx = 0;
    while idx < order.len() {
        let cur = order[idx];
        for p in table.iter().filter(|p| p.ppid == cur && p.pid != cur) {
            if matches!((started(p.pid), started(cur)), (Some(c), Some(par)) if c < par) {
                continue; // 比父程序還早建立：是舊 pid 的孤兒，不是後代
            }
            if !order.contains(&p.pid) {
                order.push(p.pid);
            }
        }
        idx += 1;
    }
    order.reverse();
    let mut out: Vec<u32> = order.into_iter().filter(|p| !forbidden.contains(p)).collect();
    if let Some(h) = host {
        // 父殼只在真的是 root 的直接父親時才算
        if parent_of(table, root).map(|p| p.pid) == Some(h) && !forbidden.contains(&h) {
            out.push(h);
        }
    }
    out
}

// ---------------------------------------------------------------- 作業系統介面

pub(crate) trait Os {
    fn cmdline(&self, pid: u32) -> Option<String>;
    /// 程序目前的工作資料夾（只讀；讀不到＝None）。預設讀不到，現有的假 Os 不用改
    fn cwd(&self, _pid: u32) -> Option<String> {
        None
    }
    fn processes(&self) -> Vec<Proc>;
    fn alive(&self, pid: u32) -> bool;
    /// 程序的建立時間（Unix 毫秒），拿來分辨 pid 是不是被別的程序重用；查不到＝None（當同一個程序）
    fn started_ms(&self, _pid: u32) -> Option<u64> {
        None
    }
    /// 程序目前的工作集大小（位元組，只讀；工作管理員用）。查不到＝None。預設查不到，現有的假 Os 不用改
    fn memory_bytes(&self, _pid: u32) -> Option<u64> {
        None
    }
    /// 對該 pid 的主控台視窗送關閉訊息；有送出才回 true
    fn close_window(&self, pid: u32) -> bool;
    /// ASN 自己開的 WezTerm（對照表裡的）：（GUI 程序編號, 開的時候量到的建立時間）。預設沒有，現有的假 Os 不用改
    fn own_wez(&self) -> Vec<(u32, u64)> {
        Vec::new()
    }
    /// 收掉 ASN 自己開的某個 WezTerm GUI（裡面會再核對一次建立時間，對不上就不動）
    fn stop_wez(&self, _gui_pid: u32) -> Result<(), String> {
        Err("這台沒有 ASN 自帶的終端".into())
    }
    /// B2c：這個程序所在的共用終端服務（mux）裡的夥伴窗格，回對照表的終端編號。預設沒有，現有的假 Os 不用改
    fn mux_session_of(&self, _pid: u32) -> Option<String> {
        None
    }
    /// B2c：關共用 mux 裡的夥伴窗格（只關那個窗格＋收掉看它的 GUI，絕不動 mux 程序）
    fn stop_mux_session(&self, _id: &str) -> Result<(), String> {
        Err("這台沒有 ASN 的共用終端服務".into())
    }
    fn note_closing(&self, _id: &str, _on: bool) {}
    fn terminate(&self, pid: u32) -> Result<(), String>;
    fn own_pid(&self) -> u32 {
        std::process::id()
    }
    fn sleep(&self, ms: u64) {
        std::thread::sleep(Duration::from_millis(ms));
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Timing {
    pub close_grace_ms: u64,
    pub gone_wait_ms: u64,
    pub appear_wait_ms: u64,
    pub poll_ms: u64,
}

impl Timing {
    pub(crate) fn real() -> Self {
        Timing { close_grace_ms: 4000, gone_wait_ms: 6000, appear_wait_ms: 45000, poll_ms: 300 }
    }
}

pub(crate) fn wait_until(os: &dyn Os, total_ms: u64, poll_ms: u64, mut cond: impl FnMut() -> bool) -> bool {
    let t0 = Instant::now();
    loop {
        if cond() {
            return true;
        }
        if t0.elapsed() >= Duration::from_millis(total_ms) {
            return false;
        }
        os.sleep(poll_ms.max(1));
    }
}

// ---------------------------------------------------------------- 查詢與切換

#[derive(Deserialize)]
pub struct SwitchQueryReq {
    /// 畫面指的是哪一位夥伴（#2479）
    pub partner_id: PartnerId,
    /// 入口照代號認出的程序，或找不到的原因（見 [`SwitchQueryReq::addressed`]）；`None`＝入口沒認過，一律當找不到。不從前端收
    #[serde(skip)]
    pub window: Option<Result<u32, String>>,
}

#[derive(Deserialize)]
pub struct SwitchRunReq {
    /// 畫面指的是哪一位夥伴（#2479）
    pub partner_id: PartnerId,
    pub pid: u32,
    #[serde(rename = "sessionId")]
    pub session_id: String,
    pub model: String,
    /// 入口照代號認出的程序，或找不到的原因（見 [`SwitchRunReq::addressed`]）；`None`＝入口沒認過，一律當找不到。不從前端收
    #[serde(skip)]
    pub window: Option<Result<u32, String>>,
}

/// 入口沒認到這一位（沒有代號、橋沒在跑、目錄不認得、程序已不在）時的說法
const NO_WINDOW: &str = "找不到這個夥伴的 Claude 視窗";

/// 入口認出的程序；沒認到（含沒經過入口）一律是找不到，不退回拿名字猜
fn window_of(window: &Option<Result<u32, String>>) -> Result<u32, String> {
    match window {
        Some(Ok(pid)) => Ok(*pid),
        _ => Err(NO_WINDOW.to_string()),
    }
}

impl SwitchQueryReq {
    /// 命令入口照代號到目錄找那一位現在的程序，之後只認這個結果
    pub(crate) fn addressed(self, directory: Option<&PartnerDirectory>, started: &dyn Fn(u32) -> Option<u64>) -> Self {
        let window = Some(console::pid_of_partner(directory, &self.partner_id, started).map_err(|_| NO_WINDOW.to_string()));
        Self { window, ..self }
    }
}

impl SwitchRunReq {
    /// 收發橋的遠端操作用：視窗已經由夥伴代號找到並核對過（程序編號、對話編號），直接指定那一個程序
    pub(crate) fn of_window(partner_id: PartnerId, pid: u32, session_id: String, model: String) -> Self {
        Self { partner_id, pid, session_id, model, window: Some(Ok(pid)) }
    }

    /// 同 [`SwitchQueryReq::addressed`]
    pub(crate) fn addressed(self, directory: Option<&PartnerDirectory>, started: &dyn Fn(u32) -> Option<u64>) -> Self {
        let window = Some(console::pid_of_partner(directory, &self.partner_id, started).map_err(|_| NO_WINDOW.to_string()));
        Self { window, ..self }
    }
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SwitchQuery {
    pub ok: bool,
    pub can_switch: bool,
    pub idle: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// 啟動參數裡的 --model；None＝沒指定（前端顯示「預設」）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// true＝這是使用者自己開的視窗（不是 ASN 開的承載視窗）：重開會在新視窗／新分頁，原本的終端機分頁會留下空的命令列
    pub own_window: bool,
}

#[derive(Debug)]
pub(crate) struct Target {
    pub pid: u32,
    pub session_id: String,
    pub name: String,
    pub cwd: String,
    pub status: Option<String>,
    pub args: Vec<String>,
}

/// 把入口認出的程序（`pid`）對到一個活著的 Claude 工作階段，並讀出它的啟動參數。
/// `want_sid`＝切換時前端帶來的對話編號：對不上就拒絕（對話在查詢之後換過了）；查詢時沒有
pub(crate) fn resolve(os: &dyn Os, dir: impl Into<crate::claude_dirs::Dirs>, pid: u32, want_sid: Option<&str>) -> Result<Target, String> {
    let dir: crate::claude_dirs::Dirs = dir.into();
    let sessions = console::read_sessions(&dir);
    let found = sessions.iter().find(|s| s.get("pid").and_then(Value::as_u64) == Some(u64::from(pid)));
    let s: &Value = match want_sid {
        Some(sid) => {
            let s = found.ok_or_else(|| "找不到這個視窗的工作階段記錄（可能已經關了）".to_string())?;
            if s.get("sessionId").and_then(Value::as_str) != Some(sid) {
                return Err("這個視窗的對話已經換了，請重新操作".into());
            }
            s
        }
        None => found.filter(|_| os.alive(pid)).ok_or_else(|| NO_WINDOW.to_string())?,
    };
    // 沿用的舊記錄（資料夾讀不開）：對話可能早就換了，不照它關或重開（asn#3061）
    if s.get(crate::claude_dirs::STALE).is_some() {
        return Err("暫時讀不到這個視窗的資料（持續如此請到那台電腦檢查）".into());
    }
    let pid = u32::try_from(s.get("pid").and_then(Value::as_u64).unwrap_or(0)).unwrap_or(0);
    if pid == 0 || pid == os.own_pid() {
        return Err("不能對自己或無效的程序操作".into());
    }
    if s.get("kind").and_then(Value::as_str).map(|k| k != "interactive").unwrap_or(false) {
        return Err("這不是互動式的 Claude 視窗".into());
    }
    if !os.alive(pid) {
        return Err("這個視窗已經關了".into());
    }
    let session_id = s.get("sessionId").and_then(Value::as_str).unwrap_or("").to_string();
    if session_id.is_empty() {
        return Err("讀不到這個視窗的對話資料，沒辦法接著聊".into());
    }
    let sname = s.get("name").and_then(Value::as_str).unwrap_or("").to_string();
    let cwd = s.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
    let line = os.cmdline(pid).ok_or_else(|| "讀不到這個視窗的啟動參數".to_string())?;
    let args = parse_cmdline(&line);
    if !looks_like_claude(&args) {
        return Err("這個程序看起來不是 Claude，不處理".into());
    }
    Ok(Target {
        pid,
        session_id,
        name: sname,
        cwd,
        status: s.get("status").and_then(Value::as_str).map(str::to_string),
        args,
    })
}

pub(crate) fn query_with(os: &dyn Os, dir: impl Into<crate::claude_dirs::Dirs>, req: &SwitchQueryReq) -> SwitchQuery {
    let dir: crate::claude_dirs::Dirs = dir.into();
    match window_of(&req.window).and_then(|pid| resolve(os, &dir, pid, None)) {
        Err(e) => SwitchQuery { ok: true, can_switch: false, reason: Some(e), ..Default::default() },
        Ok(t) => {
            let idle = is_idle(t.status.as_deref());
            SwitchQuery {
                ok: true,
                can_switch: true,
                idle,
                reason: if idle { None } else { Some("對話進行中，等它閒置再切換".into()) },
                pid: Some(t.pid),
                session_id: Some(t.session_id.clone()),
                cwd: Some(t.cwd.clone()),
                status: t.status.clone(),
                model: current_model(&t.args),
                own_window: !opened_by_asn(os, &os.processes(), t.pid),
            }
        }
    }
}

/// ASN 自帶終端的 GUI 程序名
pub(crate) const WEZ_GUI: &str = "wezterm-gui.exe";

/// 0.2.0「ASN 開的」（設計 1.2）：這個程序往上 8 層內找到的 wezterm-gui 在對照表裡、而且現在的建立時間和開的時候量到的一樣，回那個 GUI。
/// 不在表上、查不到建立時間、建立時間不同（編號被別的程序拿去用了）一律 None＝不是 ASN 開的
pub(crate) fn asn_wez_of(os: &dyn Os, table: &[Proc], pid: u32) -> Option<u32> {
    let gui = ancestors(table, pid).into_iter().take(8).find(|a| table.iter().any(|p| p.pid == *a && p.name == WEZ_GUI))?;
    let (_, was) = os.own_wez().into_iter().find(|(g, _)| *g == gui)?;
    (os.started_ms(gui) == Some(was)).then_some(gui)
}

/// 共用終端服務（B2）的程序名
pub(crate) const MUX_SERVER: &str = "wezterm-mux-server.exe";
pub(crate) const MUX_SERVER_COMM: &str = "wezterm-mux-ser";

pub(crate) fn is_mux_server(exe: &str) -> bool {
    exe == MUX_SERVER || exe == "wezterm-mux-server" || exe == MUX_SERVER_COMM
}

/// B2c：這個程序往上 8 層內的 wezterm-mux-server（編號, 現在的建立時間）；查不到建立時間＝None。
/// 這只說「它在某個 mux 底下」；是不是 ASN 開窗格時記的那個 mux，由呼叫端拿對照表記的編號＋建立時間核對（stuck_resume 的 `anchored`）
pub(crate) fn mux_ancestor(table: &[Proc], pid: u32, started: &dyn Fn(u32) -> Option<u64>) -> Option<(u32, u64)> {
    let mux = ancestors(table, pid).into_iter().take(8).find(|a| table.iter().any(|p| p.pid == *a && is_mux_server(&p.name)))?;
    Some((mux, started(mux)?))
}

/// WezTerm 每個窗格的虛擬主控台宿主（不算「別的程序」）
const WEZ_PANE_HOSTS: &[&str] = &["openconsole.exe", "conhost.exe"];

/// 收 GUI 之前的檢查（asn真 審 #573）：這個 GUI 底下除了剛結束的那棵（ended）與窗格宿主之外，還有沒有活著的程序
/// （使用者自己在那扇 WezTerm 多開的分頁、別的殼）。有就不收
pub(crate) fn wez_has_others(os: &dyn Os, gui: u32, ended: &[u32]) -> bool {
    let table = os.processes();
    let mut order = vec![gui];
    let mut idx = 0;
    while idx < order.len() {
        let cur = order[idx];
        for c in table.iter().filter(|p| p.ppid == cur && p.pid != cur) {
            if !order.contains(&c.pid) {
                order.push(c.pid);
            }
        }
        idx += 1;
    }
    table.iter().filter(|p| order[1..].contains(&p.pid)).any(|p| !ended.contains(&p.pid) && !WEZ_PANE_HOSTS.contains(&p.name.as_str()) && os.alive(p.pid))
}

/// 這個視窗是不是 ASN 開的：自帶終端（對照表＋建立時間）、共用終端服務（mux）裡 ASN 開的窗格（B2c，對照表核對），
/// 或舊式主控台的承載 PowerShell（過渡期保留，第三節）。ASN 開的關閉時整個收掉，不會留下終端機分頁
pub(crate) fn opened_by_asn(os: &dyn Os, table: &[Proc], pid: u32) -> bool {
    asn_wez_of(os, table, pid).is_some() || asn_host_of(os, table, pid).is_some() || os.mux_session_of(pid).is_some()
}

/// 舊式（0.1.x 原生主控台）：這個 Claude 的直接父殼若是 ASN 自己開視窗用的承載 PowerShell，回傳它的 pid；其他視窗回 None。
/// 0.2.0 起新開的視窗在自帶終端裡（見 asn_wez_of），這個只為了認得升級前開的舊視窗，第 4 階段之後才拿掉
pub(crate) fn asn_host_of(os: &dyn Os, table: &[Proc], pid: u32) -> Option<u32> {
    parent_of(table, pid).filter(|p| (p.name == "powershell.exe" || p.name == "pwsh.exe") && os.cmdline(p.pid).map(|l| is_asn_host_cmdline(&l)).unwrap_or(false)).map(|p| p.pid)
}

/// 照原參數重開所需的資料
pub(crate) struct Plan {
    pub name: String,
    pub cwd: PathBuf,
    /// 含程式本身
    pub argv: Vec<String>,
    /// 原本在 Windows Terminal 分頁裡（只做記錄：重開一律走 local::start_window，0.2.0 起是自帶的 WezTerm）
    #[allow(dead_code)]
    pub in_wt: bool,
}

pub(crate) fn fail(stage: &str, reason: impl Into<String>, manual: &str, closed: bool) -> Value {
    json!({ "ok": false, "stage": stage, "reason": reason.into(), "manual": manual, "closed": closed })
}

/// 關掉一個已確認的視窗：（polite 時）先送關閉訊息等幾秒；沒走就只強制結束 `allowed`（kill_set 算出來的）內的 pid；
/// 承載殼（host）還在才補一刀；最後確認目標 pid 真的消失。回 Err(中文原因)。
/// `polite=false`：不送關閉訊息，直接結束清單內的 pid（使用者自己開的視窗：關閉訊息會把使用者的終端機一起關掉）。
/// ASN 自帶終端裡的視窗（設計 1.3）：沒有承載殼，一律不送關閉訊息；先結束 claude 那棵（allowed），確認消失後再收掉那個 GUI
/// （stop_wez 會核對建立時間，對不上就不動；收不掉只記 log，claude 已經結束，視窗停在最後的畫面）。
pub(crate) fn close_session(os: &dyn Os, t: &Timing, target_pid: u32, allowed: &[u32], host: Option<u32>, polite: bool) -> Result<(), String> {
    // 要在結束之前找：claude 一結束，程序表就找不到它往上的 GUI 了
    let wez = asn_wez_of(os, &os.processes(), target_pid);
    // B2c：開在共用 mux 裡的（沒有自己的 GUI）：結束後改關它的窗格。mux 是 claude 的祖先，kill_set 本來就不會動它
    let mux_sess = if wez.is_none() { os.mux_session_of(target_pid) } else { None };
    if let Some(id) = &mux_sess {
        os.note_closing(id, true);
    }
    let polite = polite && wez.is_none();
    let sent = polite && os.close_window(target_pid);
    if sent && wait_until(os, t.close_grace_ms, t.poll_ms, || !os.alive(target_pid)) {
        // 視窗關了，連同承載的殼一起走；殼若還在才補一刀
    } else {
        for pid in allowed {
            if *pid != target_pid || os.alive(*pid) {
                if let Err(e) = os.terminate(*pid) {
                    if os.alive(*pid) {
                        clear_closing(os, &mux_sess);
                        return Err(format!("結束程序失敗：{e}"));
                    }
                }
            }
        }
    }
    if let Some(h) = host {
        if os.alive(h) && allowed.contains(&h) {
            let _ = os.terminate(h);
        }
    }
    if !wait_until(os, t.gone_wait_ms, t.poll_ms, || !os.alive(target_pid)) {
        clear_closing(os, &mux_sess);
        return Err("原視窗沒有關掉".into());
    }
    if let Some(gui) = wez {
        if wez_has_others(os, gui, allowed) {
            elog!("關夥伴視窗：程式已結束；自帶終端的視窗（{gui}）裡還有別的程序，不收");
        } else if let Err(e) = os.stop_wez(gui) {
            elog!("關夥伴視窗：程式已結束，但收不掉自帶終端的視窗（{gui}）：{e}");
        }
    }
    if let Some(id) = mux_sess {
        if let Err(e) = os.stop_mux_session(&id) {
            elog!("關夥伴視窗：程式已結束，但關不掉共用終端裡的窗格（{id}）：{e}");
        }
    }
    Ok(())
}

fn clear_closing(os: &dyn Os, row: &Option<String>) {
    if let Some(id) = row {
        os.note_closing(id, false);
    }
}

/// 照 `argv` 重開所需的資料：工作資料夾要真的存在。`in_wt`＝原本在 Windows Terminal 分頁裡
pub(crate) fn plan_for(target: &Target, name: &str, argv: Vec<String>, in_wt: bool) -> Result<Plan, String> {
    // `name`＝重開後要用的視窗名：改名流程是使用者打的新名字，沒有代號可用（見 partner_ops 的 rename）
    let cwd = PathBuf::from(local::strip_verbatim_prefix(&target.cwd));
    if target.cwd.is_empty() || !cwd.is_dir() {
        return Err(format!("工作資料夾不存在：{}", target.cwd));
    }
    Ok(Plan { name: name.to_string(), cwd, argv, in_wt })
}

pub(crate) const NEVER_TALKED_MODEL: &str = "這位夥伴還沒講過話，沒有對話可以接著開，模型沒換；講一句話之後再切換";

pub(crate) fn run_with(os: &dyn Os, dir: impl Into<crate::claude_dirs::Dirs>, req: &SwitchRunReq, launch: &dyn Fn(&Plan) -> Result<(), String>, t: &Timing) -> Value {
    run_with_plugin(os, dir, req, &|_| None, launch, t)
}

pub(crate) type PluginSwitch = dyn Fn(&Target) -> Option<Value> + Send + Sync;

pub(crate) fn run_with_plugin(os: &dyn Os, dir: impl Into<crate::claude_dirs::Dirs>, req: &SwitchRunReq, plugin: &dyn Fn(&Target) -> Option<Value>, launch: &dyn Fn(&Plan) -> Result<(), String>, t: &Timing) -> Value {
    let dir: crate::claude_dirs::Dirs = dir.into();
    if !valid_model(&req.model) {
        return fail("check", "模型名稱不合法", "", false);
    }
    // 1. 重新確認目標（不信任前端、也不信任先前的查詢結果）：入口照代號認出的程序要和前端帶來的程序編號是同一個，
    // 對不上＝這一位在查詢之後換了視窗，不碰
    match window_of(&req.window) {
        Ok(pid) if pid == req.pid => {}
        Ok(_) => return fail("check", "這個夥伴的視窗已經換了，請重新操作", "", false),
        Err(e) => return fail("check", e, "", false),
    }
    let confirm = || match resolve(os, &dir, req.pid, Some(&req.session_id)) {
        Ok(t) if is_idle(t.status.as_deref()) => Ok(t),
        Ok(_) => Err(fail("check", "對話進行中，等它閒置再切換", "", false)),
        Err(e) => Err(fail("check", e, "", false)),
    };
    let target = match confirm() {
        Ok(t) => t,
        Err(v) => return v,
    };
    if let Some(done) = plugin(&target) {
        return done;
    }
    let target = match confirm() {
        Ok(t) => t,
        Err(v) => return v,
    };
    let cwd = PathBuf::from(local::strip_verbatim_prefix(&target.cwd));
    if target.cwd.is_empty() || !cwd.is_dir() {
        return fail("check", format!("工作資料夾不存在：{}", target.cwd), "", false);
    }
    // 入口檢查：視窗現在的名字不合規則就不重開（不放名字原文，原因寫 log）
    if !crate::bridge::name_gate::is_compliant(&target.name) {
        elog!("[換模型] 視窗名字不合規則，不重開：對話 {}", target.session_id);
        return fail("check", super::resume_name::NAME_RULE_TEXT, "", false);
    }
    if !super::resume::has_transcript(dir.sibling("projects"), &target.session_id, None) {
        return fail("check", NEVER_TALKED_MODEL, "", false);
    }
    let argv = rewrite_args(&target.args, &target.session_id, &target.name, &req.model);
    let manual = manual_command(&cwd.to_string_lossy(), &argv);
    let table = os.processes();
    let in_wt = in_windows_terminal(&table, target.pid);
    let host = asn_host_of(os, &table, target.pid);
    let allowed = kill_set_with(&table, target.pid, host, os.own_pid(), &|p| os.started_ms(p));
    if !allowed.contains(&target.pid) {
        return fail("check", "守門：這個程序不允許結束", &manual, false);
    }
    // 重開之前就在的工作階段（不論叫什麼）：新對話要是這之外的程序，同名的舊視窗不會被誤認成新的
    let old_pids: HashSet<u32> = console::read_sessions(&dir).iter().filter_map(|s| s.get("pid").and_then(Value::as_u64).map(|p| p as u32)).collect();

    // 2. 優雅關閉：先送關閉訊息給主控台視窗，等幾秒；沒走就只強制結束允許清單內的 pid
    // 使用者自己開的視窗（沒有 ASN 承載殼）不送關閉訊息，只結束 claude 與子孫，留下他的終端機；ASN 開的才先送（與 partner_ops、codex_ops 一致）
    if let Err(reason) = close_session(os, t, target.pid, &allowed, host, host.is_some()) {
        return fail("close", reason, &manual, false);
    }

    // 3. 重開
    let plan = Plan { name: target.name.clone(), cwd, argv, in_wt };
    if let Err(e) = launch(&plan) {
        return fail("launch", format!("原視窗已關閉，但重開失敗：{e}"), &manual, true);
    }

    // 4. 確認新工作階段出現（名字相同、不是舊 pid、程序活著）
    let mut found: Option<(u32, String)> = None;
    let ok = wait_until(os, t.appear_wait_ms, t.poll_ms, || {
        let sessions = console::read_sessions(&dir);
        let key = if target.name.is_empty() { None } else { Some(target.name.as_str()) };
        let pid = match key {
            Some(n) => console::pick_session_pid(&sessions, n, |p| !old_pids.contains(&p) && os.alive(p)),
            None => sessions
                .iter()
                .filter(|s| s.get("cwd").and_then(Value::as_str) == Some(target.cwd.as_str()))
                .filter_map(|s| s.get("pid").and_then(Value::as_u64).map(|p| p as u32))
                .find(|p| !old_pids.contains(p) && os.alive(*p)),
        };
        if let Some(p) = pid {
            let sid = sessions.iter().find(|s| s.get("pid").and_then(Value::as_u64) == Some(p as u64)).and_then(|s| s.get("sessionId").and_then(Value::as_str)).unwrap_or("").to_string();
            found = Some((p, sid));
            true
        } else {
            false
        }
    });
    match (ok, found) {
        (true, Some((pid, sid))) => json!({ "ok": true, "newPid": pid, "sessionId": sid, "model": req.model, "manual": manual }),
        _ => fail("verify", "原視窗已關閉、新視窗已送出，但一直沒看到同名的新對話出現", &manual, true),
    }
}

// ---------------------------------------------------------------- 真實環境

pub fn model_switch_query(req: SwitchQueryReq) -> Result<Value, String> {
    Ok(json!(query_with(&RealOs, crate::claude_dirs::session_dirs(), &req)))
}

pub fn model_switch_run(req: SwitchRunReq, plugin: &PluginSwitch) -> Result<Value, String> {
    Ok(run_with_plugin(&RealOs, crate::claude_dirs::session_dirs(), &req, plugin, &real_launch, &Timing::real()))
}

pub(crate) fn real_launch(plan: &Plan) -> Result<(), String> {
    local::start_window_relaunch(&plan.name, &plan.argv[0], &plan.argv[1..], &plan.cwd).map(|_| ())
}

pub(crate) struct RealOs;

#[cfg(windows)]
impl Os for RealOs {
    fn cmdline(&self, pid: u32) -> Option<String> {
        winapi::cmdline_of(pid)
    }
    fn cwd(&self, pid: u32) -> Option<String> {
        winapi::cwd_of(pid)
    }
    fn processes(&self) -> Vec<Proc> {
        winapi::process_table()
    }
    fn alive(&self, pid: u32) -> bool {
        console::win::pid_alive(pid)
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        crate::heartbeat::process_started_ms(pid)
    }
    fn memory_bytes(&self, pid: u32) -> Option<u64> {
        winapi::working_set_of(pid)
    }
    fn close_window(&self, pid: u32) -> bool {
        winapi::post_close(pid)
    }
    fn own_wez(&self) -> Vec<(u32, u64)> {
        super::term::own_gui_windows()
    }
    fn stop_wez(&self, gui_pid: u32) -> Result<(), String> {
        super::term::stop_own_gui(gui_pid)
    }
    fn mux_session_of(&self, pid: u32) -> Option<String> {
        // 照程序認它在哪一個窗格（#2479）：不讀視窗叫什麼，也不比終端標題
        super::term::mux_row_of_process(self, pid)
    }
    fn stop_mux_session(&self, id: &str) -> Result<(), String> {
        super::term::stop_mux_partner(id)
    }
    fn note_closing(&self, id: &str, on: bool) {
        super::term::note_closing(id, on)
    }
    fn terminate(&self, pid: u32) -> Result<(), String> {
        winapi::terminate(pid)
    }
}

/// Linux 的實作在 `switch/linux_os.rs`（#2863）；macOS 等其他非 Windows 維持什麼都做不了
#[cfg(target_os = "linux")]
mod linux_os;

#[cfg(not(any(windows, target_os = "linux")))]
impl Os for RealOs {
    fn cmdline(&self, _pid: u32) -> Option<String> {
        None
    }
    fn processes(&self) -> Vec<Proc> {
        Vec::new()
    }
    fn alive(&self, _pid: u32) -> bool {
        false
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Err("僅 Windows 與 Linux 支援".into())
    }
}

#[cfg(windows)]
pub(crate) mod winapi;

// ---------------------------------------------------------------- 測試

#[cfg(test)]
mod tests;

mod cmdline;
#[allow(unused_imports)]
use self::cmdline::{first_command};
#[allow(unused_imports)]
pub(crate) use self::cmdline::{current_model, decoded_ps_command, exe_stem, is_asn_host_cmdline, is_idle, last_flag_value, looks_like_claude, manual_command, normalize_cwd, parse_cmdline, program_len, rewrite_args, rewrite_args_fresh_session, rewrite_args_named, rewrite_args_opts, valid_model, wraps_claude};
