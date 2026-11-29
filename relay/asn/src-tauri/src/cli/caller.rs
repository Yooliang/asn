//! 本機視窗身分（對應 relay/machine/identity.mjs 與 engines/claude-identity.mjs）：
//! 寄件／收件視窗名不能自填，由「呼叫者所在的 Claude 視窗」決定——
//! 1. 沿父行程鏈往上，第一個在 ~/.claude/sessions/<pid>.json 登記過的程序就是呼叫者所在的 claude 視窗；
//! 2. 鏈上找不到（nohup／背景化後父行程已消失）時，用 Claude Code 對 Bash 指令匯出的 CLAUDE_CODE_MESSAGING_SOCKET
//!    對上某個還活著的 session 的 messagingSocketPath。獨立啟動的程式沒有這個環境變數。
use super::env::{Env, ProcTable};
use super::{Fail, R};
use crate::bridge::name_files;
use crate::bridge::name_gate::{is_compliant, same_name};
use crate::relay::Relay;
use serde_json::Value;
use std::path::Path;

#[derive(Debug, Clone, PartialEq)]
pub struct Caller {
    pub pid: u32,
    /// ASN 用的名字：寄件人、收件人、額度桶、寄信標記一律用它
    pub name: String,
    /// 視窗現名：只有「換成 ASN 用的名字」時才有值（#2498 3b-2），--whoami 顯示用
    pub raw: Option<String>,
}

impl Caller {
    /// 這個名字指的是呼叫者自己（ASN 用的名字或視窗現名都算；「同一個名字」只有 `same_name` 一份判斷）
    pub fn is_me(&self, name: &str) -> bool {
        same_name(&self.name, name) || self.raw.as_deref().is_some_and(|r| same_name(r, name))
    }
}

/// Claude 視窗的呼叫者：名字以橋寫的對照檔為準（讀不到、對不上一律用視窗現名，不猜）。
/// 要全部成立才換：對照檔的程序編號與這個視窗相同、對照檔記的現名與 sessions 檔現在的名字是同一個名字（防過期）、
/// 對話編號一致、ASN 用的名字合規（`name_gate::is_compliant`）
fn claude_caller(env: &Env, pid: u32, s: &Value) -> Caller {
    let raw = session_name(s);
    match mapped_name(env, pid, s, &raw) {
        Some(effective) => Caller { pid, name: effective, raw: Some(raw) },
        None => Caller { pid, name: raw, raw: None },
    }
}

/// 換名的判斷結果
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Mapped {
    /// 用 ASN 用的名字
    Use(String),
    /// 用現名（開關關著、沒檔、對不上、來源確認不了……全部都是這個，不寫 log）
    Current,
    /// 對照檔本身都對，但 ASN 用的名字已有別的視窗在用（或判斷不了）：用現名，寫一行 log
    Taken,
}

fn mapped_name(env: &Env, pid: u32, s: &Value, raw: &str) -> Option<String> {
    match decide_name(env, pid, s, raw) {
        Mapped::Use(n) => Some(n),
        Mapped::Current => None,
        Mapped::Taken => {
            // 不寫名字原文；寄信照現名走，不受影響
            elog!("[ASN] 名字對照不套用：ASN 用的名字已有別的視窗在用或無法確認（本視窗 pid {pid}），這個視窗照現名寄信");
            None
        }
    }
}

pub(super) fn decide_name(env: &Env, pid: u32, s: &Value, raw: &str) -> Mapped {
    // 名單顯示開關關著時不讀對照檔，直接用現名（`env.show_effective` 正式值來自 `name_gate::display_effective()`）
    if !env.show_effective || raw.is_empty() {
        return Mapped::Current;
    }
    let Ok(id) = identity(env, false) else { return Mapped::Current };
    let work_dir = id.work_dir;
    let Some(e) = name_files::read(&work_dir, pid) else { return Mapped::Current };
    let sid = s.get("sessionId").and_then(Value::as_str).unwrap_or("");
    // 兩邊的對話編號都要有值才算對上（任一邊是空的就用現名）
    if sid.is_empty() || e.session_id.is_empty() {
        return Mapped::Current;
    }
    if !(same_name(&e.raw, raw) && e.session_id == sid && is_compliant(&e.effective) && !same_name(&e.effective, raw)) {
        return Mapped::Current;
    }
    // 來源與新鮮度確認：寫檔的橋還在、視窗程序沒被重用；缺欄位、對不上、查不到一律用現名
    if !source_confirmed(env, &e, pid) {
        return Mapped::Current;
    }
    // 換名前確認 ASN 用的名字沒被別的活視窗佔用（橋兩次重掃之間才改名或新開的視窗、pi 視窗橋看不到）
    if name_taken_elsewhere(env, &work_dir, pid, &e.effective) {
        return Mapped::Taken;
    }
    Mapped::Use(e.effective)
}

/// 對照檔帶的來源欄位要全部對得上：平台的程序建立時間可用、欄位都有值、橋的程序還活著而且啟動時間相同、
/// 這個視窗程序的啟動時間相同，而且橋的程序確實是 asn 的執行檔。任何一項缺或不同（含查不到）都回 false
fn source_confirmed(env: &Env, e: &name_files::Entry, pid: u32) -> bool {
    env.started_confirm
        && e.bridge_pid != 0
        && e.bridge_started != 0
        && e.window_started != 0
        && (env.alive)(e.bridge_pid)
        && (env.is_asn)(e.bridge_pid) == Some(true)
        && (env.started)(e.bridge_pid) == Some(e.bridge_started)
        && (env.started)(pid) == Some(e.window_started)
}

/// 這個名字有沒有被「別的」活視窗佔用：Claude 視窗與 pi 視窗的現名（`name_in_use_by_live_window`），
/// 加上別的活 Claude 視窗的對照檔裡 ASN 用的名字。以程序編號排除自己。
/// 判斷不了一律當作被佔用（用現名）：sessions 資料夾讀不了、對照檔資料夾讀不了或裡面有讀不懂的檔、
/// pi 登記資料夾存在卻讀不了或裡面有讀不懂的檔；資料夾還沒建不算
fn name_taken_elsewhere(env: &Env, work_dir: &Path, self_pid: u32, name: &str) -> bool {
    if std::fs::read_dir(&env.sessions_dir).is_err() {
        note_reason(work_dir, "sessions-unreadable", "[ASN] 視窗登記資料夾讀不了，先用現名");
        return true;
    }
    if name_in_use_by_live_window(env, name, Some(self_pid)) {
        return true;
    }
    if pi_windows_unreadable(&env.relay_home.join("pi-windows")) {
        note_reason(work_dir, "pi-windows-unreadable", "[ASN] pi 視窗登記資料夾讀不懂，先用現名");
        return true;
    }
    match name_files::scan(work_dir) {
        Err(_) => {
            note_reason(work_dir, "names-dir-unreadable", "[ASN] 對照檔資料夾讀不了，先用現名");
            true
        }
        Ok(scan) if scan.unreadable > 0 => {
            // 份數不放進「原因」：同一個原因只算一種，份數變了不當成新原因
            note_reason(work_dir, "names-files-unreadable", &format!("[ASN] 對照檔資料夾有 {} 份讀不懂的檔，先用現名", scan.unreadable));
            true
        }
        Ok(scan) => scan.entries.iter().any(|o| o.pid != self_pid && same_name(&o.effective, name) && (env.alive)(o.pid) && session_is_current(env, o.pid)),
    }
}

/// 同一個原因多久內只印一次（毫秒）。asn-cli 每寄一封信就是一個新程序，記憶體裡記不住，所以記在機器資料夾的一個小檔裡
const NOTE_GAP_MS: u64 = 3_600_000;
const NOTE_FILE: &str = "cli-name-notes.json";

/// 這個原因現在該不該印：同一個原因 `NOTE_GAP_MS` 內印過就不再印；該印時順便記下時間。
/// 檔讀不懂、寫不進去都當作該印（寧可多印也不吞掉，也不會因為寫不進去而卡住寄信）；兩個程序同時判斷最多多印一次，不加鎖。
/// 只記時間與原因代碼，不放名字
pub(super) fn note_due(work_dir: &Path, reason: &str, now_ms: u64) -> bool {
    let file = work_dir.join(NOTE_FILE);
    let mut notes: serde_json::Map<String, Value> = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default();
    // 只留時間窗內的（檔不會長大）；時間比現在還晚的（時鐘被調回）不算數
    notes.retain(|_, t| t.as_u64().is_some_and(|t| t <= now_ms && now_ms - t < NOTE_GAP_MS));
    if notes.contains_key(reason) {
        return false;
    }
    notes.insert(reason.to_string(), Value::from(now_ms));
    // 寫不進去：只是下次還會印，不影響寄信
    let _ = crate::settings::atomic::write(&file, Value::Object(notes).to_string().as_bytes(), crate::settings::atomic::STATE);
    true
}

/// 「判斷不了、先用現名」的原因：同一個原因一小時內只印一次到 stderr
fn note_reason(work_dir: &Path, reason: &str, text: &str) {
    if note_due(work_dir, reason, crate::heartbeat::now_ms()) {
        elog!("{text}");
    }
}

/// pi 登記資料夾「存在卻讀不了」或「裡面的 .json 讀不懂」＝判斷不了（資料夾不存在＝沒有 pi 視窗，不算）
fn pi_windows_unreadable(dir: &Path) -> bool {
    let rd = match std::fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(e) => return e.kind() != std::io::ErrorKind::NotFound,
    };
    for e in rd {
        let Ok(e) = e else { return true };
        let p = e.path();
        if p.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        if name_files::read_text_limited(&p).and_then(|raw| serde_json::from_str::<Value>(&raw).ok()).is_none() {
            return true;
        }
    }
    false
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
}

/// 一個 session 檔：pid 要和檔名一致
pub fn read_session(dir: &Path, pid: u32) -> Option<Value> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(dir.join(format!("{pid}.json"))).ok()?).ok()?;
    (v.get("pid").and_then(Value::as_u64) == Some(pid as u64)).then_some(v)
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

/// pi 視窗：pi 擴充每分鐘在 ~/.asn/pi-windows 寫一份登記（含自己的 pid 與視窗名）。
/// 父行程鏈上某個程序的 pid 正好是登記裡的 pid，它就是呼叫者所在的 pi 視窗。
/// 這樣 pi 是從別的 Claude 視窗底下開的，寄件人也不會被算成那個 Claude 視窗。
fn pi_window_name(dir: &Path, pid: u32) -> Option<String> {
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        if p.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&p) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&raw) else { continue };
        if v.get("engine").and_then(Value::as_str) == Some("pi") && v.get("pid").and_then(Value::as_u64) == Some(pid as u64) {
            let n = v.get("name").and_then(Value::as_str).map(str::trim).unwrap_or_default();
            if !n.is_empty() {
                return Some(n.to_string());
            }
        }
    }
    None
}

/// 這個名字現在是不是某個活著的 Claude 視窗或 pi 視窗在用（和名單那邊「同名不列」一致：既有的視窗優先）。
/// `except_pid`：不算這個程序編號的視窗（換名時排除自己）；「同名」只用 `same_name`
fn name_in_use_by_live_window(env: &Env, name: &str, except_pid: Option<u32>) -> bool {
    let claude = std::fs::read_dir(&env.sessions_dir).into_iter().flatten().flatten().any(|e| {
        let Some(pid) = e.file_name().to_str().and_then(|n| n.strip_suffix(".json")).and_then(|s| s.parse::<u32>().ok()) else { return false };
        Some(pid) != except_pid && read_session(&env.sessions_dir, pid).is_some_and(|s| same_name(&session_name(&s), name) && (env.alive)(pid) && session_is_current(env, pid))
    });
    claude
        || std::fs::read_dir(env.relay_home.join("pi-windows")).into_iter().flatten().flatten().any(|e| {
            let Some(v) = std::fs::read_to_string(e.path()).ok().and_then(|raw| serde_json::from_str::<Value>(&raw).ok()) else { return false };
            let pi_pid = v.get("pid").and_then(Value::as_u64).and_then(|p| u32::try_from(p).ok());
            v.get("engine").and_then(Value::as_str) == Some("pi")
                && v.get("name").and_then(Value::as_str).map(str::trim).is_some_and(|n| same_name(n, name))
                && pi_pid.is_some_and(|p| Some(p) != except_pid && (env.alive)(p))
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
        let self_dir = crate::self_windows::dir_in(&env.relay_home);
        let started = env.started.clone();
        while pid != 0 && hops < 40 {
            // 本人接進收發室的視窗（各家轉接層第 2 步）：pid 和程序建立時間都對上登記才算
            if let Some(e) = crate::self_windows::find_pid(&self_dir, pid, &|p| started(p)).filter(|e| !name_in_use_by_live_window(env, &e.name, None)) {
                ev.chain.push(ChainItem { pid, name: table.get(&pid).map(|x| x.1.clone()).unwrap_or_else(|| "(已結束)".into()), session: Some(format!("{}（接進收發室的視窗）", e.name)) });
                ev.via_chain = Some(Caller { pid, name: e.name, raw: None });
                break;
            }
            if let Some(name) = pi_window_name(&env.relay_home.join("pi-windows"), pid) {
                ev.chain.push(ChainItem { pid, name: table.get(&pid).map(|x| x.1.clone()).unwrap_or_else(|| "(已結束)".into()), session: Some(name.clone()) });
                ev.via_chain = Some(Caller { pid, name, raw: None });
                break;
            }
            let raw = read_session(&env.sessions_dir, pid);
            let stale = raw.is_some() && !session_is_current(env, pid);
            let s = raw.filter(|_| !stale);
            ev.chain.push(ChainItem {
                pid,
                name: table.get(&pid).map(|x| x.1.clone()).unwrap_or_else(|| "(已結束)".into()),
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
    if !ev.env_socket.is_empty() {
        if let Ok(rd) = std::fs::read_dir(&env.sessions_dir) {
            let mut pids: Vec<u32> = rd
                .flatten()
                .filter_map(|e| e.file_name().to_str().and_then(|n| n.strip_suffix(".json")).and_then(|s| if s.bytes().all(|b| b.is_ascii_digit()) { s.parse().ok() } else { None }))
                .collect();
            pids.sort_unstable();
            for pid in pids {
                if let Some(s) = read_session(&env.sessions_dir, pid) {
                    if s.get("messagingSocketPath").and_then(Value::as_str) == Some(ev.env_socket.as_str()) && (env.alive)(pid) && session_is_current(env, pid) {
                        ev.via_env = Some(claude_caller(env, pid, &s));
                        break;
                    }
                }
            }
        }
    }
    ev
}

/// 認出呼叫者；what＝「寄信」「收信」「查群組」，只影響錯誤訊息的用詞
pub fn find_caller(env: &Env, what: &str) -> R<Caller> {
    let ev = inspect(env);
    if let Some(hit) = ev.via_chain.clone().or(ev.via_env.clone()) {
        if hit.name.is_empty() {
            let role = if what == "收信" { "收件人" } else { "寄件人" };
            return Err(Fail::new(2, format!("找到 claude 視窗（pid {}）但它沒有名字，無法當{role}；請先 /rename", hit.pid)));
        }
        return Ok(hit);
    }
    // 無人值守的收件匣節點（Linux、環境變數與收件匣資料夾皆具備）：寄件視窗＝收件匣名，只准寄信與發言／查群組。
    // 視窗名只取 ASN_INBOX_NAME（沒設＝節點代號），命令列沒有任何參數能改；收信（recv）不開放，免得和橋搶信。
    if env.unattended && matches!(what, "寄信" | "查群組") {
        let name = match env.inbox_name.clone() {
            Some(n) => n,
            None => identity(env, false)?.node,
        };
        return Ok(Caller { pid: env.self_pid, name, raw: None });
    }
    let why = ev.table_error.map(|e| format!("；讀行程表失敗：{e}")).unwrap_or_default();
    Err(Fail::new(2, format!("拒絕：找不到呼叫者所屬的 Claude 視窗（只有在 Claude 視窗裡執行才能{what}）{why}\n除錯：加 --whoami 看父行程鏈與 session 對照")))
}

/// 機器節點、金鑰、後台網址、門鈴金鑰
pub struct Ident {
    pub node: String,
    pub base_url: String,
    pub key: String,
    pub anon: Option<String>,
    pub work_dir: std::path::PathBuf,
}

pub fn identity(env: &Env, need_key: bool) -> R<Ident> {
    let alive = env.alive.clone();
    let base_url = crate::identity::base_url(env.relay_url.clone());
    // 主要位置找不到的項目回頭找後備位置（遷移被打斷時，Claude 外掛的 asn_send 走這裡，不能因此寄不出信）
    let (node, key, anon) = crate::identity::resolve_parts(
        &env.relay_home,
        env.relay_home_fallback.as_deref(),
        env.relay_id.clone(),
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

/// 後端錯誤字串（形如「send HTTP 404 not_found」）→ 結束碼 4
pub fn backend(e: String) -> Fail {
    if e.contains("連線失敗") {
        Fail::new(4, format!("錯誤：{e}"))
    } else {
        Fail::new(4, e)
    }
}

/// 從「action HTTP 403 forbidden」取狀態碼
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
    // 判定行的格式是代貼端解析的契約（tools/release/post_pending_rules.mjs），視窗現名另起一行，不接在判定行後面
    let raw_line = |c: &Option<Caller>| c.as_ref().and_then(|c| c.raw.as_ref()).map(|r| format!("  （視窗現名：{r}）"));
    io.outln(&format!("判定（行程鏈）：{}", show(&ev.via_chain)));
    if let Some(l) = raw_line(&ev.via_chain) {
        io.outln(&l);
    }
    io.outln(&format!("判定（環境變數備援）：{}", show(&ev.via_env)));
    if let Some(l) = raw_line(&ev.via_env) {
        io.outln(&l);
    }
    io.outln("~/.claude/sessions：");
    if let Ok(rd) = std::fs::read_dir(&env.sessions_dir) {
        let mut pids: Vec<u32> = rd.flatten().filter_map(|e| e.file_name().to_str().and_then(|n| n.strip_suffix(".json")).and_then(|s| s.parse().ok())).collect();
        pids.sort_unstable();
        for pid in pids {
            if let Some(s) = read_session(&env.sessions_dir, pid) {
                let g = |k: &str| s.get(k).and_then(Value::as_str).unwrap_or("?").to_string();
                io.outln(&format!("  pid={pid} name={} kind={} entrypoint={}", s.get("name").and_then(Value::as_str).unwrap_or("(無名)"), g("kind"), g("entrypoint")));
            }
        }
    }
    match identity(env, false) {
        Ok(i) => io.outln(&format!("機器節點判定：{}", i.node)),
        Err(e) => io.outln(&format!("機器節點判定失敗：{}", e.msg)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 內容合法、補空白補到剛好 `total` 位元組的 json 文字
    fn padded(total: usize) -> String {
        let base = serde_json::json!({"pid": 5}).to_string();
        format!("{base}{}", " ".repeat(total - base.len()))
    }

    #[test]
    fn pi登記檔超過大小上限就當讀不懂() {
        let max = name_files::MAX_FILE_BYTES as usize;
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("5.json"), padded(max)).unwrap();
        assert!(!pi_windows_unreadable(d.path()), "剛好在上限內讀得懂");
        std::fs::write(d.path().join("6.json"), padded(max + 1)).unwrap();
        assert!(pi_windows_unreadable(d.path()), "超過上限要回 true（判斷不了）");
    }
}
