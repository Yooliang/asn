//! 這台電腦的 Claude 設定資料夾（唯一出口，asn#3061）。
//!
//! 讀（視窗名單、找對話檔、用量、工作資料夾候選）看聯集：`CLAUDE_CONFIG_DIR` 列的（逗號可多個）、`~/.claude`、`~/.config/claude`。
//! ASN 自己的環境不一定和每個視窗一樣（服務、桌面圖示開的 App 拿不到殼層的變數），只看其中一邊就會漏掉另一邊的視窗。
//! 寫設定檔不走這裡：只寫一個資料夾，規則在 `compact_window::config_dir_from`。

use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const ENV: &str = "CLAUDE_CONFIG_DIR";

/// 一組要一起看的資料夾（各設定資料夾的 `sessions`，或各個 `projects`）。單一路徑可以直接轉成它。
/// 排前面的優先：環境變數列的在前
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Dirs(Vec<PathBuf>);

impl Dirs {
    pub fn iter(&self) -> std::slice::Iter<'_, PathBuf> {
        self.0.iter()
    }
    /// 優先的那一個；一個都沒有回空路徑
    pub fn first(&self) -> PathBuf {
        self.0.first().cloned().unwrap_or_default()
    }
    /// 每個資料夾旁邊叫 `folder` 的資料夾（`<設定資料夾>/sessions` → `<設定資料夾>/projects`）
    pub fn sibling(&self, folder: &str) -> Dirs {
        Dirs(self.0.iter().map(|d| d.parent().unwrap_or(d).join(folder)).collect())
    }
}

impl From<Vec<PathBuf>> for Dirs {
    fn from(v: Vec<PathBuf>) -> Dirs {
        Dirs(v)
    }
}
impl From<PathBuf> for Dirs {
    fn from(p: PathBuf) -> Dirs {
        Dirs(vec![p])
    }
}
impl From<&PathBuf> for Dirs {
    fn from(p: &PathBuf) -> Dirs {
        Dirs(vec![p.clone()])
    }
}
impl From<&Path> for Dirs {
    fn from(p: &Path) -> Dirs {
        Dirs(vec![p.to_path_buf()])
    }
}
impl From<&Dirs> for Dirs {
    fn from(d: &Dirs) -> Dirs {
        d.clone()
    }
}

/// 同一件事只記一次（每次讀都會經過）
fn log_once(line: String) {
    static SEEN: Mutex<Option<HashSet<String>>> = Mutex::new(None);
    if SEEN.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashSet::new).insert(line.clone()) {
        elog!("{line}");
    }
}

/// 這個程序的 `CLAUDE_CONFIG_DIR`
#[cfg(not(test))]
pub(crate) fn env_value() -> Option<OsString> {
    std::env::var_os(ENV)
}

/// 測試建置：當作沒設，開發機自己的設定資料夾不會混進測試。要測環境變數的，直接給 `roots_from` 值
#[cfg(test)]
pub(crate) fn env_value() -> Option<OsString> {
    None
}

/// 環境變數列的資料夾。相對路徑略過：ASN 與視窗的目前資料夾不同，接出來會是別的地方
pub(crate) fn env_roots(env: Option<&OsStr>) -> Vec<PathBuf> {
    let Some(v) = env else { return Vec::new() };
    let mut out = crate::compact_window::config_dir_list(&v.to_string_lossy());
    out.retain(|p| {
        let ok = p.is_absolute();
        if !ok {
            log_once(format!("[Claude 資料夾] {ENV} 裡的相對路徑略過：{}", p.display()));
        }
        ok
    });
    out
}

/// 要讀的設定資料夾（聯集、去重；指到同一個地方的連結只算一次）。`home` 是空的就不接家目錄那兩個
pub(crate) fn roots_from(env: Option<&OsStr>, home: &Path) -> Vec<PathBuf> {
    let mut all = env_roots(env);
    if !home.as_os_str().is_empty() {
        all.push(home.join(".claude"));
        all.push(home.join(".config").join("claude"));
    }
    let mut seen: HashSet<PathBuf> = HashSet::new();
    all.retain(|p| seen.insert(std::fs::canonicalize(p).unwrap_or_else(|_| p.clone())));
    all
}

/// 真實環境要讀的設定資料夾
pub(crate) fn read_roots() -> Vec<PathBuf> {
    roots_from(env_value().as_deref(), &crate::claude_accounts::claude_home())
}

/// `<各設定資料夾>/<folder>`
pub(crate) fn under(roots: &[PathBuf], folder: &str) -> Dirs {
    Dirs(roots.iter().map(|r| r.join(folder)).collect())
}

/// 工作階段記錄的資料夾（`<pid>.json`）
pub(crate) fn session_dirs() -> Dirs {
    under(&read_roots(), "sessions")
}

/// 對話記錄檔的資料夾
pub(crate) fn project_dirs() -> Dirs {
    under(&read_roots(), "projects")
}

/// 一筆工作階段記錄與它所在的檔
pub(crate) struct Record {
    pub path: PathBuf,
    pub value: Value,
}

impl Record {
    /// 同一個程序編號兩邊都有檔時誰比較新：舊資料夾的殘檔加上編號重用，會冒出一扇假視窗
    fn rank(&self) -> (u64, u64, bool) {
        let n = |k: &str| self.value.get(k).and_then(Value::as_u64).unwrap_or(0);
        // 一樣新的話，現在讀到的贏過沿用的
        (n("startedAt"), n("updatedAt"), self.value.get(STALE).is_none())
    }
}

/// 讀不開時沿用的舊記錄帶這個欄位：只能拿來顯示與擋重複開窗，不能照它關、重開視窗（`switch::resolve`）
pub(crate) const STALE: &str = "asnStale";

/// 看過的資料夾：上次讀到的內容、現在是不是讀不開
#[derive(Default)]
struct Last {
    files: HashMap<OsString, Value>,
    failing: bool,
}

static LAST: Mutex<Option<HashMap<PathBuf, Last>>> = Mutex::new(None);

fn last_of<T>(dir: &Path, f: impl FnOnce(&mut Last) -> T) -> T {
    f(LAST.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).entry(dir.to_path_buf()).or_default())
}

/// 讀不開與恢復各記一次（名單每幾秒讀一次，狀態沒變不重寫）
fn note_failing(dir: &Path, error: Option<&std::io::Error>) {
    if last_of(dir, |l| std::mem::replace(&mut l.failing, error.is_some())) == error.is_some() {
        return;
    }
    match error {
        Some(e) => elog!("[Claude 資料夾] 讀不開，這裡的視窗沿用上次讀到的：{}（{e}）", dir.display()),
        None => elog!("[Claude 資料夾] 恢復讀得到：{}", dir.display()),
    }
}

/// 舊記錄標上 `STALE`。程序編號已經換給別的程序的不沿用（結束了的由呼叫端的判活濾掉）
fn stale(path: PathBuf, mut value: Value) -> Option<Record> {
    let n = |k: &str| value.get(k).and_then(Value::as_u64);
    if let Some(pid) = n("pid").and_then(|p| u32::try_from(p).ok()) {
        if !crate::bridge::roster::same_process(n("startedAt").unwrap_or(0), crate::heartbeat::process_started_ms(pid)) {
            return None;
        }
    }
    value.as_object_mut()?.insert(STALE.into(), Value::Bool(true));
    Some(Record { path, value })
}

fn parse(path: PathBuf, text: &str) -> Option<Record> {
    Some(Record { value: serde_json::from_str(text).ok()?, path })
}

/// 讀不開的 `<pid>.json` 還有沒有主人。沒有的是殘檔（例如用 sudo 開過一次留下的）。
/// 判活和名單同一個出口（`heartbeat::session_alive`）；Windows 沒權限查的程序算活著。
/// 程序比這個檔最後寫入的時間晚很多才建立＝編號換人了。查不了判活的平台一律當還在
fn still_held(path: &Path, pid: u32) -> bool {
    if !cfg!(any(windows, target_os = "linux")) {
        return true;
    }
    let written = modified_ms(path).unwrap_or(0);
    crate::heartbeat::session_alive(pid, 0) && crate::bridge::roster::same_process(written, crate::heartbeat::process_started_ms(pid))
}

fn modified_ms(path: &Path) -> Option<u64> {
    let t = std::fs::metadata(path).and_then(|m| m.modified()).ok()?;
    Some(t.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// `<pid>.json` 的程序編號
fn pid_of(path: &Path) -> Option<u32> {
    path.file_stem()?.to_str()?.parse().ok()
}

/// 一個資料夾讀到的東西
struct DirRead {
    found: Vec<(OsString, Record)>,
    /// None＝讀得到；Some(true)＝有讀不開的、但知道裡面的狀況；Some(false)＝讀不開、不知道裡面有什麼
    unread: Option<bool>,
    /// 資料夾本身讀得到時：讀不開、程序還在跑的那幾個檔的程序編號。整個資料夾讀不開＝None
    hidden: Option<Vec<u32>>,
}

fn dir_records(dir: &Path) -> DirRead {
    let listed = std::fs::read_dir(dir).and_then(|rd| rd.collect::<std::io::Result<Vec<_>>>());
    let entries = match listed {
        Ok(v) => v,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            note_failing(dir, None);
            last_of(dir, |l| l.files.clear());
            return DirRead { found: Vec::new(), unread: None, hidden: Some(Vec::new()) };
        }
        Err(e) => {
            note_failing(dir, Some(&e));
            let old = last_of(dir, |l| l.files.clone());
            let has_old = !old.is_empty();
            let found = old.into_iter().filter_map(|(f, v)| Some((f.clone(), stale(dir.join(&f), v)?))).collect();
            return DirRead { found, unread: Some(has_old), hidden: None };
        }
    };
    let (mut out, mut now) = (Vec::new(), HashMap::new());
    // 列得出檔名、檔卻讀不開也算讀不開。`blind`＝連檔的資訊都拿不到（資料夾少了進入權限）
    let (mut error, mut blind, mut hidden) = (None, false, Vec::new());
    for entry in entries {
        let (file, path) = (entry.file_name(), entry.path());
        if path.extension().is_none_or(|x| x != "json") {
            continue;
        }
        match std::fs::read_to_string(&path) {
            Ok(text) => {
                let Some(r) = parse(path, &text) else { continue };
                now.insert(file.clone(), r.value.clone());
                out.push((file, r));
            }
            // 剛好刪掉了、內容壞掉：和以前一樣略過
            Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::InvalidData) => {}
            Err(e) => {
                // 不是 `<pid>.json` 的不是視窗記錄；程序沒在跑的是殘檔。都略過、不算不完整
                let Some(pid) = pid_of(&path).filter(|&p| still_held(&path, p)) else {
                    log_once(format!("[Claude 資料夾] 讀不開、也沒有對應的執行中程序，略過：{}（{e}）", path.display()));
                    continue;
                };
                log_once(format!("[Claude 資料夾] 讀不開執行中視窗的記錄：{}（{e}）", path.display()));
                error = Some(e);
                hidden.push(pid);
                match last_of(dir, |l| l.files.get(&file).cloned()) {
                    Some(v) => {
                        now.insert(file.clone(), v.clone());
                        out.extend(stale(path, v).map(|r| (file, r)));
                    }
                    None => blind |= std::fs::metadata(&path).is_err(),
                }
            }
        }
    }
    note_failing(dir, error.as_ref());
    last_of(dir, |l| l.files = now);
    // 只是個別的檔讀不開：資料夾照樣算讀到了，名單跟著其他檔更新
    let unread = error.map(|_| !blind || !out.is_empty());
    DirRead { found: out, unread, hidden: (!blind).then_some(hidden) }
}

/// 這次讀的完整程度
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Coverage {
    /// 每個資料夾都讀得到
    Complete,
    /// 有資料夾讀不開：那邊是上次讀到的（剛啟動就沒有），其他是現在的。「名單上沒有」不代表視窗已經結束
    Partial,
    /// 一個資料夾都沒讀到、也沒有舊內容：什麼都不知道
    Nothing,
}

/// 各資料夾的 `*.json` 合起來讀，同一個檔名（＝程序編號）只留較新的那筆；壞檔略過，不存在的資料夾當裡面沒東西。
/// 某個資料夾存在卻讀不開時，其他照讀，它沿用上次讀到的（標 `STALE`）
pub(crate) fn records(dirs: &Dirs) -> (Vec<Record>, Coverage) {
    let mut out: Vec<Record> = Vec::new();
    let mut at: HashMap<OsString, usize> = HashMap::new();
    let (mut failed, mut known) = (false, false);
    for dir in dirs.iter() {
        let DirRead { found, unread, .. } = dir_records(dir);
        failed |= unread.is_some();
        // 不存在的資料夾不算「讀到了」：唯一有東西的那個讀不開時，不能拿空名單蓋掉舊的
        known |= unread.unwrap_or_else(|| dir.is_dir());
        for (file, r) in found {
            match at.get(&file) {
                Some(&i) => {
                    if r.rank() > out[i].rank() {
                        out[i] = r;
                    }
                }
                None => {
                    at.insert(file, out.len());
                    out.push(r);
                }
            }
        }
    }
    let coverage = match (failed, known) {
        (false, _) => Coverage::Complete,
        (true, true) => Coverage::Partial,
        (true, false) => Coverage::Nothing,
    };
    (out, coverage)
}

/// 每個資料夾都讀得到嗎。要拿「名單上沒有」當依據做事（清檔、停掉、再開一次）之前先問
pub(crate) fn complete(dirs: &Dirs) -> bool {
    records(dirs).1 == Coverage::Complete
}

/// 喚醒前問：這段對話是不是可能正開在讀不到的地方（開第二個視窗會互相覆蓋）。
/// 名單不完整時，要有一個資料夾能擔保這段對話沒開在讀不到的那邊，才不是「可能」：
/// 對話檔在它那邊，而且它全部讀得開；或只有個別執行中視窗的記錄讀不開、對話檔在那些程序啟動之後沒寫過
pub(crate) fn may_be_open_unseen(dirs: &Dirs, session: &str) -> bool {
    !complete(dirs) && !dirs.iter().filter(|d| d.is_dir()).any(|d| rules_out(d, session))
}

fn rules_out(dir: &Path, session: &str) -> bool {
    let Some(hidden) = dir_records(dir).hidden else { return false };
    // 最早啟動的那個讀不到的程序；有一個查不到啟動時間就無法擔保
    let Some(since) = hidden.iter().try_fold(u64::MAX, |a, &p| crate::heartbeat::process_started_ms(p).map(|s| a.min(s))) else { return false };
    let projects = Dirs::from(dir.parent().unwrap_or(dir).join("projects"));
    let mut files = crate::launch::resume::transcript_files(&projects, session, None).peekable();
    files.peek().is_some() && files.all(|f| hidden.is_empty() || (std::fs::File::open(&f).is_ok() && modified_ms(&f).is_some_and(|m| m < since)))
}

/// `may_be_open_unseen` 擋下時回的話
pub(crate) const UNSEEN_REFUSAL: &str = "暫時讀不到這段對話有沒有開著，沒有開新視窗。請稍後再試。若持續如此，請到那台電腦檢查";

/// 指定程序編號的那一筆（`<pid>.json`）：只看 `accept` 收的，多筆取較新的。檔讀不開、程序還在跑時沿用上次讀到的
pub(crate) fn record_of(dirs: &Dirs, pid: u32, accept: impl Fn(&Value) -> bool) -> Option<Record> {
    let file = format!("{pid}.json");
    dirs.iter()
        .filter_map(|d| match std::fs::read_to_string(d.join(&file)) {
            Ok(text) => parse(d.join(&file), &text),
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            // 只有這個檔讀不開（資料夾沒事）而程序沒在跑：殘檔
            Err(_) if std::fs::metadata(d.join(&file)).is_ok() && !still_held(&d.join(&file), pid) => None,
            Err(_) => last_of(d, |l| l.files.get(OsStr::new(&file)).cloned()).and_then(|v| stale(d.join(&file), v)),
        })
        .filter(|r| accept(&r.value))
        .reduce(|a, b| if b.rank() > a.rank() { b } else { a })
}

#[cfg(test)]
#[path = "claude_dirs/tests.rs"]
mod tests;
