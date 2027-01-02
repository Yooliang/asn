//! 讓使用者自己開的 pi 也能跟 ASN 互通（#240 方案 A）：**經使用者同意**，替他的 pi 安裝 ASN 擴充（`pi install`），
//! 之後他自己開的 pi 一啟動就會登記到名單、能收信與回信；隨時可以移除（`pi remove`），設定檔還原。
//!
//! 守門：
//! - 只在使用者按下同意才做；這裡不會自己跑（沒有開機自動安裝）。
//! - 只用 pi 官方的 `pi install` ／ `pi remove` 改設定，不自己改 pi 的 settings.json；改完重新讀設定確認真的生效。
//! - 移除時只移除「我們裝的那一筆」：安裝時把裝進去的路徑記在 `~/.asn/pi-ext-installed.json`，移除就用這個，不誤刪使用者自己裝的別的套件。
//! - 設定位置照 pi 的規則：環境變數 `PI_CODING_AGENT_DIR`，沒有就是 `~/.pi/agent`（測試也靠它隔離）。
//! - 路徑已不存在的舊安裝（ASN 搬家或解除安裝後留下的）安裝時順手清掉，免得 pi 每次啟動都在找不到的擴充上報錯。
//! 純邏輯＋可注入的執行器；真的執行在最下面（不開黑視窗、有逾時）。
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// `pi install` 要下載或複製東西，給比較長的時間
const TIMEOUT_SECS: u64 = 90;
/// 子程序輸出最多留多少位元組（超過的照樣讀掉丟棄，不然子程序會卡在寫管線）
pub(crate) const OUT_CAP: usize = 64 * 1024;
/// 記錄「我們裝了哪一筆」的檔名（放在 ASN 的資料夾）
pub(crate) const MARKER: &str = "pi-ext-installed.json";

/// pi 的設定資料夾：`PI_CODING_AGENT_DIR` 優先，否則 `~/.pi/agent`
pub(crate) fn agent_dir(env_value: Option<&str>, home: &Path) -> PathBuf {
    match env_value.map(str::trim).filter(|s| !s.is_empty()) {
        Some(d) => PathBuf::from(d),
        None => home.join(".pi").join("agent"),
    }
}

/// 比對用的路徑：去掉 Windows 的 `\\?\` 前綴、反斜線換斜線、去尾端斜線、轉小寫
pub(crate) fn norm(p: &str) -> String {
    let t = p.trim().trim_start_matches(r"\\?\").replace('\\', "/");
    t.trim_end_matches('/').to_lowercase()
}

/// pi 在 settings.json 裡可能存「相對於 pi 設定資料夾」的路徑（例如 `..\\..\\AppData\\Local\\ASN\\pi-extension`）。
/// 以前拿它直接跟絕對路徑比、或直接問檔案存不存在（相對的是 ASN 的工作目錄），會誤判成「沒裝」或「已失效」，
/// 安裝後驗證失敗（「pi 說裝好了，但設定裡找不到這個擴充」）。這裡依 `base`（pi 設定資料夾）解成絕對路徑，只做字串運算、不碰檔案。
/// 只處理以 `.` 開頭的路徑；`npm:`、`git:`、已是絕對路徑的原樣不動。
pub(crate) fn resolve_entry(base: &Path, entry: &str) -> String {
    let t = entry.trim();
    if !(t.starts_with("./") || t.starts_with(".\\") || t.starts_with("../") || t.starts_with("..\\") || t == "." || t == "..") {
        return entry.to_string();
    }
    let mut out = base.to_path_buf();
    for c in Path::new(&t.replace('\\', "/")).components() {
        use std::path::Component::*;
        match c {
            CurDir => {}
            ParentDir => {
                out.pop();
            }
            Normal(x) => out.push(x),
            _ => {}
        }
    }
    out.to_string_lossy().to_string()
}

/// 讀用的副本：把 packages 裡的相對路徑項目解成絕對路徑（字串與 `{ "source": … }` 兩種都處理）。壞檔、沒有 packages 原樣回傳。
/// 這份只拿來判斷狀態，**絕不寫回** pi 的設定檔。
pub(crate) fn resolve_settings(base: &Path, text: String) -> Option<String> {
    let Ok(mut v) = serde_json::from_str::<Value>(&text) else { return Some(text) };
    let Some(arr) = v.get_mut("packages").and_then(Value::as_array_mut) else { return Some(text) };
    for e in arr.iter_mut() {
        if let Some(s) = e.as_str() {
            *e = Value::String(resolve_entry(base, s));
        } else if let Some(src) = e.get("source").and_then(Value::as_str).map(|s| resolve_entry(base, s)) {
            e["source"] = Value::String(src);
        }
    }
    Some(v.to_string())
}

/// settings.json 的 `packages`：每一項是字串，或 `{ "source": "…" }`
pub(crate) fn package_entries(settings_text: Option<&str>) -> Vec<String> {
    let Some(v) = settings_text.and_then(|t| serde_json::from_str::<Value>(t).ok()) else { return vec![] };
    v.get("packages")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|e| e.as_str().map(String::from).or_else(|| e.get("source").and_then(Value::as_str).map(String::from)))
                .collect()
        })
        .unwrap_or_default()
}

/// 這個路徑指的是不是 ASN 的 pi 擴充資料夾（資料夾名是 pi-extension）
fn looks_like_ext(entry: &str) -> bool {
    norm(entry).rsplit('/').next() == Some("pi-extension")
}

/// 目前狀態（給畫面用）
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SetupState {
    /// 這台電腦找得到 pi
    pub pi_found: bool,
    /// 找得到 ASN 自己帶的擴充資料夾
    pub ext_found: bool,
    /// pi 已經載入 ASN 擴充（裝了現在這個資料夾，或放在 pi 的自動載入資料夾，或從別的資料夾裝了 pi-extension）
    pub installed: bool,
    /// 設定裡有路徑已不存在的舊 ASN 擴充（要清）
    pub stale: Vec<String>,
}

impl SetupState {
    pub(crate) fn to_json(&self) -> Value {
        json!({ "pi": self.pi_found, "ext": self.ext_found, "installed": self.installed, "stale": self.stale.len() })
    }
}

/// 純邏輯：從設定文字、擴充資料夾、檔案存在判斷算出狀態。`exists`＝路徑存不存在（測試可注入）
pub(crate) fn compute_state(pi_found: bool, ext_dir: Option<&Path>, settings_text: Option<&str>, auto_dir_has_index: bool, exists: &dyn Fn(&str) -> bool) -> SetupState {
    let cur = ext_dir.map(|d| norm(&d.to_string_lossy()));
    let entries = package_entries(settings_text);
    let mut installed = auto_dir_has_index;
    let mut stale = vec![];
    for e in entries.iter().filter(|e| looks_like_ext(e)) {
        if cur.as_deref() == Some(norm(e).as_str()) || exists(e) {
            installed = true;
        } else {
            stale.push(e.clone());
        }
    }
    SetupState { pi_found, ext_found: ext_dir.is_some(), installed, stale }
}

/// 指令執行器（真的跑或測試用的假的）。回 (結束碼, 輸出文字)；逾時或起不來回 Err
pub(crate) trait Runner {
    fn run(&self, program: &Path, args: &[String]) -> Result<(i32, String), String>;
}

fn tail(s: &str) -> String {
    let t = s.trim();
    let n = t.chars().count();
    if n <= 200 {
        t.to_string()
    } else {
        t.chars().skip(n - 200).collect()
    }
}

/// 讀目前的設定文字（沒有就是 None）
pub(crate) trait Files {
    fn settings(&self) -> Option<String>;
    /// 設定檔原文（remove 失敗時用 pi 存的原樣字串再試一次）；預設同 settings()
    fn raw_settings(&self) -> Option<String> {
        self.settings()
    }
    /// 設定檔裡「實際記錄的那串原樣字串」，解開後等於 `target` 的那一筆（pi 存的是相對路徑時，`pi remove` 可能只認原樣字串）。預設沒有
    fn raw_entry_for(&self, _target: &str) -> Option<String> {
        None
    }
    fn exists(&self, p: &str) -> bool;
    fn read_marker(&self) -> Option<String>;
    fn write_marker(&self, path: &str) -> Result<(), String>;
    fn clear_marker(&self);
}

/// 安裝：先清掉路徑已不存在的舊安裝，再 `pi install <擴充資料夾>`，最後重新讀設定確認；成功就記下裝了哪一筆。
/// 重複安裝是安全的（pi 本身是冪等的）。回 Err(給人看的中文原因)
pub(crate) fn install(pi: &Path, ext_dir: &Path, auto_dir_has_index: bool, runner: &dyn Runner, files: &dyn Files) -> Result<(), String> {
    let ext = ext_dir.to_string_lossy().to_string();
    let st = compute_state(true, Some(ext_dir), files.settings().as_deref(), auto_dir_has_index, &|p| files.exists(p));
    for dead in &st.stale {
        // 清不掉也不影響這次安裝（只是舊的那一筆還在），所以不當成失敗
        let _ = runner.run(pi, &["remove".to_string(), dead.clone()]);
    }
    let (code, out) = runner.run(pi, &["install".to_string(), ext.clone()]).map_err(|e| format!("pi 沒有跑起來：{e}"))?;
    if code != 0 {
        return Err(format!("pi 安裝擴充失敗（結束碼 {code}）：{}", tail(&out)));
    }
    let after = compute_state(true, Some(ext_dir), files.settings().as_deref(), auto_dir_has_index, &|p| files.exists(p));
    if !after.installed {
        let seen = package_entries(files.settings().as_deref());
        let seen = if seen.is_empty() { "（packages 是空的或讀不到）".to_string() } else { seen.join("、") };
        return Err(format!("pi 說裝好了，但設定裡找不到這個擴充（要找 {ext}；pi 設定裡目前有：{seen}），請再試一次或手動執行 pi install"));
    }
    files.write_marker(&ext)
}

/// 移除：只移除「我們裝的那一筆」（記錄檔裡的路徑；沒有記錄就用現在的擴充資料夾）。pi 說找不到（本來就沒裝）也算成功
pub(crate) fn remove(pi: &Path, ext_dir: Option<&Path>, runner: &dyn Runner, files: &dyn Files) -> Result<(), String> {
    let target = files.read_marker().or_else(|| ext_dir.map(|d| d.to_string_lossy().to_string())).ok_or("不知道要移除哪一筆")?;
    let (mut code, mut out) = runner.run(pi, &["remove".to_string(), target.clone()]).map_err(|e| format!("pi 沒有跑起來：{e}"))?;
    let mut still = package_entries(files.settings().as_deref()).iter().any(|e| norm(e) == norm(&target));
    if still {
        // pi 沒有移除掉：設定檔存的若是另一種寫法（例如相對路徑），改用原樣字串再試一次（只移除同一筆）
        if let Some(raw) = files.raw_entry_for(&target).filter(|r| r.as_str() != target) {
            (code, out) = runner.run(pi, &["remove".to_string(), raw]).map_err(|e| format!("pi 沒有跑起來：{e}"))?;
            still = package_entries(files.settings().as_deref()).iter().any(|e| norm(e) == norm(&target));
        }
    }
    if code != 0 && still {
        return Err(format!("pi 移除擴充失敗（結束碼 {code}）：{}", tail(&out)));
    }
    if still {
        return Err("pi 說移除了，但設定裡還在，請再試一次或手動執行 pi remove".into());
    }
    files.clear_marker();
    Ok(())
}

// ---------------------------------------------------------------- 預設開啟：第一次偵測到 pi 就自動安裝（#305）

/// 讀偏好（`dir` 是放 pi-auto.json 的資料夾＝relay_home）：(auto＝允許自動安裝（預設 true）, done＝自動安裝已經處理過（裝過，或本來就裝了）)。
/// 檔案壞掉當預設。走共用設定層（#2162）：`auto` 是設定、`done` 是狀態，同一個檔同一個 Doc
pub(crate) fn auto_read(dir: &Path) -> (bool, bool) {
    let d = crate::settings::load_in::<crate::settings::PiAutoDoc>(dir).value;
    (d.auto, d.done)
}
/// 寫偏好：只改這兩欄，不認得的欄位保留。寫不進去（讀不到原檔、備份失敗）照舊吞掉：
/// 最壞是這次沒記下，下次啟動再判斷一次，不影響畫面
pub(crate) fn auto_write(dir: &Path, auto: bool, done: bool) {
    let _ = crate::settings::update_in::<crate::settings::PiAutoDoc, _>(dir, |d| {
        d.auto = auto;
        d.done = done;
    });
}

/// 要不要自動安裝：允許、還沒處理過、找得到 pi 與 ASN 附的擴充、而且還沒裝
pub(crate) fn should_auto(auto: bool, done: bool, st: &SetupState) -> bool {
    auto && !done && st.pi_found && st.ext_found && !st.installed
}

#[derive(Debug, PartialEq)]
pub(crate) enum AutoOutcome {
    Skipped,
    Installed,
    Failed(String),
}

/// 啟動時跑一次。裝好就記 done；本來就裝了也記 done（之後有人手動拿掉，不會又被裝回來）；使用者關掉（auto=false）一律不動。
/// 安裝失敗不記 done（下次啟動再試一次）。`pref` 是放 pi-auto.json 的資料夾；`do_install` 由呼叫端注入。
pub(crate) fn auto_step(pref: &Path, st: &SetupState, do_install: impl FnOnce() -> Result<(), String>) -> AutoOutcome {
    let (auto, done) = auto_read(pref);
    if !auto || done {
        return AutoOutcome::Skipped;
    }
    if st.installed {
        auto_write(pref, true, true);
        return AutoOutcome::Skipped;
    }
    if !should_auto(auto, done, st) {
        return AutoOutcome::Skipped;
    }
    match do_install() {
        Ok(()) => {
            auto_write(pref, true, true);
            AutoOutcome::Installed
        }
        Err(e) => AutoOutcome::Failed(e),
    }
}

// ---------------------------------------------------------------- 真實環境

struct RealFiles {
    agent: PathBuf,
    marker: PathBuf,
}

impl Files for RealFiles {
    fn settings(&self) -> Option<String> {
        resolve_settings(&self.agent, self.raw_settings()?)
    }
    fn raw_settings(&self) -> Option<String> {
        std::fs::read_to_string(self.agent.join("settings.json")).ok()
    }
    fn raw_entry_for(&self, path: &str) -> Option<String> {
        package_entries(self.raw_settings().as_deref()).into_iter().find(|e| norm(&resolve_entry(&self.agent, e)) == norm(path))
    }
    fn exists(&self, p: &str) -> bool {
        Path::new(p).exists()
    }
    fn read_marker(&self) -> Option<String> {
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&self.marker).ok()?).ok()?;
        v.get("path").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() < 1024).map(String::from)
    }
    fn write_marker(&self, path: &str) -> Result<(), String> {
        let body = json!({ "path": path, "at": crate::heartbeat::now_ms() }).to_string();
        // 記著裝了哪一個（之後要移除靠它）：設定類（fsync）；統一寫入會建父資料夾
        crate::settings::atomic::write(&self.marker, body.as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| format!("記錄檔寫不進去：{e}"))
    }
    fn clear_marker(&self) {
        let _ = std::fs::remove_file(&self.marker);
    }
}

struct RealRunner {
    timeout: std::time::Duration,
}

impl Default for RealRunner {
    fn default() -> Self {
        RealRunner { timeout: std::time::Duration::from_secs(TIMEOUT_SECS) }
    }
}

/// 在另一條執行緒持續讀走一條管線：最多留 OUT_CAP 位元組，超過的照樣讀掉丟棄。
/// 一定要一直讀：子程序寫滿管線緩衝區（Windows 預設只有 4KB）就會卡在寫入，父程序又在等它結束＝死鎖到逾時（#審查 Gemini 指出）
fn drain(mut r: impl std::io::Read + Send + 'static) -> std::sync::mpsc::Receiver<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut out: Vec<u8> = Vec::new();
        let mut buf = [0u8; 8192];
        loop {
            match r.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let room = OUT_CAP.saturating_sub(out.len());
                    out.extend_from_slice(&buf[..n.min(room)]);
                }
            }
        }
        let _ = tx.send(String::from_utf8_lossy(&out).into_owned());
    });
    rx
}

impl Runner for RealRunner {
    fn run(&self, program: &Path, args: &[String]) -> Result<(i32, String), String> {
        use crate::nowin::NoWindow;
        use std::process::Stdio;
        let mut cmd = std::process::Command::new(program);
        cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).no_window();
        let mut child = crate::agent_setup::proc::spawn_retrying_busy(|| cmd.spawn()).map_err(|e| e.to_string())?;
        // 兩條管線一開始就各自有人讀，不等程序結束
        let out_rx = child.stdout.take().map(drain);
        let err_rx = child.stderr.take().map(drain);
        let deadline = std::time::Instant::now() + self.timeout;
        // 程序結束後，讀的執行緒通常馬上收尾；若有孫程序還握著管線，最多再等這麼久，拿到多少算多少
        let grace = std::time::Duration::from_secs(2);
        loop {
            match child.try_wait().map_err(|e| e.to_string())? {
                Some(status) => {
                    let mut out = out_rx.and_then(|r| r.recv_timeout(grace).ok()).unwrap_or_default();
                    let err = err_rx.and_then(|r| r.recv_timeout(grace).ok()).unwrap_or_default();
                    out.push_str(&err);
                    return Ok((status.code().unwrap_or(-1), out));
                }
                None if std::time::Instant::now() >= deadline => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("超過 {} 秒沒有結束，已停止", self.timeout.as_secs()));
                }
                None => std::thread::sleep(std::time::Duration::from_millis(50)),
            }
        }
    }
}

/// 用同一個執行器跑一次 pi（模型清單、提供者檢查用）。找不到 pi 回 Err("沒有 pi")；逾時由執行器砍掉
pub(crate) fn run_pi(args: &[&str], timeout_secs: u64) -> Result<(i32, String), String> {
    let pi = real_pi().ok_or_else(|| "沒有 pi".to_string())?;
    let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    RealRunner { timeout: std::time::Duration::from_secs(timeout_secs) }.run(&pi, &args)
}

fn real_ext_dir() -> Option<PathBuf> {
    let found = super::pi::own_extension()?;
    let dir = found.parent()?.to_string_lossy().to_string();
    Some(PathBuf::from(super::local::strip_verbatim_prefix(&dir)))
}

fn real_env() -> (PathBuf, PathBuf) {
    let home = crate::identity::home_dir();
    let agent = agent_dir(std::env::var("PI_CODING_AGENT_DIR").ok().as_deref(), &home);
    (agent, crate::identity::relay_home().join(MARKER))
}

/// 找不到 pi 時給人看的說明（#394）：講清楚是沒有 pi（不是沒有擴充）、找過哪些地方、剛裝好要重開 ASN
pub(crate) const NO_PI_MSG: &str = "這台電腦找不到 pi（PATH 和 npm、pnpm、scoop 的安裝資料夾都找過），請先安裝 pi；剛裝好的話，把 ASN 關掉重開再試";

fn real_pi() -> Option<PathBuf> {
    crate::agent_tools::resolve_binary("pi")
}

fn real_state(files: &RealFiles) -> (SetupState, Option<PathBuf>, bool) {
    let ext = real_ext_dir();
    let auto = files.agent.join("extensions").join("asn").join("index.ts").is_file();
    let st = compute_state(real_pi().is_some(), ext.as_deref(), files.settings().as_deref(), auto, &|p| files.exists(p));
    (st, ext, auto)
}

fn auto_pref_dir() -> PathBuf {
    crate::identity::relay_home()
}

/// 狀態的 JSON 多帶一個 auto：目前是否允許自動安裝（畫面用來說明「已關閉自動安裝」）
fn with_auto(mut v: Value) -> Value {
    v["auto"] = json!(auto_read(&auto_pref_dir()).0);
    v
}

pub fn status_real() -> Value {
    let (agent, marker) = real_env();
    with_auto(real_state(&RealFiles { agent, marker }).0.to_json())
}

/// 啟動後在背景呼叫一次：預設開啟，第一次偵測到 pi 且還沒裝就自動安裝。回 None＝沒做事
pub fn auto_install_real() -> Option<Result<Value, String>> {
    let (agent, marker) = real_env();
    let files = RealFiles { agent, marker };
    let (st, ext, auto_dir) = real_state(&files);
    let pref = auto_pref_dir();
    let pi = real_pi();
    let out = auto_step(&pref, &st, || {
        let (pi, ext) = (pi.ok_or(NO_PI_MSG)?, ext.ok_or("找不到 ASN 附的 pi 擴充")?);
        install(&pi, &ext, auto_dir, &RealRunner::default(), &files)
    });
    match out {
        AutoOutcome::Skipped => None,
        AutoOutcome::Installed => Some(Ok(with_auto(real_state(&files).0.to_json()))),
        AutoOutcome::Failed(e) => Some(Err(e)),
    }
}

pub const START_AFTER: std::time::Duration = std::time::Duration::from_secs(20);

pub async fn install_at_start() -> Option<String> {
    tokio::time::sleep(START_AFTER).await;
    match tokio::task::spawn_blocking(auto_install_real).await {
        Ok(out) => install_note(&out),
        Err(e) => install_note(&Some(Err(format!("{}：{e}", crate::i18n::text("zh-Hant", "common.background_interrupted", &[]))))),
    }
}

pub fn install_note(out: &Option<Result<Value, String>>) -> Option<String> {
    match out {
        Some(Ok(_)) => Some(crate::i18n::text("zh-Hant", "pi.auto_installed", &[])),
        Some(Err(e)) => Some(crate::i18n::text("zh-Hant", "pi.auto_install_failed", &[("reason", e)])),
        None => None,
    }
}

const INSTALL_FAILED: &str = "pi 沒有把擴充裝起來。詳細原因已記在紀錄裡，請再試一次；還是不行請把紀錄交給維護的人。";
const REMOVE_FAILED: &str = "pi 沒有把擴充拿掉。詳細原因已記在紀錄裡，請再試一次；還是不行請把紀錄交給維護的人。";

fn in_words(text: &'static str, detail: &str) -> String {
    elog!("pi 與 ASN 互通：{detail}");
    text.to_string()
}

fn install_in_words(pi: &Path, ext_dir: &Path, auto_dir_has_index: bool, runner: &dyn Runner, files: &dyn Files) -> Result<(), String> {
    install(pi, ext_dir, auto_dir_has_index, runner, files).map_err(|e| in_words(INSTALL_FAILED, &e))
}

fn remove_in_words(pi: &Path, ext_dir: Option<&Path>, runner: &dyn Runner, files: &dyn Files) -> Result<(), String> {
    remove(pi, ext_dir, runner, files).map_err(|e| in_words(REMOVE_FAILED, &e))
}

pub fn install_real() -> Result<Value, String> {
    let (agent, marker) = real_env();
    let files = RealFiles { agent, marker };
    let pi = real_pi().ok_or(NO_PI_MSG)?;
    let (_, ext, auto) = real_state(&files);
    let ext = ext.ok_or("找不到 ASN 附的 pi 擴充（安裝可能不完整），請重新安裝 ASN")?;
    install_in_words(&pi, &ext, auto, &RealRunner::default(), &files)?;
    auto_write(&auto_pref_dir(), true, true);
    Ok(with_auto(real_state(&files).0.to_json()))
}

pub fn remove_real() -> Result<Value, String> {
    let (agent, marker) = real_env();
    let files = RealFiles { agent, marker };
    let pi = real_pi().ok_or("這台電腦找不到 pi，沒辦法執行移除")?;
    let (_, ext, _) = real_state(&files);
    remove_in_words(&pi, ext.as_deref(), &RealRunner::default(), &files)?;
    auto_write(&auto_pref_dir(), false, true);
    Ok(with_auto(real_state(&files).0.to_json()))
}

#[cfg(test)]
#[path = "pi_setup/tests.rs"]
mod tests;
