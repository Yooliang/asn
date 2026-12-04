//! 找 WezTerm 的執行檔：內附、環境變數指定、系統位置（Windows 與 Unix）。
use super::*;

/// 找到的 WezTerm 資料夾
#[derive(Debug, Clone)]
pub struct WezTermDir {
    /// 桌面版（wezterm-gui）。無畫面的 Linux 主機沒有它：None。Windows 一定是 Some
    pub gui: Option<PathBuf>,
    pub cli: PathBuf,
}

/// 沒有桌面版卻要開 GUI 時給使用者看的話
pub const NO_GUI: &str = "這台電腦沒有安裝 WezTerm 桌面版，無法開啟終端畫面";

impl WezTermDir {
    /// 開 GUI 用：沒有桌面版就回清楚的錯
    pub fn gui_path(&self) -> Result<&Path, String> {
        self.gui.as_deref().ok_or_else(|| NO_GUI.to_string())
    }
}

pub(super) const NOT_FOUND: &str = "找不到 WezTerm（安裝資料夾裡的 wezterm 不見了，請重新安裝 ASN；開發時可用 ASN_WEZTERM_DIR 指到別的副本）";

/// 隨安裝檔附帶的 WezTerm：安裝資料夾（ASN 本體旁）的 wezterm 資料夾
pub fn bundled_dir() -> Option<PathBuf> {
    Some(std::env::current_exe().ok()?.parent()?.join("wezterm"))
}

/// Linux 等其他平台：ASN 不附 WezTerm，要本人先裝（#0.2.9）
pub const NOT_FOUND_UNIX: &str = "找不到 WezTerm。要用夥伴共用終端服務，請先用套件管理員安裝 wezterm（例如 sudo apt install wezterm），再重開 ASN";

pub(super) const UNIX_GUI: &str = "wezterm-gui";

pub(super) const UNIX_CLI: &str = "wezterm";

pub(super) const UNIX_MUX: &str = "wezterm-mux-server";

/// 先看環境變數 ASN_WEZTERM_DIR（開發或測試指到別的副本；設了就只認它）。沒設時：Windows 用安裝檔附帶的；
/// 其他平台從 PATH 找本人裝的。不自動下載
pub fn locate(fs: &dyn Fs) -> Result<WezTermDir, String> {
    locate_in(fs, super::mux::default_base())
}

/// `locate` 的本體：ASN 自己取得的那份從哪個上層資料夾找（正式版＝`mux::default_base()`）由呼叫的人給。
/// 測試（例如 CI 真的下載的 `linux_real_fetch_wezterm`）用它指定暫存的位置，不經過測試中的 `default_base`
pub fn locate_in(fs: &dyn Fs, fetched_base: Option<PathBuf>) -> Result<WezTermDir, String> {
    let env = crate::flags::path(DIR_ENV);
    if cfg!(windows) {
        locate_with(env, bundled_dir(), fs)
    } else {
        // ASN_WEZTERM_DIR（設了就只認它）→ PATH 上本人裝的 → ASN 自己按需取得的（wezterm_fetch）
        let found = locate_unix(env.clone(), std::env::var("PATH").ok().as_deref(), fs);
        if found.is_ok() || env.as_ref().is_some_and(|d| !d.as_os_str().is_empty()) {
            return found;
        }
        fetched_base
            .and_then(|base| super::wezterm_fetch::fetched_dirs(&base).into_iter().find_map(|d| locate_unix(Some(d), None, fs).ok()))
            .ok_or_else(|| found.unwrap_err())
    }
}

/// 其他平台：env 有設就只看它；沒設就照 PATH 的順序找 wezterm 和（wezterm-gui 或 wezterm-mux-server）都在的資料夾。
/// **只認絕對路徑的 PATH 項目：** 空字串、「.」、其他相對路徑一律跳過，免得目前資料夾被放一支同名的就被拿去用。
/// 回的路徑都是絕對路徑
pub fn locate_unix(env: Option<PathBuf>, path_var: Option<&str>, fs: &dyn Fs) -> Result<WezTermDir, String> {
    let usable = |p: &Path| fs.file_len(p).is_some_and(|n| n > 0);
    // 無畫面主機（沒有桌面）只裝 wezterm（cli）和 wezterm-mux-server，沒有 wezterm-gui：兩者有一支就算找到，
    // 沒有 gui 就是 None，要開 GUI 的地方會回「沒有安裝桌面版」
    let pick = |dir: &Path| {
        let (gui, cli) = (dir.join(UNIX_GUI), dir.join(UNIX_CLI));
        let server = dir.join(UNIX_MUX);
        (usable(&cli) && (usable(&gui) || usable(&server))).then(|| WezTermDir { gui: usable(&gui).then_some(gui), cli })
    };
    if let Some(dir) = env.filter(|d| !d.as_os_str().is_empty()) {
        return pick(&dir).ok_or_else(|| NOT_FOUND_UNIX.to_string());
    }
    path_var
        .unwrap_or("")
        .split(':')
        .filter(|d| d.starts_with('/'))
        .find_map(|d| pick(Path::new(d)))
        .ok_or_else(|| NOT_FOUND_UNIX.to_string())
}

pub fn locate_from(dir: Option<PathBuf>, fs: &dyn Fs) -> Result<WezTermDir, String> {
    locate_with(dir, None, fs)
}

/// env＝環境變數指的資料夾（空字串當沒設），bundled＝安裝檔附帶的資料夾。env 有設就只看它，不悄悄換成附帶的。
pub fn locate_with(env: Option<PathBuf>, bundled: Option<PathBuf>, fs: &dyn Fs) -> Result<WezTermDir, String> {
    let env = env.filter(|d| !d.as_os_str().is_empty());
    let dir = env.or(bundled).ok_or_else(|| NOT_FOUND.to_string())?;
    let gui = dir.join("wezterm-gui.exe");
    let cli = dir.join("wezterm.exe");
    // 大小為 0 的檔（build.rs 的占位空檔、被防毒清空的檔）當找不到，免得開到一半才失敗
    let usable = |p: &Path| fs.file_len(p).is_some_and(|n| n > 0);
    if !usable(&gui) || !usable(&cli) {
        return Err(NOT_FOUND.to_string());
    }
    Ok(WezTermDir { gui: Some(gui), cli })
}
