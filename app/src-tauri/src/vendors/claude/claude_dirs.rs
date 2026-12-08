//! 這台電腦的 Claude 設定資料夾（唯一出口，asn#3061）。
//!
//! 讀（視窗名單、找對話檔、用量、工作資料夾候選）看聯集：`CLAUDE_CONFIG_DIR` 列的（逗號可多個）、`~/.claude`、`~/.config/claude`。
//! ASN 自己的環境不一定和每個視窗一樣（服務、桌面圖示開的 App 拿不到殼層的變數），只看其中一邊就會漏掉另一邊的視窗。
//! 寫設定檔不走這裡：只寫一個資料夾，規則在 `compact_window::config_dir_from`。

use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::ffi::{OsStr, OsString};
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

/// 同一件事只記一次（名單每幾秒讀一次，不能每次都寫）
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
    fn age(&self) -> (u64, u64) {
        let n = |k: &str| self.value.get(k).and_then(Value::as_u64).unwrap_or(0);
        (n("startedAt"), n("updatedAt"))
    }
}

fn read_record(path: PathBuf) -> Option<Record> {
    let value = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
    Some(Record { path, value })
}

/// 各資料夾的 `*.json` 合起來讀，同一個檔名（＝程序編號）只留較新的那筆；壞檔略過。
/// 第二個值＝每個資料夾都讀得到（不存在算讀得到、裡面沒東西）；有一個存在卻讀不開是 false，並記下是哪一個
pub(crate) fn records(dirs: &Dirs) -> (Vec<Record>, bool) {
    let mut out: Vec<Record> = Vec::new();
    let mut at: HashMap<OsString, usize> = HashMap::new();
    let mut complete = true;
    for dir in dirs.iter() {
        let rd = match std::fs::read_dir(dir) {
            Ok(r) => r,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => {
                log_once(format!("[Claude 資料夾] 讀不開：{}（{e}）", dir.display()));
                complete = false;
                continue;
            }
        };
        for entry in rd.flatten() {
            let path = entry.path();
            if path.extension().is_none_or(|x| x != "json") {
                continue;
            }
            let Some(r) = read_record(path) else { continue };
            match at.get(&entry.file_name()) {
                Some(&i) => {
                    if r.age() > out[i].age() {
                        out[i] = r;
                    }
                }
                None => {
                    at.insert(entry.file_name(), out.len());
                    out.push(r);
                }
            }
        }
    }
    (out, complete)
}

/// 指定程序編號的那一筆（`<pid>.json`）：只看 `accept` 收的，多筆取較新的
pub(crate) fn record_of(dirs: &Dirs, pid: u32, accept: impl Fn(&Value) -> bool) -> Option<Record> {
    let file = format!("{pid}.json");
    dirs.iter().filter_map(|d| read_record(d.join(&file))).filter(|r| accept(&r.value)).reduce(|a, b| if b.age() > a.age() { b } else { a })
}

#[cfg(test)]
#[path = "claude_dirs/tests.rs"]
mod tests;
