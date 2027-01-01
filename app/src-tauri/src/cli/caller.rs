//! 本機視窗身分：
//! 寄件／收件視窗名不能自填，由「呼叫者所在的 Claude 視窗」決定——
//! 1. 沿父行程鏈往上，第一個在 ~/.claude/sessions/<pid>.json 登記過的程序就是呼叫者所在的 claude 視窗；
//! 2. 鏈上找不到（nohup／背景化後父行程已消失）時，用 Claude Code 對 Bash 指令匯出的 CLAUDE_CODE_MESSAGING_SOCKET
//!    對上某個還活著的 session 的 messagingSocketPath。獨立啟動的程式沒有這個環境變數。
//!
//! 認出視窗之後，「這是哪一位夥伴」問橋每輪寫的目錄快照檔（程序 → 夥伴代號，見 `bridge::directory_snapshot`），不拿名字認人。
use super::env::{Env, ProcTable};
use super::{Fail, R};
use crate::bridge::directory_snapshot;
use crate::bridge::name_gate::same_name;
use crate::partner::id::PartnerId;
use crate::relay::Relay;
use serde_json::Value;
use std::path::Path;

#[derive(Debug, Clone, PartialEq)]
pub struct Caller {
    pub pid: u32,
    /// 視窗名：寄件人、收件人要送給後端的字，和給人看的字（後端目前還收名字）。認人（節流、查詢）看 `partner_id`
    pub name: String,
    /// 這個程序是哪一位夥伴：橋的目錄快照檔對得上這個程序才有。認不到（沒有檔、對不上、橋不在、無人值守的收件匣）是 None，不拿名字猜
    pub partner_id: Option<PartnerId>,
    pub is_background: bool,
}

impl Caller {
    /// 信上的收件位址指的是呼叫者自己：位址寫的是自己的代號，或自己的視窗名（寄信位址入口，位址原文可以是名字；
    /// 「同一個名字」只有 `same_name` 一份判斷）
    pub fn is_me(&self, address: &str) -> bool {
        self.partner_id.as_ref().is_some_and(|id| id.to_string() == address) || same_name(&self.name, address)
    }
}

/// Claude 視窗的呼叫者：視窗名取自 sessions 檔；夥伴代號問橋寫的目錄快照檔（讀不到、對不上就沒有代號，不猜）
fn claude_caller(env: &Env, pid: u32, s: &Value) -> Caller {
    Caller { pid, name: session_name(s), partner_id: partner_of(env, pid), is_background: false }
}

fn acp_caller(env: &Env, pid: u32) -> Option<Caller> {
    let work_dir = identity(env, false).ok()?.work_dir;
    let e = directory_snapshot::read(&work_dir, pid)?;
    if !source_confirmed(env, &e, pid) {
        return None;
    }
    let name = e.acp_sender?;
    Some(Caller { pid, name, partner_id: Some(e.partner_id), is_background: true })
}

/// 這個程序是哪一位夥伴：問橋每輪寫的目錄快照檔（`bridge::directory_snapshot`）。
/// 要全部成立才算：檔裡的程序編號就是這個程序、平台的程序建立時間可用、橋的程序還活著而且啟動時間相同、
/// 這個視窗程序的啟動時間與檔裡記的相同（程序編號被別的程式重用就對不上），而且橋的程序確實是 asn 的執行檔。
/// 任何一項缺、對不上或查不到都是 None
fn partner_of(env: &Env, pid: u32) -> Option<PartnerId> {
    let work_dir = identity(env, false).ok()?.work_dir;
    let e = directory_snapshot::read(&work_dir, pid)?;
    source_confirmed(env, &e, pid).then_some(e.partner_id)
}

fn source_confirmed(env: &Env, e: &directory_snapshot::Entry, pid: u32) -> bool {
    env.started_confirm && matches_note(env, e, pid)
}

pub(super) fn partner_for_reading(env: &Env, me: &Caller) -> Option<PartnerId> {
    let work_dir = identity(env, false).ok()?.work_dir;
    me.partner_id.clone().or_else(|| directory_snapshot::read(&work_dir, me.pid).filter(|e| matches_note(env, e, me.pid)).map(|e| e.partner_id))
}

pub(super) fn matches_note(env: &Env, e: &directory_snapshot::Entry, pid: u32) -> bool {
    e.bridge_pid != 0
        && e.bridge_started != 0
        && e.window_started != 0
        && (env.alive)(e.bridge_pid)
        && (env.is_asn)(e.bridge_pid) == Some(true)
        && (env.started)(e.bridge_pid) == Some(e.bridge_started)
        && (env.started)(pid) == Some(e.window_started)
}

#[derive(Debug, Default, Clone)]
pub struct ChainItem {
    pub pid: u32,
    pub name: String,
    /// 這個程序在 sessions 登記的視窗名（沒名字顯示「(無名)」）；沒登記＝None
    pub session: Option<String>,
}

#[derive(Debug, Default, Clone)]
pub struct Evidence {
    pub chain: Vec<ChainItem>,
    pub table_error: Option<String>,
    pub via_chain: Option<Caller>,
    pub via_env: Option<Caller>,
    pub env_socket: String,
    pub pi_stale: Option<u32>,
    pub term_refused: Option<&'static str>,
}

pub fn read_session(dirs: &crate::claude_dirs::Dirs, pid: u32) -> Option<Value> {
    crate::claude_dirs::record_of(dirs, pid, |v| v.get("pid").and_then(Value::as_u64) == Some(pid as u64)).map(|r| r.value)
}

/// 各 sessions 資料夾裡出現過的程序編號（檔名），由小到大、不重複
fn session_pids(dirs: &crate::claude_dirs::Dirs) -> std::collections::BTreeSet<u32> {
    dirs.iter()
        .flat_map(|d| std::fs::read_dir(d).into_iter().flatten().flatten())
        .filter_map(|e| e.file_name().to_str().and_then(|n| n.strip_suffix(".json")).filter(|s| s.bytes().all(|b| b.is_ascii_digit())).and_then(|s| s.parse().ok()))
        .collect()
}

/// session 檔的 pid 現在還是一個 claude 程序（pid 被別的程式用走了就不算）。
/// 和名單、喚醒共用同一條規則（見 launch::live_process::live_claude_pid），不再拿 startedAt 去猜：
/// 從舊對話接回的視窗，記錄的 startedAt 會比程序建立時間早很多
fn session_is_current(env: &Env, pid: u32) -> bool {
    (env.is_claude)(pid)
}

fn session_name(s: &Value) -> String {
    s.get("name").and_then(Value::as_str).map(|n| n.trim().to_string()).unwrap_or_default()
}

const PI_STARTED_SLACK_MS: u64 = 60 * 1000;

fn started_by(env: &Env, pid: u32, at: u64) -> Option<bool> {
    (env.started)(pid).map(|s| s <= at.saturating_add(PI_STARTED_SLACK_MS))
}

fn name_in_use_by_live_window(env: &Env, name: &str) -> bool {
    let claude = session_pids(&env.sessions_dir).into_iter().any(|pid| {
        read_session(&env.sessions_dir, pid).is_some_and(|s| same_name(&session_name(&s), name) && (env.alive)(pid) && session_is_current(env, pid))
    });
    claude || crate::bridge::engines::pi::read_windows(&env.pi_windows, crate::heartbeat::now_ms(), |p| (env.alive)(p)).iter().any(|w| same_name(&w.name, name))
}

pub(super) fn socket_session(env: &Env) -> Option<(u32, Value)> {
    let socket = env.socket.as_deref().filter(|s| !s.is_empty())?;
    session_pids(&env.sessions_dir).into_iter().find_map(|pid| {
        let s = read_session(&env.sessions_dir, pid)?;
        let here = s.get("messagingSocketPath").and_then(Value::as_str) == Some(socket) && (env.alive)(pid) && session_is_current(env, pid);
        here.then_some((pid, s))
    })
}

pub fn inspect(env: &Env) -> Evidence {
    let mut ev = Evidence { env_socket: env.socket.clone().unwrap_or_default(), ..Default::default() };
    let table: Option<ProcTable> = match (env.procs)() {
        Ok(t) => Some(t),
        Err(e) => {
            ev.table_error = Some(e);
            None
        }
    };
    if let Some(table) = &table {
        let mut pid = table.get(&env.self_pid).map(|x| x.0).unwrap_or(0);
        let mut hops = 0;
        let proc_name = |p: u32| table.get(&p).map(|x| x.1.clone()).unwrap_or_else(|| "(已結束)".into());
        let self_dir = crate::self_windows::dir_in(&env.relay_home);
        let started = env.started.clone();
        let alive = env.alive.clone();
        let now = crate::heartbeat::now_ms();
        let pis = crate::bridge::engines::pi::read_windows(&env.pi_windows, now, move |p| alive(p));
        let stale_pis = crate::bridge::engines::pi::stale_registrations(&env.pi_windows, now);
        while pid != 0 && hops < 40 {
            if let Some(e) = crate::self_windows::find_pid(&self_dir, pid, &|p| started(p)).filter(|e| !name_in_use_by_live_window(env, &e.name)) {
                ev.chain.push(ChainItem { pid, name: proc_name(pid), session: Some(format!("{}（接進收發室的視窗）", e.name)) });
                ev.via_chain = Some(Caller { pid, name: e.name, partner_id: partner_of(env, pid), is_background: false });
                break;
            }
            if let Some(name) = pis.iter().find(|w| w.pid == pid && started_by(env, pid, w.updated_at) != Some(false)).map(|w| w.name.clone()) {
                ev.chain.push(ChainItem { pid, name: proc_name(pid), session: Some(name.clone()) });
                ev.via_chain = Some(Caller { pid, name, partner_id: partner_of(env, pid), is_background: false });
                break;
            }
            if stale_pis.iter().any(|(p, at)| *p == pid && started_by(env, pid, *at) == Some(true)) {
                ev.chain.push(ChainItem { pid, name: proc_name(pid), session: Some(crate::i18n::text("zh-Hant", "cli.pi_window_stale_chain", &[])) });
                ev.pi_stale = Some(pid);
                break;
            }
            if let Some(found) = super::term_caller::term_caller(env, table, pid) {
                let note = match found {
                    Ok(c) => {
                        let note = crate::i18n::text("zh-Hant", "cli.term_window_label", &[("name", &c.name)]);
                        ev.via_chain = Some(c);
                        note
                    }
                    Err(why) => {
                        ev.term_refused = Some(why);
                        crate::i18n::text("zh-Hant", "cli.term_window_label_refused", &[("why", why)])
                    }
                };
                ev.chain.push(ChainItem { pid, name: proc_name(pid), session: Some(note) });
                break;
            }
            if let Some(c) = acp_caller(env, pid) {
                ev.chain.push(ChainItem { pid, name: proc_name(pid), session: Some(format!("{}（背景工作者）", c.name)) });
                ev.via_chain = Some(c);
                break;
            }
            let raw = read_session(&env.sessions_dir, pid);
            let stale = raw.is_some() && !session_is_current(env, pid);
            let s = raw.filter(|_| !stale);
            ev.chain.push(ChainItem {
                pid,
                name: proc_name(pid),
                session: if stale {
                    Some("(舊的登記，程序已不是它，不算)".into())
                } else {
                    s.as_ref().map(|s| Some(session_name(s)).filter(|n| !n.is_empty()).unwrap_or_else(|| "(無名)".into()))
                },
            });
            if let Some(s) = s {
                ev.via_chain = Some(claude_caller(env, pid, &s));
                break;
            }
            match table.get(&pid) {
                Some(x) => pid = x.0,
                None => break,
            }
            hops += 1;
        }
    }
    if !ev.env_socket.is_empty() && ev.pi_stale.is_none() && ev.term_refused.is_none() {
        ev.via_env = socket_session(env).map(|(pid, s)| claude_caller(env, pid, &s));
    }
    ev
}

pub fn find_caller(env: &Env, what: &str) -> R<Caller> {
    let ev = inspect(env);
    if let Some(pid) = ev.pi_stale {
        elog!("caller: pi window pid {pid} has a registration in {} but it is stale or unreadable", env.pi_windows.display());
        return Err(Fail::new(2, crate::i18n::text("zh-Hant", "cli.pi_window_stale", &[])));
    }
    if let Some(why) = ev.term_refused {
        elog!("caller: terminal window refused: {why}");
        return Err(Fail::new(2, crate::i18n::text("zh-Hant", "cli.term_window_refused", &[("what", what), ("why", why)])));
    }
    if let Some(hit) = ev.via_chain.clone().or(ev.via_env.clone()) {
        if hit.is_background && what == "收信" {
            return Err(Fail::new(2, "拒絕：背景夥伴的信由收發室直接轉交，不能用 asn-cli recv 收信（避免與橋搶信）"));
        }
        if hit.name.is_empty() {
            let role = if what == "收信" { "收件人" } else { "寄件人" };
            return Err(Fail::new(2, format!("找到 claude 視窗（pid {}）但它沒有名字，無法當{role}；請先 /rename", hit.pid)));
        }
        return Ok(hit);
    }
    if env.unattended && matches!(what, "寄信" | "回報狀態" | "查群組" | "讀帳本" | "請主人確認" | "扣受邀者的卡" | "請對方送出執行卡") {
        let name = match env.inbox_name.clone() {
            Some(n) => n,
            None => identity(env, false)?.node,
        };
        let dir = crate::inbox_mode::inbox_dir(&env.person_home("inbox"));
        let partner_id = crate::inbox_mode::own_partner(&dir);
        return Ok(Caller { pid: env.self_pid, name: crate::inbox_mode::ops::name_here(&dir, &name), partner_id, is_background: false });
    }
    let why = ev.table_error.map(|e| format!("；讀行程表失敗：{e}")).unwrap_or_default();
    let look = env.prefix("send").unwrap_or_else(|| "asn send".into());
    Err(Fail::new(2, format!("拒絕：找不到呼叫者所屬的 Claude 視窗（只有在 Claude 視窗裡執行才能{what}）{why}\n除錯：用 {look} --whoami 看父行程鏈與 session 對照")))
}

pub(super) fn unattended_prefix(env: &Env) -> &'static str {
    let ev = inspect(env);
    let window = ev.via_chain.is_some() || ev.via_env.is_some() || ev.pi_stale.is_some() || ev.term_refused.is_some();
    if !window && env.unattended_by(Some("1"), cfg!(windows)) { "ASN_CLI_UNATTENDED=1 " } else { "" }
}

pub struct Ident {
    pub node: String,
    pub base_url: String,
    pub key: String,
    pub anon: Option<String>,
    pub work_dir: std::path::PathBuf,
}

pub fn identity(env: &Env, need_key: bool) -> R<Ident> {
    let opener = super::owner::node_of_opener(env)?;
    let gone = |f: Fail| if opener.is_some() && login_node(env).ok() != opener { super::owner::key_gone(&f.msg) } else { f };
    ident_of(env, opener.clone(), need_key).map_err(gone)
}

pub(super) fn login_node(env: &Env) -> R<String> {
    ident_of(env, None, false).map(|i| i.node)
}

fn ident_of(env: &Env, node: Option<String>, need_key: bool) -> R<Ident> {
    let alive = env.alive.clone();
    let base_url = crate::identity::base_url(env.relay_url.clone());
    let (node, key, anon) = crate::identity::resolve_parts(
        &env.relay_home,
        env.relay_home_fallback.as_deref(),
        node.or_else(|| env.relay_id.clone()),
        env.relay_key.clone(),
        env.anon_key.clone(),
        &base_url,
        need_key,
        &move |p| alive(p),
    )
    .map_err(|e| Fail::new(1, e))?;
    let work_dir = crate::identity::work_dir(&env.relay_home, &node);
    Ok(Ident { node, base_url, key, anon, work_dir })
}

pub fn backend(e: String) -> Fail {
    if crate::err_code::is_connect_failed(&e) {
        let writes = e.starts_with("send ") || e.starts_with("room_post ");
        let unsure = if writes && e.contains(crate::err_code::NOT_BACKEND) { "\n不確定有沒有寄出，重寄前先問對方有沒有收到" } else { "" };
        Fail::new(4, format!("錯誤：{e}{unsure}"))
    } else {
        Fail::new(4, explain(e))
    }
}

pub fn backend_and(e: String, more: &str) -> Fail {
    let mut f = backend(e);
    f.msg = format!("{}\n{more}", f.msg);
    f
}

pub fn explain(e: String) -> String {
    let words = match (http_status(&e), e.rsplit(' ').next().unwrap_or("")) {
        (_, "unknown_to_node") => "找不到這台設備，或它不是你帳號底下的設備，信沒有寄出。完整位址用 asn who 查",
        (_, "not_receivable") => "這一位只顯示狀態、不能收信，信沒有寄出。能收信的用 asn who 查",
        (_, "not_member") => "你不在這個群組，或沒有這個群組。你在的群組用 asn room --rooms 看",
        (Some(401 | 403), crate::relay::TENANT_INACTIVE) => crate::relay::TENANT_INACTIVE_TEXT,
        (Some(401), _) => "ASN 不認得這台設備的金鑰，可能已經從帳號移除。請本人在這台重新登入 ASN",
        (Some(429), _) => "太頻繁了，等一分鐘再試",
        (Some(502..=504), _) => "ASN 暫時連不上，晚點再試",
        _ => return e,
    };
    format!("{e}：{words}")
}

pub fn http_status(e: &str) -> Option<u16> {
    let i = e.find("HTTP ")?;
    e[i + 5..].split_whitespace().next()?.parse().ok()
}

pub fn relay(id: &Ident, window: &str) -> Relay {
    Relay::new(id.base_url.clone(), id.key.clone(), id.node.clone(), window.to_string())
}

// ---- 行程表 ---------------------------------------------------------------------------------------------

#[cfg(windows)]
pub fn process_table() -> Result<ProcTable, String> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    let mut out = ProcTable::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return Err(format!("CreateToolhelp32Snapshot 失敗：{}", std::io::Error::last_os_error()));
        }
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut ok = Process32FirstW(snap, &mut e);
        while ok != 0 {
            let n = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
            out.insert(e.th32ProcessID, (e.th32ParentProcessID, String::from_utf16_lossy(&e.szExeFile[..n])));
            ok = Process32NextW(snap, &mut e);
        }
        CloseHandle(snap);
    }
    Ok(out)
}

#[cfg(not(windows))]
pub fn process_table() -> Result<ProcTable, String> {
    let mut out = ProcTable::new();
    let rd = std::fs::read_dir("/proc").map_err(|e| e.to_string())?;
    for e in rd.flatten() {
        let Some(pid) = e.file_name().to_str().and_then(|s| s.parse::<u32>().ok()) else { continue };
        let Ok(stat) = std::fs::read_to_string(e.path().join("stat")) else { continue };
        // 格式：pid (comm) state ppid …；comm 可能含空白與括號，以第一個「(」與最後一個「)」框住
        let (Some(l), Some(r)) = (stat.find('('), stat.rfind(')')) else { continue };
        if let Some(ppid) = stat[r + 1..].split_whitespace().nth(1).and_then(|s| s.parse::<u32>().ok()) {
            out.insert(pid, (ppid, stat[l + 1..r].to_string()));
        }
    }
    Ok(out)
}

/// --whoami 的輸出
pub fn whoami(env: &Env, io: &mut super::Io) {
    let ev = inspect(env);
    let ppid = (env.procs)().ok().and_then(|t| t.get(&env.self_pid).map(|x| x.0)).unwrap_or(0);
    io.outln(&format!("asn pid={} ppid={ppid} platform={} home={}", env.self_pid, std::env::consts::OS, crate::identity::home_dir().display()));
    io.outln(&format!("CLAUDE_CODE_MESSAGING_SOCKET={}", if ev.env_socket.is_empty() { "(未設)" } else { &ev.env_socket }));
    if let Some(e) = &ev.table_error {
        io.outln(&format!("行程表讀取失敗：{e}"));
    }
    io.outln("父行程鏈（由近到遠）：");
    for c in &ev.chain {
        io.outln(&format!("  pid={} {}{}", c.pid, c.name, c.session.as_ref().map(|s| format!("  <== session「{s}」")).unwrap_or_default()));
    }
    let show = |c: &Option<Caller>| match c {
        Some(c) => format!("pid={} name={}", c.pid, if c.name.is_empty() { "(無名)" } else { &c.name }),
        None => "無".into(),
    };
    let id_line = |c: &Option<Caller>| c.as_ref().and_then(|c| c.partner_id.as_ref()).map(|id| format!("  （夥伴代號：{id}）"));
    io.outln(&format!("判定（行程鏈）：{}", show(&ev.via_chain)));
    if let Some(l) = id_line(&ev.via_chain) {
        io.outln(&l);
    }
    io.outln(&format!("判定（環境變數備援）：{}", show(&ev.via_env)));
    if let Some(l) = id_line(&ev.via_env) {
        io.outln(&l);
    }
    io.outln("Claude 的工作階段資料夾：");
    for d in env.sessions_dir.iter() {
        io.outln(&format!("  {}", d.display()));
    }
    for pid in session_pids(&env.sessions_dir) {
        if let Some(s) = read_session(&env.sessions_dir, pid) {
            let g = |k: &str| s.get(k).and_then(Value::as_str).unwrap_or("?").to_string();
            io.outln(&format!("  pid={pid} name={} kind={} entrypoint={}", s.get("name").and_then(Value::as_str).unwrap_or("(無名)"), g("kind"), g("entrypoint")));
        }
    }
    match identity(env, false) {
        Ok(i) => io.outln(&format!("機器節點判定：{}", i.node)),
        Err(e) => io.outln(&format!("機器節點判定失敗：{}", e.msg)),
    }
}

pub fn whoami_json(env: &Env, io: &mut super::Io, sender: &dyn Fn() -> R<Caller>) -> R<()> {
    let me = sender()?;
    let node = identity(env, false)?.node;
    io.outln(&serde_json::json!({ "node": node, "window": me.name, "key": format!("{node}~{}", me.name), "partner_id": me.partner_id }).to_string());
    Ok(())
}
