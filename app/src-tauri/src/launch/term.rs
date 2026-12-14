//! WezTerm 終端的命令層（議題 #285）。
//! ASN 不渲染終端內容。啟停、送字、讀輸出之外，這一輪加上忙閒、改名，以及 ASN 重啟後認領自己開過的視窗。
//! 不接 UI、不進安裝包。
//!
//! 審查約束（沿用 #286，這裡不繞過）：
//! - 對照表是「自己開的編號 → Window」。Window 帶啟動時量到的 started_ms。呼叫端只能給編號，不能給程序編號或通訊路徑；關閉一律走會核對建立時間的 stop。
//! - 每次 cli 都經模組帶 WEZTERM_UNIX_SOCKET；通訊檔不存在時模組直接拒絕，不會執行 cli。認領也先看通訊檔在不在，不在就不呼叫 cli。
//! - profile 只准 agy 與 grok。認領時檔案裡其他 profile 一律不接手、不結束。
//! - 0.2.0 第 1 階段：ASN 開的夥伴視窗（claude 等）也記進同一張表（kind "claude"／"window"，見 win_term）。
//!   這一階段只用來「認得是 ASN 開的」、切前景／背景、關閉時收掉 GUI；讀畫面、送字、代答、改名一律不開放（第 4 階段才做）。
//!
//! 忙閒只實作 grok：連續兩次取樣（中間用 Runner::sleep，間隔可注入；假執行器不真的等）畫面與游標都沒變，
//! 且最近 40 行裡有空的輸入框（去掉兩端空白後以「│ ❯」開頭，右邊線與佔位「…」不算字），才是 idle。框裡有別的字、agy、或讀取失敗都是 unknown。
//! 畫面含信任提問、或解析得出選單、或選單模樣但解析不出時是 waiting_user，並附上 prompt。絕不代答。
//! 處理中輸入框仍是空的，但畫面含「[stop]」或「Ctrl+c:cancel」。這在 waiting_user 之後、閒置之前直接 busy，不等第二次取樣。
//! 代答只有 term_answer。這個命令本身證明不了使用者有按確認，UI 的提示框必須是唯一入口，後端其他路徑不得呼叫它。
//! confirm_send（命令 term_send）同樣證明不了使用者有按確認，UI 的確認必須是唯一入口，後端其他路徑不得呼叫它。
//! 送出前該終端的工作資料夾要有授權記錄：在 ASN 選定並通過允許清單而開啟，或使用者在信任提問按了信任。沒有記錄就不送。
//! 按鍵只從固定對照表產生，走專用的送出（ESC [ A、ESC [ B、\r、ESC）。一般送字仍先壓行，那個會丟掉 ESC 的保護不放寬。
//!
//! 認領不掃整個系統。只讀 data_dir 裡自己寫的對照表，用記下的程序編號重算通訊路徑（檔案裡的路徑一律不理），
//! 建立時間相符且通訊檔存在才 list。workspace 是 `asn-{編號}`，或分頁標題是 `ASN:{編號}`（或後面空一格）才放回對照表。
//! 辨識不出來的不放進表、也不結束那個程序。
//!
//! 作業系統介面沿用 wezterm 的 Runner／Fs，測試注入假實作，不會啟動真的 WezTerm。
#![cfg(desktop)]

use super::config::{canonical_launch_cwd, LaunchConfig};
pub use super::term_adopt::TermAdoptCandidate;
use super::term_adopt::{self, AdoptedSession, AdoptedSnap};
use super::wezterm::{self, Fs, Runner, WezTerm, WezTermDir, Window};
use crate::hex_lower::hex_of;
use crate::partner::id::{DisplayName, PartnerId};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use crate::env_table::EnvVars;
use crate::key_tables::{TermIdKeys, TermIdMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 重開後認回先前的列與暫時接不回的列的重試（#2424）
#[path = "term_reclaim.rs"]
mod reclaim_rows;
#[cfg(term_host)]
pub use reclaim_rows::start_reclaim_retry;
/// 開窗格逾時後找回窗格（#2424 B）
#[path = "term_spawn_recover.rs"]
mod spawn_recover;
/// 夥伴的終端狀態：已登記／暫時接不回／確定不在（#2424 C）
#[path = "term_state.rs"]
mod term_state;
pub use term_state::{TermState, TermStateInfo};
/// 程序→終端：由程序編號認出對照表的哪一列（#2479）
#[path = "term_ident.rs"]
pub(crate) mod term_ident;

/// ASN 自己的 WezTerm 設定檔內容（隔離，不讀使用者的 ~/.wezterm.lua）。
/// exit_behavior = "Hold"：程式結束後視窗留著，讓人看得到最後的畫面；「程式已結束」由包裝殼印中文，WezTerm 自己的英文提示關掉。
/// window_close_confirmation：按 X 直接關，不跳英文確認框（asn真 定案）
/// automatically_reload_config = false：設定檔所在資料夾的 log、狀態檔一直在寫，WezTerm 的自動重讀監看會一直留下控制代碼（#2427）；ASN 的視窗不需要自動重讀。
pub(crate) const ISOLATED_CONFIG: &str = "return { automatically_reload_config = false, exit_behavior = \"Hold\", exit_behavior_messaging = \"None\", window_close_confirmation = \"NeverPrompt\" }\n";
/// 0.2.105 以前寫的隔離設定：一個字不差才升級
const PREV2_ISOLATED_CONFIG: &str = "return { exit_behavior = \"Hold\", exit_behavior_messaging = \"None\", window_close_confirmation = \"NeverPrompt\" }\n";
/// 上一版寫的隔離設定：一個字不差才升級
const PREV_ISOLATED_CONFIG: &str = "return { exit_behavior = \"Hold\" }\n";
/// 0.1.113 寫的隔離設定（開關 ASN_TERM_WEZTERM 關著時照舊寫這份）
pub(crate) const LEGACY_CONFIG: &str = "return {}\n";
/// 建不起視窗時的備援設定（#595）：同一份隔離設定再加 `front_end = "WebGpu"`（OpenGL 與 Software 在桌面斷線時都建不起視窗，只有 WebGpu 起得來）。
/// 從目前那份設定產生，之後隔離設定加什麼，備援設定自動跟著有
pub(crate) fn with_webgpu(cfg: &str) -> String {
    let inner = cfg.find('{').zip(cfg.rfind('}')).map(|(a, b)| cfg[a + 1..b].trim().trim_end_matches(',').trim()).unwrap_or("");
    if inner.is_empty() {
        "return { front_end = \"WebGpu\" }\n".to_string()
    } else {
        format!("return {{ {inner}, front_end = \"WebGpu\" }}\n")
    }
}
/// 舊版寫的空設定：升級時換成 ISOLATED_CONFIG（使用者改過的內容一律不動）
const OLD_DEFAULT_CONFIG: &str = "return {}";

/// 一次最多讀幾行（對應 `get-text --start-line=-N`）。超出就拒絕，避免整份捲動區進記憶體。
/// N 是從畫面頂端往上進入捲動紀錄的行數（https://wezterm.org/cli/cli/get-text.html：0 是畫面第一行、負數往回，結束行預設是畫面底部），
/// 所以實際讀到的是 N 行捲動紀錄加上整個畫面，不是「從畫面底部往回 N 行」。
pub const MAX_READ_LINES: i32 = 500;
/// 讀回文字的字數上限（超出截斷）。與送字的單行上限是兩件事。
pub const MAX_READ_CHARS: usize = 64_000;
/// 忙閒只看畫面底部這幾行。
/// 開夥伴窗格後盯多久，看它是不是一開就結束（claude 起不來等）
pub(super) const EARLY_EXIT_WATCH: Duration = Duration::from_secs(5);
/// 盯的間隔
pub(super) const EARLY_EXIT_POLL: Duration = Duration::from_millis(500);
/// 重開認領（reclaim）剛讀過畫面、確認還活著的窗格，這段時間內監看（`sweep_exited`）不再重讀（#897：啟動時同一個窗格不要連讀兩次）。
/// 已結束的窗格 reclaim 當場就收掉並記名字（#886），不受影響
pub(crate) const RECENT_PROBE: Duration = Duration::from_secs(20);

pub(crate) const CLOSING_HOLD: Duration = Duration::from_secs(120);
/// 監看（`mux_snapshot`）核對服務窗格清單（`sweep_missing`，每個通訊檔一次 `wezterm cli list`）的最短間隔。
/// 監看每 30 秒一輪，清單只每 150 秒讀一次（約每 5 輪）：WezTerm 20240203 回 list 時走程序樹會當掉（upstream #7705），盡量少問
pub(crate) const SWEEP_MISSING_EVERY: Duration = Duration::from_secs(150);

/// 工作階段記錄裡有沒有這個名字、`since_ms` 之後才啟動、程序還活著的 claude：有＝它已經起來了（比一開就結束的窗口更早的訊號）。
/// 純邏輯，`alive` 由外面傳入。啟動時間比 `since_ms` 早的是舊的同名工作階段，不算。
pub(crate) fn session_ready(sessions: &[serde_json::Value], name: &str, since_ms: u64, alive: &dyn Fn(u32) -> bool) -> bool {
    !name.is_empty()
        && sessions.iter().any(|s| {
            s.get("name").and_then(|v| v.as_str()) == Some(name)
                && s.get("startedAt").and_then(|v| v.as_u64()).is_some_and(|t| t >= since_ms)
                && s.get("pid").and_then(|v| v.as_u64()).and_then(|p| u32::try_from(p).ok()).is_some_and(alive)
        })
}

/// 正式：讀本機的工作階段記錄。測試不讀這台電腦真的記錄（一律 false，等滿時間）。
/// 夥伴若用別的 Claude 設定資料夾，這裡讀不到，就只是等滿時間，不會誤判。
pub(super) fn partner_session_started(name: &str, since_ms: u64) -> bool {
    #[cfg(not(test))]
    {
        session_ready(&super::console::read_sessions(crate::claude_dirs::session_dirs()), name, since_ms, &crate::heartbeat::pid_alive)
    }
    #[cfg(test)]
    {
        let _ = (name, since_ms);
        false
    }
}

/// 自己的 GUI 視窗是不是確定已經結束：程序不在；或程序在、兩邊的建立時間都有而且不同（編號被別的程序回收）。
/// 程序在但任一邊建立時間不明＝不確定，當作還在
pub(crate) fn window_gone(alive: bool, recorded_ms: Option<u64>, now_ms: Option<u64>) -> bool {
    if !alive {
        return true;
    }
    matches!((recorded_ms, now_ms), (Some(r), Some(n)) if r != n)
}

/// 夥伴窗格的包裝殼種類：Windows 用 PowerShell，其他平台（Linux）用 /bin/sh。兩種都會在程式結束後印同格式的結束標記
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PartnerShell {
    PowerShell,
    Sh,
}

/// 正式的預設：Windows 是 PowerShell，其他平台是 sh
pub(crate) fn default_partner_shell() -> PartnerShell {
    if cfg!(windows) {
        PartnerShell::PowerShell
    } else {
        PartnerShell::Sh
    }
}

/// 夥伴一開就結束的失敗原因（結束碼印不出來就不帶）
/// 夥伴視窗的包裝（視窗與 mux 兩種模式共用）。包裝殼啟動時 PowerShell 會擴充 PSModulePath，夥伴的環境要還原成窗格開窗時給的值（沒給就移除）
fn wrap_partner(command: &[String], nonce: &str, env: &EnvVars, shell: PartnerShell) -> Vec<String> {
    // sh 版：指令原樣當位置參數交給 sh，由 sh 照窗格的 PATH 自己找；只移除登錄檔類的名字（Linux 上沒有，保持對稱）
    // WezTerm 會把使用者環境變數帶進窗格（B0 實測，11-05 再驗）：包裝殼移除原生主控台不會給的，夥伴拿到的環境才相同
    let remove = super::mux::wrapper_removals(&registry_env_names(), env);
    if shell == PartnerShell::PowerShell && !remove.is_empty() {
        env_log(&format!("終端：使用者環境變數的 {} 不傳給這個夥伴", remove.join("、")));
    }
    wrap_window(command, nonce, env, shell, &remove)
}

fn wrap_window(command: &[String], nonce: &str, env: &EnvVars, shell: PartnerShell, remove: &[String]) -> Vec<String> {
    let get = |var: &str| env.iter().find(|(k, _)| k.eq_ignore_ascii_case(var)).map(|(_, v)| v.as_str());
    if shell == PartnerShell::Sh {
        return super::local::mux_wrapped_argv_sh(command, nonce, remove);
    }
    let resolved = super::local::resolve_for_wrap(command, get("PATH"), &|p| p.is_file());
    super::local::mux_wrapped_argv_env(&resolved, nonce, get("PSModulePath"), remove)
}

fn wrap_opened(command: &[String], nonce: &str, env: &EnvVars, shell: PartnerShell, kind: &str) -> Vec<String> {
    if kind.is_empty() {
        wrap_window(command, nonce, env, shell, &[])
    } else {
        wrap_partner(command, nonce, env, shell)
    }
}

/// 機器資料夾（ui.log 所在）：環境變數的處理要留紀錄，stderr 正式版看不到。無視窗版改寫 bridge.log（見 term/headless.rs）
#[cfg(feature = "gui")]
static UI_LOG_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// 啟動時設定一次
#[cfg(feature = "gui")]
pub fn set_ui_log_dir(dir: &Path) {
    let _ = UI_LOG_DIR.set(dir.to_path_buf());
}

/// 前後景切換的紀錄（非必現的問題要靠它查，見 #596）。只有視窗名、編號、程序編號和時間，沒有畫面內容
pub(crate) fn view_log(line: &str) {
    env_log(line);
}

#[cfg(test)]
thread_local! {
    /// 測試收集 env_log 寫出的行（正式版是寫進 ui.log，測試沒有 ui.log）
    pub(crate) static TEST_LOG: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// 只寫變數名字，不寫值
fn env_log(line: &str) {
    #[cfg(test)]
    TEST_LOG.with(|l| l.borrow_mut().push(line.to_string()));
    elog!("{line}");
    #[cfg(feature = "gui")]
    if let Some(dir) = UI_LOG_DIR.get() {
        let _ = crate::ui_log::append(dir, &[format!("{} info [ASN] {line}", crate::quota_core::iso_secs(crate::heartbeat::now_ms() as i64))]);
    }
    #[cfg(headless_term)]
    file_log(line);
}

#[cfg(test)]
thread_local! {
    /// 測試固定結束標記的暗號（不設就隨機）
    static TEST_NONCE: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

/// 結束標記的暗號：16 位元組隨機的十六進位
pub(super) fn new_nonce() -> String {
    #[cfg(test)]
    if let Some(n) = TEST_NONCE.with(|n| n.borrow().clone()) {
        return n;
    }
    let mut b = [0u8; 16];
    if getrandom::fill(&mut b).is_err() {
        // 亂數取不到的極端情況：退回時間與程序編號（仍然夥伴猜不到整個值）
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        b[..8].copy_from_slice(&(t as u64).to_le_bytes());
        b[8..12].copy_from_slice(&std::process::id().to_le_bytes());
    }
    hex_of(&b)
}

const STATUS_LINES: i32 = 40;
/// 兩次取樣的正式間隔。測試用 set_status_gap 注入更短的值。
pub const STATUS_GAP: Duration = Duration::from_secs(1);
/// 使用者給的那段標題（不含 ASN 前綴）最長幾個字：跟夥伴名字上限同一個數字，合規的夥伴名一定放得下。
/// WezTerm 20240203 實機試過 60 個中文字加前綴，分頁標題原樣讀得回來（#2479 T05）
pub const MAX_TITLE_CHARS: usize = crate::names::PARTNER_NAME_MAX;
const STORE_VERSION: u32 = 1;
/// mux 窗格操作前核對到 mux 已經不是開窗格時那一個
const WINDOW_GONE: &str = "這個終端的視窗已經結束了（已從清單移除）";
const MUX_GONE: &str = "終端服務重新啟動過，這個窗格已經跟著舊的服務結束了；請重新開";
/// 看畫面的 GUI 剛起就結束（規格 11.2-9）：只影響「看」，夥伴不受影響。給人看的話，一個字都不能改
pub(crate) const VIEW_NO_DESKTOP: &str = "這台電腦的桌面目前沒有人登入，開不了終端畫面；夥伴照常在背景執行";
/// 看畫面的 GUI 起來後，這段時間內就結束算失敗
const VIEW_FAIL_WINDOW: Duration = Duration::from_secs(3);
const VIEW_POLL: Duration = Duration::from_millis(200);
const VIEW_BIRTH_RETRIES: u32 = 5;
/// 收掉看畫面的 GUI 之後，等它真的消失的次數（每次隔 `VIEW_POLL`）。Windows 結束程序是非同步的，立刻查可能還在
const VIEW_GONE_RETRIES: u32 = 10;
/// 看畫面的 GUI 至少要活過這麼久才算開成功：桌面沒人登入時它會先冒出視窗、約 0.3 秒後才崩潰（B4 工作機實測）
const VIEW_MIN_ALIVE: Duration = Duration::from_secs(1);
const TRUNC_MARK: &str = "…（已截斷）";
/// grok 1.0.70 登入後閒置時，輸入框那一行的行首。空框後面可以是佔位「…」，那不算使用者正在打字。
const GROK_INPUT_MARK: &str = "│ ❯";
/// grok 第一次打開資料夾時的信任提問。畫面裡出現這句就回 waiting_user，絕不代送 y 或其他字。
const GROK_TRUST_MARK: &str = "Do you trust the contents of this directory";
/// grok 處理中：右側「22s ⇣25.2k [stop]」，底列換成含「Ctrl+c:cancel」。空輸入框仍在，不能單靠輸入框判閒置。
const GROK_BUSY_STOP: &str = "[stop]";
const GROK_BUSY_CANCEL: &str = "Ctrl+c:cancel";
/// 回給前端的提問原文上限（字，不是位元組）。
const PROMPT_TEXT_CHARS: usize = 500;
/// 解析不出選單時，原文取畫面底部這幾行（與忙閒取樣同一扇窗）。
const PROMPT_TEXT_LINES: usize = 40;
/// 選單從目前游標往下，最多幾步。超過就拒絕，不送鍵。
const MAX_MENU_DOWN: u32 = 20;
/// 一次代答的按鍵數上限（含 Enter）。與往下步數分開算。
const MAX_ANSWER_KEYS: usize = 32;

/// `term_list` 的一列（型別搬到通用語意那一支，#2863）
pub use super::term_port::TermListed;

/// pi 的狀態說明：忙碌與閒置在名單上（pi 的 ASN 擴充回報），終端面板不另外判斷
const PI_STATE_ELSEWHERE: &str = "pi 的忙碌與閒置請看名單";

/// `term_status` 的結果。state 只會是 busy、idle、unknown、waiting_user。判斷不了就是 unknown，不會猜。
/// waiting_user 才有 prompt；其他狀態 prompt 是空的。
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct TermStatus {
    pub state: String,
    pub profile: String,
    pub cursor_x: Option<i64>,
    pub cursor_y: Option<i64>,
    pub reason: String,
    pub prompt: Option<TermPrompt>,
}

/// 畫面上等使用者回答的提問。kind 只會是 trust_dialog、menu、unknown_prompt。
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct TermPrompt {
    pub kind: String,
    pub text: String,
    pub options: Vec<TermOption>,
}

/// 選項編號從 1 起算。label 是畫面上的文字；信任提問的兩項是固定的。
#[derive(Clone, Debug, PartialEq, Serialize, serde::Deserialize)]
pub struct TermOption {
    pub n: u32,
    pub label: String,
}

/// `term_answer` 實際送出的按鍵描述，給前端顯示。不是原始控制碼。
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct TermAnswered {
    pub keys: String,
}

struct Session {
    id: String,
    profile: String,
    window: Window,
    pane_id: u64,
    workspace: String,
    /// 設到分頁上的完整標題（含 ASN 前綴）。
    title: String,
    /// 開啟時已通過授權的工作資料夾。
    cwd: String,
    /// 使用者授權 ASN 把文字送進這個終端。開啟時資料夾通過允許清單，或信任提問按了信任，才是真。
    send_granted: bool,
    /// 經開窗點開的夥伴視窗：「claude」或「window」；終端面板開的（agy／grok／pi）是空字串
    kind: String,
    /// claude 視窗開的時候參數裡的對話編號（新對話還沒有）
    session_id: Option<String>,
    /// mux 夥伴窗格的結束標記暗號（開窗時隨機產生，見 `local::mux_wrapped_argv`）。沒有＝判斷不出這個窗格結束了沒
    exit_nonce: Option<String>,
    /// 窗格裡是哪位夥伴（#2479）：收發橋認出後寫入（`term_ident` 的 `note_partners`）；還沒認到＝None
    partner_id: Option<PartnerId>,
}

struct SessionSnap {
    id: String,
    profile: String,
    window: Window,
    pane_id: u64,
    cwd: String,
    send_granted: bool,
    adopted: Option<AdoptedSnap>,
}

struct Inner {
    next: u64,
    sessions: Vec<Session>,
    adopted: Vec<AdoptedSession>,
    /// 建立時間曾相符、但這次通訊檔不在（或 list 失敗），留在檔案裡下次再試。不放進可操作的對照表，也不對它們下 cli。
    parked: Vec<StoreTerm>,
    /// parked 裡「暫時接不回」的列（終端編號 → 次數與原因，只放記憶體）：背景重試只動這些；有意先不碰的（開關關著）不在裡面（#2424）
    parked_info: TermIdMap<reclaim_rows::ParkInfo>,
    /// 這次執行中開成的夥伴窗格 → 開成的時間（Unix 毫秒），畫面的 1 分鐘從這裡起算（#3113）
    opened_ms: TermIdMap<u64>,
    /// 確定自己結束、已經收掉的夥伴，等監看拿走交給收發室（寄給它們的信馬上退回）
    exited: Vec<super::mux_watch::Member>,
    /// 以當掉類結束碼結束、已經收掉的夥伴（誰, 結束碼），等監看拿走併進事故（接回或通知本人，#2578 S0）；不能放進 `exited`
    crashed: Vec<(super::mux_watch::Member, i32)>,
    /// 上一輪讀服務的窗格清單時，屬於現行 mux、但清單裡沒有窗格的列（終端編號）。連續兩輪都沒有才收（#923）
    missing_once: TermIdKeys,
    /// 上一輪 mux_snapshot 看到的現行 mux（程序編號＋建立時間）；找同名夥伴時用它分辨舊 mux 的列，不另外下 cli（#923）
    last_live: Option<(u32, u64)>,
    closing: TermIdMap<Instant>,
    /// 重開認領剛讀過畫面、確認還活著的窗格：終端編號 → 讀的時刻。監看在 [`RECENT_PROBE`] 內不重讀它們（#897）
    probed: TermIdMap<Instant>,
    /// 上一次真的讀服務窗格清單（`sweep_missing`）的時刻；沒到 [`SWEEP_MISSING_EVERY`] 這一輪就不讀
    last_sweep: Option<Instant>,
    /// 終端服務心跳的記憶體狀態（#1897 ③，只讀不判）
    hb: super::mux_heartbeat::HbTracker,
    /// B2c：看 mux 窗格的 GUI（只存記憶體；ASN 重啟後不認，使用者要看再開一個）
    viewers: Vec<Viewer>,
    /// 重啟終端服務時收掉看畫面視窗的舊編號（#2464）：舊的列被拿掉之前，仍視同「看畫面開著」回報給接回用的 hidden 判斷，
    /// 否則名單更新會把它們記成背景，接回後就不重開畫面。列被拿掉（sweep_missing／verify_mux）時清掉
    kept_view: TermIdKeys,
    /// 只給本機看畫面的代號記錄（終端鍵, 代號），只放記憶體（#2479）：還在等本人按確認的視窗、暫時接不回的列。
    /// 列上的代號是監看認人用的，這兩種不寫上去；由收發橋每次認列時整份換掉（`term_ident` 的 `note_partners`）
    viewable: Vec<(crate::partner::record::TermId, PartnerId)>,
}

impl Inner {
    fn is_closing(&self, row: &str) -> bool {
        self.closing.get(row).is_some_and(|at| at.elapsed() < CLOSING_HOLD)
    }

    fn partner_row_alive(&self, id: &PartnerId) -> bool {
        self.sessions.iter().any(|s| {
            s.window.mux
                && !s.kind.is_empty()
                && !self.missing_once.contains(&s.id)
                && self.last_live.is_some_and(|(p, b)| s.window.gui_pid == p && s.window.started_ms == Some(b))
                && s.partner_id.as_ref() == Some(id)
        })
    }

    /// 確定結束的夥伴分流（#2578 S0）：當掉類結束碼進 `crashed`，其他照舊進 `exited`（忘掉、退信）
    fn note_partner_end(&mut self, who: super::mux_watch::Member, code: i32, row: &str) {
        if super::mux_watch::crash_exit_code(code) && !self.is_closing(row) {
            self.crashed.push((who, code));
        } else {
            self.exited.push(who);
        }
    }
}

/// 看某個 mux 窗格的 GUI（`wezterm-gui connect`）。關它不影響窗格（B0 實測）；只認自己起的這一個程序（編號＋建立時間）
#[derive(Clone)]
struct Viewer {
    id: String,
    pid: u32,
    started_ms: u64,
    /// 正在起（還沒拿到程序編號）：同一個終端這時再要求看，直接當成已在處理
    starting: bool,
}

#[derive(Clone, Serialize, Deserialize)]
struct StoreFile {
    version: u32,
    next: u64,
    terms: Vec<StoreTerm>,
}

/// 寫進 data_dir 的一列。不存通訊路徑：重啟時用 pid 重算，避免檔案被改成別人的 socket 還照用。
#[derive(Clone, Serialize, Deserialize)]
struct StoreTerm {
    id: String,
    profile: String,
    pid: u32,
    #[serde(default)]
    started_ms: Option<u64>,
    pane_id: u64,
    workspace: String,
    title: String,
    /// 舊對照表沒有這欄就當空字串，不猜一個資料夾。
    #[serde(default)]
    cwd: String,
    /// 舊對照表沒有這欄就當沒授權，不能代送文字。
    #[serde(default)]
    send_granted: bool,
    /// 0.2.0：經開窗點開的夥伴視窗（claude／window）。舊對照表沒有這欄＝空字串（終端面板開的）
    #[serde(default, skip_serializing_if = "String::is_empty")]
    kind: String,
    /// 0.2.0：claude 視窗開的時候參數裡的對話編號。舊對照表沒有這欄＝None
    #[serde(default, skip_serializing_if = "Option::is_none")]
    session_id: Option<String>,
    /// B2b：窗格在共用 mux 裡（pid／started_ms 記的是 mux）。舊對照表沒有這欄＝第 1 階段（自己的 GUI），照舊認領
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    mux: bool,
    /// 結束標記暗號。舊對照表沒有這欄＝None（0.2.0 先前開的窗格，判斷不出結束，當作活著）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    exit_nonce: Option<String>,
    /// 窗格裡是哪位夥伴（#2479）。舊對照表沒有這欄、或值不像代號＝None（整份照讀）
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "stored_partner")]
    partner_id: Option<PartnerId>,
}

fn stored_partner<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<PartnerId>, D::Error> {
    Ok(Option::<String>::deserialize(d)?.and_then(|text| text.parse().ok()))
}

enum Loaded {
    Missing,
    /// 版本不是這份程式認得的：不覆蓋、不認領。
    Foreign,
    Ready(StoreFile),
}

enum Source {
    /// 測試直接給資料夾，不讀環境變數
    Fixed(WezTermDir),
    /// 正式：每次用 ASN_WEZTERM_DIR 找隔離副本
    FromEnv,
    /// 測試：模擬這台機器沒有 WezTerm。認領應直接跳過，不讀清單、不結束任何人。
    #[cfg(test)]
    Absent,
}

/// 產生 agy 額外參數的函式（每次開 agy 終端時叫一次）
/// 本機畫面（App 內終端）讀游標與大小的最短間隔
pub const LOCAL_META_MAX_AGE: Duration = Duration::from_millis(500);
/// 遠端看（手機／別台電腦）讀游標與大小的最短間隔
pub const REMOTE_META_MAX_AGE: Duration = Duration::from_secs(2);

pub type AgyArgs = Box<dyn Fn() -> Vec<String> + Send + Sync>;

/// 回「（對話編號, 現在的名字）」清單的來源：讀不到、沒有就回空的（認回時退回存檔標題）
pub(crate) type SessionNames = std::sync::Arc<dyn Fn() -> Vec<(String, String)> + Send + Sync>;

/// 正式：讀本機 Claude 的 sessions 檔（只列程序還活著、有對話編號與名字的）。測試一律空的，不讀這台電腦真的記錄
fn default_session_names() -> SessionNames {
    std::sync::Arc::new(|| {
        #[cfg(not(test))]
        {
            crate::bridge::roster::read_sessions_with(crate::claude_dirs::session_dirs(), |p, _| crate::heartbeat::pid_alive(p), 0, "")
                .unwrap_or_default()
                .into_iter()
                .filter_map(|w| w.session_id.map(|sid| (sid, w.name)))
                .collect()
        }
        #[cfg(test)]
        {
            Vec::new()
        }
    })
}

/// 把「對話現在的名字（視窗現名）」換成 ASN 用的名字的函式（#2498 H2）。參數：對話編號、視窗現名。
/// 終端對照表的標題一律記 ASN 用的名字，認回時也要換成同一個名字，標題才跟名單上的名字對得起來
pub(crate) type AsnNameOf = std::sync::Arc<dyn Fn(&str, &str) -> String + Send + Sync>;

/// bridge 工作資料夾裡 known-partners.json 的位置（啟動時由 lib.rs 在開終端服務之前登記；沒登記＝查不到舊名）
static KNOWN_FILE_PATH: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// 登記 known-partners.json 的位置，認回時換算 ASN 用的名字要查「這段對話最後一個合規名」
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(crate) fn set_known_file(path: PathBuf) {
    let _ = KNOWN_FILE_PATH.set(path);
}

pub(crate) fn asn_name_with(show: bool, sid: &str, raw: &str, known: impl FnOnce() -> Option<crate::bridge::known::Known>) -> String {
    if !show || crate::bridge::name_gate::is_compliant(raw) {
        return raw.to_string();
    }
    known().map_or_else(|| raw.to_string(), |k| k.asn_name_for_session(sid, raw))
}

pub(crate) fn known_file() -> Option<&'static PathBuf> {
    KNOWN_FILE_PATH.get()
}

fn default_asn_name_of() -> AsnNameOf {
    std::sync::Arc::new(|sid, raw| {
        #[cfg(not(test))]
        {
            asn_name_with(crate::bridge::name_gate::display_effective(), sid, raw, || {
                crate::bridge::known::Known::load_at(known_file().map(|f| f.as_path()))
            })
        }
        #[cfg(test)]
        {
            let _ = sid;
            raw.to_string()
        }
    })
}

/// 自己開過的終端。只認這張表裡的編號，呼叫端給的其他編號一律拒絕。
pub struct TermService<R, F> {
    source: Source,
    config_file: PathBuf,
    /// 對照表檔（data_dir/wezterm-terms.json）。只記自己開過的視窗，不記通訊路徑。
    store: PathBuf,
    home: PathBuf,
    runner: R,
    fs: F,
    status_gap: Duration,
    /// 開 agy 時另外帶的參數（#374：`--settings <檔>` 接上 Gemini 狀態列，見 gemini_session.rs）。
    /// 正式由 live() 設定；沒設（測試、沒有畫面的建置）就照舊只跑執行檔。回空的＝這次不帶。
    agy_args: Option<AgyArgs>,
    /// B2b 開關（關著＝行為跟第 1 階段完全一樣）。開了就改開在共用的 mux 裡；正式由 live() 依 win_term::switches_from 設定，Windows 預設開
    use_mux: bool,
    /// 隔離設定檔要不要帶 exit_behavior = "Hold"（0.2.0 第 1 階段的做法）。預設 false＝跟 0.1.113 一樣只寫空設定；
    /// 正式由 live() 在 ASN_TERM_WEZTERM=1 時設 true（#611）
    hold_config: bool,
    /// 夥伴窗格的包裝殼種類；正式＝`default_partner_shell()`，測試要驗哪一種就明確設
    partner_shell: PartnerShell,
    /// 對話編號 → 這段對話現在的名字（#2475：名字的正本是 Claude 的 sessions 檔）。認回時以它為準；
    /// 正式讀本機的 sessions 檔，測試換成假的（見 `set_session_names`）
    session_names: SessionNames,
    /// 視窗現名 → ASN 用的名字（#2498 H2）。認回時標題寫 ASN 用的名字；開關關著＝原樣
    asn_name_of: AsnNameOf,
    /// 有工作階段紀錄的程序編號：認「程序在哪個窗格」時，中途遇到就不算那個窗格的（見 `term_ident`）
    session_pids: term_ident::SessionPids,
    /// mux 的檔案放在這底下的 ASN\m（正式＝%LOCALAPPDATA%；測試注入暫存資料夾）
    mux_base: Option<PathBuf>,
    /// 和監看共用的紀錄（#2578 P1a-2）。建構時是記憶體版；正式啟動由 live() 在認回之前換成從工作資料夾載入的
    watch_ledger: std::sync::Arc<super::watch_ledger::WatchLedger>,
    /// 夥伴目錄的唯讀把手（#2479 S1a）：收發橋啟動時交進來、停橋時收回；橋沒在跑＝None。後續各步認人一律拿代號問它
    directory: Mutex<Option<crate::partner::directory::PartnerDirectory>>,
    inner: Mutex<Inner>,
    /// 看畫面用的游標與大小的短效快取：(通訊檔, 窗格編號) → (取得時刻, 內容)。
    /// WezTerm 20240203 的 mux 在回答 `cli list` 時會走程序樹而當掉（upstream #7705），所以看畫面的路徑不能每幅都問
    view_meta_cache: Mutex<BTreeMap<(PathBuf, u64), (Instant, super::term_view::ViewMeta)>>,
    /// 單元測試用的假時鐘：加在真實時間上的偏移
    #[cfg(test)]
    test_clock_offset: Mutex<Duration>,
    /// 單元測試注入啟動設定，避免依賴本機 launcher.json。
    #[cfg(test)]
    test_launch_config: Mutex<Option<LaunchConfig>>,
}

impl<R: Runner, F: Fs> TermService<R, F> {

    /// 同上的切換：叫到前台＝開畫面（`view`）、放到背景＝收掉畫面（`unview`）。失敗時 `notify` 要前端把原因顯示給使用者
    pub fn console_set_mux(&self, id: &str, visible: bool) -> serde_json::Value {
        let r = if visible { self.view(id) } else { self.unview(id) };
        match r {
            Ok(()) => serde_json::json!({ "ok": true, "visible": self.viewing(id) }),
            Err(e) => serde_json::json!({ "ok": false, "reason": e, "notify": true }),
        }
    }

    // reclaim（重開後認回先前的視窗）與暫時接不回的列的重試：見 term_reclaim.rs

}

/// 測試注入「使用者環境變數」的名字（每個測試自己的執行緒各一份）
#[cfg(test)]
thread_local! {
    static TEST_REGISTRY_NAMES: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

// 下面這段才是 Tauri 指令要的型別與正式進入點。核心邏輯在上面，測試不經過 Tauri。

/// 電腦版確認框能捲動看完的行數上限
const DESK_TEXT_MAX_LINES: usize = 400;

#[cfg(test)]
thread_local! {
    /// 測試用：指定這條測試執行緒上 `partner_term_state_of` 回的狀態（沒指定＝None，跟沒有畫面的建置一樣）
    static TEST_TERM_STATE: std::cell::Cell<Option<TermState>> = const { std::cell::Cell::new(None) };
    /// 測試用：指定終端對照表認得的是哪個程序；有指定時只有拿這個程序來問才給 `TEST_TERM_STATE`，其他程序一律當認不出（Gone）
    static TEST_TERM_PID: std::cell::Cell<Option<u32>> = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
mod remote_guard_tests;
#[cfg(test)]
mod plan_file_tests;

#[cfg(all(test, feature = "gui"))]
mod directory_tests;

#[cfg(all(test, windows, feature = "gui"))]
#[path = "term_live_mux.rs"]
mod live_mux;

#[cfg(all(test, target_os = "linux"))]
#[path = "term_live_svc_crash.rs"]
mod live_svc_crash;

/// #1860 F PR3：Windows 真實 mux 重啟整合測試（#[ignore]，CI 的 windows-check 明跑）
#[cfg(all(test, windows, feature = "gui"))]
#[path = "term_restart_real.rs"]
mod restart_real;

#[cfg(test)]
mod golden;

#[cfg(test)]
mod tests;

mod prompt;
mod names;
mod notices;
mod mismatch;
mod watch;
mod facade;
mod helpers;
mod early_exit;
mod setup;
mod open;
mod read;
mod port_impl;
mod lookup;
mod open_wait;
mod peek;
pub use self::open_wait::OpenPane;
mod viewer;
mod mux_ops;
mod status;
mod screen_actions;
mod login_send;
mod plan_file;
mod store_ops;
/// Linux 無視窗版啟動時接上內建終端服務（#2863）
#[cfg(headless_term)]
mod headless;
#[cfg(headless_term)]
pub(crate) use self::headless::{file_log, start_headless};
#[allow(unused_imports)]
use self::early_exit::{EXIT_TAIL_LINES, EXIT_TAIL_LINE_CHARS};
pub(in crate::launch) use self::early_exit::{early_exit_failure, screen_tail};
#[allow(unused_imports)]
pub(crate) use self::early_exit::{early_exit_text};
#[allow(unused_imports)]
#[cfg(all(not(windows), term_host))]
use self::facade::{hide_gui};
#[allow(unused_imports)]
#[cfg(all(windows, term_host))]
use self::facade::{hide_gui};
#[allow(unused_imports)]
#[cfg(term_host)]
use self::facade::{GLOBAL, MUX_OFF_REASON};
#[allow(unused_imports)]
pub use self::facade::{HELD_ANSWER_REFUSED, HELD_LOCAL_REFUSED, Relabel, RemoteGuard, remote_guard_of};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
pub use self::facade::{TermAdoptReq, TermAdoptUnlockReq, TermAnswerReq, TermReadReq, TermRenameReq, TermSendReq, TermStarted, TermStatusReq, TermStopReq, adopt_candidates_live, adopt_live, start_remote};
#[allow(unused_imports)]
#[cfg(term_host)]
pub use self::facade::{set_global};
#[allow(unused_imports)]
pub(crate) use self::facade::{cli_detectable, env_notice_for, hand_directory, mux_console_query, mux_console_set, mux_env_notice, mux_off_reason, own_gui_pids, own_gui_windows, partner_by_session, partner_rows, partner_term_state_of, partner_title_names, relabel_partner, note_closing, session_row_gone, stop_mux_partner, stop_own_gui};
#[allow(unused_imports)]
#[cfg(all(term_host, not(test)))]
pub(crate) use self::facade::{win_host};
#[allow(unused_imports)]
#[cfg(term_host)]
pub(crate) use self::facade::{global, pi_host};
#[allow(unused_imports)]
#[cfg(test)]
pub(crate) use self::facade::{set_test_term_pid, set_test_term_state};
#[allow(unused_imports)]
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) use self::facade::{mux_row_of_process};
#[allow(unused_imports)]
#[cfg_attr(windows, allow(dead_code))]
pub(crate) use self::facade::{mux_partner_named};
#[allow(unused_imports)]
use self::helpers::{OpenExtra, Sample, authorize_cwd, binary_stem, cap_output, doomed_rows, fail_close, id_ok, live_partner_label, log_rows_removed, mux_base_env, pane_is_ours, park_companion_row, partner_label, pick_pane, profile_reclaimable, reclaim_candidate, registry_env_names, resolve_command, row_member, session_to_store, title_marks, view_args, viewer_rows, viewer_to_front};
#[allow(unused_imports)]
use self::notices::{PHONE_TEXT_MAX, desk_view, phone_offer};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::notices::{PARTNER_NOTICES, screen_watch_required};
#[cfg(feature = "gui")]
use self::notices::UNKNOWN_MENUS;
#[cfg(feature = "gui")]
pub use self::notices::{askable_partners, askable_window_notices, remote_askable_partners};
pub(crate) use self::mismatch::logged_detail as mismatch_detail;
#[cfg(test)]
pub use self::notices::{askable, askable_windows, remote_askable};
#[allow(unused_imports)]
pub use self::notices::{ATTENTION_CODE, DeskOption, DeskRisk, PartnerNotice, PermissionPrompt, PhoneOffer, attention_log_line, notice_for};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
pub use self::notices::{partner_notices, partner_permission_answer, partner_permission_choose, partner_permission_prompt, partner_phone_answer, partner_phone_offer, screen_watch_active, window_phone_answer, window_phone_offer, screen_watch_set_user_off};
#[allow(unused_imports)]
use self::prompt::{AnswerKey, HELD_CHANGED, HELD_HALF, HELD_STEP_TRIES, HELD_STEP_WAIT, HELD_STILL, InputBox, OTHER_ACCOUNT_HALF, OTHER_ACCOUNT_REMEMBER_AT, OTHER_ACCOUNT_SECOND_TRIES, OTHER_ACCOUNT_STEP_WAIT, PARTNER_ENDED, PLAN_UNREADABLE, PROMPT_GONE, PROMPT_TAIL_LINES, ScreenPrompt, USAGE_CHANGED, USAGE_HALF, USAGE_MAX_MOVES, USAGE_STEP_TRIES, USAGE_STEP_WAIT, USAGE_STILL, USAGE_UNSURE, at_bottom, block_around, cap_tail, classify_prompt, classify_prompt_for, clean_text, describe_keys, encode_key, encode_keys, grok_input_box, grok_processing, is_selected_marker, is_unselected_marker, menu_keys, nonblank_after, normalize_title, parse_menu_block, plain_sibling, prompt_hash, sibling_label, split_marker, trust_keys, unknown_status, waiting_status};
#[allow(unused_imports)]
use self::watch::{BACKGROUND_PARTNERS, collect_at_start};
#[allow(unused_imports)]
#[cfg(term_host)]
use self::watch::{live_with};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::watch::{mod_state_of, write_screen_code};
#[allow(unused_imports)]
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
use self::watch::{ADOPT_VIEWER_EVERY_SECS, ADOPT_VIEWER_TRIES, BACKGROUND_PARTNER_POLL_SECS};
#[allow(unused_imports)]
pub use self::watch::{BG_NONE, BG_UNKNOWN, background_partners_cached};
#[allow(unused_imports)]
#[cfg(all(test, feature = "gui"))]
pub use self::watch::{live_for_test};
#[allow(unused_imports)]
#[cfg(term_host)]
pub use self::watch::{LiveTerms, live};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
pub use self::watch::{start_background_partner_watch, start_screen_watch, start_viewer_adopt};
#[allow(unused_imports)]
#[cfg(test)]
pub use self::watch::{set_background_partners_for_test};
#[allow(unused_imports)]
#[cfg(all(term_host, not(windows)))]
pub(crate) use self::watch::{free_memory_bytes};
#[allow(unused_imports)]
#[cfg(test)]
pub(crate) use self::watch::mem_available_bytes;
#[allow(unused_imports)]
#[cfg(all(feature = "gui", windows))]
pub(crate) use self::watch::{free_memory_bytes};

// 子模組裡原樣保留的 `super::X::…` 路徑（搬檔前這裡的 super 就是下面這些）
use super::auto_resume;
use super::claude_screen;
use super::cli_gate;
use super::config;
use super::console;
use super::mux;
use super::mux_heartbeat;
use super::mux_restart;
use super::mux_watch;
use super::perm_risk;
use super::pi_term;
use super::screen_watch;
use super::stuck_prompt;
use super::stuck_resume;
use super::switch;
use super::term_view;
use super::viewer_adopt;
use super::watch_ledger;
use super::wezterm_fetch;
use super::win_term;
