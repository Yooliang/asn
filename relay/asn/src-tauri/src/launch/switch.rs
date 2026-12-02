//! 對話中切換模型（含使用者自己開的 Claude 視窗）：
//! 讀 `~/.claude/sessions/<pid>.json`（pid、sessionId、cwd、name、status）＋該 pid 的啟動參數（Win32 直接讀程序記憶體，
//! 不啟動 powershell／wmic），目前模型從 `--model` 判斷；切換＝結束那一個已確認的 pid，照原參數重開
//! （去掉舊的 --model／--resume／--continue／-n，加 --resume <sessionId> --model <新模型> -n <名字>），
//! 再確認舊 pid 已消失、新工作階段出現且名字相同才算成功。
//!
//! 作業系統相關動作（讀命令列、列程序、結束、送關閉訊息）都收在 `Os` 介面後面，
//! 單元測試用假的實作驗證流程與守門，真機手動測試用假主控台程式（見最下面的 #[ignore] 測試）。
use super::{console, local};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

// ---------------------------------------------------------------- 純邏輯：命令列

/// 依 Windows 的 CommandLineToArgvW 規則切開命令列（引號、反斜線連續字元、`""` 規則）。
pub(crate) fn parse_cmdline(line: &str) -> Vec<String> {
    let chars: Vec<char> = line.chars().collect();
    let n = chars.len();
    let mut out = Vec::new();
    let mut i = 0;
    // 第一個參數（程式路徑）規則較單純：有引號就取到下一個引號，否則取到空白，反斜線不當跳脫
    while i < n && (chars[i] == ' ' || chars[i] == '\t') {
        i += 1;
    }
    if i >= n {
        return out;
    }
    let mut first = String::new();
    if chars[i] == '"' {
        i += 1;
        while i < n && chars[i] != '"' {
            first.push(chars[i]);
            i += 1;
        }
        if i < n {
            i += 1;
        }
    } else {
        while i < n && chars[i] != ' ' && chars[i] != '\t' {
            first.push(chars[i]);
            i += 1;
        }
    }
    out.push(first);
    loop {
        while i < n && (chars[i] == ' ' || chars[i] == '\t') {
            i += 1;
        }
        if i >= n {
            break;
        }
        let mut arg = String::new();
        let mut in_quote = false;
        while i < n {
            let c = chars[i];
            if c == '\\' {
                let mut bs = 0;
                while i < n && chars[i] == '\\' {
                    bs += 1;
                    i += 1;
                }
                if i < n && chars[i] == '"' {
                    arg.extend(std::iter::repeat('\\').take(bs / 2));
                    if bs % 2 == 1 {
                        arg.push('"');
                        i += 1;
                    }
                    // 偶數個反斜線：引號本身留給下一輪當作開關
                } else {
                    arg.extend(std::iter::repeat('\\').take(bs));
                }
                continue;
            }
            if c == '"' {
                if in_quote && i + 1 < n && chars[i + 1] == '"' {
                    arg.push('"');
                    i += 2;
                    continue;
                }
                in_quote = !in_quote;
                i += 1;
                continue;
            }
            if !in_quote && (c == ' ' || c == '\t') {
                break;
            }
            arg.push(c);
            i += 1;
        }
        out.push(arg);
    }
    out
}

pub(crate) fn exe_stem(p: &str) -> String {
    let base = p.rsplit(['\\', '/']).next().unwrap_or(p).to_lowercase();
    base.strip_suffix(".exe").map(str::to_string).unwrap_or(base)
}

/// 程式本身佔幾個參數：`claude.exe` 是 1；`node [旗標…] cli.js` 要連腳本一起算。
pub(crate) fn program_len(args: &[String]) -> usize {
    if args.is_empty() {
        return 0;
    }
    let stem = exe_stem(&args[0]);
    if stem == "node" || stem == "bun" {
        let mut i = 1;
        while i < args.len() && args[i].starts_with('-') {
            i += 1;
        }
        return (i + 1).min(args.len());
    }
    1
}

/// 這條命令列看起來是不是 Claude Code 本體（守門：不是就不碰）。
pub(crate) fn looks_like_claude(args: &[String]) -> bool {
    let Some(first) = args.first() else { return false };
    let stem = exe_stem(first);
    if stem == "claude" {
        return true;
    }
    if stem == "node" || stem == "bun" {
        return args[1..program_len(args)].iter().any(|a| a.to_lowercase().contains("claude"));
    }
    false
}

/// 外殼包著的 Claude（#622）：`powershell`／`pwsh` 的 `-Command`（或 `-c`）、`cmd` 的 `/c`（或 `/k`）後面，第一個指令是 claude（或 claude.exe 的完整路徑）。
/// 只用來決定對照表記的種類，不改使用者的啟動設定；守門（要不要碰這個程序）仍用 [`looks_like_claude`]，不放寬。
/// `cd x; claude` 不算：第一個指令不是 claude。
pub(crate) fn wraps_claude(args: &[String]) -> bool {
    let Some(first) = args.first() else { return false };
    let flags: &[&str] = match exe_stem(first).as_str() {
        "powershell" | "pwsh" => &["-command", "-c"],
        "cmd" => &["/c", "/k"],
        _ => return false,
    };
    let Some(at) = args.iter().skip(1).position(|a| flags.contains(&a.to_lowercase().as_str())) else { return false };
    let script = args[at + 2..].join(" ");
    first_command(&script).is_some_and(|c| exe_stem(&c) == "claude")
}

/// 一段指令字串的第一個指令：略過開頭的呼叫符號 `&`，引號包住的整段算一個（路徑可含空白），沒引號的到空白或分號為止
fn first_command(script: &str) -> Option<String> {
    let t = script.trim_start().trim_start_matches('&').trim_start();
    let mut chars = t.chars();
    let first = chars.next()?;
    if first == '"' || first == '\'' {
        let rest: String = chars.collect();
        return rest.find(first).map(|i| rest[..i].to_string()).filter(|c| !c.is_empty());
    }
    let end = t.find(|c: char| c.is_whitespace() || c == ';').unwrap_or(t.len());
    Some(t[..end].to_string()).filter(|c| !c.is_empty())
}

/// 目前模型：最後一個 `--model <值>` 或 `--model=<值>`；沒有就是 None（顯示「預設」）。
pub(crate) fn current_model(args: &[String]) -> Option<String> {
    let rest = &args[program_len(args).min(args.len())..];
    let mut found = None;
    let mut i = 0;
    while i < rest.len() {
        let a = &rest[i];
        if a == "--" {
            break;
        }
        if a == "--model" {
            if let Some(v) = rest.get(i + 1) {
                found = Some(v.clone());
                i += 2;
                continue;
            }
        } else if let Some(v) = a.strip_prefix("--model=") {
            found = Some(v.to_string());
        }
        i += 1;
    }
    found.filter(|m| !m.is_empty())
}

/// 模型名稱可接受的字元（別名如 opus、完整名稱如 claude-opus-4-5、帶 [1m] 之類後綴）。
pub(crate) fn valid_model(m: &str) -> bool {
    !m.is_empty()
        && m.chars().count() <= 64
        && !m.starts_with('-')
        && m.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '[' | ']' | '-' | '/'))
}

/// 照原參數重開用的新參數（含程式本身）：去掉舊的 --model／--resume／-r／--continue／-c／-n／--name／
/// --session-id／--fork-session，在程式後面插入 `-n <名字> --resume <sessionId> --model <新模型>`；其餘參數原樣保留。
/// 名字是空的就不加 -n（也不把舊的 -n 帶回來，因為舊的 -n 可能已被 /rename 改掉）。
pub(crate) fn rewrite_args(args: &[String], session_id: &str, name: &str, model: &str) -> Vec<String> {
    rewrite_args_opts(args, Some(session_id), name, Some(model), None)
}

/// `rewrite_args` 的通用版（遠端管理夥伴視窗用）：session_id＝None 不接續（開新對話）；model＝None 不指定模型；
/// prompt＝Some 時，原本 `--` 之後的內容丟掉，換成 `-- <prompt>`（第一句話）。其餘行為與 `rewrite_args` 完全相同。
pub(crate) fn rewrite_args_opts(args: &[String], session_id: Option<&str>, name: &str, model: Option<&str>, prompt: Option<&str>) -> Vec<String> {
    rewrite_args_named(args, session_id, name, true, model, prompt)
}

/// `rewrite_args_opts` 加一個開關：`pass_n`＝false 時不帶 `-n`（接回一位對話本來就有名字的夥伴，見 launch/resume_name.rs，#2493）。
/// 舊命令列的 `--remote-control <值>` 也一併換成目前的名字（值是開窗當時的名字，改名後就是舊名）；名字是空的就原樣不動。
/// 這是唯一拼 `-n` 的地方（接回路徑另有 resume_name::apply_to_args 只做「換值或拿掉」，不從存檔名新增）
pub(crate) fn rewrite_args_named(args: &[String], session_id: Option<&str>, name: &str, pass_n: bool, model: Option<&str>, prompt: Option<&str>) -> Vec<String> {
    let plen = program_len(args).min(args.len());
    let rest = &args[plen..];
    // 保險層：名字不合規則就不帶 -n（入口另有檢查，這裡擋住漏網的呼叫）
    let name_ok = name.is_empty() || crate::bridge::name_gate::is_compliant(name);
    if !name_ok {
        elog!("[重組參數] 名字不合規則，不帶 -n，--remote-control 保留舊值");
    }
    let pass_n = pass_n && name_ok;
    let mut kept: Vec<String> = Vec::new();
    let mut i = 0;
    while i < rest.len() {
        let a = rest[i].as_str();
        if a == "--" {
            kept.extend(rest[i..].iter().cloned());
            break;
        }
        // 名字不合規則就不放進 --remote-control（保留舊值）
        if !name.is_empty() && crate::bridge::name_gate::is_compliant(name) {
            // 位置不動，只把值換成目前的名字
            if a == "--remote-control" {
                kept.extend(["--remote-control".to_string(), name.to_string()]);
                i += if rest.get(i + 1).is_some_and(|v| !v.starts_with('-')) { 2 } else { 1 };
                continue;
            }
            if a.starts_with("--remote-control=") {
                kept.extend(["--remote-control".to_string(), name.to_string()]);
                i += 1;
                continue;
            }
        }
        match a {
            "--model" | "-n" | "--name" | "--session-id" => {
                i += if i + 1 < rest.len() { 2 } else { 1 };
                continue;
            }
            "--resume" | "-r" => {
                i += 1;
                if i < rest.len() && !rest[i].starts_with('-') {
                    i += 1;
                }
                continue;
            }
            "--continue" | "-c" | "--fork-session" => {
                i += 1;
                continue;
            }
            _ => {}
        }
        if a.starts_with("--model=") || a.starts_with("--name=") || a.starts_with("--resume=") || a.starts_with("--session-id=") {
            i += 1;
            continue;
        }
        kept.push(rest[i].clone());
        i += 1;
    }
    let mut out: Vec<String> = args[..plen].to_vec();
    if !name.is_empty() && pass_n {
        out.push("-n".into());
        out.push(name.into());
    }
    if let Some(sid) = session_id {
        out.push("--resume".into());
        out.push(sid.into());
    }
    if let Some(m) = model {
        out.push("--model".into());
        out.push(m.into());
    }
    if let Some(p) = prompt {
        if let Some(i) = kept.iter().position(|a| a == "--") {
            kept.truncate(i);
        }
        kept.push("--".into());
        kept.push(p.into());
    }
    out.extend(kept);
    out
}

/// 閒置判斷：只有工作階段記錄的 status 明確是 idle 才算（缺欄位、busy、waiting 一律不算）。
pub(crate) fn is_idle(status: Option<&str>) -> bool {
    status.map(|s| s.trim().eq_ignore_ascii_case("idle")).unwrap_or(false)
}

/// 工作資料夾正規化：去掉 Windows 的 \\?\ 前綴與尾端斜線（磁碟根目錄 C:\ 保留）。比對用，不改大小寫
pub(crate) fn normalize_cwd(p: &str) -> String {
    let t = p.trim().trim_start_matches(r"\\?\");
    let trimmed = t.trim_end_matches(['\\', '/']);
    // 只剩磁碟機代號（C:）＝根目錄，補回一條斜線
    if trimmed.len() == 2 && trimmed.ends_with(':') {
        return format!("{trimmed}\\");
    }
    trimmed.to_string()
}

/// 可複製的手動重開指令（PowerShell）：不依賴我們自己，使用者貼進終端機就能接續對話。
pub(crate) fn manual_command(cwd: &str, argv: &[String]) -> String {
    let call = argv.iter().enumerate().map(|(i, a)| if i == 0 { format!("& {}", local::ps_quote(a)) } else { local::ps_quote(a) }).collect::<Vec<_>>().join(" ");
    format!("Set-Location -LiteralPath {}; {}", local::ps_quote(cwd), call)
}

/// 命令列裡 `-EncodedCommand` 帶的 PowerShell 腳本原文；沒有這個參數、解不開＝None
pub(crate) fn decoded_ps_command(line: &str) -> Option<String> {
    let args = parse_cmdline(line);
    let i = args.iter().position(|a| a.eq_ignore_ascii_case("-EncodedCommand"))?;
    let enc = args.get(i + 1)?;
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(enc).ok()?;
    let u: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16(&u).ok()
}

/// 這條命令列是不是 ASN 自己開視窗時用的承載 PowerShell（-NoExit -EncodedCommand，腳本裡有結束提示）。
pub(crate) fn is_asn_host_cmdline(line: &str) -> bool {
    decoded_ps_command(line).is_some_and(|s| s.contains("[ASN] 程式已結束"))
}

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
    pub name: String,
}

#[derive(Deserialize)]
pub struct SwitchRunReq {
    pub name: String,
    pub pid: u32,
    #[serde(rename = "sessionId")]
    pub session_id: String,
    pub model: String,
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

/// 把「這個名字（或這個 pid）」對到一個活著的 Claude 工作階段，並讀出它的啟動參數。
pub(crate) fn resolve(os: &dyn Os, dir: &Path, name: &str, want: Option<(u32, &str)>) -> Result<Target, String> {
    let sessions = console::read_sessions(dir);
    let s: &Value = match want {
        Some((pid, sid)) => {
            let s = sessions
                .iter()
                .find(|s| s.get("pid").and_then(Value::as_u64) == Some(pid as u64))
                .ok_or_else(|| "找不到這個視窗的工作階段記錄（可能已經關了）".to_string())?;
            if s.get("sessionId").and_then(Value::as_str) != Some(sid) {
                return Err("這個視窗的對話已經換了（工作階段編號不符），請重新操作".into());
            }
            s
        }
        None => {
            let pid = console::pick_session_pid(&sessions, name, |p| os.alive(p)).ok_or_else(|| "找不到這個夥伴的 Claude 視窗".to_string())?;
            sessions.iter().find(|s| s.get("pid").and_then(Value::as_u64) == Some(pid as u64)).ok_or_else(|| "找不到這個夥伴的 Claude 視窗".to_string())?
        }
    };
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
        return Err("工作階段記錄沒有編號，無法接續對話".into());
    }
    let sname = s.get("name").and_then(Value::as_str).unwrap_or("").to_string();
    if want.is_some() && !name.is_empty() && !sname.is_empty() && sname != name {
        return Err("這個視窗的名字已經不同，請重新操作".into());
    }
    let cwd = s.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
    let line = os.cmdline(pid).ok_or_else(|| "讀不到這個視窗的啟動參數".to_string())?;
    let args = parse_cmdline(&line);
    if !looks_like_claude(&args) {
        return Err("這個程序看起來不是 Claude，不處理".into());
    }
    Ok(Target {
        pid,
        session_id,
        name: if sname.is_empty() { name.to_string() } else { sname },
        cwd,
        status: s.get("status").and_then(Value::as_str).map(str::to_string),
        args,
    })
}

pub(crate) fn query_with(os: &dyn Os, dir: &Path, req: &SwitchQueryReq) -> SwitchQuery {
    if req.name.trim().is_empty() {
        return SwitchQuery { ok: false, reason: Some("缺少名字".into()), ..Default::default() };
    }
    match resolve(os, dir, &req.name, None) {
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

/// B2c：這個程序往上 8 層內的 wezterm-mux-server（編號, 現在的建立時間）；查不到建立時間＝None。
/// 這只說「它在某個 mux 底下」；是不是 ASN 開窗格時記的那個 mux，由呼叫端拿對照表記的編號＋建立時間核對（stuck_resume 的 `anchored`）
pub(crate) fn mux_ancestor(table: &[Proc], pid: u32, started: &dyn Fn(u32) -> Option<u64>) -> Option<(u32, u64)> {
    let mux = ancestors(table, pid).into_iter().take(8).find(|a| table.iter().any(|p| p.pid == *a && p.name == MUX_SERVER))?;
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
    let polite = polite && wez.is_none();
    let sent = polite && os.close_window(target_pid);
    if sent && wait_until(os, t.close_grace_ms, t.poll_ms, || !os.alive(target_pid)) {
        // 視窗關了，連同承載的殼一起走；殼若還在才補一刀
    } else {
        for pid in allowed {
            if *pid != target_pid || os.alive(*pid) {
                if let Err(e) = os.terminate(*pid) {
                    if os.alive(*pid) {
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

/// 照 `argv` 重開所需的資料：工作資料夾要真的存在。`in_wt`＝原本在 Windows Terminal 分頁裡
pub(crate) fn plan_for(target: &Target, name: &str, argv: Vec<String>, in_wt: bool) -> Result<Plan, String> {
    let cwd = PathBuf::from(local::strip_verbatim_prefix(&target.cwd));
    if target.cwd.is_empty() || !cwd.is_dir() {
        return Err(format!("工作資料夾不存在：{}", target.cwd));
    }
    Ok(Plan { name: name.to_string(), cwd, argv, in_wt })
}

pub(crate) fn run_with(os: &dyn Os, dir: &Path, req: &SwitchRunReq, launch: &dyn Fn(&Plan) -> Result<(), String>, t: &Timing) -> Value {
    if !valid_model(&req.model) {
        return fail("check", "模型名稱不合法", "", false);
    }
    // 1. 重新確認目標（不信任前端、也不信任先前的查詢結果）
    let target = match resolve(os, dir, &req.name, Some((req.pid, &req.session_id))) {
        Ok(t) => t,
        Err(e) => return fail("check", e, "", false),
    };
    if !is_idle(target.status.as_deref()) {
        return fail("check", "對話進行中，等它閒置再切換", "", false);
    }
    let cwd = PathBuf::from(local::strip_verbatim_prefix(&target.cwd));
    if target.cwd.is_empty() || !cwd.is_dir() {
        return fail("check", format!("工作資料夾不存在：{}", target.cwd), "", false);
    }
    // 入口檢查：視窗現在的名字不合規則就不重開（不放名字原文，原因寫 log）
    if !crate::bridge::name_gate::is_compliant(&target.name) {
        elog!("[換模型] 視窗名字不合規則，不重開：對話 {}", target.session_id);
        return fail("check", super::resume_name::NAME_RULE_TEXT, "", false);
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
    let old_pids: HashSet<u32> = console::read_sessions(dir).iter().filter(|s| s.get("name").and_then(Value::as_str) == Some(target.name.as_str())).filter_map(|s| s.get("pid").and_then(Value::as_u64).map(|p| p as u32)).collect();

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
        let sessions = console::read_sessions(dir);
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
    let Some(dir) = console::sessions_dir() else {
        return Ok(json!(SwitchQuery { ok: true, can_switch: false, reason: Some("找不到 Claude 的工作階段資料夾".into()), ..Default::default() }));
    };
    Ok(json!(query_with(&RealOs, &dir, &req)))
}

pub fn model_switch_run(req: SwitchRunReq) -> Result<Value, String> {
    let dir = console::sessions_dir().ok_or_else(|| "找不到 Claude 的工作階段資料夾".to_string())?;
    Ok(run_with(&RealOs, &dir, &req, &real_launch, &Timing::real()))
}

/// 照計畫重開：走開窗點 local::start_window（0.2.0 起先開在 ASN 自帶的 WezTerm，找不到才用原生主控台；原本在 Windows Terminal 分頁裡的也一樣）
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
    fn terminate(&self, pid: u32) -> Result<(), String> {
        winapi::terminate(pid)
    }
}

#[cfg(not(windows))]
impl Os for RealOs {
    fn cmdline(&self, _pid: u32) -> Option<String> {
        None
    }
    fn processes(&self) -> Vec<Proc> {
        Vec::new()
    }
    fn memory_bytes(&self, pid: u32) -> Option<u64> {
        // Linux：讀 /proc/<pid>/status 的 VmRSS（單位 kB）；其他平台查不到
        let text = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
        let kb: u64 = text.lines().find_map(|l| l.strip_prefix("VmRSS:"))?.split_whitespace().next()?.parse().ok()?;
        kb.checked_mul(1024)
    }
    fn alive(&self, _pid: u32) -> bool {
        false
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Err("僅 Windows 支援".into())
    }
}

#[cfg(windows)]
pub(crate) mod winapi {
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
}

// ---------------------------------------------------------------- 測試

#[cfg(test)]
mod tests;
