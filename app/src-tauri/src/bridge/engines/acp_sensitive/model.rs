//! 讀取敏感位置判定的資料：清單常數、讀取工具與判定結果、清單本體與讀取情境。
use super::*;

/// 使用者資料夾底下放登入資料、金鑰、對話記錄的地方（寫入與讀取共用）。
// ASN 的新舊資料夾名取自 home.rs（舊名只准寫在那裡）
pub const SENSITIVE_HOME_DIRS: [&str; 10] = [".gemini", ".ssh", crate::home::NEW_NAME, crate::home::LEGACY_NAME, ".claude", ".codex", ".pi", ".aws", ".config", ".gnupg"];

/// 只有讀取才列的位置（相對於使用者資料夾，可以是檔案或資料夾）
pub const EXTRA_HOME_PATHS: [&str; 34] = [
    ".grok",
    ".dsh",
    ".claude.json",
    ".netrc",
    ".git-credentials",
    ".docker",
    ".kube",
    ".azure",
    ".npmrc",
    ".pgpass",
    ".my.cnf",
    ".pypirc",
    ".m2/settings.xml",
    ".bash_history",
    ".zsh_history",
    ".cursor",
    ".codeium",
    "AppData/Roaming/Microsoft/Credentials",
    "AppData/Roaming/Microsoft/Protect",
    "AppData/Roaming/Microsoft/Vault",
    "AppData/Roaming/Microsoft/Windows/PowerShell/PSReadLine",
    "AppData/Roaming/gcloud",
    "AppData/Roaming/GitHub CLI",
    "AppData/Roaming/Mozilla/Firefox",
    "AppData/Roaming/Opera Software",
    "AppData/Local/Microsoft/Credentials",
    "AppData/Local/Microsoft/Vault",
    "AppData/Local/Google/Chrome/User Data",
    "AppData/Local/Microsoft/Edge/User Data",
    "AppData/Local/BraveSoftware/Brave-Browser/User Data",
    "AppData/Local/Vivaldi/User Data",
    "AppData/Local/Opera Software",
    "AppData/Local/Mozilla/Firefox",
    // 電腦版的應用資料夾
    concat!("AppData/Local/", "tw.yooliang.asn"),
];

/// 檔名只寫前綴的位置：（資料夾, 檔名前綴），相對於使用者資料夾
pub const PREFIX_HOME_FILES: [(&str, &str); 2] = [(".cargo", "credentials"), (".terraform.d", "credentials")];

/// 本機應用資料夾（環境變數 LOCALAPPDATA 底下）與漫遊資料夾（APPDATA 底下）裡的敏感位置
pub(super) const LOCALAPPDATA_ROOTS: [&str; 3] = [crate::appdir::PACKAGE, "Google/Chrome/User Data", "Microsoft/Edge/User Data"];

pub(super) const APPDATA_ROOTS: [&str; 2] = ["Microsoft/Credentials", "Microsoft/Protect"];

/// 參數是整段指令或程式碼的欄位名（小寫）：路徑判定管不到，抽取時略過（名字裡有路徑字眼的不略過）
pub(super) const SKIP_KEYS: [&str; 9] = ["command", "commandline", "command_line", "commands", "cmd", "script", "scripts", "scriptblock", "script_block"];

/// 環境變數指定的位置（絕對路徑才算；寫入與讀取共用）
pub(super) const ENV_ROOTS: [&str; 8] = ["DSH_HOME", "CODEX_HOME", "PI_CODING_AGENT_DIR", "ASN_HOME", "IRORI_HOME", "ASN_CLAUDE_HOME", "ASN_GROK_HOME", "CLAUDE_CONFIG_DIR"];

/// 系統層：這個資料夾底下 `ssh_host_*_key` 樣式的檔
pub(super) const HOST_KEY_DIR: &str = "/etc/ssh";

/// 系統層的單一檔案
pub(super) const SYSTEM_FILES: [&str; 2] = ["/etc/shadow", "/etc/gshadow"];

/// 其他使用者的家目錄所在的資料夾（底下每個子資料夾都算別人的家，自己的家除外）；`/root` 另算
pub(super) const OTHER_HOME_PARENTS: [&str; 2] = ["/home", "/users"];

/// 別人的家目錄資料夾裡，這幾個是共用的，不算別人的
pub(super) const SHARED_HOME_NAMES: [&str; 4] = ["public", "default", "default user", "all users"];

/// 路徑字串長度上限：路徑類欄位超過就直接擋
pub(super) const MAX_PATH_LEN: usize = 4096;

pub(super) type Canon = fn(&Path) -> io::Result<PathBuf>;

pub(super) fn std_canon(p: &Path) -> io::Result<PathBuf> {
    std::fs::canonicalize(p)
}

/// 這次讀取是哪一類工具：單檔讀取、只列名字的列舉、會掃內容的遞迴搜尋
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ReadTool {
    #[default]
    Single,
    List,
    Recursive,
}

impl ReadTool {
    pub fn of_agy(name: &str) -> ReadTool {
        match name {
            "list_dir" | "list_resources" => ReadTool::List,
            "find_by_name" | "grep_search" => ReadTool::Recursive,
            _ => ReadTool::Single,
        }
    }
    pub fn of_acp_kind(kind: &str) -> ReadTool {
        if kind.eq_ignore_ascii_case("search") { ReadTool::Recursive } else { ReadTool::Single }
    }
}

/// 判定結果：可以讀、落在敏感位置、解析不了（偏向擋）
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReadVerdict {
    Allow,
    Sensitive,
    Unresolvable,
}

/// 敏感根清單。啟動時算好（每個家目錄各算一次，字面與實際位置兩種形式），之後每次請求只比字串
#[derive(Clone)]
pub struct SensitiveRoots {
    pub(super) roots: Vec<String>,
    /// roots 裡由環境變數直接指定的那些（寫入判定用）
    pub(super) env_roots: Vec<String>,
    /// （資料夾, 檔名前綴）：資料夾底下檔名以前綴開頭的檔
    pub(super) prefix_files: Vec<(String, String)>,
    /// 其他使用者的家目錄所在的資料夾（已正規化）
    pub(super) other_home_parents: Vec<String>,
    /// 指向本機的主機名（小寫）：`\\<名>\C$\` 這種寫法轉回本機磁碟機
    pub(super) local_names: Vec<String>,
    pub(super) homes: Vec<String>,
    pub(super) home_paths: Vec<PathBuf>,
    pub(super) brains: Vec<PathBuf>,
    /// 明確放行的資料夾（已正規化）：自己的工作資料夾、附件下載資料夾、agy 的內建說明檔。見 exempt.rs
    pub(super) exempt_dirs: Vec<String>,
    pub(super) env: Vec<(String, String)>,
    pub(super) canon: Canon,
    /// 相對路徑的 ASN_HOME 的基準資料夾；None＝目前的工作資料夾（正式一律 None，只有測試會指定）
    pub(super) rel_base: Option<PathBuf>,
}

// 手寫 Debug：裡面存著環境變數（可能含金鑰），不能被印出來
impl std::fmt::Debug for SensitiveRoots {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "SensitiveRoots {{ roots: {}, homes: {} }}", self.roots.len(), self.homes.len())
    }
}

pub struct ReadCtx<'a> {
    pub roots: &'a SensitiveRoots,
    pub base: &'a Path,
    pub tool: ReadTool,
}
