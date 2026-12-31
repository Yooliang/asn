use super::owner::Found;
use super::{Session, StoreTerm, TermService};
use crate::bridge::procscan;
use crate::launch::stuck_resume::PartnerRef;
use crate::launch::switch::{self, Os, Proc};
use crate::launch::wezterm::{Fs, Runner};
use crate::partner::id::PartnerId;
use crate::partner::record::TermId;
use std::path::PathBuf;
use std::sync::Arc;

/// 從起點往上最多讀幾層的命令列找包裝殼
const WRAPPER_DEPTH: usize = 8;
/// `sh -c` 版包裝殼接在腳本後面的固定參數（組法見 `local::mux_wrapped_argv_sh`）
const SH_WRAP_NAME: &str = "asn-wrap";

/// 收發橋交來的一位：拿來認他在哪一列
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct TermSeen {
    /// 程序編號（沒有程序可看的是 0）
    pub pid: u32,
    /// 目前的對話編號
    pub session: Option<String>,
    pub partner: PartnerId,
    /// 視窗開著、還在等本人按確認（沒進到對話）：代號只給本機看畫面用，不寫到列上
    pub waiting: bool,
}

/// 認到的是哪一列
enum Spot {
    /// 現行的列（終端面板編號）
    Current(String),
    /// 暫時接不回的列（終端鍵）
    Parked(TermId),
}

/// 本機看畫面照夥伴代號找列的條件（見 `TermService::view_key`）：列上記的代號，或看畫面那份記錄裡有這一列
pub(super) struct ViewKey {
    id: PartnerId,
    noted: Vec<TermId>,
}

impl ViewKey {
    /// 現行的列是不是這一位
    pub(super) fn current(&self, s: &Session) -> bool {
        self.holds(s.partner_id.as_ref(), session_key(s))
    }

    /// 暫時接不回的列是不是這一位
    pub(super) fn parked(&self, t: &StoreTerm) -> bool {
        self.holds(t.partner_id.as_ref(), parked_key(t))
    }

    fn holds(&self, on_row: Option<&PartnerId>, key: Option<TermId>) -> bool {
        on_row == Some(&self.id) || key.is_some_and(|k| self.noted.contains(&k))
    }
}

/// 回「有工作階段紀錄的程序編號」清單的來源
pub(super) type SessionPids = Arc<dyn Fn() -> Vec<u32> + Send + Sync>;

/// 正式：讀本機 Claude 的工作階段檔（讀不到就是空清單，中途程序仍會靠引擎判斷擋下）。測試一律空的，不讀這台電腦真的記錄
pub(super) fn default_session_pids() -> SessionPids {
    Arc::new(|| {
        #[cfg(not(test))]
        {
            let records = crate::launch::console::read_every_session(crate::claude_dirs::session_dirs());
            records.iter().filter_map(|s| u32::try_from(s.get("pid")?.as_u64()?).ok()).collect()
        }
        #[cfg(test)]
        {
            Vec::new()
        }
    })
}

/// 只拿來認列、算終端鍵的列資料：鍵的格式只在 [`PartnerRef::term_key`]，其他欄位留空
fn key_row(id: &str, mux: bool, gui_pid: u32, started_ms: Option<u64>) -> PartnerRef {
    PartnerRef { id: id.to_string(), name: String::new(), session_id: String::new(), mux, gui_pid, started_ms, cwd: String::new() }
}

fn session_row(s: &Session) -> PartnerRef {
    key_row(&s.id, s.window.mux, s.window.gui_pid, s.window.started_ms)
}

fn parked_row(t: &StoreTerm) -> PartnerRef {
    key_row(&t.id, t.mux, t.pid, t.started_ms)
}

/// 現行列的終端鍵
pub(super) fn session_key(s: &Session) -> Option<TermId> {
    session_row(s).term_key()
}

/// 暫時接不回的列的終端鍵
pub(super) fn parked_key(t: &StoreTerm) -> Option<TermId> {
    parked_row(t).term_key()
}

/// 包裝殼腳本裡認某一列用的暗號字樣，配上那一列的資料
fn marked(nonce: Option<&str>, row: PartnerRef) -> Option<(String, PartnerRef)> {
    Some((format!("[asn-exit {} ", nonce?), row))
}

/// 這條命令列帶的包裝腳本：Windows 是 `-EncodedCommand` 解出來的字，Linux 是 `sh -c` 的腳本參數（後面要接 [`SH_WRAP_NAME`]）
fn wrapper_script(line: &str) -> Option<String> {
    if let Some(script) = switch::decoded_ps_command(line) {
        return Some(script);
    }
    let mut args = switch::parse_cmdline(line).into_iter().skip(1);
    if args.next()? != "-c" {
        return None;
    }
    let script = args.next()?;
    (args.next()? == SH_WRAP_NAME).then_some(script)
}

/// 這段父子鏈（子在前、父在後）逐段成立：兩端的建立時間都讀得到，而且子不早於父。
/// 先後的判法同 `switch::kill_set_with`；這裡任一端讀不到就不成立
fn lineage_holds(os: &dyn Os, chain: &[u32]) -> bool {
    let started: Vec<Option<u64>> = chain.iter().map(|p| os.started_ms(*p)).collect();
    started.windows(2).all(|pair| matches!((pair[0], pair[1]), (Some(child), Some(parent)) if child >= parent))
}

/// 中途的這個程序是不是引擎，或是判不出來（執行環境程序而命令列讀不到）
fn may_be_engine(os: &dyn Os, table: &[Proc], pid: u32) -> bool {
    let args = os.cmdline(pid).map(|l| switch::parse_cmdline(&l)).unwrap_or_default();
    table.iter().filter(|p| p.pid == pid).any(|p| procscan::engine_of_process(&p.name, &args).is_some() || (args.is_empty() && procscan::is_candidate_exe(&p.name)))
}

impl<R: Runner, F: Fs> TermService<R, F> {
    /// `path` 是起點到終端程序的父子鏈（含兩端），`wrapper_at` 是包裝殼在裡面的位置。
    /// 兩端與包裝殼那一層以外的程序，沒有引擎程序、沒有工作階段紀錄的程序、沒有判不出來的執行環境程序，才回 true
    fn clear_between(&self, os: &dyn Os, table: &[Proc], path: &[u32], wrapper_at: usize) -> bool {
        let inner = 1..path.len().saturating_sub(1);
        let between: Vec<u32> = inner.filter(|i| *i != wrapper_at).map(|i| path[i]).collect();
        if between.is_empty() {
            return true;
        }
        let sessions = (self.session_pids)();
        !between.iter().any(|p| sessions.contains(p) || may_be_engine(os, table, *p))
    }

    /// 這個程序在對照表哪一列的窗格裡，回那一列的終端鍵。五條全成立才算：
    /// 1. 往上（含自己）最多 [`WRAPPER_DEPTH`] 層內有包裝殼，腳本裡帶某一列的結束暗號（沒有暗號的列認不到）；
    /// 2. 包裝殼更上面有那一列記的終端服務（或自己視窗）：程序編號與建立時間都相同；
    /// 3. 符合的列恰好一列；
    /// 4. 起點往上到那個終端程序，每一段的建立時間都讀得到，而且子不早於父；
    /// 5. 起點與那個終端程序之間（兩端不含、包裝殼那一層除外）沒有引擎程序、沒有工作階段紀錄的程序、沒有判不出來的執行環境程序。
    ///
    /// 只讀；讀程序時不持對照表的鎖
    pub(crate) fn term_of_process(&self, os: &dyn Os, pid: u32) -> Option<TermId> {
        let rows: Vec<(String, PartnerRef)> = {
            let g = self.inner.lock().unwrap();
            g.sessions.iter().filter_map(|s| marked(s.exit_nonce.as_deref(), session_row(s))).collect()
        };
        self.term_among(os, pid, rows)
    }

    /// 同 [`Self::term_of_process`]，暫時接不回的列也算在內。只給查終端狀態用：回的鍵不一定有現行的列
    pub(crate) fn term_of_process_with_parked(&self, os: &dyn Os, pid: u32) -> Option<TermId> {
        let rows: Vec<(String, PartnerRef)> = {
            let g = self.inner.lock().unwrap();
            let current = g.sessions.iter().filter_map(|s| marked(s.exit_nonce.as_deref(), session_row(s)));
            let parked = g.parked.iter().filter_map(|t| marked(t.exit_nonce.as_deref(), parked_row(t)));
            current.chain(parked).collect()
        };
        self.term_among(os, pid, rows)
    }

    /// 在給的這些列（暗號字樣, 列資料）裡照上面五條認
    fn term_among(&self, os: &dyn Os, pid: u32, rows: Vec<(String, PartnerRef)>) -> Option<TermId> {
        if rows.is_empty() {
            return None;
        }
        let table = os.processes();
        let mut chain = vec![pid];
        chain.extend(switch::ancestors(&table, pid));
        let (at, hits) = chain.iter().take(WRAPPER_DEPTH + 1).enumerate().find_map(|(at, p)| {
            let script = wrapper_script(&os.cmdline(*p)?)?;
            let hits: Vec<&PartnerRef> = rows.iter().filter(|(marker, _)| script.contains(marker.as_str())).map(|(_, row)| row).collect();
            (!hits.is_empty()).then_some((at, hits))
        })?;
        let above = &chain[at + 1..];
        // 每個對得上終端程序的列，連同那個程序在鏈裡的位置
        let mut anchored = hits.into_iter().filter_map(|r| {
            let up = above.iter().position(|p| *p == r.gui_pid)?;
            (os.started_ms(r.gui_pid) == r.started_ms).then_some((r, at + 1 + up))
        });
        let (row, host_at) = anchored.next()?;
        if anchored.next().is_some() {
            return None;
        }
        let path = &chain[..=host_at];
        if !lineage_holds(os, path) || !self.clear_between(os, &table, path, at) {
            return None;
        }
        row.term_key()
    }

    /// 終端鍵現在是哪一列（回終端面板編號）。只看現行的列，暫時接不回的不算
    pub(crate) fn row_of_term(&self, term: &TermId) -> Option<String> {
        let g = self.inner.lock().unwrap();
        g.sessions.iter().find(|s| session_key(s).as_ref() == Some(term)).map(|s| s.id.clone())
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub(crate) fn mux_row_of_process(&self, os: &dyn Os, pid: u32) -> Option<String> {
        if !self.use_mux {
            return None;
        }
        let row = self.row_of_term(&self.term_of_process(os, pid)?)?;
        let g = self.inner.lock().unwrap();
        g.sessions.iter().any(|s| s.id == row && s.window.mux && super::open_wait::is_partner_window(&s.profile, &s.kind)).then_some(row)
    }

    fn row_of_session(&self, session: &str) -> Option<String> {
        let g = self.inner.lock().unwrap();
        let mut hits = g.sessions.iter().filter(|s| s.session_id.as_deref() == Some(session));
        let first = hits.next()?.id.clone();
        hits.next().is_none().then_some(first)
    }

    /// 開窗時帶了這段對話的暫時接不回的列：現行的列沒有一列帶著它、而且剛好一列才回
    fn parked_of_session(&self, session: &str) -> Option<TermId> {
        let g = self.inner.lock().unwrap();
        if g.sessions.iter().any(|s| s.session_id.as_deref() == Some(session)) {
            return None;
        }
        let mut hits = g.parked.iter().filter(|t| t.session_id.as_deref() == Some(session));
        let first = hits.next()?;
        if hits.next().is_some() { None } else { parked_key(first) }
    }

    /// 同 [`Self::term_of_process`]，只在暫時接不回的列裡認
    fn term_of_parked(&self, os: &dyn Os, pid: u32) -> Option<TermId> {
        let rows: Vec<(String, PartnerRef)> = {
            let g = self.inner.lock().unwrap();
            g.parked.iter().filter_map(|t| marked(t.exit_nonce.as_deref(), parked_row(t))).collect()
        };
        self.term_among(os, pid, rows)
    }

    pub(super) fn row_opener(&self, os: &dyn Os, pid: u32) -> Option<String> {
        self.spot_of_process(os, pid).and_then(|spot| self.opener_of_spot(&spot))
    }

    fn spot_of_process(&self, os: &dyn Os, pid: u32) -> Option<Spot> {
        if let Some(row) = self.term_of_process(os, pid).and_then(|term| self.row_of_term(&term)) {
            return Some(Spot::Current(row));
        }
        self.term_of_parked(os, pid).map(Spot::Parked)
    }

    fn spot_of_talk(&self, seen: &TermSeen) -> Option<Spot> {
        let session = seen.session.as_deref()?;
        self.row_of_session(session).map(Spot::Current).or_else(|| self.parked_of_session(session).map(Spot::Parked))
    }

    /// 現行列的終端鍵（照面板編號）
    fn key_of_row(&self, row: &str) -> Option<TermId> {
        self.inner.lock().unwrap().sessions.iter().find(|s| s.id == row).and_then(session_key)
    }

    fn opener_of_spot(&self, spot: &Spot) -> Option<String> {
        let g = self.inner.lock().unwrap();
        match spot {
            Spot::Current(row) => g.sessions.iter().find(|s| s.id == *row)?.opened_by.clone(),
            Spot::Parked(key) => g.parked.iter().find(|t| parked_key(t).as_ref() == Some(key))?.opened_by.clone(),
        }
    }

    pub(super) fn is_codex_row(&self, row: &str) -> bool {
        self.inner.lock().unwrap().sessions.iter().any(|s| s.id == row && s.engine == crate::bridge::engines::codex::ENGINE_ID)
    }

    pub(crate) fn note_partners(&self, os: &dyn Os, seen: &[TermSeen]) -> Result<(), String> {
        let mut on_rows: Vec<(String, &PartnerId)> = Vec::new();
        let mut viewable: Vec<(TermId, PartnerId)> = Vec::new();
        let mut found = Vec::new();
        for s in seen {
            let by_process = self.spot_of_process(os, s.pid);
            let sure = by_process.is_some() || s.pid == 0;
            let spot = by_process.or_else(|| self.spot_of_talk(s));
            found.push(Found::new(s, spot.as_ref().filter(|_| sure).map(|spot| self.opener_of_spot(spot))));
            match spot {
                Some(Spot::Current(row)) if !s.waiting && !self.is_codex_row(&row) => on_rows.push((row, &s.partner)),
                Some(Spot::Current(row)) => viewable.extend(self.key_of_row(&row).map(|key| (key, s.partner.clone()))),
                Some(Spot::Parked(key)) => viewable.push((key, s.partner.clone())),
                None => {}
            }
        }
        let mut changed = false;
        {
            let mut g = self.inner.lock().unwrap();
            for (row, id) in on_rows {
                for s in g.sessions.iter_mut() {
                    let want = if s.id == row { Some(id.clone()) } else { s.partner_id.clone().filter(|held| held != id) };
                    changed |= s.partner_id != want;
                    s.partner_id = want;
                }
            }
            g.viewable = viewable;
        }
        let saved = if changed { self.persist() } else { Ok(()) };
        self.note_owners(os, &found).and(saved)
    }

    pub(super) fn view_key(&self, partner_id: Option<&PartnerId>) -> Option<ViewKey> {
        let id = partner_id?.clone();
        let g = self.inner.lock().unwrap();
        let noted = g.viewable.iter().filter(|entry| entry.1 == id).map(|entry| entry.0.clone()).collect();
        Some(ViewKey { id, noted })
    }

    /// 對照表現在有哪些列、各在現行還是暫時接不回。收發橋看它有沒有變：變了就不等間隔、馬上再認一次
    #[cfg_attr(any(test, not(feature = "gui")), allow(dead_code))]
    pub(crate) fn table_layout(&self) -> u64 {
        use std::hash::{Hash, Hasher};
        let g = self.inner.lock().unwrap();
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        for s in &g.sessions {
            (false, &s.id).hash(&mut hasher);
        }
        for t in &g.parked {
            (true, &t.id).hash(&mut hasher);
        }
        hasher.finish()
    }
}

/// 讀 `/proc` 的程序來源（非 Windows 用；`switch::RealOs` 在那邊讀不到程序表與命令列）。
/// 判活與建立時間走 `heartbeat`。只讀：不關視窗、不結束程序
pub(crate) struct ProcOs {
    root: PathBuf,
}

impl ProcOs {
    // Windows 的正式程式用 `switch::RealOs`
    #[cfg_attr(windows, allow(dead_code))]
    pub(crate) fn new() -> Self {
        Self::at(PathBuf::from("/proc"))
    }

    /// 根路徑可換（測試給假的資料夾）
    pub(crate) fn at(root: PathBuf) -> Self {
        Self { root }
    }

    fn read_proc(&self, pid: u32) -> Option<Proc> {
        let dir = self.root.join(pid.to_string());
        let stat = std::fs::read_to_string(dir.join("stat")).ok()?;
        // 程序名可能含空白和括號，所以從最後一個「)」之後切：第 2 欄是父程序
        let ppid = stat.rsplit_once(')')?.1.split_whitespace().nth(1)?.parse().ok()?;
        // 程序名讀不到就留空：只影響引擎判斷，親子關係照用
        let name = std::fs::read_to_string(dir.join("comm")).unwrap_or_default().trim().to_lowercase();
        Some(Proc { pid, ppid, name })
    }
}

impl Os for ProcOs {
    /// 以 NUL 分隔的參數組回一條命令列，需要的加引號，`switch::parse_cmdline` 才拆得回原樣
    fn cmdline(&self, pid: u32) -> Option<String> {
        let raw = std::fs::read(self.root.join(pid.to_string()).join("cmdline")).ok()?;
        let body = raw.strip_suffix(&[0]).unwrap_or(&raw);
        if body.is_empty() {
            return None;
        }
        let args: Vec<String> = body.split(|b| *b == 0).map(|a| String::from_utf8_lossy(a).into_owned()).collect();
        Some(crate::launch::local::win_cmdline(&args))
    }
    fn processes(&self) -> Vec<Proc> {
        // 整個讀不到就是空表：呼叫端認不到任何程序（回 None），不會認錯
        let Ok(entries) = std::fs::read_dir(&self.root) else { return Vec::new() };
        entries.flatten().filter_map(|e| self.read_proc(e.file_name().to_str()?.parse().ok()?)).collect()
    }
    fn alive(&self, pid: u32) -> bool {
        crate::heartbeat::pid_alive(pid)
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        crate::heartbeat::process_started_ms(pid)
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Err("這個程序來源只讀，不結束程序".into())
    }
}

#[cfg(test)]
#[path = "term_ident_tests.rs"]
mod tests;
