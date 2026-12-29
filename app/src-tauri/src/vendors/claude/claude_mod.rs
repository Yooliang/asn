//! 自動幫 Claude Code 安裝 ASN 外掛（plugins/claude-mod，#134）。
//!
//! 外掛檔案隨 ASN 安裝包放在安裝資料夾的 `claude-mod\`（見 tauri.conf.json 的 bundle.resources）。
//! ASN 啟動後在背景做一次：找 `claude` → 查有沒有裝 `asn@asn`。
//! 規矩：
//! - 第一次（沒有標記檔 `claude-mod.json`）才預設安裝：`marketplace add` + `install --scope user`，裝好就是啟用。
//! - Claude Code 會把外掛複製進自己的快取（~/.claude/plugins/cache/...），不是直接讀 ASN 安裝資料夾，
//!   所以 ASN 更新後要主動讓它更新：標記裡的版本和安裝資料夾的外掛版本不同時，
//!   已安裝（不論啟用或停用）→ `marketplace update asn` 再 `update asn@asn --scope <list 給的>`；
//!   使用者已自行解除安裝 → 不重裝，只更新標記版本。
//! - 絕不 enable／disable：使用者停用的維持停用。
//! - 失敗不更新標記，下次啟動再試。
//! - 所有子程序：不開視窗、乾淨環境（同 launch/config.rs 的 child_env）、stdin 接空、有逾時；逾時只殺自己啟動的那個子程序。
//! - 找不到 claude、或安裝／更新失敗都不擋 ASN，只記一行 log 並把原因顯示在設定頁。
use crate::nowin::NoWindow;
use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use crate::launch::child_pipes::{ChildPipes, PIPE_DRAIN};

/// 外掛在 marketplace 裡的識別（外掛名@marketplace 名）
pub const PLUGIN_ID: &str = "asn@asn";
/// marketplace 名（`plugin marketplace update` 用）
pub const MARKETPLACE: &str = "asn";
/// 單一 claude 指令的逾時
pub const CMD_TIMEOUT: Duration = Duration::from_secs(60);
const MARKER_FILE: &str = "claude-mod.json";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// 已安裝（版本＝標記／外掛資料夾的版本）
    Installed(String),
    /// 使用者自行解除安裝了：不重裝
    Uninstalled,
    NoClaude,
    Failed(String),
    UpdateFailed(String),
}

impl Outcome {
    /// 設定頁那一行（純中文）
    pub fn line(&self) -> String {
        match self {
            Outcome::Installed(v) if v.is_empty() => "Claude 外掛：已安裝".into(),
            Outcome::Installed(v) => format!("Claude 外掛：已安裝（版本 {v}）"),
            Outcome::Uninstalled => "Claude 外掛：未安裝（已由使用者解除安裝，不會自動重裝）".into(),
            Outcome::NoClaude => "Claude 外掛：未安裝（找不到 Claude Code）".into(),
            Outcome::Failed(why) => format!("Claude 外掛：安裝失敗：{why}"),
            Outcome::UpdateFailed(why) => format!("Claude 外掛：更新失敗：{why}"),
        }
    }
}

impl Outcome {
    /// 回報給後台的狀態（名單回報的 mod 欄位）：state 是固定代號，version 只有已安裝才有，reason 是簡短中文原因
    pub fn report(&self) -> serde_json::Value {
        use serde_json::json;
        match self {
            Outcome::Installed(v) if v.is_empty() => json!({ "state": "installed" }),
            Outcome::Installed(v) => json!({ "state": "installed", "version": v }),
            Outcome::Uninstalled => json!({ "state": "removed" }),
            Outcome::NoClaude => json!({ "state": "no_claude" }),
            Outcome::Failed(why) => json!({ "state": "failed", "reason": report_reason(why) }),
            Outcome::UpdateFailed(why) => json!({ "state": "update_failed", "reason": report_reason(why) }),
        }
    }
}

/// 原因只留第一行、最多 100 字（後台上限 120 字），不帶換行與控制字元
fn report_reason(s: &str) -> String {
    short(s).chars().filter(|c| !c.is_control()).take(100).collect()
}

/// 這台電腦目前的外掛狀態（給內建收發室回報用）。None＝沒在檢查（例如 --shot 截圖模式），不回報。
static REPORT: Mutex<Option<serde_json::Value>> = Mutex::new(None);

pub fn set_report(v: Option<serde_json::Value>) {
    if let Ok(mut g) = REPORT.lock() {
        *g = v;
    }
}

pub fn current_report() -> Option<serde_json::Value> {
    REPORT.lock().ok().and_then(|g| g.clone())
}

pub struct RunOut {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    /// 指令已經結束（結束碼可信），但輸出管線被它留下的背景程序握著、結束後多等了一下還沒讀完：
    /// `stdout`／`stderr` 只是目前讀到的部分。靠輸出內容做判斷的地方不能把它當完整答案（#3232）
    pub truncated: bool,
}

pub trait Runner {
    fn run(&self, claude: &Path, args: &[&str]) -> Result<RunOut, String>;
}

/// 真正跑子程序的實作：不開視窗、env_clear＋乾淨環境、stdin 接空、逾時就殺掉自己啟動的子程序
pub struct RealRunner {
    pub env: HashMap<String, String>,
    pub timeout: Duration,
}

impl Runner for RealRunner {
    fn run(&self, claude: &Path, args: &[&str]) -> Result<RunOut, String> {
        let mut child = std::process::Command::new(claude)
            .args(args)
            .env_clear()
            .envs(&self.env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .no_window()
            .spawn()
            .map_err(|e| format!("無法執行 Claude Code（{e}）"))?;
        // 讀管線放到執行緒，避免輸出塞滿卡住（做法在 launch/child_pipes.rs，#3232）。
        // 逾時殺掉後不等這些執行緒（孫程序可能還握著管線）；正常結束後也只多等 PIPE_DRAIN，讀不完就拿目前讀到的並標示 truncated
        let pipes = ChildPipes::start(&mut child);
        let start = Instant::now();
        let code = loop {
            match child.try_wait() {
                Ok(Some(st)) => break st.code(),
                Ok(None) => {}
                Err(e) => return Err(format!("等待 Claude Code 失敗（{e}）")),
            }
            if start.elapsed() >= self.timeout {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Claude Code 超過 {} 秒沒有回應，已中止", self.timeout.as_secs().max(1)));
            }
            std::thread::sleep(Duration::from_millis(30));
        };
        let got = pipes.finish(PIPE_DRAIN);
        Ok(RunOut { code, stdout: String::from_utf8_lossy(&got.out).into_owned(), stderr: String::from_utf8_lossy(&got.err).into_owned(), truncated: !got.complete })
    }
}

/// 在 PATH 各資料夾找 claude（Windows 找 .exe／.cmd，其他系統找 claude）；PATH 找不到再看 extra（例如 ~/.local/bin）
pub fn find_claude(path_var: &OsStr, extra: &[PathBuf]) -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) { &["claude.exe", "claude.cmd"] } else { &["claude"] };
    std::env::split_paths(path_var)
        .chain(extra.iter().cloned())
        .find_map(|d| names.iter().map(|n| d.join(n)).find(|p| p.is_file()))
}

fn plugin_version(mod_dir: &Path) -> Option<String> {
    let t = std::fs::read_to_string(mod_dir.join(".claude-plugin").join("plugin.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&t).ok()?;
    v.get("version")?.as_str().map(String::from)
}

/// 標記檔裡的 (installedVersion, dir)；沒有或壞掉＝None（視為第一次）
fn read_marker(data_dir: &Path) -> Option<(String, Option<String>)> {
    let t = std::fs::read_to_string(data_dir.join(MARKER_FILE)).ok()?;
    let v: serde_json::Value = serde_json::from_str(&t).ok()?;
    let ver = v.get("installedVersion")?.as_str()?.to_string();
    Some((ver, v.get("dir").and_then(|x| x.as_str()).map(String::from)))
}

fn write_marker(data_dir: &Path, mod_dir: &Path, now_secs: u64) {
    let ver = plugin_version(mod_dir).unwrap_or_default();
    let body = serde_json::json!({ "installedVersion": ver, "installedAt": now_secs, "dir": mod_dir.to_string_lossy() });
    if let Err(e) = crate::settings::atomic::write(&data_dir.join(MARKER_FILE), format!("{}\n", serde_json::to_string_pretty(&body).unwrap_or_default()).as_bytes(), crate::settings::atomic::STATE) {
        elog!("[claude-mod] 寫標記檔失敗：{e}");
    }
}

fn short(s: &str) -> String {
    s.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("").chars().take(120).collect()
}

fn fail_text(what: &str, r: &RunOut) -> String {
    let detail = short(if r.stderr.trim().is_empty() { &r.stdout } else { &r.stderr });
    if detail.is_empty() {
        format!("{what}失敗（結束碼 {}）", r.code.map_or("不明".into(), |c| c.to_string()))
    } else {
        format!("{what}失敗：{detail}")
    }
}

/// `claude plugin list` 裡 asn@asn 那一項
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    pub scope: String,
    pub version: Option<String>,
}

/// 解析 `plugin list` 輸出。`--json`（陣列，每項有 id／enabled／scope／version／installPath）優先；
/// 不是 JSON 才退回純文字（找得到 asn@asn 就算已安裝，scope 當 user）。
fn parse_listing(stdout: &str) -> Option<Listed> {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(stdout.trim()) {
        if let Some(arr) = v.as_array() {
            return arr.iter().find(|e| e.get("id").and_then(|x| x.as_str()).is_some_and(|i| i.eq_ignore_ascii_case(PLUGIN_ID))).map(|e| Listed {
                scope: e.get("scope").and_then(|x| x.as_str()).filter(|s| !s.is_empty()).unwrap_or("user").to_string(),
                version: e.get("version").and_then(|x| x.as_str()).map(String::from),
            });
        }
    }
    stdout.to_ascii_lowercase().contains(PLUGIN_ID).then(|| Listed { scope: "user".into(), version: None })
}

fn list_asn(runner: &dyn Runner, claude: &Path) -> Result<Option<Listed>, String> {
    // 輸出被截斷（#3232）不能當完整答案：少了的那段可能正好是 asn@asn，「沒找到」會被當成使用者自己解除安裝，
    // 後面就會寫標記、不再更新外掛。不完整就試另一種寫法，還是不完整就回錯，下次啟動再試
    let usable = |r: &RunOut| r.code == Some(0) && !r.truncated;
    let listed = match runner.run(claude, &["plugin", "list", "--json"]) {
        Ok(r) if usable(&r) => r,
        _ => match runner.run(claude, &["plugin", "list"]) {
            Ok(r) if usable(&r) => r,
            Ok(r) if r.code == Some(0) => return Err("查詢已安裝外掛的輸出不完整（指令留下了背景程序），下次啟動再試".into()),
            Ok(r) => return Err(fail_text("查詢已安裝外掛", &r)),
            Err(e) => return Err(e),
        },
    };
    Ok(parse_listing(&listed.stdout))
}

fn reread_source(runner: &dyn Runner, claude: &Path, moved_to: Option<&Path>) -> Result<(), String> {
    if let Some(dir) = moved_to {
        if matches!(runner.run(claude, &["plugin", "marketplace", "add", &dir.to_string_lossy()]), Ok(r) if r.code == Some(0)) {
            return Ok(());
        }
    }
    match runner.run(claude, &["plugin", "marketplace", "update", MARKETPLACE]) {
        Ok(r) if r.code == Some(0) => Ok(()),
        Ok(r) => Err(fail_text("重新整理外掛來源", &r)),
        Err(e) => Err(e),
    }
}

fn update_installed(runner: &dyn Runner, claude: &Path, moved_to: Option<&Path>, scope: &str) -> Result<(), String> {
    reread_source(runner, claude, moved_to)?;
    match runner.run(claude, &["plugin", "update", PLUGIN_ID, "--scope", scope]) {
        Ok(r) if r.code == Some(0) => Ok(()),
        Ok(r) => Err(fail_text("更新外掛", &r)),
        Err(e) => Err(e),
    }
}

pub fn install_with(runner: &dyn Runner, claude: &Path, mod_dir: &Path, data_dir: &Path, now_secs: u64, (first, moved): (bool, bool)) -> Outcome {
    let want = plugin_version(mod_dir).unwrap_or_default();
    let listed = match list_asn(runner, claude) {
        Ok(l) => l,
        Err(e) => return if first { Outcome::Failed(e) } else { Outcome::UpdateFailed(e) },
    };
    match listed {
        Some(p) => {
            if first && !moved && p.version.as_deref() == Some(want.as_str()) {
                write_marker(data_dir, mod_dir, now_secs);
                return Outcome::Installed(want);
            }
            match update_installed(runner, claude, moved.then_some(mod_dir), &p.scope) {
                Ok(()) => {
                    write_marker(data_dir, mod_dir, now_secs);
                    Outcome::Installed(want)
                }
                Err(e) => Outcome::UpdateFailed(e),
            }
        }
        None if !first => {
            // 使用者自己解除安裝了：尊重，不重裝；更新標記版本避免每次啟動都來查
            elog!("[claude-mod] 使用者已解除安裝 {PLUGIN_ID}，不重裝，只更新標記版本為 {want}");
            write_marker(data_dir, mod_dir, now_secs);
            Outcome::Uninstalled
        }
        None => first_install(runner, claude, mod_dir, data_dir, now_secs, want),
    }
}

fn first_install(runner: &dyn Runner, claude: &Path, mod_dir: &Path, data_dir: &Path, now_secs: u64, want: String) -> Outcome {
    let dir = mod_dir.to_string_lossy().into_owned();
    match runner.run(claude, &["plugin", "marketplace", "add", &dir]) {
        Ok(r) if r.code == Some(0) => {}
        other => {
            // marketplace 可能早就加過了：列出來有 asn 就繼續，否則回報原因。
            // 輸出若被截斷（#3232）只會讓「含 asn」變得更難成立，結果是回報失敗、下次再試，不會誤判成功，所以不用另外處理
            let known = matches!(runner.run(claude, &["plugin", "marketplace", "list"]), Ok(l) if l.code == Some(0) && l.stdout.to_ascii_lowercase().contains("asn"));
            if !known {
                return Outcome::Failed(match other {
                    Ok(r) => fail_text("加入外掛來源", &r),
                    Err(e) => e,
                });
            }
        }
    }
    // 不帶 disable／enable：裝好就是預設啟用狀態
    match runner.run(claude, &["plugin", "install", PLUGIN_ID, "--scope", "user"]) {
        Ok(r) if r.code == Some(0) => {
            write_marker(data_dir, mod_dir, now_secs);
            Outcome::Installed(want)
        }
        Ok(r) => Outcome::Failed(fail_text("安裝外掛", &r)),
        Err(e) => Outcome::Failed(e),
    }
}

pub fn run(runner: &dyn Runner, path_var: &OsStr, extra: &[PathBuf], mod_dir: &Path, data_dir: &Path, now_secs: u64, again: bool) -> Outcome {
    let want = plugin_version(mod_dir);
    let marker = read_marker(data_dir);
    let moved = again || marker.as_ref().and_then(|(_, d)| d.as_ref()).is_some_and(|d| *d != mod_dir.to_string_lossy());
    if again {
        plugin_file::forget_marker(data_dir);
    }
    if let (Some((mv, _)), Some(w)) = (&marker, &want) {
        if mv == w && !moved {
            return Outcome::Installed(w.clone());
        }
    }
    let Some(claude) = find_claude(path_var, extra) else {
        elog!("[claude-mod] 找不到 claude 指令，略過外掛安裝");
        return Outcome::NoClaude;
    };
    if want.is_none() {
        elog!("[claude-mod] 安裝資料夾裡沒有外掛檔案：{}", mod_dir.display());
        return Outcome::Failed("安裝資料夾裡找不到外掛檔案".into());
    }
    let out = install_with(runner, &claude, mod_dir, data_dir, now_secs, (again || marker.is_none(), moved));
    elog!("[claude-mod] {}", out.line());
    out
}

/// 版本資料夾名稱：只收「數字.數字…」（例如 1.2.3），其他名稱一律不碰
fn version_key(name: &str) -> Option<Vec<u64>> {
    if name.is_empty() || name.len() > 32 {
        return None;
    }
    name.split('.').map(|p| if !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) { p.parse::<u64>().ok() } else { None }).collect()
}

/// 舊版快取的保護期：資料夾最後修改時間在這段時間內的版本一律保留
/// （還開著的 Claude 視窗會一直讀它啟動時那一版，視窗可以開好幾天）
pub const KEEP_RECENT: Duration = Duration::from_secs(7 * 24 * 3600);

/// 清掉 Claude Code 外掛快取裡的舊版本資料夾（cache/asn/asn/<版本>/，每次發版都會多一份、從不清）。
/// 只在確定新版已安裝成功之後呼叫。保留：目前版本、其餘版本裡最新的一版（前一版），
/// 以及所有資料夾最後修改時間在 7 天內的版本；只刪超過 7 天的舊版。
/// 讀不到修改時間、修改時間在未來的，一律當成新的而保留。
/// 只動 cache_root 底下、名稱是版本號的真資料夾；連結、非版本名稱、路徑正規化後不在 cache_root 內的一律略過。回傳實際刪掉的資料夾名稱。
pub fn prune_plugin_cache(cache_root: &Path, current: &str) -> Vec<String> {
    prune_with(cache_root, current, std::time::SystemTime::now(), &|p| std::fs::metadata(p).and_then(|m| m.modified()).ok())
}

fn prune_with(cache_root: &Path, current: &str, now: std::time::SystemTime, mtime_of: &dyn Fn(&Path) -> Option<std::time::SystemTime>) -> Vec<String> {
    let mut removed = Vec::new();
    // 目前版本本身必須是版本號，而且資料夾真的存在；否則不敢刪任何東西
    if version_key(current).is_none() || !cache_root.join(current).is_dir() {
        return removed;
    }
    let Ok(root) = std::fs::canonicalize(cache_root) else { return removed };
    let Ok(rd) = std::fs::read_dir(&root) else { return removed };
    let mut found: Vec<(Vec<u64>, String, PathBuf)> = Vec::new();
    for e in rd.flatten() {
        let Some(name) = e.file_name().to_str().map(String::from) else { continue };
        let Some(key) = version_key(&name) else { continue };
        let Ok(meta) = std::fs::symlink_metadata(e.path()) else { continue };
        if !meta.is_dir() || meta.file_type().is_symlink() {
            continue;
        }
        // 正規化後必須正好是 root/名稱（擋連結、接合點、路徑穿越）
        match std::fs::canonicalize(e.path()) {
            Ok(real) if real == root.join(&name) => {}
            _ => continue,
        }
        found.push((key, name, e.path()));
    }
    found.sort_by(|a, b| b.0.cmp(&a.0));
    let mut kept_other = false;
    for (_, name, path) in found {
        if name == current {
            continue;
        }
        if !kept_other {
            kept_other = true; // 其餘版本裡最新的一版（前一版）留著
            continue;
        }
        let recent = match mtime_of(&path) {
            Some(t) => now.duration_since(t).map_or(true, |age| age < KEEP_RECENT),
            None => true,
        };
        if recent {
            continue;
        }
        match std::fs::remove_dir_all(&path) {
            Ok(()) => removed.push(name),
            Err(e) => elog!("[claude-mod] 清舊版快取失敗（{name}）：{e}"),
        }
    }
    removed
}

/// Claude Code 外掛快取裡本外掛的資料夾（家目錄/.claude/plugins/cache/asn/asn）
pub fn plugin_cache_root(home: &Path) -> PathBuf {
    home.join(".claude").join("plugins").join("cache").join(MARKETPLACE).join("asn")
}

fn plugin_home() -> PathBuf {
    crate::identity::home_dir()
}

fn plugin_config_dir() -> Option<PathBuf> {
    crate::compact_window::config_dir_from(crate::claude_dirs::env_value(), &plugin_home())
}

pub fn run_real(data_dir: &Path, again: bool) -> Outcome {
    let Some(mod_dir) = crate::bundled::dir("claude-mod") else { return Outcome::Failed("找不到安裝資料夾".into()) };
    let runner = RealRunner { env: crate::launch::config::child_env(), timeout: CMD_TIMEOUT };
    let home = plugin_home();
    let extra = [home.join(".local").join("bin")];
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let out = run(&runner, &std::env::var_os("PATH").unwrap_or_default(), &extra, &mod_dir, data_dir, now, again);
    let out = plugin_file::settle(out, plugin_file::listed(plugin_config_dir().as_deref()));
    if let Outcome::Installed(v) = &out {
        let gone = prune_plugin_cache(&plugin_cache_root(&home), v);
        if !gone.is_empty() {
            elog!("[claude-mod] 已清掉舊版快取：{}", gone.join("、"));
        }
    }
    out
}

pub const START_AFTER: Duration = Duration::from_secs(5);

fn interrupted(e: impl std::fmt::Display) -> Outcome {
    elog!("[claude-mod] 背景工作中斷：{e}");
    Outcome::Failed(crate::i18n::text("zh-Hant", "common.background_interrupted", &[]))
}

pub async fn check_at_start(data_dir: PathBuf) -> Outcome {
    set_report(Some(serde_json::json!({ "state": "checking" })));
    tokio::time::sleep(START_AFTER).await;
    let out = tokio::task::spawn_blocking(move || run_real(&data_dir, false)).await.unwrap_or_else(interrupted);
    set_report(Some(out.report()));
    out
}

#[cfg(feature = "gui")]
#[tauri::command]
pub fn claude_mod_report() -> Option<serde_json::Value> {
    let was = current_report();
    let now = plugin_file::seen(was.clone(), plugin_file::listed(plugin_config_dir().as_deref()));
    if now != was {
        set_report(now.clone());
    }
    now
}

#[cfg(feature = "gui")]
#[tauri::command]
pub async fn claude_mod_check(app: tauri::State<'_, crate::App>, handle: tauri::AppHandle, again: Option<bool>) -> Result<serde_json::Value, String> {
    use tauri::Emitter;
    let dir = app.data_dir.clone();
    let out = tauri::async_runtime::spawn_blocking(move || run_real(&dir, again == Some(true))).await.unwrap_or_else(interrupted);
    let rep = out.report();
    set_report(Some(rep.clone()));
    let _ = handle.emit("claude-mod-status", rep.clone());
    Ok(rep)
}

#[path = "claude_mod/plugin_file.rs"]
mod plugin_file;
#[path = "claude_mod/tests.rs"]
#[cfg(test)]
mod tests;
#[cfg(test)]
#[path = "claude_mod/plugin_home_tests.rs"]
mod plugin_home_tests;
#[path = "claude_mod/pipe_tests.rs"]
#[cfg(test)]
mod pipe_tests;
