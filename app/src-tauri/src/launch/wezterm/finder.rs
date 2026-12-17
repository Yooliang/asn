use super::*;

#[derive(Debug, Clone)]
pub struct WezTermDir {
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

pub const NOT_FOUND_UNIX: &str = "找不到 WezTerm。要用夥伴共用終端服務，請先用套件管理員安裝 wezterm（例如 sudo apt install wezterm），再重開 ASN";

pub(super) const UNIX_GUI: &str = "wezterm-gui";

pub(super) const UNIX_CLI: &str = "wezterm";

pub(super) const UNIX_MUX: &str = "wezterm-mux-server";

pub fn locate(fs: &dyn Fs) -> Result<WezTermDir, String> {
    locate_in(fs, super::mux::default_base())
}

pub fn locate_in(fs: &dyn Fs, fetched_base: Option<PathBuf>) -> Result<WezTermDir, String> {
    let env = crate::flags::path(DIR_ENV);
    if cfg!(windows) {
        return locate_with(env, bundled_dir(), fs);
    }
    locate_unix_ordered(env, std::env::var("PATH").ok().as_deref(), &fetched_dirs_of(fetched_base), fs)
}

pub fn patched_found(fs: &dyn Fs) -> bool {
    let env_set = crate::flags::path(DIR_ENV).is_some_and(|d| !d.as_os_str().is_empty());
    if cfg!(windows) || env_set {
        return locate(fs).is_ok();
    }
    first_fetched(&fetched_dirs_of(super::mux::default_base()), fs).is_some()
}

fn fetched_dirs_of(base: Option<PathBuf>) -> Vec<PathBuf> {
    base.map_or_else(Vec::new, |b| super::wezterm_fetch::fetched_dirs(&b))
}

fn first_fetched(fetched: &[PathBuf], fs: &dyn Fs) -> Option<WezTermDir> {
    fetched.iter().find_map(|d| locate_unix(Some(d.clone()), None, fs).ok())
}

pub fn locate_unix_ordered(env: Option<PathBuf>, path_var: Option<&str>, fetched: &[PathBuf], fs: &dyn Fs) -> Result<WezTermDir, String> {
    if env.as_ref().is_some_and(|d| !d.as_os_str().is_empty()) {
        return locate_unix(env, None, fs);
    }
    first_fetched(fetched, fs).map_or_else(|| locate_unix(None, path_var, fs), Ok)
}

fn pick_dir(fs: &dyn Fs, dir: &Path, gui: &str, cli: &str, server: &str) -> Option<WezTermDir> {
    let usable = |p: &Path| fs.file_len(p).is_some_and(|n| n > 0);
    let (gui, cli, server) = (dir.join(gui), dir.join(cli), dir.join(server));
    (usable(&cli) && (usable(&gui) || usable(&server))).then(|| WezTermDir { gui: usable(&gui).then_some(gui), cli })
}

pub fn locate_unix(env: Option<PathBuf>, path_var: Option<&str>, fs: &dyn Fs) -> Result<WezTermDir, String> {
    let pick = |dir: &Path| pick_dir(fs, dir, UNIX_GUI, UNIX_CLI, UNIX_MUX);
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

pub fn locate_with(env: Option<PathBuf>, bundled: Option<PathBuf>, fs: &dyn Fs) -> Result<WezTermDir, String> {
    let env = env.filter(|d| !d.as_os_str().is_empty());
    let dir = env.or(bundled).ok_or_else(|| NOT_FOUND.to_string())?;
    pick_dir(fs, &dir, "wezterm-gui.exe", "wezterm.exe", "wezterm-mux-server.exe").ok_or_else(|| NOT_FOUND.to_string())
}
