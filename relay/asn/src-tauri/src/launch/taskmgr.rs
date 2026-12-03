//! 工作管理員（0.2.21，電腦版）：把「這台電腦上 ASN 管的程式」整理成一份只讀清單給畫面顯示。
//!
//! 這個模組**只讀**：不結束任何程序、不送任何訊息。畫面上的「停止」一律走既有的關閉流程
//! （夥伴管理的 close、`/asn-close-dup <pid>`、終端面板的 term_stop），不在這裡另開殺程序的路。
//!
//! 資料來源各管一塊（和名單同一份）：Claude 視窗讀 `~/.claude/sessions`（活著、而且還是當初那個程序才列，殘檔不算）、
//! pi 視窗讀擴充的登記檔、終端面板讀 ASN 自己的對照表、其餘程序用程序掃描（只能看）。
//! 記憶體＝整棵程序樹的工作集合計（Windows 用 GetProcessMemoryInfo、Linux 讀 /proc），拿不到就是 None，畫面顯示「—」。
//! 作業系統動作全走 `Os` 介面，測試用假的。
use super::awaiting;
use super::stuck_resume::{self, PartnerRef};
use super::switch::{self, Os, Proc};
use crate::bridge::known::KnownEntry;
use crate::bridge::procscan::ProcAgent;
use crate::bridge::roster::Window;
use serde::Serialize;
use std::collections::HashSet;

/// 程序樹最多走幾個程序（防失控）
const TREE_MAX: usize = 512;
/// 清單最多幾列
const ROWS_MAX: usize = 200;

/// 清單的一列。畫面只顯示名字、引擎、程序編號、記憶體、開了多久、狀態、來源；
/// term_id、session_id 只給畫面決定「停止」走哪條路，不顯示
#[derive(Serialize, Clone, Debug, PartialEq)]
pub(crate) struct TaskRow {
    /// claude／pi／resuming（ASN 開的、卡在接回中的夥伴視窗，沒有 session 檔）／awaiting（ASN 開的、視窗開著但在等你按確認、還沒進到對話）／process（自己開的前景程式，只能看）／terminal（終端面板）／mux（終端服務，只能看）／asn（ASN 本體與它自己的視窗，只能看）
    pub kind: &'static str,
    pub name: String,
    pub engine: String,
    pub pid: u32,
    /// 整棵程序樹的工作集（位元組）；拿不到就是 None
    pub memory_bytes: Option<u64>,
    /// 程序建立時間（Unix 毫秒）；拿不到就是 None
    pub started_ms: Option<u64>,
    pub status: Option<String>,
    pub detail: Option<String>,
    /// 是不是 ASN 開的；不確定（程式掃描到的）就是 None
    pub by_asn: Option<bool>,
    pub cwd: String,
    pub session_id: Option<String>,
    /// 終端面板的編號（只用來呼叫既有的 term_stop，不顯示）
    pub term_id: Option<String>,
    /// 程序活著、而且還是當初那個程序（殘檔、pid 被重用的不會進清單，所以這裡一律 true；畫面判斷重複時只算 live 的）
    pub live: bool,
    /// 終端服務：裡面有幾個視窗
    pub inside: Option<usize>,
    /// 這個視窗開在哪種終端（#1909）：`mux`＝ASN 共用的終端服務、`native`＝系統自己的原生主控台、`unknown`＝看不出來。
    /// 只對夥伴視窗（claude／pi／resuming／awaiting 與 ASN 自己的視窗）判斷；其他列一律 `unknown`（不套用，畫面也不讀）。
    /// `native` 一定要有正面證據（見 `term_of`），找不到絕不當成原生
    pub term: &'static str,
    /// 這一列開在哪個終端服務底下（終端服務的程序編號）；不在任何終端服務底下、或這一列本身是終端服務／ASN／自己開的前景程式，就是 None。
    /// 畫面排成樹時只看這個欄位，不自己猜歸屬；`inside` 就是「mux_pid 等於它、而且不是 process」的列數
    pub mux_pid: Option<u32>,
}

/// `TaskRow.term` 的三個值（序列化後的穩定字串）
pub(crate) const TERM_MUX: &str = "mux";
pub(crate) const TERM_NATIVE: &str = "native";
pub(crate) const TERM_UNKNOWN: &str = "unknown";

/// 往上追到根還算「完整」的系統程序（它們的父程序常已結束，編號懸空）。小寫執行檔名
const CHAIN_ROOTS: &[&str] = &["explorer.exe", "services.exe", "wininit.exe", "winlogon.exe", "svchost.exe", "system"];

/// 判斷視窗開在哪種終端。只用傳進來的程序表與 Os，不呼叫 wezterm、不啟動任何東西。
/// - 程序表空（含非 Windows）、pid 不在表裡 → unknown
/// - 上層鏈裡有終端服務：對照表認得（`mux_session_of`）→ mux；對不上 → unknown
/// - 沒有終端服務，而且鏈完整（追到 ppid 0／自己，或已知系統程序）、至少有一層上層、也不是 ASN 自帶 GUI → native
/// - 其餘（鏈中斷、父程序比子程序晚建立＝pid 被重用、自帶 GUI 等）→ unknown
///
/// 防 pid 重用：每走一層，父程序的建立時間若晚於子程序，視為鏈中斷（兩邊查得到才比；查不到不拒絕，同 `tree_pids`）
pub(crate) fn term_of(os: &dyn Os, table: &[Proc], pid: u32) -> &'static str {
    if !table.iter().any(|p| p.pid == pid) {
        return TERM_UNKNOWN;
    }
    let mut chain: Vec<&Proc> = Vec::new();
    let mut cur = pid;
    let mut complete = false;
    loop {
        let me = match table.iter().find(|p| p.pid == cur) {
            Some(p) => p,
            None => break,
        };
        if me.ppid == 0 || me.ppid == me.pid {
            complete = true;
            break;
        }
        let parent = match table.iter().find(|p| p.pid == me.ppid) {
            Some(p) => p,
            None => {
                // 父程序已不在表裡：自己是已知系統程序才算追到頂，否則是鏈中斷
                complete = !chain.is_empty() && CHAIN_ROOTS.contains(&me.name.as_str());
                break;
            }
        };
        if matches!((os.started_ms(parent.pid), os.started_ms(me.pid)), (Some(par), Some(child)) if par > child) {
            break; // pid 被重用：這個「父程序」其實是後來才出現的別人
        }
        if chain.iter().any(|c| c.pid == parent.pid) || chain.len() >= 32 {
            break; // 有環／太深：不當完整
        }
        chain.push(parent);
        cur = parent.pid;
    }
    if chain.iter().any(|p| p.name == switch::MUX_SERVER) {
        return if os.mux_session_of(pid).is_some() { TERM_MUX } else { TERM_UNKNOWN };
    }
    if !complete || chain.is_empty() || chain.iter().any(|p| p.name == switch::WEZ_GUI) {
        return TERM_UNKNOWN;
    }
    TERM_NATIVE
}

/// 認得但目前沒在跑的名字（折疊區用）
#[derive(Serialize, Clone, Debug, PartialEq)]
pub(crate) struct KnownRow {
    pub name: String,
    pub engine: String,
    pub cwd: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub(crate) struct Snapshot {
    pub rows: Vec<TaskRow>,
    pub known: Vec<KnownRow>,
    pub now_ms: u64,
}

/// ASN 自己開的終端面板（term_list 的一列，只留要用的欄位）
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct TermIn {
    pub id: String,
    pub profile: String,
    pub pid: u32,
    pub started_ms: Option<u64>,
    pub cwd: String,
    /// 使用者自己開的窗格、由 ASN 接手：不是 ASN 開的，畫面只能看
    pub adopted: bool,
}

/// 清單的原料（呼叫端讀好交進來，這裡只整理）
pub(crate) struct Sources {
    pub claude: Vec<Window>,
    /// 本機 Claude session 名單是不是真的讀到了（讀到而且是空的＝true；目錄讀不到＝false）。
    /// false 時 `claude` 空只代表「不知道」，不能拿來證明「沒有 session 檔」，所以一律不列 resuming（避免把健康夥伴誤列成卡住）
    pub claude_ok: bool,
    pub pi: Vec<Window>,
    pub procs: Vec<ProcAgent>,
    pub terms: Vec<TermIn>,
    /// 終端對照表裡的夥伴視窗（claude）；找「卡在接回中」的視窗用
    pub partners: Vec<PartnerRef>,
    /// 本機「所有」sessions 檔（不論程序活不活；見 stuck_resume::all_session_files）。「等你按確認」只在這份讀到、而且這批程序完全沒有檔時才列；
    /// None＝讀不到，一律不判斷 awaiting
    pub all_sessions: Option<Vec<stuck_resume::LiveSess>>,
    pub known: Vec<KnownEntry>,
    /// 受保護的視窗名（收發室、ASN 自己的視窗）：列出來但只能看
    pub protected: Vec<String>,
    pub own_pid: u32,
    pub now_ms: u64,
}

/// 某個程序和它的後代（廣度走訪）。比父程序還早建立的是舊 pid 的孤兒，不算後代（同 switch::kill_set_with）
pub(crate) fn tree_pids(table: &[Proc], root: u32, started: &dyn Fn(u32) -> Option<u64>) -> Vec<u32> {
    let mut order = vec![root];
    let mut idx = 0;
    while idx < order.len() && order.len() < TREE_MAX {
        let cur = order[idx];
        for p in table.iter().filter(|p| p.ppid == cur && p.pid != cur) {
            if matches!((started(p.pid), started(cur)), (Some(c), Some(par)) if c < par) {
                continue;
            }
            if !order.contains(&p.pid) {
                order.push(p.pid);
            }
        }
        idx += 1;
    }
    order
}

/// 整棵程序樹的工作集合計。根程序查不到就是 None（不猜）；底下查不到的程序略過
pub(crate) fn tree_memory(os: &dyn Os, table: &[Proc], root: u32) -> Option<u64> {
    let own = os.memory_bytes(root)?;
    let rest: u64 = tree_pids(table, root, &|p| os.started_ms(p)).into_iter().filter(|p| *p != root).filter_map(|p| os.memory_bytes(p)).sum();
    Some(own.saturating_add(rest))
}

/// 組出清單。每個程序一列，鍵是（種類、程序編號）
pub(crate) fn build(os: &dyn Os, src: &Sources) -> Snapshot {
    let table = os.processes();
    let mux_pids: Vec<u32> = table.iter().filter(|p| p.name == switch::MUX_SERVER).map(|p| p.pid).collect();
    let mux_of = |pid: u32| switch::ancestors(&table, pid).into_iter().take(8).find(|a| mux_pids.contains(a));
    // 每一列附上「它在哪個終端服務底下」，最後用來數終端服務裡有幾個視窗
    let mut listed: Vec<(TaskRow, Option<u32>)> = Vec::new();
    // 卡在接回中的夥伴視窗：四個條件都成立才列（判斷與停止前的再驗證共用 stuck_resume::identify）
    let live: Vec<stuck_resume::LiveSess> = src.claude.iter().map(|w| stuck_resume::LiveSess { sid: w.session_id.clone(), pid: w.pid }).collect();
    let mut seen_sids: HashSet<&str> = HashSet::new();
    // 名單讀不到時不判斷（stop_real 同：讀不到就拒絕）
    let resuming: Vec<stuck_resume::Stuck> = if !src.claude_ok { vec![] } else { src.partners.iter().filter(|p| !p.session_id.is_empty() && seen_sids.insert(p.session_id.as_str())).filter_map(|p| stuck_resume::identify(os, &src.partners, &live, &p.session_id, src.now_ms).ok()).collect() };
    // 這些程序（和它們的子程序）不再列成「自己開的」
    let mut resuming_skip: HashSet<u32> = resuming.iter().flat_map(|s| s.pids.iter().flat_map(|p| tree_pids(&table, *p, &|x| os.started_ms(x)))).collect();
    // 視窗開著、卡在第一次確認畫面還沒進到對話的夥伴（#1635）：已經列成「接回中」的不重複列；名單讀不到時不判斷
    // 判斷用「所有」sessions 檔（有檔但被判不活的視窗不能列成等確認）；讀不到所有檔也不判斷
    let awaiting: Vec<awaiting::Awaiting> = match (&src.all_sessions, src.claude_ok) {
        (Some(all), true) => awaiting::identify_all(os, &src.partners, all, src.now_ms).into_iter().filter(|a| !a.pids.iter().any(|p| resuming_skip.contains(p))).collect(),
        _ => vec![],
    };
    resuming_skip.extend(awaiting.iter().flat_map(|a| a.pids.iter().flat_map(|p| tree_pids(&table, *p, &|x| os.started_ms(x)))));

    for w in src.claude.iter().chain(src.pi.iter()) {
        let protected = src.protected.iter().any(|n| *n == w.name);
        let row = TaskRow {
            kind: if protected { "asn" } else if w.engine == "pi" { "pi" } else { "claude" },
            name: w.name.clone(),
            engine: w.engine.clone(),
            pid: w.pid,
            memory_bytes: tree_memory(os, &table, w.pid),
            started_ms: os.started_ms(w.pid),
            status: w.status.clone(),
            detail: w.detail.clone(),
            by_asn: Some(switch::opened_by_asn(os, &table, w.pid)),
            cwd: w.cwd.clone(),
            session_id: w.session_id.clone(),
            term_id: None,
            live: true,
            inside: None,
            term: term_of(os, &table, w.pid),
            mux_pid: None,
        };
        listed.push((row, mux_of(w.pid)));
    }

    for s in &resuming {
        let row = TaskRow {
            kind: "resuming",
            name: s.partner.name.clone(),
            engine: "claude".into(),
            pid: s.root_pid,
            memory_bytes: tree_memory(os, &table, s.root_pid),
            started_ms: s.started_ms,
            status: Some((if s.stuck { "stuck" } else { "resuming" }).to_string()),
            detail: None,
            by_asn: Some(true),
            cwd: s.partner.cwd.clone(),
            session_id: Some(s.partner.session_id.clone()),
            term_id: Some(s.partner.id.clone()),
            live: true,
            inside: None,
            term: term_of(os, &table, s.root_pid),
            mux_pid: None,
        };
        listed.push((row, mux_of(s.root_pid)));
    }

    for a in &awaiting {
        let row = TaskRow {
            kind: "awaiting",
            name: a.partner.name.clone(),
            engine: "claude".into(),
            pid: a.root_pid,
            memory_bytes: tree_memory(os, &table, a.root_pid),
            started_ms: Some(a.started_ms),
            status: Some("awaiting".into()),
            detail: Some(awaiting::DETAIL.into()),
            by_asn: Some(true),
            cwd: a.partner.cwd.clone(),
            session_id: None,
            term_id: Some(a.partner.id.clone()),
            live: true,
            inside: None,
            term: term_of(os, &table, a.root_pid),
            mux_pid: None,
        };
        listed.push((row, mux_of(a.root_pid)));
    }

    for t in &src.terms {
        let is_mux = mux_pids.contains(&t.pid);
        let row = TaskRow {
            kind: "terminal",
            name: t.profile.clone(),
            engine: t.profile.clone(),
            pid: t.pid,
            // 窗格開在共用終端服務裡時，編號是服務本身的：那一整棵不是這個窗格的記憶體，不顯示
            memory_bytes: if is_mux { None } else { tree_memory(os, &table, t.pid) },
            started_ms: t.started_ms,
            status: None,
            detail: None,
            by_asn: Some(!t.adopted),
            cwd: t.cwd.clone(),
            session_id: None,
            term_id: Some(t.id.clone()),
            live: true,
            inside: None,
            term: TERM_UNKNOWN,
            mux_pid: None,
        };
        listed.push((row, if is_mux { Some(t.pid) } else { mux_of(t.pid) }));
    }

    for a in src.procs.iter().filter(|a| !resuming_skip.contains(&a.pid)) {
        let row = TaskRow {
            kind: "process",
            name: a.name(),
            engine: a.engine.clone(),
            pid: a.pid,
            memory_bytes: tree_memory(os, &table, a.pid),
            started_ms: os.started_ms(a.pid),
            status: Some("running".into()),
            detail: a.detail.clone(),
            by_asn: None,
            cwd: String::new(),
            session_id: None,
            term_id: None,
            live: true,
            inside: None,
            term: TERM_UNKNOWN,
            mux_pid: None,
        };
        listed.push((row, None));
    }

    // 歸屬只在這裡算一次：把「在哪個終端服務底下」寫進每一列，畫面不再自己猜
    let mut rows: Vec<TaskRow> = listed.iter().map(|(r, m)| TaskRow { mux_pid: *m, ..r.clone() }).collect();
    for mux in &mux_pids {
        let inside = listed.iter().filter(|(r, m)| *m == Some(*mux) && r.kind != "process").count();
        rows.push(TaskRow {
            kind: "mux",
            name: "終端服務".into(),
            engine: String::new(),
            pid: *mux,
            memory_bytes: tree_memory(os, &table, *mux),
            started_ms: os.started_ms(*mux),
            status: Some("running".into()),
            detail: None,
            by_asn: Some(true),
            cwd: String::new(),
            session_id: None,
            term_id: None,
            live: true,
            inside: Some(inside),
            term: TERM_UNKNOWN,
            mux_pid: None,
        });
    }
    if src.own_pid != 0 {
        rows.push(TaskRow {
            kind: "asn",
            name: "ASN".into(),
            engine: "asn".into(),
            pid: src.own_pid,
            memory_bytes: tree_memory(os, &table, src.own_pid),
            started_ms: os.started_ms(src.own_pid),
            status: Some("running".into()),
            detail: None,
            by_asn: Some(true),
            cwd: String::new(),
            session_id: None,
            term_id: None,
            live: true,
            inside: None,
            term: TERM_UNKNOWN,
            mux_pid: None,
        });
    }
    rows.truncate(ROWS_MAX);

    let running: HashSet<&str> = src.claude.iter().chain(src.pi.iter()).map(|w| w.name.as_str()).chain(resuming.iter().map(|s| s.partner.name.as_str())).chain(awaiting.iter().map(|a| a.partner.name.as_str())).collect();
    let known = src
        .known
        .iter()
        .filter(|k| !k.name.is_empty() && !running.contains(k.name.as_str()))
        .map(|k| KnownRow { name: k.name.clone(), engine: k.engine.clone(), cwd: k.facts.cwd.clone() })
        .take(ROWS_MAX)
        .collect();
    Snapshot { rows, known, now_ms: src.now_ms }
}

/// 重啟的狀態放進清單：
/// - `mux_restarting`：按了「重啟終端服務」、還沒做完，畫面據此顯示「正在重啟…」，底下的代理標「斷線中」
/// - `restart_pending`：上次重啟起不來、還沒接回的代理數，重啟 ASN 的確認框據此多講一句
/// - `restart_pending_names`：這些代理的名字，畫面重啟後等它們都接回才放掉「重啟中」
/// - `mux_expected`：這台用終端服務、而且有代理等著接回或上次重啟失敗（見 `placeholder_wanted`）。清單上沒有終端服務那一列時，畫面列一個「沒有在運行」的佔位，讓本人有地方再按重啟；
///   只是用終端服務、服務被正常收掉（最後一位夥伴關了）不算，沒開終端服務模式的 Linux 也不算
#[cfg(desktop)]
fn add_restart_state(out: &mut serde_json::Value, restarting: bool, pending: &[super::mux_watch::Member], use_mux: bool, last_failed: bool) {
    out["mux_expected"] = serde_json::Value::Bool(super::mux_restart::placeholder_wanted(use_mux, pending.len(), last_failed));
    out["mux_restarting"] = serde_json::Value::Bool(restarting);
    out["restart_pending"] = serde_json::json!(pending.len());
    out["restart_pending_names"] = serde_json::json!(super::mux_watch::labels(pending));
}

/// 這次重啟的接回結果放進清單（欄位 `restart_result`；這次執行還沒重啟過就不放，畫面照舊判斷）。
/// 內容直接取自接回結果檔（通知頁讀的是同一份），不另算名單：
/// - `id`：這次重啟的識別（見 `mux_restart::begin_resume`），畫面用它分辨是不是上一次的結果
/// - `state`：`running`（接回中，含等重新登入、等記憶體）或 `done`
/// - `resumed`：接回的名字；`failed`：沒接回的名字與白話原因
/// - `skipped`：沒有重開、也不算失敗的名字與原因（已經開著、別條路正在開、本人封存）；畫面把它們算進已知名單，不當成「不在記錄裡」
///
/// 結果檔是別的原因寫的（例如終端服務中斷），或是這次重啟還沒寫第一筆（時間早於識別）時，一律當作接回中、名單空
#[cfg(desktop)]
fn add_restart_result(out: &mut serde_json::Value, id: Option<u64>, status: &serde_json::Value) {
    let Some(id) = id else { return };
    let mine = status.get("cause").and_then(|c| c.as_str()) == Some("重啟") && status.get("at").and_then(|a| a.as_u64()).is_some_and(|at| at >= id);
    let names = |k: &str| -> Vec<String> { status.get(k).and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|n| n.as_str().map(String::from)).collect()).unwrap_or_default() };
    let pairs = |k: &str| -> Vec<serde_json::Value> {
        status
            .get(k)
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|f| Some(serde_json::json!({ "name": f.get("name")?.as_str()?, "reason": f.get("reason").and_then(|r| r.as_str()).unwrap_or("") }))).collect())
            .unwrap_or_default()
    };
    let (state, resumed, failed, skipped) = if mine {
        (if status.get("state").and_then(|s| s.as_str()) == Some("done") { "done" } else { "running" }, names("resumed"), pairs("failed"), pairs("skipped"))
    } else {
        ("running", Vec::new(), Vec::new(), Vec::new())
    };
    out["restart_result"] = serde_json::json!({ "id": id, "state": state, "resumed": resumed, "failed": failed, "skipped": skipped });
}

/// 從資料資料夾讀接回結果檔（通知頁讀的同一份）再放進清單。`collect` 走這一條：傳錯資料夾（例如工作資料夾）就讀不到，會停在接回中
#[cfg(desktop)]
fn add_restart_result_from_dir(out: &mut serde_json::Value, id: Option<u64>, data_dir: &std::path::Path) {
    add_restart_result(out, id, &super::auto_resume::read_status(data_dir));
}

/// 本機 Claude 視窗名單 → 工作管理員用的列（#2498 H4a）：名字換成 ASN 用的名字（換算只有 `NameMap::effective_windows` 一份）。
/// 工作管理員的列、認得夥伴存檔（known-partners.json）的顯示名、夥伴視窗的終端標題，全都是 ASN 用的名字；只有 sessions 檔讀來的視窗名是現名，
/// 不換的話同一位會被列成「開著」和「沒開」兩列。「關閉」「叫醒」也靠這個名字找人（前端 findFriend 比的是名單上的名字）。
/// 讀不到名單（None）就回錯，不當成沒有程式；對照表是空的就名字原樣。鎖只在換名字這一下持有（`collect` 後面的程序掃描很慢）
#[cfg(desktop)]
pub(crate) fn claude_named(read: Option<Vec<Window>>, names: &crate::bridge::name_map::SharedNames) -> Result<Vec<Window>, String> {
    let list = read.ok_or_else(|| "讀不到本機視窗清單".to_string())?;
    Ok(crate::bridge::name_map::read_names(names).effective_windows(list))
}

/// 讀真實環境：視窗名單、程序掃描、終端面板（呼叫端給）、認得的名字。讀不到視窗名單就回錯（畫面顯示暫時讀不到，不當成沒有程式）。
/// `names`＝共用的名字對照表（橋寫、這裡只讀）
#[cfg(desktop)]
pub(crate) fn collect(work_dir: &std::path::Path, data_dir: &std::path::Path, node: &str, asn_window: &str, terms: Vec<TermIn>, partners: Vec<PartnerRef>, use_mux: bool, names: &crate::bridge::name_map::SharedNames) -> Result<serde_json::Value, String> {
    use crate::bridge::{engines, known, procscan, roster};
    let home = crate::identity::home_dir();
    let now = crate::heartbeat::now_ms();
    // 判斷「讀不到」：read_local_with 在 sessions 目錄存在卻讀不開時回 None（目錄不存在＝還沒有任何 session，回空清單）。
    // 這裡 None 直接回錯、整張清單不出；claude_ok 仍照實填，讓 build 不依賴呼叫端的這個處理
    let claude_read = roster::read_local_with(&home.join(".claude").join("sessions"), &home.join(".asn").join("status"), crate::heartbeat::session_alive, 0, "", now);
    let claude_ok = claude_read.is_some();
    let claude = claude_named(claude_read, names)?;
    let pi = engines::pi::read_windows(&engines::pi::windows_dir(&home), now, crate::heartbeat::pid_alive);
    // 已登記成視窗的程序不再列成「自己開的」（同名單的做法）
    let skip: Vec<u32> = claude.iter().chain(pi.iter()).map(|w| w.pid).filter(|p| *p != 0).collect();
    let procs = procscan::scan_system_excluding(&skip);
    let known_entries = known::Known::load(&work_dir.join(known::KNOWN_FILE), now).entries();
    let mailbox = crate::envc::get("ASN_MAILBOX_NAME").filter(|s| !s.trim().is_empty()).unwrap_or_else(|| format!("{node}-收發室"));
    let protected = vec![mailbox, asn_window.to_string()];
    let all_sessions = stuck_resume::all_session_files();
    let src = Sources { claude, claude_ok, pi, procs, terms, partners, all_sessions, known: known_entries, protected, own_pid: std::process::id(), now_ms: now };
    let mut out = serde_json::to_value(build(&switch::RealOs, &src)).map_err(|e| e.to_string())?;
    add_restart_state(&mut out, super::mux_restart::is_restarting(), &super::mux_restart::STASH.get(), use_mux, super::mux_restart::last_failed());
    // 這次重啟的接回結果：直接讀通知頁用的那份接回結果檔
    add_restart_result_from_dir(&mut out, super::mux_restart::resume_id(), data_dir);
    // 壓縮次數（#1852）：只有 Claude 視窗有；內建收發室還沒數過的視窗是 null（畫面顯示「—」）
    if let Some(rows) = out.get_mut("rows").and_then(|r| r.as_array_mut()) {
        for r in rows.iter_mut().filter(|r| r.get("kind").and_then(|k| k.as_str()) == Some("claude")) {
            let sid = r.get("session_id").and_then(|k| k.as_str()).unwrap_or("").to_string();
            r["compact"] = crate::bridge::compact::row_json(&sid);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests;
