//! Claude 的「自動壓縮視窗」（壓縮窗）：整個 ASN 只認這一個出口（#2835）。
//!
//! 背景：Claude Code 2.1.334 起，多數 100 萬視窗的模型在約 40 萬 token（實測約 36.7 萬）就自動壓縮；
//! 狀態檔裡的 `context.limit` 仍是模型的完整視窗（100 萬），拿它算「用到幾 %」會讓 ASN 等到 90 萬才叫夥伴交接。
//! 現在改成：用量 ÷ 壓縮窗，壓縮窗只有一個值，來源依官方優先序：
//! 1. 環境變數 `CLAUDE_CODE_AUTO_COMPACT_WINDOW`（ASN 自己程序的環境；有就以它為準，只讀不寫）
//! 2. 使用者層 `settings.json` 的 `modelSettings.<模型>.autoCompactWindow`（視窗裡 `/autocompact`、`/config` 存在這裡）
//! 3. 使用者層 `settings.json` 的頂層 `autoCompactWindow`
//! 4. 都沒有：ASN 啟動時在 `settings.json` 補寫頂層 `400000`（見 `write.rs`），並用 400000
//!
//! 只讀使用者層設定檔；專案層、本機層、企業管理層不碰。所有 Claude 帳號共用同一個 `~/.claude`
//! （ASN 的帳號庫只搬登入檔），所以只有一個檔要看；使用者自己設了 `CLAUDE_CONFIG_DIR` 就看那個資料夾。
//! 測試一律傳暫存資料夾；`window_for` 在測試建置裡固定回預設值，不碰真的設定檔與環境。
use serde_json::Value;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[path = "compact_window/write.rs"]
mod write;
pub use write::{ensure_written, Outcome, BACKUP_NAME};
// 觀測校準（#2835 B）：名單、橫幅、巡檢、詳情問「這個視窗的壓縮窗」一律走 `window_of`
#[path = "compact_window/observed.rs"]
mod observed;
pub use observed::{observe, window_of};
#[cfg(test)]
#[path = "compact_window/tests.rs"]
mod tests;
#[cfg(test)]
#[path = "compact_window/tests_observed.rs"]
mod tests_observed;

/// 官方預設的壓縮窗；沒有任何人明確設定時 ASN 補寫的也是這個值
pub const DEFAULT_WINDOW: u64 = 400_000;
/// 官方下限：環境變數低於它會被當成它；設定檔的值低於它不採用
pub const MIN_WINDOW: u64 = 100_000;
/// 設定檔裡的欄位名（頂層與 `modelSettings.<模型>` 底下同名）
pub(crate) const KEY: &str = "autoCompactWindow";
/// Claude 的環境變數名：直接指定壓縮窗（優先序最高）。ASN 開出去的視窗也要拿到同一個值（`launch::config::child_env` 放行它）
pub const ENV_NAME: &str = "CLAUDE_CODE_AUTO_COMPACT_WINDOW";
/// 設定檔重讀的間隔：視窗裡打 `/autocompact` 會改檔，隔一陣子要跟上
const REFRESH: Duration = Duration::from_secs(30);

/// 這個值是誰決定的（只給 log 用）
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Env,
    Model,
    Top,
    Default,
}

impl Source {
    pub fn label(self) -> &'static str {
        match self {
            Source::Env => "環境變數",
            Source::Model => "設定檔裡這個模型的設定",
            Source::Top => "設定檔",
            Source::Default => "預設值",
        }
    }
}

/// 設定檔裡某一處 `autoCompactWindow` 寫了什麼
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Setting {
    /// 100000 以上的整數
    Tokens(u64),
    /// 有寫、但不是能用的數字（`"auto"`、小於下限、小數、別的型別）：算「有明確寫」，不補寫、也不採用
    Other,
}

fn setting_of(v: &Value) -> Setting {
    match v.as_u64() {
        Some(n) if n >= MIN_WINDOW => Setting::Tokens(n),
        _ => Setting::Other,
    }
}

/// 從使用者層設定檔讀到的壓縮窗設定（沒有檔、壞檔都是空的）
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Config {
    top: Option<Setting>,
    models: Vec<(String, Setting)>,
}

impl Config {
    pub fn from_value(v: &Value) -> Config {
        let top = v.get(KEY).map(setting_of);
        let models = v
            .get("modelSettings")
            .and_then(Value::as_object)
            .map(|m| m.iter().filter_map(|(name, e)| e.get(KEY).map(|x| (name.clone(), setting_of(x)))).collect())
            .unwrap_or_default();
        Config { top, models }
    }

    /// 有人明確寫過（頂層或任何一個模型底下，值是什麼都算）：不補寫
    pub fn has_explicit(&self) -> bool {
        self.top.is_some() || !self.models.is_empty()
    }
}

/// 環境變數的值：純數字，或數字加 `k`（千，`200k`＝20 萬）或 `m`（百萬，`1M`＝100 萬），大小寫都收（官方 v2.1.304 起）；
/// 小數（`0.5M`）官方沒說收，維持忽略；低於下限當下限；解析不了回 None（官方是忽略它）。
/// Claude 實際會收小數、千分位、尾巴雜字等更寬的寫法，這裡刻意不跟，只認官方文件寫的格式：
/// 文件沒保證的寫法哪天改了，我們不會跟著錯；寫法比較怪的人，ASN 當作沒設、用設定檔或預設值，實際壓縮點由觀測校準（`observed.rs`）補上
pub fn parse_env(raw: &str) -> Option<u64> {
    let s = raw.trim().to_ascii_lowercase();
    let (digits, mult) = match s.chars().last() {
        Some('k') => (&s[..s.len() - 1], 1_000u64),
        Some('m') => (&s[..s.len() - 1], 1_000_000),
        _ => (s.as_str(), 1),
    };
    let n: u64 = digits.trim().parse().ok()?;
    Some(n.checked_mul(mult)?.max(MIN_WINDOW))
}

/// 這個模型（沒給就不看模型那一層）的壓縮窗與它的來源（純函式）。
/// 這個模型底下寫了值就以它為準（官方：優先於頂層）；寫的是 `"auto"` 之類不能用的，用預設值，不退回頂層
pub fn resolve(env: Option<&str>, cfg: &Config, model: Option<&str>) -> (u64, Source) {
    if let Some(n) = env.and_then(parse_env) {
        return (n, Source::Env);
    }
    if let Some((_, s)) = model.and_then(|m| cfg.models.iter().find(|(k, _)| k == m)) {
        return match s {
            Setting::Tokens(n) => (*n, Source::Model),
            Setting::Other => (DEFAULT_WINDOW, Source::Default),
        };
    }
    match cfg.top {
        Some(Setting::Tokens(n)) => (n, Source::Top),
        _ => (DEFAULT_WINDOW, Source::Default),
    }
}

/// 官方：壓縮窗不會超過模型本身的視窗。狀態檔的 `context.limit` 是模型視窗（至少 10 萬才採用，免得壞資料把窗壓得很小）
pub fn effective_window(window: u64, model_limit: Option<f64>) -> u64 {
    match model_limit {
        Some(l) if l.is_finite() && l >= MIN_WINDOW as f64 && (l as u64) < window => l as u64,
        _ => window,
    }
}

/// 已用 token ÷ 壓縮窗 ×100（不夾、不取整：超過 100 表示用量已經比這個窗大）
pub fn percent_of(used: f64, window: u64) -> f64 {
    used / window.max(1) as f64 * 100.0
}

/// 設定檔路徑：`<Claude 設定資料夾>/settings.json`
pub fn settings_file(dir: &Path) -> PathBuf {
    dir.join("settings.json")
}

/// `CLAUDE_CONFIG_DIR` 的逗號清單拆法：去頭尾空白、略過空項
pub(crate) fn config_dir_list(v: &str) -> Vec<PathBuf> {
    v.split(',').map(str::trim).filter(|s| !s.is_empty()).map(PathBuf::from).collect()
}

/// Claude 實際讀設定的資料夾：ASN 自己的環境有設 `CLAUDE_CONFIG_DIR`（ASN 開出去的視窗繼承它）就是那個，
/// 沒設是家目錄的 `.claude`；寫成逗號分隔多個的沒有單一答案，回 None（不補寫、用預設值）
pub fn config_dir_from(env: Option<OsString>, home: &Path) -> Option<PathBuf> {
    match env {
        Some(v) if !v.is_empty() => (!v.to_string_lossy().contains(',')).then(|| PathBuf::from(v)),
        _ => Some(home.join(".claude")),
    }
}

pub(crate) fn config_dir() -> Option<PathBuf> {
    config_dir_from(std::env::var_os("CLAUDE_CONFIG_DIR"), &crate::claude_accounts::claude_home())
}

/// 讀使用者層設定檔的壓縮窗設定；讀不到、壞檔都當沒寫（補寫那邊會另外報原因）
pub fn load_config(dir: &Path) -> Config {
    let Ok(text) = std::fs::read_to_string(settings_file(dir)) else { return Config::default() };
    crate::statusline_restore::parse_settings(text.trim_start_matches('\u{feff}')).map(|v| Config::from_value(&v)).unwrap_or_default()
}

static CACHE: Mutex<Option<(Instant, Config)>> = Mutex::new(None);

fn cached_config() -> Config {
    let mut g = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, cfg)) = g.as_ref().filter(|(at, _)| at.elapsed() < REFRESH) {
        let _ = at;
        return cfg.clone();
    }
    let cfg = config_dir().map(|d| load_config(&d)).unwrap_or_default();
    *g = Some((Instant::now(), cfg.clone()));
    cfg
}

fn forget_cache() {
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// 全程式問壓縮窗的唯一出口。`model`＝這個視窗的模型（狀態檔的 model 欄）；沒給就不看模型那一層。
/// 設定檔每 30 秒重讀一次，環境變數每次都看
#[cfg(not(test))]
pub fn window_for(model: Option<&str>) -> u64 {
    resolve(std::env::var(ENV_NAME).ok().as_deref(), &cached_config(), model).0
}

/// 測試建置：固定預設值，不碰真的設定檔與環境
#[cfg(test)]
pub fn window_for(_model: Option<&str>) -> u64 {
    DEFAULT_WINDOW
}

fn wan(n: u64) -> String {
    format!("{} 萬", n / 10_000)
}

/// ASN 啟動時跑一次：沒明確設定就在設定檔補寫，回一行給 log 看的結果
pub fn init_on_start() -> String {
    let env = std::env::var(ENV_NAME).ok();
    let Some(dir) = config_dir() else {
        return format!("壓縮窗：CLAUDE_CONFIG_DIR 列了不只一個資料夾，不補寫設定檔，先用預設的 {}", wan(DEFAULT_WINDOW));
    };
    let out = ensure_written(&dir, env.as_deref());
    forget_cache();
    match out {
        Ok(Outcome::Written) => format!("壓縮窗：Claude 沒有明確設定，已在設定檔補寫 {}（原檔備份在 {BACKUP_NAME}）", wan(DEFAULT_WINDOW)),
        Ok(Outcome::Explicit) => {
            let (n, src) = resolve(env.as_deref(), &load_config(&dir), None);
            format!("壓縮窗：用 {}（來源：{}）", wan(n), src.label())
        }
        Ok(Outcome::NoDir) => format!("壓縮窗：找不到 Claude 的設定資料夾（沒裝 Claude？），不補寫，先用預設的 {}", wan(DEFAULT_WINDOW)),
        Err(e) => format!("壓縮窗：沒有補寫設定檔（{e}），先用預設的 {}", wan(DEFAULT_WINDOW)),
    }
}
