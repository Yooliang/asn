//! WezTerm 回傳的視窗、窗格、連線資訊型別，與畫面文字的小工具。
use super::*;

/// 啟動後的視窗資訊
#[derive(Debug, Clone, PartialEq)]
pub struct Window {
    pub gui_pid: u32,
    pub sock: PathBuf,
    /// 視窗程序啟動當下量到的建立時間；stop 靠它確認還是同一個程序（量不到＝None，stop 會拒絕動手）
    pub started_ms: Option<u64>,
    /// 窗格在共用的 mux 裡（B2b）：`gui_pid` 是 mux 的程序編號、`sock` 是 mux 的連線檔，絕對不能拿來 kill_tree
    /// （會把所有夥伴一起結束）。`WezTerm::stop` 看到這個就拒絕；關窗格只能走 `kill_pane`
    pub mux: bool,
}

/// 等通訊檔失敗的兩種（#595）
#[derive(Debug, Clone, PartialEq)]
pub enum SockFail {
    /// GUI 已退出、建不起視窗：沒有任何視窗，裡面的程式也不會留在跑，可以換方式再開。內容是給人看的一句話
    NoWindow(String),
    /// 其他（逾時等）：維持原本的處理，視為視窗可能已開
    Other(String),
}

impl SockFail {
    pub fn into_message(self) -> String {
        match self {
            SockFail::NoWindow(m) | SockFail::Other(m) => m,
        }
    }
}

pub fn sock_path(home: &Path, gui_pid: u32) -> PathBuf {
    home.join(".local").join("share").join("wezterm").join(format!("gui-sock-{gui_pid}"))
}

/// `list-clients --format json` 裡的時間長度。
#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
pub struct WezDuration {
    #[serde(default)]
    pub secs: u64,
    #[serde(default)]
    pub nanos: u64,
}

impl WezDuration {
    pub fn as_secs_f64(&self) -> f64 {
        self.secs as f64 + self.nanos as f64 / 1_000_000_000.0
    }
}

/// `wezterm cli list-clients --format json` 的一列。
#[derive(Debug, Clone, Deserialize, PartialEq, Default)]
pub struct WezClientInfo {
    #[serde(default)]
    pub pid: u64,
    #[serde(default)]
    pub idle_time: WezDuration,
    #[serde(default)]
    pub focused_pane_id: u64,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct PaneInfo {
    pub pane_id: u64,
    pub tab_id: u64,
    #[serde(default)]
    pub title: String,
    /// `wezterm cli list` 的分頁標題。set-tab-title 寫的是這個欄位（與行程標題 `title` 分開）。
    #[serde(default)]
    pub tab_title: String,
    /// `wezterm start --workspace` 設下的工作區名稱。認領時只用它與分頁標題，不看行程標題。
    #[serde(default)]
    pub workspace: String,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub cursor_x: i64,
    #[serde(default)]
    pub cursor_y: i64,
    #[serde(default)]
    pub is_active: bool,
    #[serde(default)]
    pub size: PaneSize,
}

/// `wezterm cli list` 的窗格大小
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
pub struct PaneSize {
    #[serde(default)]
    pub cols: u32,
    #[serde(default)]
    pub rows: u32,
}

/// 判斷窗格結束用：`get-text --start-line=-N` 的 N。
/// 語意（https://wezterm.org/cli/cli/get-text.html）：0 是終端畫面的第一行（最上面），負數往回進入捲動紀錄；結束行預設是畫面底部。
/// 所以 -400 讀的是「畫面頂端往上 400 行的捲動紀錄＋整個畫面」，不是「從畫面底部往回 400 行」。
/// 正在跑的舊 mux 還是用舊的 mux.lua 起的（沒有 exit_behavior_messaging = "None"），包裝殼結束時 WezTerm 的 Hold 訊息會把整串
/// `-EncodedCommand <base64>` 印出來，6000 字的指令約 200 多行，會把標記擠出最後 20 行。這一列沒有記指令長度，
/// 所以用固定的保守值 400（#897 評估後維持不改：舊 mux 可能還在跑，標記被擠到哪裡無法保證；實測 6000 字夠用，仍在 term::MAX_READ_LINES 內）；新起的 mux 不印那段訊息，畫面很短，多讀無妨。
pub(crate) const PANE_PROBE_LINES: i32 = 400;

/// 窗格畫面裡有沒有 ASN 自己留的結束標記 `[asn-exit <暗號> <結束碼>]`（見 `local::exit_marker`、`local::mux_wrapped_argv`）。
/// 先把換行全部拿掉再找：get-text 照欄寬折行，標記可能被拆成兩行；包裝殼結束時 WezTerm 的 Hold 訊息也會跟它搶著寫，
/// 標記可能被插進別的字串中間或前後黏著字。所以不要求整行，只要暗號對得上。
/// 暗號是開窗時隨機產生的（32 位十六進位），夥伴猜不到，偽造不了。同一個暗號出現多次取最後一個。
/// 沒有 → None（還在跑，或讀不到）。
pub(crate) fn pane_exit_from_screen(text: &str, nonce: &str) -> Option<i32> {
    if nonce.is_empty() {
        return None;
    }
    let flat: String = text.chars().filter(|c| *c != '\n' && *c != '\r').collect();
    let head = format!("[asn-exit {nonce} ");
    let mut end = flat.len();
    while let Some(i) = flat[..end].rfind(&head) {
        let rest = &flat[i + head.len()..];
        if let Some(close) = rest.find(']') {
            if let Ok(code) = rest[..close].parse::<i32>() {
                return Some(code);
            }
        }
        end = i;
    }
    None
}

/// workspace 名稱：非空，且沒有空白與控制字元（要能安全放進一個參數）。
pub(crate) fn workspace_name_ok(workspace: &str) -> bool {
    !workspace.is_empty() && !workspace.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// 把訊息壓成單行：換行（含 \r\n）與製表字元換成一個空格（連續的合併成一個），去掉其他控制字元（含 ESC），超過 4000 字截斷。
/// 方向鍵不得改這裡來放行 ESC。那條走專用的按鍵送出。
pub fn flatten_line(text: &str) -> String {
    let mut out = String::new();
    let mut prev_nl = false;
    for c in text.chars() {
        if c == '\n' || c == '\r' || c == '\t' {
            // 製表字元和換行一樣換成空格，免得 ls\t-la 變 ls-la
            if !prev_nl {
                out.push(' ');
            }
            prev_nl = true;
        } else if c.is_control() {
            // 丟棄；不影響換行合併狀態
        } else {
            prev_nl = false;
            out.push(c);
        }
    }
    if out.chars().count() > MAX_LINE_CHARS {
        let mut t: String = out.chars().take(MAX_LINE_CHARS).collect();
        t.push_str(TRUNC_MARK);
        t
    } else {
        out
    }
}
