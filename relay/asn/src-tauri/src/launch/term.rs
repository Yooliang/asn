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
//! 代送文字只有 confirm_send（命令 term_send）。同樣證明不了使用者有按確認，UI 的確認必須是唯一入口，後端其他路徑不得呼叫它。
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
use crate::partner::id::PartnerId;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 重開後認回先前的列與暫時接不回的列的重試（#2424）
#[path = "term_reclaim.rs"]
mod reclaim_rows;
#[cfg(feature = "gui")]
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
        let Some(dir) = super::console::sessions_dir() else { return false };
        session_ready(&super::console::read_sessions(&dir), name, since_ms, &crate::heartbeat::pid_alive)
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
fn wrap_partner(command: &[String], nonce: &str, env: &BTreeMap<String, String>, shell: PartnerShell) -> Vec<String> {
    let get = |name: &str| env.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str());
    if shell == PartnerShell::Sh {
        // sh 版：指令原樣當位置參數交給 sh，由 sh 照窗格的 PATH 自己找；只移除登錄檔類的名字（Linux 上沒有，保持對稱）
        let remove = super::mux::wrapper_removals(&registry_env_names(), env);
        return super::local::mux_wrapped_argv_sh(command, nonce, &remove);
    }
    let resolved = super::local::resolve_for_wrap(command, get("PATH"), &|p| p.is_file());
    // WezTerm 會把使用者環境變數帶進窗格（B0 實測，11-05 再驗）：包裝殼移除原生主控台不會給的，夥伴拿到的環境才相同
    let remove = super::mux::wrapper_removals(&registry_env_names(), env);
    if !remove.is_empty() {
        env_log(&format!("終端：使用者環境變數的 {} 不傳給這個夥伴", remove.join("、")));
    }
    super::local::mux_wrapped_argv_env(&resolved, nonce, get("PSModulePath"), &remove)
}

/// 機器資料夾（ui.log 所在）：環境變數的處理要留紀錄，stderr 正式版看不到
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
}

/// 夥伴程式一開就結束時給使用者看的白話（各廠牌共用；自帶終端與退路原生主控台都用這一句）。
/// 只講發生什麼、怎麼辦：不放英文原文、不放系統用語；原文在 [`early_exit_failure`] 寫進 ui.log
pub(crate) fn early_exit_text(name: &str, code: i32) -> String {
    let who = if name.trim().is_empty() { "夥伴" } else { name.trim() };
    format!("{who} 一開就結束了（結束碼 {code}），沒有開起來。詳細原因已記在紀錄裡，請再試一次；還是不行請把紀錄交給維護的人。")
}

/// 結束標記以外、窗格最後留下的行數（寫 log 用）
const EXIT_TAIL_LINES: usize = 20;
/// log 裡每行最多保留幾個字
const EXIT_TAIL_LINE_CHARS: usize = 300;

/// 窗格畫面的最後約 [`EXIT_TAIL_LINES`] 行：去控制字元、每行限長、拿掉結束標記那行與暗號（標記的暗號不進 log）、去掉尾端空行。純函式
fn screen_tail(text: &str, nonce: &str) -> Vec<String> {
    let cleaned: Vec<String> = text
        .lines()
        .map(|l| {
            let l = if nonce.is_empty() { l.to_string() } else { l.replace(nonce, "…") };
            let clean: String = l.chars().filter(|c| !c.is_control()).collect();
            clean.trim_end().to_string()
        })
        .collect();
    // 畫面尾段可能有登入代碼、key 片段、權杖，ui.log 夥伴讀得到：先套全專案同一條遮罩規則，再限長。
    // 終端會照欄寬把長權杖折成兩行以上：上一行結尾與下一行開頭都是權杖字元的行先接起來，只用來「找」權杖落在哪些字上（寧可多遮）；
    // 找到之後照原本的分行寫回，每行只把落在權杖範圍內的那段換成記號，其他字原樣保留，不把一組併成一行
    let is_tok = |c: char| c.is_ascii_alphanumeric() || "-_.+/=".contains(c);
    let cap = |s: String| s.chars().take(EXIT_TAIL_LINE_CHARS).collect::<String>();
    let mut masked_lines: Vec<String> = Vec::new();
    let mut i = 0;
    while i < cleaned.len() {
        let mut j = i + 1;
        while j < cleaned.len() && cleaned[j - 1].chars().last().is_some_and(is_tok) && cleaned[j].chars().next().is_some_and(is_tok) {
            j += 1;
        }
        masked_lines.extend(mask_group_keep_lines(&cleaned[i..j]).into_iter().map(cap));
        i = j;
    }
    let mut lines: Vec<String> = masked_lines.into_iter().filter(|l| !l.contains("[asn-exit ")).collect();
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    let skip = lines.len().saturating_sub(EXIT_TAIL_LINES);
    lines.split_off(skip)
}

/// 一組相連的行：接起來用 relay::long_token_ranges 找權杖範圍（唯一一份規則），再照原分行寫回，
/// 每行只把落在範圍內的那段換成「…略…」（同一個權杖跨兩行就兩行各自被遮），行數不變、其他字原樣
fn mask_group_keep_lines(lines: &[String]) -> Vec<String> {
    let ranges = crate::relay::long_token_ranges(&lines.concat());
    let mut off = 0;
    lines
        .iter()
        .map(|l| {
            let chars: Vec<char> = l.chars().collect();
            let (s, e) = (off, off + chars.len());
            off = e;
            let (mut out, mut pos) = (String::new(), s);
            for &(a, b) in &ranges {
                let (a2, b2) = (a.max(s), b.min(e));
                if a2 >= b2 {
                    continue;
                }
                out.extend(&chars[pos - s..a2 - s]);
                out.push_str("…略…");
                pos = b2;
            }
            out.extend(&chars[pos - s..]);
            out
        })
        .collect()
}

/// 夥伴一開就結束：窗格最後的畫面（原文，例如程式自己印的錯誤句）寫進 ui.log，回給使用者看的白話。畫面不放原文
fn early_exit_failure(name: &str, code: i32, screen: &str, nonce: &str) -> String {
    env_log(&format!("開「{name}」：夥伴一開就結束（結束碼 {code}），窗格最後的畫面："));
    for l in screen_tail(screen, nonce) {
        env_log(&format!("    {l}"));
    }
    early_exit_text(name, code)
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
    b.iter().map(|x| format!("{x:02x}")).collect()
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

/// `term_list` 的一列。
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct TermListed {
    pub id: String,
    pub profile: String,
    pub pid: u32,
    pub started_ms: Option<u64>,
    /// 開啟時已通過授權的工作資料夾。記下來的那次，不是事後重查。
    pub cwd: String,
    /// 使用者自己開的窗格、由 ASN 接手（只存記憶體）。
    #[serde(default)]
    pub adopted: bool,
    /// 接手窗格：本機是否已解鎖代答（自己開的終端一律 true）。
    #[serde(default = "default_unlocked")]
    pub answer_unlocked: bool,
    /// 接手窗格：本機是否已解鎖代送（自己開的終端一律 true）。
    #[serde(default = "default_unlocked")]
    pub send_unlocked: bool,
}

fn default_unlocked() -> bool {
    true
}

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
    parked_info: BTreeMap<String, reclaim_rows::ParkInfo>,
    /// 確定自己結束、已經收掉的夥伴，等監看拿走交給收發室（寄給它們的信馬上退回）
    exited: Vec<super::mux_watch::Member>,
    /// 以當掉類結束碼結束、已經收掉的夥伴（誰, 結束碼），等監看拿走併進事故（接回或通知本人，#2578 S0）；不能放進 `exited`
    crashed: Vec<(super::mux_watch::Member, i32)>,
    /// 上一輪讀服務的窗格清單時，屬於現行 mux、但清單裡沒有窗格的列（終端編號）。連續兩輪都沒有才收（#923）
    missing_once: std::collections::BTreeSet<String>,
    /// 上一輪 mux_snapshot 看到的現行 mux（程序編號＋建立時間）；找同名夥伴時用它分辨舊 mux 的列，不另外下 cli（#923）
    last_live: Option<(u32, u64)>,
    /// 重開認領剛讀過畫面、確認還活著的窗格：終端編號 → 讀的時刻。監看在 [`RECENT_PROBE`] 內不重讀它們（#897）
    probed: BTreeMap<String, Instant>,
    /// 上一次真的讀服務窗格清單（`sweep_missing`）的時刻；沒到 [`SWEEP_MISSING_EVERY`] 這一輪就不讀
    last_sweep: Option<Instant>,
    /// 終端服務心跳的記憶體狀態（#1897 ③，只讀不判）
    hb: super::mux_heartbeat::HbTracker,
    /// B2c：看 mux 窗格的 GUI（只存記憶體；ASN 重啟後不認，使用者要看再開一個）
    viewers: Vec<Viewer>,
    /// 重啟終端服務時收掉看畫面視窗的舊編號（#2464）：舊的列被拿掉之前，仍視同「看畫面開著」回報給接回用的 hidden 判斷，
    /// 否則名單更新會把它們記成背景，接回後就不重開畫面。列被拿掉（sweep_missing／verify_mux）時清掉
    kept_view: std::collections::BTreeSet<String>,
    /// 只給本機看畫面的代號記錄（終端鍵, 代號），只放記憶體（#2479）：還在等本人按確認的視窗、暫時接不回的列。
    /// 列上的代號是監看認人用的，這兩種不寫上去；由收發橋每次認列時整份換掉（`term_ident` 的 `note_partners`）
    viewable: Vec<(crate::partner::record::TermId, PartnerId)>,
}

impl Inner {
    /// 確定結束的夥伴分流（#2578 S0）：當掉類結束碼進 `crashed`，其他照舊進 `exited`（忘掉、退信）
    fn note_partner_end(&mut self, who: super::mux_watch::Member, code: i32) {
        if super::mux_watch::crash_exit_code(code) {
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
            let Some(dir) = super::console::sessions_dir() else { return Vec::new() };
            crate::bridge::roster::read_sessions_with(&dir, |p, _| crate::heartbeat::pid_alive(p), 0, "")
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

/// 正式：名單顯示開關關著＝原樣（不讀任何檔）；打開時走唯一出口 `name_gate::effective`，最後合規名的來源與 `Core`
/// 一樣（`Known::last_good_for`）。現名本來就合規時不讀檔。測試一律原樣
fn default_asn_name_of() -> AsnNameOf {
    std::sync::Arc::new(|sid, raw| {
        #[cfg(not(test))]
        {
            use crate::bridge::name_gate::{display_effective, effective, is_compliant};
            if !display_effective() || is_compliant(raw) {
                return raw.to_string();
            }
            let good = KNOWN_FILE_PATH.get().and_then(|f| crate::bridge::known::Known::load(f, crate::heartbeat::now_ms()).last_good_for(sid));
            effective(raw, good.as_deref()).name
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
    pub fn fixed(dir: WezTermDir, config_file: PathBuf, store: PathBuf, home: PathBuf, runner: R, fs: F) -> Self {
        Self {
            source: Source::Fixed(dir),
            config_file,
            store,
            home,
            runner,
            fs,
            status_gap: STATUS_GAP,
            agy_args: None,
            use_mux: false,
            hold_config: false,
            partner_shell: default_partner_shell(),
            session_names: default_session_names(),
            asn_name_of: default_asn_name_of(),
            session_pids: term_ident::default_session_pids(),
            mux_base: super::mux::default_base(),
            watch_ledger: std::sync::Arc::new(super::watch_ledger::WatchLedger::memory()),
            view_meta_cache: Mutex::new(BTreeMap::new()),
            #[cfg(test)]
            test_clock_offset: Mutex::new(Duration::ZERO),
            inner: Mutex::new(Inner {
                next: 0,
                sessions: Vec::new(),
                adopted: Vec::new(),
                exited: Vec::new(),
                crashed: Vec::new(),
                missing_once: Default::default(),
                last_live: None,
                probed: BTreeMap::new(),
                last_sweep: None,
                hb: Default::default(),
                parked: Vec::new(),
                parked_info: BTreeMap::new(),
                viewers: Vec::new(),
                kept_view: Default::default(),
                viewable: Vec::new(),
            }),
            #[cfg(test)]
            test_launch_config: Mutex::new(None),
        }
    }

    fn from_env(config_file: PathBuf, store: PathBuf, home: PathBuf, runner: R, fs: F) -> Self {
        Self {
            source: Source::FromEnv,
            config_file,
            store,
            home,
            runner,
            fs,
            status_gap: STATUS_GAP,
            agy_args: None,
            use_mux: false,
            hold_config: false,
            partner_shell: default_partner_shell(),
            session_names: default_session_names(),
            asn_name_of: default_asn_name_of(),
            session_pids: term_ident::default_session_pids(),
            mux_base: super::mux::default_base(),
            watch_ledger: std::sync::Arc::new(super::watch_ledger::WatchLedger::memory()),
            view_meta_cache: Mutex::new(BTreeMap::new()),
            #[cfg(test)]
            test_clock_offset: Mutex::new(Duration::ZERO),
            inner: Mutex::new(Inner {
                next: 0,
                sessions: Vec::new(),
                adopted: Vec::new(),
                exited: Vec::new(),
                crashed: Vec::new(),
                missing_once: Default::default(),
                last_live: None,
                probed: BTreeMap::new(),
                last_sweep: None,
                hb: Default::default(),
                parked: Vec::new(),
                parked_info: BTreeMap::new(),
                viewers: Vec::new(),
                kept_view: Default::default(),
                viewable: Vec::new(),
            }),
            #[cfg(test)]
            test_launch_config: Mutex::new(None),
        }
    }

    #[cfg(test)]
    fn without_wezterm(store: PathBuf, home: PathBuf, runner: R, fs: F) -> Self {
        Self {
            source: Source::Absent,
            config_file: PathBuf::from("cfg.lua"),
            store,
            home,
            runner,
            fs,
            status_gap: STATUS_GAP,
            agy_args: None,
            use_mux: false,
            hold_config: false,
            partner_shell: default_partner_shell(),
            session_names: default_session_names(),
            asn_name_of: default_asn_name_of(),
            session_pids: term_ident::default_session_pids(),
            mux_base: super::mux::default_base(),
            watch_ledger: std::sync::Arc::new(super::watch_ledger::WatchLedger::memory()),
            view_meta_cache: Mutex::new(BTreeMap::new()),
            #[cfg(test)]
            test_clock_offset: Mutex::new(Duration::ZERO),
            inner: Mutex::new(Inner {
                next: 0,
                sessions: Vec::new(),
                adopted: Vec::new(),
                exited: Vec::new(),
                crashed: Vec::new(),
                missing_once: Default::default(),
                last_live: None,
                probed: BTreeMap::new(),
                last_sweep: None,
                hb: Default::default(),
                parked: Vec::new(),
                parked_info: BTreeMap::new(),
                viewers: Vec::new(),
                kept_view: Default::default(),
                viewable: Vec::new(),
            }),
            #[cfg(test)]
            test_launch_config: Mutex::new(None),
        }
    }

    /// 和監看共用的那一本紀錄（#2578 P1a-2）：監看掛同一個，本人結束 ASN 時封存它
    pub fn watch_ledger(&self) -> std::sync::Arc<super::watch_ledger::WatchLedger> {
        self.watch_ledger.clone()
    }

    pub fn set_watch_ledger(&mut self, ledger: std::sync::Arc<super::watch_ledger::WatchLedger>) {
        self.watch_ledger = ledger;
    }

    fn launch_config_for_adopt(&self) -> Result<LaunchConfig, String> {
        #[cfg(test)]
        if let Some(c) = self.test_launch_config.lock().unwrap().clone() {
            return Ok(c);
        }
        super::config::load_launch_config()
    }

    /// 開／關 B2b 的 mux 模式。正式只由 live() 依 ASN_TERM_MUX 設一次
    pub fn set_hold_config(&mut self, on: bool) {
        self.hold_config = on;
    }

    #[cfg(test)]
    pub(crate) fn use_mux_for_test(&self) -> bool {
        self.use_mux
    }

    /// 換掉「對話現在叫什麼名字」的來源（測試用；正式讀本機的 sessions 檔）
    #[cfg(test)]
    pub(crate) fn set_session_names(&mut self, f: SessionNames) {
        self.session_names = f;
    }

    /// 換掉「現名換 ASN 用的名字」的算法（測試用，模擬名單顯示打開）
    #[cfg(test)]
    pub(crate) fn set_asn_name_of(&mut self, f: AsnNameOf) {
        self.asn_name_of = f;
    }

    #[cfg(test)]
    pub(crate) fn set_partner_shell(&mut self, shell: PartnerShell) {
        self.partner_shell = shell;
    }

    pub fn set_use_mux(&mut self, on: bool) {
        self.use_mux = on;
    }

    /// 這台是不是用終端服務（工作管理員再依存下的名單與上次重啟的失敗記號，決定要不要在服務沒在跑時列佔位，見 `mux_restart::placeholder_wanted`）
    pub fn mux_expected(&self) -> bool {
        self.use_mux
    }

    /// 測試注入 mux 檔案的位置（不碰真的 %LOCALAPPDATA%）
    #[cfg(test)]
    fn set_mux_base(&mut self, base: PathBuf) {
        self.mux_base = Some(base);
    }

    /// 測試用：替還沒有代號的列照標題上的名字記一個（正式由收發橋認出後寫入，見 `term_ident`），和監看測試的 `Member::from` 同一份
    #[cfg(test)]
    fn test_tag_rows(&self) {
        for s in self.inner.lock().unwrap().sessions.iter_mut().filter(|s| s.partner_id.is_none()) {
            s.partner_id = partner_label(&s.id, &s.title).map(|l| super::mux_watch::Member::from(l).id);
        }
        self.persist().unwrap();
    }

    /// 測試注入兩次取樣的間隔。正式路徑用 STATUS_GAP，不呼叫這個。
    #[cfg(test)]
    fn set_status_gap(&mut self, gap: Duration) {
        self.status_gap = gap;
    }

    fn dir(&self) -> Result<WezTermDir, String> {
        match &self.source {
            Source::Fixed(d) => Ok(d.clone()),
            Source::FromEnv => wezterm::locate(&self.fs),
            #[cfg(test)]
            Source::Absent => Err("找不到 WezTerm，請設定 ASN_WEZTERM_DIR（原型階段只用開發機上的隔離副本）".into()),
        }
    }

    fn wez(&self, dir: &WezTermDir) -> WezTerm<'_> {
        WezTerm::new(dir.clone(), self.config_file.clone(), self.home.clone(), &self.runner, &self.fs)
    }

    /// 隔離用的 WezTerm 設定。沒有才寫一份（避免吃到使用者的 `~/.wezterm.lua`）；舊版寫的空設定與 ASN 以前各版寫的隔離設定（一字不差才算，含 0.2.105 以前那版）升級成現在的；
    /// 其他已存在的內容不覆蓋（避免改到實驗中途寫過的內容）。
    #[cfg_attr(not(any(feature = "gui", test)), allow(dead_code))]
    fn ensure_config(&self) -> Result<(), String> {
        if self.config_file.is_file() {
            // 開關關著（hold_config=false）＝0.1.113 的空設定：已存在的不升級；
            // 唯一例外（#611）：內容剛好等於 ASN 寫過的任一版隔離設定（一個字不差）才改回空設定，其他內容（使用者改過的）一律不動
            // 開關開著：空設定或舊版隔離設定（含 0.2.105 以前那版）升級成現在的 ISOLATED_CONFIG
            let old = std::fs::read_to_string(&self.config_file).unwrap_or_default();
            let ours_to_rewrite = if self.hold_config {
                old.trim() == OLD_DEFAULT_CONFIG || old == PREV_ISOLATED_CONFIG || old == PREV2_ISOLATED_CONFIG
            } else {
                old == ISOLATED_CONFIG || old == PREV_ISOLATED_CONFIG || old == PREV2_ISOLATED_CONFIG
            };
            if !ours_to_rewrite {
                return Ok(());
            }
        }
        if let Some(parent) = self.config_file.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| format!("無法建立終端設定資料夾：{e}"))?;
            }
        }
        let content = if self.hold_config { ISOLATED_CONFIG } else { LEGACY_CONFIG };
        std::fs::write(&self.config_file, content).map_err(|e| format!("無法建立隔離的 WezTerm 設定：{e}"))
    }

    /// 備援用的設定檔（#595）：跟隔離設定同一份內容再加 `front_end = "WebGpu"`，放在同資料夾、檔名加 `-webgpu`。
    /// 這份是 ASN 自己的備援，每次都照現在的開關重寫；使用者的設定檔不動。回它的路徑
    fn ensure_webgpu_config(&self) -> Result<PathBuf, String> {
        let name = self.config_file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "wezterm".into());
        let path = self.config_file.with_file_name(format!("{name}-webgpu.lua"));
        let content = with_webgpu(if self.hold_config { ISOLATED_CONFIG } else { LEGACY_CONFIG });
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent).map_err(|e| format!("無法建立終端設定資料夾：{e}"))?;
        }
        std::fs::write(&path, &content).map_err(|e| format!("無法建立備援的 WezTerm 設定：{e}"))?;
        Ok(path)
    }

    /// 開一個終端。profile 只准 agy／grok，執行檔與工作資料夾都來自既有啟動設定，不接受呼叫端指定的指令。
    /// 視窗帶 workspace `asn-{編號}`，分頁標題設成 `ASN:{編號}`。標題設不下去就結束剛開的視窗，不留沒有標記的孤兒。
    pub fn start(&self, profile: &str, cwd: &str, config: &LaunchConfig) -> Result<String, String> {
        let command = resolve_command(profile, config)?;
        let cwd = authorize_cwd(config, cwd)?;
        let argv = self.argv_for(profile, command);
        self.open(profile, cwd, &argv, None, &OpenExtra::default()).map(|(id, _)| id)
    }

    /// 設定開 agy 時另外帶的參數（只對 agy；grok 不帶）
    pub fn set_agy_args(&mut self, f: AgyArgs) {
        self.agy_args = Some(f);
    }

    /// 執行檔＋額外參數。額外參數只認 `--settings <值>` 這一組，其他一律不帶（避免被當成任意指令的入口）。
    fn argv_for(&self, profile: &str, command: String) -> Vec<String> {
        let mut argv = vec![command];
        if profile == "agy" {
            if let Some(f) = &self.agy_args {
                let extra = f();
                if let [flag, value] = extra.as_slice() {
                    if flag == "--settings" && !value.trim().is_empty() && !value.chars().any(|c| c.is_control()) {
                        argv.extend(extra);
                    }
                }
            }
        }
        argv
    }

    /// 經 pi 開在 ASN 自帶的終端（#475）。指令與參數由呼叫端照本機 pi 的啟動設定組好（build_spawn_spec＋pi::plan，跟原生主控台同一份），
    /// 資料夾也由呼叫端照開新夥伴的規則驗過；這裡只再確認「執行的真的是 pi」、資料夾存在。
    /// env＝已照 child_env 濾掉金鑰類變數的環境，GUI 與 pi 只拿到這些（不繼承 ASN 自己的環境）。回（終端編號, GUI 的程序編號）
    pub fn start_pi(&self, cwd: &Path, argv: &[String], env: &BTreeMap<String, String>) -> Result<(String, u32), String> {
        self.start_pi_staged(cwd, argv, env).map_err(|e| match e {
            super::win_term::WinOpenError::NotStarted(m) | super::win_term::WinOpenError::Started(m) | super::win_term::WinOpenError::Exited(m) => m,
        })
    }

    /// 同 start_pi，失敗時另外說明 GUI 啟動了沒有（pi 的退路也只在還沒啟動時才走，見 pi_term）
    pub(crate) fn start_pi_staged(&self, cwd: &Path, argv: &[String], env: &BTreeMap<String, String>) -> Result<(String, u32), super::win_term::WinOpenError> {
        use super::win_term::WinOpenError::NotStarted;
        let Some(exe) = argv.first() else { return Err(NotStarted("沒有指定要執行的指令".into())) };
        if !crate::bridge::procscan::is_pi_process(exe, argv) {
            return Err(NotStarted("要開的程式不是 pi，已拒絕".into()));
        }
        if !cwd.is_dir() {
            return Err(NotStarted(format!("工作資料夾不存在：{}", cwd.display())));
        }
        self.open_staged("pi", cwd.to_path_buf(), argv, Some(env), &OpenExtra::default())
    }

    /// 開窗點（local::start_window）開夥伴視窗（0.2.0 第 1 階段，設計 1.1～1.2）。指令與參數由呼叫端照本機啟動設定組好，這裡不改一個字；
    /// 只再確認種類、資料夾存在。env＝已照 child_env 濾掉金鑰類變數的環境。寫進對照表（kind、session_id），回（終端編號, GUI 的程序編號）
    /// 失敗分兩種（見 win_term::WinOpenError）：GUI 還沒啟動（NotStarted，上層可改用原生主控台）、已經啟動之後才失敗（Started，上層不能再開一份）
    pub(crate) fn start_window(&self, cwd: &Path, spec: &super::win_term::WinSpec) -> Result<(String, u32), super::win_term::WinOpenError> {
        use super::win_term::WinOpenError::NotStarted;
        if spec.argv.is_empty() {
            return Err(NotStarted("沒有指定要執行的指令".into()));
        }
        if spec.kind != super::win_term::KIND_CLAUDE && spec.kind != super::win_term::KIND_WINDOW {
            return Err(NotStarted("不認得的視窗種類".into()));
        }
        if !cwd.is_dir() {
            return Err(NotStarted(format!("工作資料夾不存在：{}", cwd.display())));
        }
        let extra = OpenExtra { kind: spec.kind.to_string(), session_id: spec.session_id.clone(), label: normalize_title(&spec.title).ok(), hidden: spec.hidden };
        self.open_staged(spec.kind, cwd.to_path_buf(), &spec.argv, Some(&spec.env), &extra)
    }

    /// ASN 自己開的終端（不含接手的窗格）的（GUI 程序編號, 開的時候量到的建立時間）：判斷「ASN 開的」要兩個都對（設計 1.2）
    pub fn own_gui_windows(&self) -> Vec<(u32, u64)> {
        self.inner.lock().unwrap().sessions.iter().filter(|s| !s.window.mux).filter_map(|s| s.window.started_ms.map(|t| (s.window.gui_pid, t))).collect()
    }

    /// 關夥伴視窗的最後一步（設計 1.3）：claude 那棵已經結束後，收掉承載它的 GUI。
    /// 只動對照表裡的那一個，交給 wezterm::stop 核對建立時間（對不上就不動、留在表上）；不認得的 GUI 一律不關
    pub fn stop_gui(&self, gui_pid: u32) -> Result<(), String> {
        let (id, window) = {
            let g = self.inner.lock().unwrap();
            let s = g.sessions.iter().find(|s| !s.window.mux && s.window.gui_pid == gui_pid).ok_or_else(|| "這個視窗不是 ASN 開的，不關".to_string())?;
            (s.id.clone(), s.window.clone())
        };
        let dir = self.dir()?;
        self.wez(&dir).stop(&window)?;
        let removed = {
            let mut g = self.inner.lock().unwrap();
            let removed = doomed_rows(&g.sessions, |x| x == id);
            g.sessions.retain(|s| s.id != id);
            removed
        };
        log_rows_removed(&removed, "收到關閉要求，承載它的視窗已收掉");
        self.persist()
    }

    /// ASN 自己開的終端（不含接手的窗格）各自的 GUI 程序編號：切前景／背景只認這些（#475）
    pub fn own_gui_pids(&self) -> Vec<u32> {
        self.inner.lock().unwrap().sessions.iter().filter(|s| !s.window.mux).map(|s| s.window.gui_pid).collect()
    }

    /// 開一個終端並記進對照表：視窗帶 workspace `asn-{編號}`、分頁標題 `ASN:{編號}`；標題設不下去就結束剛開的視窗，不留沒有標記的孤兒。
    /// env 有給＝GUI 只拿到這些環境變數（經 pi）；沒給＝照舊繼承（agy／grok）
    fn open(&self, profile: &str, cwd: PathBuf, command: &[String], env: Option<&BTreeMap<String, String>>, extra: &OpenExtra) -> Result<(String, u32), String> {
        self.open_staged(profile, cwd, command, env, extra).map_err(|e| match e {
            super::win_term::WinOpenError::NotStarted(m) | super::win_term::WinOpenError::Started(m) | super::win_term::WinOpenError::Exited(m) => m,
        })
    }

    /// 同 open，失敗時另外說明 GUI 啟動了沒有：spawn 之前（找資料夾、配編號、啟動執行檔）失敗＝NotStarted；
    /// spawn 之後（等通訊檔、list、設標題、寫對照表）失敗＝Started，這時已嘗試結束剛開的視窗（只動建立時間相符的那個），但不保證已經不在
    fn open_staged(&self, profile: &str, cwd: PathBuf, command: &[String], env: Option<&BTreeMap<String, String>>, extra: &OpenExtra) -> Result<(String, u32), super::win_term::WinOpenError> {
        use super::win_term::WinOpenError::{NotStarted, Started};
        let dir = self.dir().map_err(NotStarted)?;
        let id = self.alloc_id().map_err(NotStarted)?;
        let workspace = format!("asn-{id}");
        // 夥伴視窗在編號後面接名字（認領只看前面的 ASN:編號）
        let title = match &extra.label {
            Some(l) => format!("ASN:{id} {l}"),
            None => format!("ASN:{id}"),
        };
        if self.use_mux {
            return self.open_mux(&dir, profile, cwd, command, env, id, workspace, title, extra);
        }
        let w = self.wez(&dir);
        // 夥伴視窗跟 mux 一樣包一層（見 local::mux_wrapped_argv）：.cmd 的路徑有空白或中文也跑得起來、
        // 開不起來看得出來（結束標記）、結束畫面是中文
        let exit_nonce = (env.is_some() && !extra.kind.is_empty()).then(new_nonce);
        let spawned_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let wrapped: Vec<String> = match (&exit_nonce, env) {
            (Some(n), Some(e)) => wrap_partner(command, n, e, PartnerShell::PowerShell),
            _ => command.to_vec(),
        };
        let command: &[String] = &wrapped;
        let win = match env {
            Some(e) => {
                let gui = w.spawn_in_workspace_clean(&cwd, &workspace, command, e).map_err(NotStarted)?;
                match w.wait_sock_classified(gui) {
                    Ok(win) => win,
                    Err(wezterm::SockFail::Other(m)) => return Err(Started(m)),
                    // 建不起視窗（#595）：GUI 已退出、沒有視窗。換成 WebGpu 顯示方式再開一次；還是不行就當沒啟動，呼叫端退到原生主控台
                    Err(wezterm::SockFail::NoWindow(_)) => {
                        elog!("WezTerm 建不起視窗，改用 WebGpu 顯示方式再開一次");
                        let alt_cfg = self.ensure_webgpu_config().map_err(NotStarted)?;
                        let w2 = WezTerm::new(dir.clone(), alt_cfg, self.home.clone(), &self.runner, &self.fs);
                        let gui2 = w2.spawn_in_workspace_clean(&cwd, &workspace, command, e).map_err(NotStarted)?;
                        match w2.wait_sock_classified(gui2) {
                            Ok(win) => win,
                            Err(wezterm::SockFail::NoWindow(m)) => return Err(NotStarted(m)),
                            Err(wezterm::SockFail::Other(m)) => return Err(Started(m)),
                        }
                    }
                }
            }
            // agy／grok（終端面板）：不經開窗點、沒有退路，失敗一律當已啟動（保守）
            None => w.start_in_workspace(&cwd, &workspace, command).map_err(Started)?,
        };
        #[cfg(feature = "gui")]
        if extra.hidden {
            hide_gui(win.gui_pid);
        }
        let panes = match w.list(&win.sock) {
            Ok(p) if !p.is_empty() => p,
            Ok(_) => return fail_close(&w, &win, "WezTerm 視窗裡沒有可操作的窗格".into()).map_err(Started),
            Err(e) => return fail_close(&w, &win, e).map_err(Started),
        };
        let pane_id = panes.iter().find(|p| p.is_active).map(|p| p.pane_id).unwrap_or(panes[0].pane_id);
        if let Err(e) = w.set_tab_title(&win.sock, pane_id, &title) {
            return fail_close(&w, &win, format!("無法設定終端標題：{e}")).map_err(Started);
        }
        // 夥伴一開就結束（指令不存在等）：畫面留著不算開成功，關掉視窗、回失敗與原因
        if let Some(n) = &exit_nonce {
            let name = extra.label.clone().unwrap_or_default();
            if let Some((code, screen)) = self.early_exit(&w, &win.sock, pane_id, n, &|| partner_session_started(&name, spawned_ms)) {
                // 不是「登記不了視窗」：用 Exited，畫面講白話、窗格最後的畫面進 ui.log
                let why = early_exit_failure(&name, code, &screen, n);
                return fail_close(&w, &win, why).map_err(super::win_term::WinOpenError::Exited);
            }
        }
        {
            let mut g = self.inner.lock().unwrap();
            g.sessions.push(Session {
                id: id.clone(),
                profile: profile.to_string(),
                window: win.clone(),
                pane_id,
                workspace,
                title,
                cwd: cwd.to_string_lossy().into_owned(),
                send_granted: true,
                kind: extra.kind.clone(),
                session_id: extra.session_id.clone(),
                exit_nonce: exit_nonce.clone(),
                partner_id: None,
            });
        }
        if let Err(e) = self.persist() {
            let _ = w.stop(&win);
            let removed = {
                let mut g = self.inner.lock().unwrap();
                let removed = doomed_rows(&g.sessions, |x| x == id);
                g.sessions.retain(|s| s.id != id);
                removed
            };
            log_rows_removed(&removed, "開視窗後對照表寫入失敗，撤回剛登記的列");
            let _ = self.persist();
            return Err(Started(format!("終端已啟動但對照表寫入失敗，已嘗試結束視窗：{e}")));
        }
        Ok((id, win.gui_pid))
    }

    /// 設定頁關掉共用的終端服務、重開 ASN 之後：服務還在跑、裡面的夥伴也還在，但 ASN 這次不管它們（#868）。
    /// 回這種「在背景跑、使用者看不到也關不掉」的夥伴人數：`NONE` 沒有服務或沒有夥伴；`n` 人；`UNKNOWN` 服務在跑但數不出人數。
    /// ASN 這次有在用服務（use_mux）＝它們都看得到，不算背景，回 NONE。只讀，不動任何東西
    pub fn background_partners(&self) -> i64 {
        if self.use_mux {
            return BG_NONE;
        }
        let Ok(dir) = self.dir() else { return BG_NONE };
        let Ok(m) = self.mux_handle(&dir, BTreeMap::new()) else { return BG_NONE };
        if m.live_pid().is_none() {
            return BG_NONE;
        }
        match m.pane_count() {
            Ok(n) => n as i64,
            Err(_) => BG_UNKNOWN,
        }
    }

    /// 這個使用者的 mux（wezterm.exe 與 wezterm-mux-server.exe 放在同一個資料夾；檔案放在 mux_base\ASN\m）
    fn mux_handle(&self, dir: &WezTermDir, base_env: BTreeMap<String, String>) -> Result<super::mux::Mux<'_>, String> {
        let base = self.mux_base.as_ref().ok_or_else(|| (if cfg!(windows) { "找不到使用者的本機資料夾（LOCALAPPDATA），無法使用終端服務" } else { "找不到使用者的資料夾（HOME），無法使用終端服務" }).to_string())?;
        let paths = super::mux::paths(base)?;
        Ok(super::mux::Mux { runner: &self.runner, cli: dir.cli.clone(), server: dir.cli.with_file_name(super::mux::MUX_EXE), paths, base_env })
    }

    /// B2b：開在共用的 mux 裡（只在 use_mux 時由 open_staged 呼叫）。一條 `cli spawn --new-window` 開出窗格並印出窗格編號，
    /// 沒有 GUI、沒有等通訊檔。失敗分段同 open_staged：窗格還沒建立（找 mux、起 mux、spawn、解析編號）＝NotStarted；
    /// 建立之後（設標題、寫對照表）失敗＝Started，這時只關那一個窗格（kill-pane），絕不結束 mux 程序。
    /// 環境：下 cli 的程序先清空再只放白名單（run_clean，設計 11.2-5）。env 有給（夥伴視窗、pi）＝用給的；沒給（終端面板的 agy／grok）
    /// 在 mux 模式也只拿 child_env 白名單（決定：第 1 階段是繼承 ASN 的環境，mux 的窗格本來就拿不到 ASN 的環境，這裡明確收斂成白名單）
    #[allow(clippy::too_many_arguments)]
    fn open_mux(&self, dir: &WezTermDir, profile: &str, cwd: PathBuf, command: &[String], env: Option<&BTreeMap<String, String>>, id: String, workspace: String, title: String, extra: &OpenExtra) -> Result<(String, u32), super::win_term::WinOpenError> {
        use super::mux;
        use super::win_term::WinOpenError::{NotStarted, Started};
        if command.is_empty() {
            return Err(NotStarted("沒有指定要執行的指令".into()));
        }
        if !wezterm::workspace_name_ok(&workspace) {
            return Err(NotStarted("workspace 名稱不合法".into()));
        }
        let base_env = mux_base_env();
        let m = self.mux_handle(dir, base_env.clone()).map_err(NotStarted)?;
        let paths = m.paths.clone();
        // 從確認 mux 活著到窗格開好，收空 mux 都不能動手
        let open_guard = m.open_lock().map_err(NotStarted)?;
        m.ensure().map_err(NotStarted)?;
        let Some((mux_pid, mux_at)) = m.live_pid() else {
            return Err(NotStarted("找不到終端服務的 pid 紀錄（不是 ASN 起的？），不在這個服務裡開窗格".into()));
        };
        let pane_env = env.cloned().unwrap_or_else(|| base_env.clone());
        // 登錄檔使用者變數（11.2-6）：只看名字。登錄檔的值會蓋過下 cli 時給的（B0 實測），所以這個窗格自己的變數（跟共用白名單不同的）
        // 若同名，夥伴會拿到錯的值：寧可不在 mux 裡開（NotStarted，呼叫端可退到原生主控台），也不悄悄給錯的。
        // 目前只有 pi 窗格有自己的變數，而 pi 窗格沒有包裝殼（kind 是空的），所以撞名維持不開在 mux；要改得先讓 pi 也有包裝殼
        let reg = registry_env_names();
        let (_, secret_like) = mux::registry_conflicts(&reg, &pane_env);
        if let Some(n) = mux::pane_collisions(&reg, &pane_env, &base_env).first() {
            env_log(&format!("終端服務：使用者環境變數裡有 {n}，會蓋過這個窗格自己的設定，不在共用終端裡開"));
            return Err(NotStarted(format!("使用者環境變數裡已經有「{n}」，會蓋過這個夥伴自己的設定，所以沒有在共用終端裡開；請把它從使用者環境變數移除")));
        }
        // 有包裝殼的夥伴由 wrap_partner 移除；沒有包裝殼的窗格（pi、終端面板）WezTerm 會帶進去，只留紀錄（夥伴清單上也有一句話，見 mux::secret_notice）。不改使用者的登錄檔
        if extra.kind.is_empty() && !secret_like.is_empty() {
            env_log(&format!("終端服務：使用者環境變數的 {} 會被帶進這個窗格（它沒有包裝殼）", secret_like.join("、")));
        }
        let cwd_s = cwd.to_string_lossy().into_owned();
        // 夥伴窗格：外面包一層 PowerShell，程式結束後印帶暗號的結束標記（Hold 不會把結束寫進 mux 的畫面，只能自己留）
        let exit_nonce = (!extra.kind.is_empty()).then(new_nonce);
        let spawned_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let wrapped: Vec<String> = match &exit_nonce {
            Some(n) => wrap_partner(command, n, &pane_env, self.partner_shell),
            None => command.to_vec(),
        };
        let mut sub: Vec<&str> = vec!["spawn", "--new-window", "--workspace", &workspace, "--cwd", &cwd_s, "--"];
        sub.extend(wrapped.iter().map(String::as_str));
        // 連 wezterm.exe 都起不來（RealRunner 回「無法執行…」）＝窗格一定沒開，可以退到原生主控台；
        // 逾時或回的不是窗格編號：窗格可能其實已經開了，當作已啟動（不讓呼叫端再開一份）
        let ran = self.runner.run_clean(&dir.cli, &mux::spawn_args(&sub), &mux::cli_env(&pane_env, &paths.sock), wezterm::CLI_TIMEOUT);
        // 逾時：窗格可能還在開，放掉鎖之前記下來，收空 mux 才不會關到它
        // 排隊等不到位子（cli_gate）時指令根本沒送出，跟執行檔起不來一樣：窗格一定沒開
        let unsure = matches!(&ran, Err(e) if !super::cli_gate::not_sent(e)) || matches!(&ran, Ok(o) if o.success && o.stdout.trim().parse::<u64>().is_err());
        if unsure {
            m.note_spawn_unsure();
        }
        let w = self.wez(dir);
        // 結果不確定（逾時、回的不是窗格編號）：窗格多半其實已經開了，趁鎖還在手上用工作區把它找回來（#2424 B）
        let recovered = if unsure { Some(spawn_recover::find_spawned(&w, &paths.sock, &id, exit_nonce.as_deref())) } else { None };
        drop(open_guard);
        let was_recovered = matches!(recovered, Some(spawn_recover::Found::One(_)));
        let pane_id: u64 = match recovered {
            Some(spawn_recover::Found::One(p)) => {
                view_log(&format!("終端服務：開窗格回應不確定，用工作區找回窗格 {p}（編號 {id}）"));
                p
            }
            Some(other) => {
                let why = ran.err().unwrap_or_else(|| "回的不是窗格編號".into());
                let row = StoreTerm {
                    id: id.clone(),
                    profile: profile.to_string(),
                    pid: mux_pid,
                    started_ms: Some(mux_at),
                    pane_id: 0,
                    workspace: workspace.clone(),
                    title: title.clone(),
                    cwd: cwd_s.clone(),
                    send_granted: true,
                    kind: extra.kind.clone(),
                    session_id: extra.session_id.clone(),
                    mux: true,
                    exit_nonce: exit_nonce.clone(),
                    partner_id: None,
                };
                return Err(Started(self.settle_unsure_spawn(other, row, &why)));
            }
            None => {
                let out = ran.map_err(|e| if super::cli_gate::not_sent(&e) { NotStarted(e) } else { Started(e) })?;
                if !out.success {
                    return Err(NotStarted(format!("終端服務開不出窗格：{}", out.stderr.trim())));
                }
                out.stdout.trim().parse().map_err(|_| Started(format!("無法解析新窗格編號：{}", out.stdout.trim())))?
            }
        };
        let win = Window { gui_pid: mux_pid, sock: paths.sock, started_ms: Some(mux_at), mux: true };
        // 窗格已經開了：後面任何一步失敗都只關這一個窗格
        let close_pane = |why: String| -> super::win_term::WinOpenError {
            let r = match w.kill_pane(&win.sock, pane_id) {
                Ok(()) => Started(why),
                Err(e) => Started(format!("{why}（關閉剛開的窗格也失敗：{e}）")),
            };
            // 這可能是唯一一個窗格（夥伴一開就結束）：不留下空的 mux
            m.stop_if_empty("開窗失敗後沒有夥伴");
            r
        };
        if let Err(e) = w.set_tab_title(&win.sock, pane_id, &title) {
            if was_recovered {
                // 剛逾時的服務最容易在這一步再逾時：好不容易找回來的窗格不能因為標題沒設成就關掉。
                // 照常登記（對照表記著標題，之後接回時用記下的標題），原因只進 log
                view_log(&format!("終端服務：找回的窗格 {pane_id} 沒設成標題，照常登記（編號 {id}）：{e}"));
            } else {
                return Err(close_pane(format!("無法設定終端標題：{e}")));
            }
        }
        // 夥伴視窗開了立刻以錯誤結束（claude 起不來等）：Hold 會讓窗格留著，但這不是「開成功」。
        // 短時間內看窗格有沒有已結束；有就收掉窗格、回失敗與原因
        if let Some(n) = &exit_nonce {
            let name = extra.label.clone().unwrap_or_default();
            if let Some((code, screen)) = self.early_exit(&w, &win.sock, pane_id, n, &|| partner_session_started(&name, spawned_ms)) {
                let why = early_exit_failure(&name, code, &screen, n);
                // close_pane 一律回 Started（關窗失敗的說明接在後面）；程式自己結束要換成 Exited，才不會套上「沒能登記視窗」那句
                return Err(match close_pane(why) {
                    Started(m) => super::win_term::WinOpenError::Exited(m),
                    other => other,
                });
            }
        }
        {
            let mut g = self.inner.lock().unwrap();
            g.sessions.push(Session {
                id: id.clone(),
                profile: profile.to_string(),
                window: win.clone(),
                pane_id,
                workspace,
                title,
                cwd: cwd_s,
                send_granted: true,
                kind: extra.kind.clone(),
                session_id: extra.session_id.clone(),
                exit_nonce: exit_nonce.clone(),
                partner_id: None,
            });
        }
        if let Err(e) = self.persist() {
            let removed = {
                let mut g = self.inner.lock().unwrap();
                let removed = doomed_rows(&g.sessions, |x| x == id);
                g.sessions.retain(|s| s.id != id);
                removed
            };
            log_rows_removed(&removed, "開窗格後對照表寫入失敗，撤回剛登記的列");
            let _ = self.persist();
            return Err(close_pane(format!("終端已啟動但對照表寫入失敗，已嘗試關閉窗格：{e}")));
        }
        Ok((id, win.gui_pid))
    }

    /// 剛開的夥伴窗格在 [`EARLY_EXIT_WATCH`] 內有沒有結束；有就回結束碼（見 [`wezterm::pane_exit_from_screen`]）。等待走 runner.sleep
    /// `started` 回 true＝這個夥伴已經確定起來了（claude 寫了工作階段記錄），不必再等滿時間。
    /// 一併回讀到結束碼時的整段畫面（窗格一收就沒了，Codex 等自己的錯誤句只在這裡；呼叫端寫進 ui.log，不放畫面）
    fn early_exit(&self, w: &WezTerm<'_>, sock: &Path, pane_id: u64, nonce: &str, started: &dyn Fn() -> bool) -> Option<(i32, String)> {
        let polls = EARLY_EXIT_WATCH.as_millis() / EARLY_EXIT_POLL.as_millis();
        for _ in 0..polls {
            self.runner.sleep(EARLY_EXIT_POLL);
            if let Some(hit) = w.pane_exit_screen(sock, pane_id, Some(nonce)) {
                return Some(hit);
            }
            if started() {
                return None;
            }
        }
        None
    }

    /// 使用者在 UI 確認後才把文字送進自己開的終端。不收程序編號或通訊路徑。
    /// 工作資料夾沒有授權記錄就不送。文字走會壓行的送字，不走方向鍵那條。
    /// 這個方法證明不了使用者有按確認。UI 的確認必須是唯一入口；後端其他路徑不得呼叫。
    pub fn confirm_send(&self, id: &str, text: &str, enter: bool) -> Result<(), String> {
        let snap = self.snapshot(id)?;
        let dir = self.dir()?;
        let w = self.wez(&dir);
        if let Some(ad) = &snap.adopted {
            let config = self.launch_config_for_adopt()?;
            let live = term_adopt::fetch_live_pane(&w, &snap.window, snap.pane_id, &self.runner)?;
            term_adopt::ensure_user_idle_for_adopt_write(&w, &snap.window.sock, snap.pane_id)?;
            if !ad.version_verified {
                return Err("WezTerm 版本未驗證，不能代送".into());
            }
            if !ad.send_unlocked {
                return Err("這個接手窗格還沒在本機開啟「允許代送文字」".into());
            }
            term_adopt::verify_adopted_for_write(&live, ad, &config)?;
        } else if !snap.send_granted || snap.cwd.trim().is_empty() {
            return Err("這個工作資料夾還沒有使用者的授權，不能代送".into());
        }
        if enter {
            w.send_line_and_enter(&snap.window.sock, snap.pane_id, text)
        } else {
            w.send_line(&snap.window.sock, snap.pane_id, text)
        }
    }

    /// `lines` 對應 `--start-line=-lines`（從畫面頂端往上 lines 行的捲動紀錄起，一直讀到畫面底部），範圍 1..=MAX_READ_LINES。回傳再截到字數上限。
    pub fn read(&self, id: &str, lines: i32) -> Result<String, String> {
        let snap = self.snapshot(id)?;
        if !(1..=MAX_READ_LINES).contains(&lines) {
            return Err(format!("讀取行數必須介於 1 到 {MAX_READ_LINES}"));
        }
        let dir = self.dir()?;
        let w = self.wez(&dir);
        if snap.adopted.is_some() {
            let _ = term_adopt::fetch_live_pane(&w, &snap.window, snap.pane_id, &self.runner)?;
        }
        let text = w.get_text(&snap.window.sock, snap.pane_id, Some(-lines))?;
        Ok(cap_output(&text))
    }

    /// 給畫面裡的 xterm.js 看的快照（#597）：只有 ASN 開的窗格，接手來的不給。mux 換過、視窗不在就回錯，不對別的窗格下指令。
    /// 夥伴視窗也可以看，這是本人在這台電腦上看自己的夥伴；只接本機畫面的命令，不接後台
    pub fn view_text(&self, id: &str) -> Result<String, String> {
        let snap = self.view_snapshot(id)?;
        let dir = self.dir()?;
        super::cli_gate::source(super::cli_gate::Source::View, || self.wez(&dir).get_text_escapes(&snap.window.sock, snap.pane_id))
    }

    /// 讀歷史（B3）：帶顏色、往上 `lines` 行的捲動紀錄，連同同一時刻的游標與大小。一次性呼叫，不碰每幅輪詢用的狀態。
    /// 回的文字還沒過濾、沒截斷（由 `term_view::finish_history` 做）。行數夾在 1..=MAX_READ_LINES
    pub fn view_history(&self, id: &str, lines: u32) -> Result<(String, super::term_view::ViewMeta), String> {
        let lines = super::term_view::clamp_history_lines(Some(lines)) as i32;
        let snap = self.view_snapshot(id)?;
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let text = super::cli_gate::source(super::cli_gate::Source::View, || w.get_text_escapes_history(&snap.window.sock, snap.pane_id, lines))?;
        let meta = self.meta_cached(&w, &snap, LOCAL_META_MAX_AGE)?;
        Ok((text, meta))
    }

    fn meta_now(&self) -> Instant {
        #[cfg(test)]
        {
            return Instant::now() + *self.test_clock_offset.lock().unwrap();
        }
        #[cfg(not(test))]
        Instant::now()
    }

    /// 先看快取：同一個 (通訊檔, 窗格) 在 `max_age` 內取過就直接回，不再問 `cli list`；過期或沒有才問並存起來。
    /// 查不到窗格的錯誤不存。鎖不跨過 list 呼叫
    fn meta_cached(&self, w: &WezTerm<'_>, snap: &SessionSnap, max_age: Duration) -> Result<super::term_view::ViewMeta, String> {
        let key = (snap.window.sock.clone(), snap.pane_id);
        let now = self.meta_now();
        if let Some((at, m)) = self.view_meta_cache.lock().unwrap().get(&key) {
            if now.saturating_duration_since(*at) < max_age {
                return Ok(m.clone());
            }
        }
        let panes = w.list(&snap.window.sock)?;
        let p = panes.iter().find(|p| p.pane_id == snap.pane_id).ok_or("這個窗格已經不在了")?;
        let m = super::term_view::ViewMeta { cursor_x: p.cursor_x, cursor_y: p.cursor_y, cols: p.size.cols, rows: p.size.rows };
        self.view_meta_cache.lock().unwrap().insert(key, (now, m.clone()));
        Ok(m)
    }

    /// 窗格關掉或換掉：丟掉它的快取，窗格編號被重用時不會看到舊的游標與大小
    fn forget_meta(&self, sock: &Path, pane_id: u64) {
        self.view_meta_cache.lock().unwrap().remove(&(sock.to_path_buf(), pane_id));
    }

    /// 看畫面用的游標與大小（帶快取）：`max_age` 內不重問 `cli list`。本機看用 [`LOCAL_META_MAX_AGE`]，遠端看用 [`REMOTE_META_MAX_AGE`]。
    /// 游標與大小可以稍微落後
    pub fn view_meta_cached(&self, id: &str, max_age: Duration) -> Result<super::term_view::ViewMeta, String> {
        let snap = self.view_snapshot(id)?;
        let dir = self.dir()?;
        self.meta_cached(&self.wez(&dir), &snap, max_age)
    }

    /// 看畫面用的游標與大小。查不到這個窗格就回錯
    pub fn view_meta(&self, id: &str) -> Result<super::term_view::ViewMeta, String> {
        let snap = self.view_snapshot(id)?;
        let dir = self.dir()?;
        let panes = self.wez(&dir).list(&snap.window.sock)?;
        let p = panes.iter().find(|p| p.pane_id == snap.pane_id).ok_or("這個窗格已經不在了")?;
        Ok(super::term_view::ViewMeta { cursor_x: p.cursor_x, cursor_y: p.cursor_y, cols: p.size.cols, rows: p.size.rows })
    }

    /// 本機畫面裡打字（#597 D）：只有 ASN 開的窗格（接手來的不給），mux 換過、視窗不在就回錯，不對別的窗格下指令；
    /// 工作資料夾的授權和 `confirm_send` 一樣。字的內容先過 `check_input`（不是按鍵的序列不送）；太長的分段送，順序不變。
    /// 只接本機畫面的命令，不接後台，也沒有任何 relay 動作會呼叫它
    pub fn view_input(&self, id: &str, data: &str, paste: bool) -> Result<(), String> {
        super::term_view::check_input(data)?;
        // 貼上是文字不是按鍵：ESC 等控制字元拿掉，才不會跳出貼上模式變成按鍵（打字不經過這裡）
        let cleaned;
        let data = if paste {
            cleaned = super::term_view::sanitize_paste(data);
            if cleaned.is_empty() {
                return Err("貼上的內容沒有可以送的字".into());
            }
            cleaned.as_str()
        } else {
            data
        };
        let snap = self.view_snapshot(id)?;
        if !snap.send_granted || snap.cwd.trim().is_empty() {
            return Err("這個工作資料夾還沒有使用者的授權，不能打字".into());
        }
        let dir = self.dir()?;
        let w = self.wez(&dir);
        for part in super::term_view::split_chunks(data, super::term_view::INPUT_CHUNK_BYTES) {
            w.send_input(&snap.window.sock, snap.pane_id, part, paste)?;
        }
        Ok(())
    }

    /// 遠端打字（別台電腦、之後的手機）這一批字交給窗格之前的檢查（#1254）：重讀一次畫面。
    /// 停在外來訊息的確認框＝這次遠端打字要結束；Claude 停在認不出的選單＝只送文字，不送 Enter 和方向鍵；讀不到畫面也當只送文字
    pub fn remote_input_guard(&self, id: &str) -> RemoteGuard {
        let Ok(snap) = self.view_snapshot(id) else { return RemoteGuard::TextOnly };
        let Ok(dir) = self.dir() else { return RemoteGuard::TextOnly };
        let w = self.wez(&dir);
        match self.sample(&w, &snap) {
            Ok(s) => remote_guard_of(&snap.profile, &s.text),
            Err(_) => RemoteGuard::TextOnly,
        }
    }

    /// 夥伴視窗的名字換成終端編號，給看別台畫面（那台送來的是名字）與主控台前台／背景（Linux）用。同名不只一個就拒絕，不猜
    pub fn partner_term_id(&self, name: &str) -> Result<String, String> {
        self.live_partner_row(|s| partner_label(&s.id, &s.title) == Some(name), "有兩個同名的夥伴視窗，先關掉其中一個")
    }

    /// 夥伴代號換成終端編號，給本機畫面看畫面用。照列上記的代號與看畫面那份記錄找（見 `term_ident` 的 `view_key`）；
    /// 沒有代號、沒有這一位的列都是看不到畫面
    pub fn term_id_of_partner(&self, partner_id: Option<&PartnerId>) -> Result<String, String> {
        let wanted = self.view_key(partner_id);
        self.live_partner_row(|s| wanted.as_ref().is_some_and(|w| w.current(s)), "這位夥伴有兩個終端視窗，先關掉其中一個")
    }

    /// 兩種查法共用：`wanted` 挑出要找的夥伴視窗列，回它的終端編號。已結束的窗格不算；活著的不只一個回 `many`
    fn live_partner_row(&self, wanted: impl Fn(&Session) -> bool, many: &str) -> Result<String, String> {
        let hits: Vec<(String, u64, PathBuf, Option<String>)> = {
            let g = self.inner.lock().unwrap();
            g.sessions.iter().filter(|s| !s.kind.is_empty() && wanted(s)).map(|s| (s.id.clone(), s.pane_id, s.window.sock.clone(), s.exit_nonce.clone())).collect()
        };
        if hits.is_empty() {
            return Err("這位夥伴不是 ASN 開的視窗，這裡看不到畫面".into());
        }
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let mut live: Vec<String> = hits.into_iter().filter(|(_, pane, sock, nonce)| w.pane_exit(sock, *pane, nonce.as_deref()).is_none()).map(|h| h.0).collect();
        match live.len() {
            0 => Err("這位夥伴的視窗已經結束了".into()),
            1 => Ok(live.remove(0)),
            _ => Err(many.into()),
        }
    }

    /// 這位夥伴在不在共用終端服務裡（ASN 在服務裡開的夥伴視窗）：在才能在 ASN 裡看它的終端。
    /// 只看對照表與記下的代號，不叫 wezterm（聊天頁一打開就問，要快），只回是或否（不回、不記窗格編號或路徑）；
    /// 沒有代號、更新前開的（第 1 階段自己的視窗）、終端面板開的、沒開 mux 模式都回 false
    pub fn in_service_of_partner(&self, partner_id: Option<&PartnerId>) -> bool {
        let Some(wanted) = self.view_key(partner_id).filter(|_| self.use_mux) else {
            return false;
        };
        let g = self.inner.lock().unwrap();
        g.sessions.iter().any(|s| s.window.mux && !s.kind.is_empty() && wanted.current(s))
    }

    /// 同 [`Self::in_service_of_partner`]，照分頁標題上的名字看：主控台前台／背景（Linux）找剛開的夥伴用。
    /// 名字不合夥伴名規則的回 false
    pub fn partner_in_service(&self, name: &str) -> bool {
        if !self.use_mux || !crate::bridge::name_gate::is_compliant(name) {
            return false;
        }
        let g = self.inner.lock().unwrap();
        g.sessions.iter().any(|s| s.window.mux && !s.kind.is_empty() && partner_label(&s.id, &s.title) == Some(name))
    }

    fn view_snapshot(&self, id: &str) -> Result<SessionSnap, String> {
        let snap = self.snapshot_p(id, true)?;
        if snap.adopted.is_some() {
            return Err("接手來的窗格還不能在這裡看".into());
        }
        self.verify_window(&snap)?;
        Ok(snap)
    }

    pub fn list(&self) -> Vec<TermListed> {
        let g = self.inner.lock().unwrap();
        // 夥伴視窗（claude／window）這一階段不進終端面板（不能從那裡讀畫面、送字）
        let mut out: Vec<TermListed> = g
            .sessions
            .iter()
            .filter(|s| s.kind.is_empty())
            .map(|s| TermListed {
                id: s.id.clone(),
                profile: s.profile.clone(),
                pid: s.window.gui_pid,
                started_ms: s.window.started_ms,
                cwd: s.cwd.clone(),
                adopted: false,
                answer_unlocked: true,
                send_unlocked: true,
            })
            .collect();
        out.extend(g.adopted.iter().map(|s| TermListed {
            id: s.id.clone(),
            profile: s.profile.clone(),
            pid: s.window.gui_pid,
            started_ms: s.window.started_ms,
            cwd: s.cwd.clone(),
            adopted: true,
            answer_unlocked: s.answer_unlocked,
            send_unlocked: s.send_unlocked,
        }));
        out
    }

    /// 結束自己開的視窗。只拿對照表裡的 Window 交給 wezterm::stop（裡面核對 started_ms），不接受呼叫端傳入的程序編號。
    /// 成功（含視窗早已不在）才從表上移除；建立時間對不上就保留編號，方便呼叫端知道沒關掉。
    pub fn stop(&self, id: &str) -> Result<(), String> {
        self.stop_p(id, false)
    }

    /// B2c：關共用 mux 裡的夥伴視窗（claude／window）：關它的窗格＋收掉看它的 GUI。只動這個窗格，絕不結束 mux。
    /// 不在共用 mux 裡的夥伴視窗（第 1 階段自己的 GUI）不走這裡，仍由 `stop_gui` 收
    pub fn stop_partner(&self, id: &str) -> Result<(), String> {
        let in_mux = self.inner.lock().unwrap().sessions.iter().any(|s| s.id == id && s.window.mux && !s.kind.is_empty());
        if !in_mux {
            return Err("這個視窗不在共用的終端服務裡".into());
        }
        self.stop_p(id, true)
    }

    fn stop_p(&self, id: &str, partner_ok: bool) -> Result<(), String> {
        if self.is_adopted_id(id)? {
            let removed = {
                let mut g = self.inner.lock().unwrap();
                let before = g.adopted.len();
                g.adopted.retain(|s| s.id != id);
                before != g.adopted.len()
            };
            if removed {
                elog!("終端對照表：拿掉一列接手的窗格（編號 {id}），原因：收到關閉要求，不再接手（窗格本身不關）");
            }
            return Ok(());
        }
        let snap = match self.snapshot_p(id, partner_ok).and_then(|s| if s.adopted.is_some() { Err("沒有這個終端（只能操作這次由 ASN 開啟的）".to_string()) } else { Ok(s) }) {
            // mux 已經換過：窗格跟著舊 mux 沒了，verify_mux 也已經把這一列移除，視為關好（同第 1 階段「視窗早已不在」）
            Err(e) if e == MUX_GONE => {
                let _ = self.unview(id);
                return Ok(());
            }
            r => r?,
        };
        let dir = self.dir()?;
        let w = self.wez(&dir);
        if snap.window.mux {
            // 共用 mux 裡的窗格：只關這個窗格，絕不 kill_tree（snap.window.gui_pid 是 mux 的編號）。
            // mux 的連線檔都不在了＝mux 已經沒了、窗格跟著沒了，視為完成（同第 1 階段「視窗早已不在」）
            if let Err(e) = w.kill_pane(&snap.window.sock, snap.pane_id) {
                if self.fs.exists(&snap.window.sock) {
                    return Err(e);
                }
            }
        } else {
            w.stop(&snap.window)?;
        }
        let removed = {
            let mut g = self.inner.lock().unwrap();
            let removed = doomed_rows(&g.sessions, |x| x == id);
            g.sessions.retain(|s| s.id != id);
            removed
        };
        log_rows_removed(&removed, "收到關閉要求，窗格或視窗已關掉（或原本就不在了）");
        self.forget_meta(&snap.window.sock, snap.pane_id);
        // 窗格都沒了，看它的 GUI 也一起收（只收自己起的那一個，見 unview）
        let _ = self.unview(id);
        self.persist()?;
        if snap.window.mux {
            self.collect_empty_mux(&dir, "最後一個夥伴關了");
        }
        Ok(())
    }

    /// mux 模式開窗格不會有畫面：選了前台顯示就開看畫面的 GUI。開不了只記下來：夥伴已經在背景跑，不算開窗失敗
    fn show_after_open(&self, id: &str, hidden: bool) {
        if !self.use_mux || hidden {
            return;
        }
        if let Err(e) = self.view(id) {
            elog!("開夥伴視窗：夥伴已在背景執行，但開不了畫面：{e}");
        }
    }

    /// 沒有夥伴就收掉空的 mux（判斷與保險都在 `Mux::stop_if_empty`）
    fn collect_empty_mux(&self, dir: &WezTermDir, reason: &str) {
        if let Ok(m) = self.mux_handle(dir, mux_base_env()) {
            m.stop_if_empty(reason);
        }
    }

    /// B2c：要看某個 mux 窗格時才開的 GUI：`wezterm-gui --config-file <mux.lua> connect asn --workspace asn-{編號}`。
    /// 開之前先核對 mux 還是開窗格時那一個（verify_mux）；環境只給白名單（不繼承 ASN 的環境）。
    /// 這個編號已經有一個還活著的 GUI（編號＋建立時間對得上）就不再開第二個，只把它叫到前面。
    /// 剛起就結束（桌面沒人登入、顯示卡不支援…）＝開不了畫面，回 [`VIEW_NO_DESKTOP`]；夥伴照常在背景跑，不受影響。
    /// 只在 mux 模式有用；第 1 階段的視窗本來就有自己的 GUI
    pub fn view(&self, id: &str) -> Result<(), String> {
        if !self.use_mux {
            return Err("終端服務沒有開啟，沒有可以另外開的畫面".into());
        }
        let snap = self.snapshot_p(id, true)?;
        if !snap.window.mux {
            return Err("這個視窗不在共用的終端服務裡，沒有可以另外開的畫面".into());
        }
        // 「有沒有在看」與「登記正在開」在同一次持鎖裡做完：兩個請求同時進來時，只有一個會去開 GUI（#615 審查）
        let front = {
            let mut g = self.inner.lock().unwrap();
            view_log(&format!("mux-view view id={id} viewers={:?}", viewer_rows(&g.viewers)));
            let front = match g.viewers.iter().find(|v| v.id == id).cloned() {
                Some(v) if v.starting => return Ok(()),
                Some(v) if self.runner.started_ms(v.pid) == Some(v.started_ms) => Some(v.pid),
                Some(_) => {
                    // 使用者自己把畫面關了
                    g.viewers.retain(|v| v.id != id);
                    None
                }
                None => None,
            };
            if front.is_none() {
                g.viewers.push(Viewer { id: id.to_string(), pid: 0, started_ms: 0, starting: true });
            }
            front
        };
        if let Some(pid) = front {
            viewer_to_front(pid);
            return Ok(());
        }
        let r = self.start_viewer(id);
        view_log(&format!("mux-view start id={id} result={r:?}"));
        let mut g = self.inner.lock().unwrap();
        g.viewers.retain(|v| v.id != id);
        match r {
            Ok((pid, at)) => {
                g.viewers.push(Viewer { id: id.to_string(), pid, started_ms: at, starting: false });
                Ok(())
            }
            Err(e) => Err(e),
        }
    }

    fn start_viewer(&self, id: &str) -> Result<(u32, u64), String> {
        let workspace = format!("asn-{id}");
        if !wezterm::workspace_name_ok(&workspace) {
            return Err("workspace 名稱不合法".into());
        }
        let dir = self.dir()?;
        let m = self.mux_handle(&dir, BTreeMap::new())?;
        // 設定檔是起 mux 時寫的；被刪了或是舊版寫的（沒有 no_serve_automatically）就補成現在的內容，
        // 不然 GUI 會讀到預設設定、找不到 asn 這個連線，或在 mux 掛掉時自己起一個
        if std::fs::read_to_string(&m.paths.config).ok().as_deref() != Some(super::mux::config_text(&m.paths.sock).as_str()) {
            std::fs::write(&m.paths.config, super::mux::config_text(&m.paths.sock)).map_err(|e| format!("寫入終端服務設定失敗：{e}"))?;
        }
        let args = view_args(&m.paths.config, &workspace);
        let env: BTreeMap<String, String> = super::config::child_env().into_iter().collect();
        let pid = self.runner.spawn_clean(dir.gui_path()?, &args, &env).map_err(|e| format!("開不了終端畫面：{e}"))?;
        // 查不到建立時間＝已經結束了（沒辦法確認是同一個，也就不動它）
        let mut at = self.runner.started_ms(pid);
        for _ in 0..VIEW_BIRTH_RETRIES {
            if at.is_some() {
                break;
            }
            self.runner.sleep(VIEW_POLL);
            at = self.runner.started_ms(pid);
        }
        let Some(at) = at else { return Err(VIEW_NO_DESKTOP.into()) };
        // 至少活過 VIEW_MIN_ALIVE（期間每次都核對建立時間）；之後看到視窗就算成功，看不到就等到 VIEW_FAIL_WINDOW 為止還活著也算
        let min_polls = VIEW_MIN_ALIVE.as_millis() / VIEW_POLL.as_millis();
        for i in 0..(VIEW_FAIL_WINDOW.as_millis() / VIEW_POLL.as_millis()) {
            // 查不到視窗的平台（Linux）：活過最短時間就算開好，不必等滿
            if i >= min_polls && (!self.runner.can_see_windows() || self.runner.window_up(pid)) {
                break;
            }
            self.runner.sleep(VIEW_POLL);
            if self.runner.started_ms(pid) != Some(at) {
                return Err(VIEW_NO_DESKTOP.into());
            }
        }
        Ok((pid, at))
    }

    /// 收掉看這個窗格的 GUI（＝「背景」）。窗格照常跑，只結束自己起的那一個程序（編號＋建立時間對得上才動）；絕不碰 mux
    pub fn unview(&self, id: &str) -> Result<(), String> {
        let v = {
            let mut g = self.inner.lock().unwrap();
            view_log(&format!("mux-view unview id={id} viewers={:?}", viewer_rows(&g.viewers)));
            let Some(i) = g.viewers.iter().position(|v| v.id == id && !v.starting) else { return Ok(()) };
            g.viewers.remove(i)
        };
        // 結束失敗不能當成功（#596）：還活著就把紀錄放回去、回錯。清掉紀錄的話，畫面還在、按鈕卻翻回「前台顯示」，再按會多開一個
        if !self.end_viewer(v.pid, v.started_ms) {
            view_log(&format!("mux-view unview pid={} 結束後還活著，保留紀錄", v.pid));
            self.inner.lock().unwrap().viewers.push(v);
            return Err("看畫面的視窗沒有關掉，請再按一次，或直接關掉那個視窗".into());
        }
        Ok(())
    }

    /// 結束一個看畫面的 GUI：程序編號＋建立時間對得上才動（對不上＝已經不是同一個或早就沒了，不碰）。
    /// 回 true＝已經不在了；false＝結束後還活著。`unview` 與收孤兒視窗（#2464）共用這一個結束方法
    fn end_viewer(&self, pid: u32, started_ms: u64) -> bool {
        let now_at = self.runner.started_ms(pid);
        view_log(&format!("mux-view unview pid={pid} recorded={started_ms} now={now_at:?}"));
        if now_at != Some(started_ms) {
            return true;
        }
        self.runner.kill_tree(pid);
        for _ in 0..VIEW_GONE_RETRIES {
            if self.runner.started_ms(pid) != Some(started_ms) {
                return true;
            }
            self.runner.sleep(VIEW_POLL);
        }
        false
    }

    /// 對照表的這些列沒了（服務換過、窗格不在了）：連同它們記著的看畫面 GUI 一起收（#2464），
    /// 不然視窗連著已停的服務，從此沒人管。走 `unview`（編號＋建立時間對得上才結束）；每收一個寫一行 log
    /// 對照表的列被拿掉：收它們的看畫面視窗，並清掉「重啟時視同開著」的記號（#2464）
    fn rows_removed(&self, ids: &[String], why: &str) {
        self.reap_viewers_of(ids, why);
        let mut g = self.inner.lock().unwrap();
        for id in ids {
            g.kept_view.remove(id);
        }
    }

    fn reap_viewers_of(&self, ids: &[String], why: &str) {
        for id in ids {
            let rec = self.inner.lock().unwrap().viewers.iter().find(|v| v.id == *id && !v.starting).cloned();
            let Some(rec) = rec else { continue };
            let r = self.unview(id);
            view_log(&format!("mux-view reap id={id} pid={} 原因：{why} 結果={r:?}", rec.pid));
        }
    }

    /// 這個看畫面視窗的父程序是不是「正在跑的 ASN」（#2464）：Some(true)＝是；Some(false)＝父程序已經不在、編號被重用
    /// （建立時間晚於視窗）、或不是 ASN；None＝查不到（程序表讀不到、父程序的建立時間或執行檔讀不到），呼叫端不能當孤兒收
    fn viewer_owner_is_running_asn(&self, gui_pid: u32, gui_started_ms: u64) -> Option<bool> {
        let parent = self.runner.parent_of(gui_pid)?;
        if parent == 0 || !self.runner.alive(parent) {
            return Some(false);
        }
        if self.runner.started_ms(parent)? > gui_started_ms {
            return Some(false);
        }
        let exe = self.runner.exe_path(parent)?;
        Some(crate::heartbeat::image_is_asn(&exe.to_string_lossy()))
    }

    /// 這個編號現在有沒有一個還活著的看畫面的 GUI
    pub fn viewing(&self, id: &str) -> bool {
        let v = self.inner.lock().unwrap().viewers.iter().find(|v| v.id == id && !v.starting).cloned();
        v.is_some_and(|v| self.runner.started_ms(v.pid) == Some(v.started_ms))
    }

    /// 重開 ASN 後，認回還開著的看畫面 GUI（#2309）：viewers 只存記憶體，重開後是空的，
    /// 原本的 `wezterm-gui connect` 視窗卻還在。掃一次本機的 wezterm-gui，命令列對得上這個 ASN 的服務與名單上的夥伴，
    /// 就照原本的方式（編號＋建立時間）登記回去，之後 `viewing`／`unview` 照舊運作。對不上的維持現狀、寫一行 log。
    /// 回（名單上開在服務裡的夥伴數, 認回幾個）；前者是 0 表示名單還沒接回來，呼叫端可以晚點再試
    pub fn adopt_viewers(&self) -> (usize, usize) {
        if !self.use_mux {
            return (0, 0);
        }
        let config = match self.dir().and_then(|d| self.mux_handle(&d, BTreeMap::new()).map(|m| m.paths.config.clone())) {
            Ok(c) => c,
            Err(e) => {
                view_log(&format!("mux-view adopt 讀不到終端服務：{e}"));
                return (0, 0);
            }
        };
        let (known, already): (Vec<(String, String)>, Vec<String>) = {
            let g = self.inner.lock().unwrap();
            (
                g.sessions.iter().filter(|s| s.window.mux).map(|s| (s.id.clone(), s.workspace.clone())).collect(),
                g.viewers.iter().map(|v| v.id.clone()).collect(),
            )
        };
        if known.is_empty() {
            return (0, 0);
        }
        let procs: Vec<super::viewer_adopt::GuiProc> = self
            .runner
            .gui_procs()
            .into_iter()
            .filter_map(|(pid, cmdline)| self.runner.started_ms(pid).map(|started_ms| super::viewer_adopt::GuiProc { pid, started_ms, cmdline }))
            .collect();
        let plan = super::viewer_adopt::plan(&procs, &config, &known, &already);
        // 舊編號、連著已停服務的 ASN 看畫面視窗（#2464）：收掉。名單空時 plan 不會給孤兒；使用者自己的 wezterm 本來就不在 plan 裡
        // 暫時接不回（parked）的夥伴也是名單上的人，它們開著的看畫面視窗不是孤兒；結束前在鎖裡再核一次
        // （這個 workspace 仍不在 sessions＋parked 裡才結束），名單這時剛好接回來也不會誤收
        for o in &plan.orphans {
            let listed = {
                let g = self.inner.lock().unwrap();
                g.sessions.iter().any(|s| s.workspace == o.workspace) || g.parked.iter().any(|t| t.workspace == o.workspace)
            };
            if listed {
                view_log(&format!("mux-view adopt 不收 pid={} workspace={}：夥伴在名單上（含暫時接不回的）", o.pid, o.workspace));
                continue;
            }
            // 同機同使用者的另一個 ASN 共用同一份 mux.lua：它開的看畫面視窗在這邊的名單上對不到，但父程序是正在跑的 ASN，不能收。
            // 只有父程序已經不在（或編號被重用）、或父程序不是 ASN，才算孤兒；查不到就不收
            match self.viewer_owner_is_running_asn(o.pid, o.started_ms) {
                Some(false) => {}
                other => {
                    view_log(&format!("mux-view adopt 不收 pid={} workspace={}：父程序是正在跑的 ASN 或查不到（{other:?}）", o.pid, o.workspace));
                    continue;
                }
            }
            let gone = self.end_viewer(o.pid, o.started_ms);
            view_log(&format!("mux-view reap pid={} workspace={} 原因：名單上已經沒有這個夥伴的舊看畫面視窗 結果={}", o.pid, o.workspace, if gone { "已收" } else { "結束後還活著" }));
            if gone {
                self.inner.lock().unwrap().viewers.retain(|v| v.pid != o.pid);
            }
        }
        let mut g = self.inner.lock().unwrap();
        let mut n = 0;
        for f in &plan.found {
            if g.viewers.iter().any(|v| v.id == f.id) {
                continue;
            }
            g.viewers.push(Viewer { id: f.id.clone(), pid: f.pid, started_ms: f.started_ms, starting: false });
            view_log(&format!("mux-view adopt id={} pid={} 認回還開著的畫面", f.id, f.pid));
            n += 1;
        }
        // 沒有 wezterm-gui 在跑是常態（夥伴都在背景），不寫；有掃到卻沒收的才留一行
        for s in &plan.skipped {
            view_log(&format!("mux-view adopt 沒收：{s}"));
        }
        (known.len(), n)
    }

    /// 共用 mux 的現況，給掛掉監看用（`mux_watch`）：mux 現在活不活（程序編號＋建立時間）、裡面有哪些夥伴（名字）、
    /// ASN 自己停 mux 的記號。沒開 mux 模式、或找不到 WezTerm 就回 None（不監看）
    /// 用了終端服務、這一輪卻看不到它的狀態（mux_snapshot 回 None）時的原因；沒用終端服務回 None（監看不用報）
    pub fn mux_blind_reason(&self) -> Option<String> {
        if !self.use_mux {
            return None;
        }
        let dir = match self.dir() {
            Ok(d) => d,
            Err(e) => return Some(format!("找不到終端服務的程式（{e}）")),
        };
        Some(match self.mux_handle(&dir, BTreeMap::new()) {
            Ok(_) => "讀不到終端服務的狀態".to_string(),
            Err(e) => e,
        })
    }

    pub fn mux_snapshot(&self) -> Option<super::mux_watch::Observed> {
        self.mux_snapshot_at(Instant::now())
    }

    /// 工作管理員的「重啟終端服務」：抓名單 → 停 → 起新的 → 名單交給 `resume`。流程與失敗處理見 `mux_restart::run_steps`。
    /// 呼叫端要放在背景執行緒（停與起各要等幾秒）
    /// `down`：起新的失敗、有夥伴斷線時呼叫（呼叫端排通知給本人）
    /// `confirmed`：本人已確認「終端服務沒有回應也要重啟」（第一次呼叫給 false；回 `NeedConfirm` 後畫面問過本人，再帶 true 呼叫）
    pub fn restart_mux(&self, confirmed: bool, resume: impl FnOnce(Vec<super::mux_watch::Member>), down: impl FnOnce(&[String])) -> Result<(), super::mux_restart::RestartError> {
        self.restart_mux_with(confirmed, |m| m.ensure().map(|_| ()), resume, down)
    }

    /// 同 [`Self::restart_mux`]，「起新的」由外面給（測試用：數它被叫了幾次）
    fn restart_mux_with(&self, confirmed: bool, ensure: impl FnOnce(&super::mux::Mux<'_>) -> Result<(), String>, resume: impl FnOnce(Vec<super::mux_watch::Member>), down: impl FnOnce(&[String])) -> Result<(), super::mux_restart::RestartError> {
        use super::mux_restart::{run_steps, RestartError, STASH, STOP_NOT_RUNNING};
        let m = self.restart_mux_handle()?;
        let note = |l: &str| {
            elog!("{l}");
            super::mux::note(&m.paths.dir, l);
        };
        // 從抓名單到起好新服務，一直持著「開窗格」的鎖：中間不會有新窗格開進來而不在名單上。
        // 起好、要交給接回之前放掉（接回要開窗格，要拿同一把鎖）。拿不到鎖（有人正在開窗格卡住）就回錯、什麼都不動
        let guard = std::cell::RefCell::new(Some(m.open_lock().map_err(|e| RestartError::Failed(format!("有視窗正在開啟，拿不到開窗格的鎖：{e}")))?));
        let members = || self.mux_snapshot().map(|o| o.partners);
        // 核對：服務還在時，它裡面夥伴窗格（asn-N）的數量不能比 ASN 記錄的多。多出來的是 ASN 沒記錄的視窗，
        // 重啟會一起關掉又接不回，寧可不重啟（使用者先關掉它們）。數不出來（沒送出、逾時、清單看不懂）＝無法核對，
        // 不確定就不結束服務：中止重啟、寫 log，請使用者稍後再試
        let verify = || {
            let live = m.live_pid();
            if live.is_none() {
                return Ok(());
            }
            match m.pane_count() {
                Ok(panes) => {
                    let managed = self.managed_mux_panes(live);
                    if panes > managed { Err(RestartError::Unmanaged(panes - managed)) } else { Ok(()) }
                }
                // 數不出來＝無法確認沒有 ASN 沒記錄的視窗，分三種：
                // 1. 排隊沒送出、被暫停略過（指令根本沒問到）＝忙碌，請稍後再試；就算本人確認過也一樣，沒有依據
                // 2. 真的逾時、或連不上（服務沒有回應，卡住的服務最需要重啟）＝要本人確認一次；確認後照 ASN 的記錄重啟
                // 3. 執行檔起不來、清單看不懂＝一般失敗，不重啟
                Err(e) => {
                    let not_sent = super::cli_gate::not_sent(&e) && !e.starts_with(super::wezterm::CANNOT_RUN);
                    let no_reply = e.contains("指令逾時") || e == super::mux::NOT_RUNNING;
                    if not_sent {
                        note("工作管理員重啟終端服務：核對時終端服務忙碌（指令沒送出），不重啟");
                        Err(RestartError::Busy(e))
                    } else if no_reply && confirmed {
                        note(&format!("工作管理員重啟終端服務：核對時終端服務沒有回應（{e}），本人已確認，照 ASN 的記錄重啟"));
                        Ok(())
                    } else if no_reply {
                        note("工作管理員重啟終端服務：核對時終端服務沒有回應，等本人確認");
                        Err(RestartError::NeedConfirm(e))
                    } else {
                        note("工作管理員重啟終端服務：數不出服務裡的視窗數，無法核對，不重啟");
                        Err(RestartError::Failed(e))
                    }
                }
            }
        };
        // 「沒有服務在跑」＝已經停了（例如上次起新的失敗）：繼續起新的並接回
        let stop = || {
            let r = match m.stop() {
                Err(e) if e == STOP_NOT_RUNNING => Ok(()),
                other => other,
            };
            // 舊服務停掉了：連到它的看畫面視窗沒有用了，一起收（#2464）；停失敗時服務還在，不動
            if r.is_ok() {
                // 接回重開畫面看的是名單的 hidden，而 hidden 來自「看畫面開著沒」（roster::hidden_of_named）：
                // 先記下原本開著畫面的舊編號，列被拿掉前一直回報「開著」，名單更新才不會把它們記成背景
                // 注意：viewing 自己會拿 inner 的鎖，所以先把清單取出、放掉鎖，再逐個問（鎖不能重入）
                let all: Vec<String> = self.inner.lock().unwrap().viewers.iter().filter(|v| !v.starting).map(|v| v.id.clone()).collect();
                let ids: Vec<String> = all.iter().filter(|id| self.viewing(id)).cloned().collect();
                self.inner.lock().unwrap().kept_view.extend(ids);
                self.reap_viewers_of(&all, "重啟終端服務，舊服務已停");
            }
            r
        };
        let resume = |list: Vec<super::mux_watch::Member>| {
            drop(guard.borrow_mut().take());
            resume(list)
        };
        let r = run_steps(true, &STASH, members, verify, stop, || ensure(&m), resume, down, &note);
        // 起不來（代理斷線）＝記下，工作管理員據此列「沒有在運行」的佔位；成功就清掉。其他失敗（沒動服務）不改
        match &r {
            Ok(()) => super::mux_restart::set_last_failed(false),
            Err(RestartError::Down(_)) => super::mux_restart::set_last_failed(true),
            Err(_) => {}
        }
        drop(guard.borrow_mut().take());
        r
    }

    /// 重啟用的終端服務控制：沒開終端服務模式是 NoMux；用了卻找不到程式／拿不到控制是失敗（原文寫 log），不是「這台沒有終端服務」。
    /// 起新服務的環境和平常開窗時 ensure 用的一樣（[`mux_base_env`]），不用空的
    fn restart_mux_handle(&self) -> Result<super::mux::Mux<'_>, super::mux_restart::RestartError> {
        use super::mux_restart::RestartError;
        if !self.use_mux {
            return Err(RestartError::NoMux);
        }
        let dir = self.dir().map_err(|e| RestartError::Failed(format!("找不到終端服務的程式（{e}）")))?;
        self.mux_handle(&dir, mux_base_env()).map_err(RestartError::Failed)
    }

    /// 屬於這個（活著的）服務、ASN 有記錄的窗格數：對照表裡開在 mux 的列（夥伴、pi、終端面板都算，不分有沒有包裝殼）
    fn managed_mux_panes(&self, live: Option<(u32, u64)>) -> usize {
        let g = self.inner.lock().unwrap();
        g.sessions.iter().filter(|s| s.window.mux).filter(|s| live.map_or(true, |(p, b)| s.window.gui_pid == p && s.window.started_ms == Some(b))).count()
    }

    /// 同 [`Self::mux_snapshot`]，現在時刻由外面給（測試用）。其餘每輪照做，只有核對窗格清單受 [`SWEEP_MISSING_EVERY`] 限制
    fn mux_snapshot_at(&self, now: Instant) -> Option<super::mux_watch::Observed> {
        if !self.use_mux {
            return None;
        }
        // 心跳最先讀（#1897 ③）：早於下面會在服務卡死時各等逾時的 cli 呼叫。只讀不判，結果只放進 Observed.hb
        let (hb, hb_at) = self.read_heartbeat(now);
        let dir = self.dir().ok()?;
        // 夥伴自己 /exit 之後窗格因為 Hold 留著：先收掉，才不會被當成還在（服務不收、中斷時又被接回）。
        // 有當掉類的夥伴就不收空服務：要直接接回到現有的服務（#2578 S0）
        if self.sweep_exited(&dir) > 0 && !self.has_crashed() {
            self.collect_empty_mux(&dir, "夥伴自己結束了");
        }
        let m = self.mux_handle(&dir, BTreeMap::new()).ok()?;
        let live = m.live_pid();
        // 還沒認到代號的夥伴列有幾列：要在下面 `sweep_missing` 拿掉舊服務的列之前數（服務換掉的事故才算得到），
        // 只給事故紀錄補一句數量（#2479）
        let keyless = self.keyless_rows();
        // 窗格被 ASN 以外收掉、或服務換成新的 mux：對照表裡對不上的列收掉，免得同名夥伴對到兩筆（#923）
        let due =self.inner.lock().unwrap().last_sweep.is_none_or(|at| now.saturating_duration_since(at) >= SWEEP_MISSING_EVERY);
        self.sweep_missing(&dir, live, due);
        if due && live.is_some() {
            self.inner.lock().unwrap().last_sweep = Some(now);
        }
        // 兩份名單在同一把鎖裡取：列在背景重試時從 parked 搬進 sessions，不會剛好兩邊都漏掉
        let (partners, parked) = {
            let g = self.inner.lock().unwrap();
            // 現行的 mux 還活著時只算屬於它的夥伴（換掉的舊 mux 留下的列不算）；認人看列上的代號，同一位只留一筆，還沒認到代號的列不算
            let in_table = super::mux_watch::first_of_each(g.sessions.iter().filter_map(|s| {
                live_partner_label(live, s.window.mux, &s.kind, (s.window.gui_pid, s.window.started_ms), &s.id, &s.title)?;
                row_member(s.partner_id.as_ref(), &s.id, &s.title)
            }));
            // 暫時接不回的列（#2578 P1a-1）：條件同上，另外帶給監看，不併進上面那份
            let waiting = super::mux_watch::first_of_each(g.parked.iter().filter_map(|t| {
                live_partner_label(live, t.mux, &t.kind, (t.pid, t.started_ms), &t.id, &t.title)?;
                row_member(t.partner_id.as_ref(), &t.id, &t.title)
            }));
            (in_table, waiting)
        };
        Some(super::mux_watch::Observed { live, partners, parked, keyless, stopped: super::mux::stopped_mark(&m.paths.dir), record: m.recorded(), hb, hb_at })
    }

    /// 對照表裡開在 mux 的夥伴列（含暫時接不回的）中，認不出是哪位（`row_member` 回 None：還沒有代號或標題沒名字）的有幾列。
    /// 這些列不在監看名單內，服務中斷時不會被接回；只拿來在事故紀錄補數量，不放代號與名字（#2479）
    fn keyless_rows(&self) -> usize {
        let g = self.inner.lock().unwrap();
        let live_rows = g.sessions.iter().filter(|s| s.window.mux && !s.kind.is_empty()).filter(|s| row_member(s.partner_id.as_ref(), &s.id, &s.title).is_none()).count();
        let parked_rows = g.parked.iter().filter(|t| t.mux && !t.kind.is_empty()).filter(|t| row_member(t.partner_id.as_ref(), &t.id, &t.title).is_none()).count();
        live_rows + parked_rows
    }

    /// 卡死處置（#1897 ④）：心跳停了、程序還在時，確認後結束記錄的那個終端服務並清檔。九步與取消條件見 `mux::stuck`
    pub fn dispose_stuck_mux(&self, expected: (u32, u64), seq: u64) -> super::mux::Disposal {
        let dir = match self.dir() {
            Ok(d) => d,
            Err(e) => return super::mux::Disposal::Cancelled(format!("找不到終端服務的程式（{e}）")),
        };
        let m = match self.mux_handle(&dir, BTreeMap::new()) {
            Ok(m) => m,
            Err(e) => return super::mux::Disposal::Cancelled(e),
        };
        let hb = super::mux::heartbeat_path(&m.paths.dir);
        m.dispose_stuck(expected, seq, &|| super::mux_heartbeat::peek_file(&hb))
    }

    /// 讀終端服務心跳檔，轉成 [`Hb`](super::mux_heartbeat::Hb)。單調時鐘取自 `now`（相對第一次呼叫），牆上時鐘取系統時間；
    /// 要寫進 mux.log 的行這裡寫。找不到使用者資料夾或沒有 pid 檔記錄＝沒有心跳
    fn read_heartbeat(&self, now: Instant) -> (super::mux_heartbeat::Hb, Option<((u32, u64), u64)>) {
        use super::mux_heartbeat::{read_file, Hb};
        static ANCHOR: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
        let Some(base) = self.mux_base.as_ref() else { return (Hb::NotSupported, None) };
        let Ok(paths) = super::mux::paths(base) else { return (Hb::NotSupported, None) };
        let record = super::mux::recorded_at(&paths);
        let read = if record.is_some() { read_file(&super::mux::heartbeat_path(&paths.dir)) } else { super::mux_heartbeat::FileRead::Missing };
        let mono = now.saturating_duration_since(*ANCHOR.get_or_init(|| now)).as_millis() as u64;
        let wall = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let (hb, logs, at) = {
            let mut g = self.inner.lock().unwrap();
            let (hb, logs) = g.hb.observe(record, read, mono, wall);
            (hb, logs, if matches!(hb, Hb::Stale { .. }) { g.hb.stale_at() } else { None })
        };
        for l in logs {
            elog!("{l}");
            super::mux::note(&paths.dir, &l);
        }
        (hb, at)
    }
    /// 已經結束的夥伴窗格（看得到帶暗號的結束標記）：收掉窗格、從對照表拿掉。回收掉幾個。
    /// 只看現行 mux 裡、有暗號的夥伴；讀不到畫面當作還活著，不收。
    /// 重開認領在 [`RECENT_PROBE`] 內剛讀過、確認還活著的窗格這一輪跳過（#897：啟動時不要連讀兩次）；過期的記錄順手丟掉
    fn sweep_exited(&self, dir: &WezTermDir) -> usize {
        let rows: Vec<(String, u64, PathBuf, String, Option<super::mux_watch::Member>)> = {
            let mut g = self.inner.lock().unwrap();
            g.probed.retain(|_, at| at.elapsed() < RECENT_PROBE);
            let g = &*g;
            g.sessions
                .iter()
                .filter(|s| s.window.mux && !s.kind.is_empty())
                .filter(|s| !g.probed.contains_key(&s.id))
                .filter_map(|s| s.exit_nonce.clone().map(|n| (s.id.clone(), s.pane_id, s.window.sock.clone(), n, row_member(s.partner_id.as_ref(), &s.id, &s.title))))
                .collect()
        };
        if rows.is_empty() {
            return 0;
        }
        let w = self.wez(dir);
        let dead: Vec<(String, u64, PathBuf, Option<super::mux_watch::Member>, i32)> = rows.iter().filter_map(|(id, pane, sock, nonce, who)| super::cli_gate::source(super::cli_gate::Source::MuxWatch, || super::cli_gate::routine(|| w.pane_exit(sock, *pane, Some(nonce)))).map(|code| (id.clone(), *pane, sock.clone(), who.clone(), code))).collect();
        for (id, pane, sock, who, code) in &dead {
            let _ = w.kill_pane(sock, *pane);
            elog!("終端：夥伴自己結束了，收掉它的窗格（編號 {id}）");
            // 上面那一行是對照表移除的紀錄；結束碼與判成哪一種另寫一行（#2578 S0）
            elog!("{}", super::mux_watch::partner_exit_line(id, *code, false));
            // 還沒認到代號的列：下面不會記進結束名單（不接回、不退信），這件事要留一行（#2479）
            if who.is_none() {
                view_log(&super::mux_watch::keyless_end_line(id, *code));
            }
        }
        if !dead.is_empty() {
            {
                let mut g = self.inner.lock().unwrap();
                g.sessions.retain(|s| !dead.iter().any(|(id, ..)| *id == s.id));
                for (_, _, _, who, code) in &dead {
                    if let Some(who) = who {
                        g.note_partner_end(who.clone(), *code);
                    }
                }
            }
            let _ = self.persist();
        }
        dead.len()
    }

    /// 對照表裡已經對不上服務的夥伴列（#923），回收掉幾筆。只在現行 mux 活著（live 有值）時才收：
    /// - 屬於舊 mux 的列（pid＋建立時間跟現行 mux 對不上）：服務換過了，窗格已經跟著舊的沒了，直接收；
    /// - 屬於現行 mux、但服務的窗格清單裡沒有它：**連續兩輪**都沒有才收（剛開的窗格一輪可能還沒出現、清單可能剛好讀到一半）。
    /// 服務沒在跑（還沒接回）、讀清單失敗都不收；不關任何窗格，只拿掉對照表的列。收掉的不算「自己結束」（不進 exited）。
    ///
    /// `due`＝false（離上次讀清單還不到 [`SWEEP_MISSING_EVERY`]）：不下 cli，舊 mux 的列照收，「缺一輪」的記錄原封不動，
    /// 所以「連續兩輪」是以真的讀清單的次數算
    fn sweep_missing(&self, dir: &WezTermDir, live: Option<(u32, u64)>, due: bool) -> usize {
        self.inner.lock().unwrap().last_live = live;
        let Some((lp, lb)) = live else {
            self.inner.lock().unwrap().missing_once.clear();
            return 0;
        };
        let rows: Vec<(String, u64, PathBuf, bool)> = {
            let g = self.inner.lock().unwrap();
            g.sessions.iter().filter(|s| s.window.mux && !s.kind.is_empty()).map(|s| (s.id.clone(), s.pane_id, s.window.sock.clone(), s.window.gui_pid == lp && s.window.started_ms == Some(lb))).collect()
        };
        let w = self.wez(dir);
        let mut lists: BTreeMap<PathBuf, Option<std::collections::BTreeSet<u64>>> = BTreeMap::new();
        let mut gone: Vec<String> = Vec::new();
        let mut missing_now = std::collections::BTreeSet::new();
        let prev = self.inner.lock().unwrap().missing_once.clone();
        for (id, pane, sock, current) in rows {
            if !current {
                gone.push(id);
                continue;
            }
            if !due {
                // 這輪不讀清單：這筆的狀態維持上一輪
                if prev.contains(&id) {
                    missing_now.insert(id);
                }
                continue;
            }
            let panes = lists.entry(sock.clone()).or_insert_with(|| w.list(&sock).ok().map(|v| v.into_iter().map(|p| p.pane_id).collect()));
            let Some(panes) = panes else { continue };
            if !panes.contains(&pane) {
                if prev.contains(&id) {
                    gone.push(id);
                } else {
                    missing_now.insert(id);
                }
            }
        }
        {
            let mut g = self.inner.lock().unwrap();
            g.missing_once = missing_now;
            if !gone.is_empty() {
                g.sessions.retain(|s| !gone.contains(&s.id));
            }
        }
        if !gone.is_empty() {
            for id in &gone {
                elog!("終端：服務裡已經沒有這個窗格，拿掉對照表的列（編號 {id}）");
            }
            let _ = self.persist();
            self.rows_removed(&gone, "對照表的列被拿掉（服務換過或窗格已不在）");
        }
        gone.len()
    }

    /// 名字是 name 的 Claude 夥伴列裡，還對得上服務的那幾筆（#923）。用上一輪 mux_snapshot 的結果，不另外下 cli：
    /// 屬於舊 mux 的（跟上一輪看到的現行 mux 對不上）不算；上一輪服務的窗格清單裡就沒有窗格的不算。
    /// 剛開、還沒經過一輪的窗格照常算；上一輪沒看到 mux（服務沒起來、沒開 mux 模式）就不濾；不是 mux 的視窗照舊算
    fn current_partner_ids(&self, name: &str) -> Vec<String> {
        let g = self.inner.lock().unwrap();
        g.sessions
            .iter()
            .filter(|s| s.kind == super::win_term::KIND_CLAUDE && partner_label(&s.id, &s.title) == Some(name))
            .filter(|s| {
                if !s.window.mux {
                    return true;
                }
                if g.missing_once.contains(&s.id) {
                    return false;
                }
                g.last_live.map_or(true, |(lp, lb)| s.window.gui_pid == lp && s.window.started_ms == Some(lb))
            })
            .map(|s| s.id.clone())
            .collect()
    }

    /// 拿走確定自己結束的夥伴（給監看寫進狀態檔，收發室讀）
    pub fn take_exited(&self) -> Vec<super::mux_watch::Member> {
        std::mem::take(&mut self.inner.lock().unwrap().exited)
    }

    /// 拿走當掉的夥伴（誰, 結束碼）給監看（#2578 S0）。同一位只留一筆；對照表裡還有同一位、屬於現行服務的活列（已經又開起來了）就丟掉。
    /// 要比對照表而不是監看手上的快照：快照可能比較舊
    pub fn take_crashed(&self) -> Vec<(super::mux_watch::Member, i32)> {
        let mut g = self.inner.lock().unwrap();
        let all = std::mem::take(&mut g.crashed);
        let alive = |id: &PartnerId| {
            g.sessions.iter().any(|s| {
                s.window.mux
                    && !s.kind.is_empty()
                    && !g.missing_once.contains(&s.id)
                    && g.last_live.is_some_and(|(p, b)| s.window.gui_pid == p && s.window.started_ms == Some(b))
                    && s.partner_id.as_ref() == Some(id)
            })
        };
        let mut seen = std::collections::HashSet::new();
        let out: Vec<(super::mux_watch::Member, i32)> = all.into_iter().filter(|(m, _)| seen.insert(m.id.clone()) && !alive(&m.id)).collect();
        out
    }

    /// 有沒有還沒被監看拿走的當掉夥伴（只讀不取走，#2578 S0）
    pub fn has_crashed(&self) -> bool {
        !self.inner.lock().unwrap().crashed.is_empty()
    }

    /// 對照表裡的夥伴視窗（claude）列：有對話編號、有名字的才算。只讀，給工作管理員找「卡在接回中」的視窗
    pub fn partner_refs(&self) -> Vec<super::stuck_resume::PartnerRef> {
        let g = self.inner.lock().unwrap();
        g.sessions
            .iter()
            .filter(|s| s.kind == super::win_term::KIND_CLAUDE)
            .filter_map(|s| {
                let sid = s.session_id.clone().filter(|x| !x.is_empty())?;
                let name = partner_label(&s.id, &s.title)?.to_string();
                Some(super::stuck_resume::PartnerRef { id: s.id.clone(), name, session_id: sid, mux: s.window.mux, gui_pid: s.window.gui_pid, started_ms: s.window.started_ms, cwd: s.cwd.clone() })
            })
            .collect()
    }

    /// 對照表裡所有的夥伴視窗（claude）列，有名字就算（對話編號可以是空的：新開的對話沒有）。只讀，找「等你按確認」的視窗用
    pub fn partner_rows(&self) -> Vec<super::stuck_resume::PartnerRef> {
        let g = self.inner.lock().unwrap();
        g.sessions
            .iter()
            .filter(|s| s.kind == super::win_term::KIND_CLAUDE)
            .filter_map(|s| {
                let name = partner_label(&s.id, &s.title)?.to_string();
                let sid = s.session_id.clone().unwrap_or_default();
                Some(super::stuck_resume::PartnerRef { id: s.id.clone(), name, session_id: sid, mux: s.window.mux, gui_pid: s.window.gui_pid, started_ms: s.window.started_ms, cwd: s.cwd.clone() })
            })
            .collect()
    }

    /// 記著這個對話編號的夥伴視窗列；沒有、或同一個編號對到兩列以上（不猜）＝None。只讀
    pub fn partner_by_session(&self, sid: &str) -> Option<super::stuck_resume::PartnerRef> {
        let mut hits = self.partner_refs().into_iter().filter(|p| p.session_id == sid);
        let first = hits.next()?;
        hits.next().is_none().then_some(first)
    }

    /// 夥伴清單的「前台／背景」在 mux 視窗上的查詢：前台＝看畫面的 GUI 開著
    pub fn console_query_mux(&self, id: &str) -> serde_json::Value {
        // visible_for_resume：給名單的 hidden 用（接回時決定要不要重開畫面）；重啟收掉的舊視窗在列被拿掉前仍算開著（#2464）
        let kept = self.inner.lock().unwrap().kept_view.contains(id);
        serde_json::json!({ "ok": true, "can_toggle": true, "visible": self.viewing(id), "visible_for_resume": self.viewing(id) || kept })
    }

    /// 同上的切換：叫到前台＝開畫面（`view`）、放到背景＝收掉畫面（`unview`）。失敗時 `notify` 要前端把原因顯示給使用者
    pub fn console_set_mux(&self, id: &str, visible: bool) -> serde_json::Value {
        let r = if visible { self.view(id) } else { self.unview(id) };
        match r {
            Ok(()) => serde_json::json!({ "ok": true, "visible": self.viewing(id) }),
            Err(e) => serde_json::json!({ "ok": false, "reason": e, "notify": true }),
        }
    }

    /// 忙或閒。只認自己的編號。agy 沒有規則，直接 unknown，連畫面都不讀。
    /// grok：取樣、睡一段、再取樣。兩次的畫面與游標都相同，且有空的輸入框，才是 idle；有變化是 busy；其餘 unknown。
    /// 任一次畫面是信任提問、選單、或解析不出的選單模樣，就是 waiting_user，優先於閒置。這裡不送字。
    /// 第一次畫面含「[stop]」或「Ctrl+c:cancel」就是處理中，直接 busy，不等第二次。
    pub fn status(&self, id: &str) -> Result<TermStatus, String> {
        let snap = self.snapshot(id)?;
        // 畫面每一輪都走這裡（status → sample → get-text）：先確定視窗還活著，死掉的不下 cli
        self.verify_window(&snap)?;
        let dir = self.dir()?;
        let w = self.wez(&dir);
        if snap.adopted.is_some() {
            let live = term_adopt::fetch_live_pane(&w, &snap.window, snap.pane_id, &self.runner);
            if let Ok(l) = &live {
                if !term_adopt::foreground_still_known(&l.pane.title) {
                    return Ok(unknown_status(&snap.profile, "前景不是已知的 CLI"));
                }
            }
        }
        // pi（#483）：忙碌與閒置看名單（pi 的 ASN 擴充會回報），這裡只看畫面上有沒有要使用者選的提問（例如要不要信任資料夾），
        // 有就是 waiting_user 並附上選項（代答照既有的確認流程）；讀一次就好，不做兩次取樣的閒置判斷
        if snap.profile == "pi" {
            return Ok(match self.sample(&w, &snap) {
                Ok(s) => match classify_prompt_for(&snap.profile, &s.text) {
                    Some(p) => waiting_status(&snap.profile, s.cursor_x, s.cursor_y, p),
                    None => unknown_status(&snap.profile, PI_STATE_ELSEWHERE),
                },
                Err(e) => unknown_status(&snap.profile, &format!("讀不到畫面或游標，無法判斷：{e}")),
            });
        }
        if snap.profile != "grok" {
            return Ok(TermStatus {
                state: "unknown".into(),
                profile: snap.profile,
                cursor_x: None,
                cursor_y: None,
                reason: if snap.adopted.is_some() {
                    "這個 CLI 還沒有閒置規則".into()
                } else {
                    "只有 grok 有閒置規則".into()
                },
                prompt: None,
            });
        }
        let first = match self.sample(&w, &snap) {
            Ok(s) => s,
            Err(e) => return Ok(unknown_status(&snap.profile, &format!("讀不到畫面或游標，無法判斷：{e}"))),
        };
        if let Some(p) = classify_prompt(&first.text) {
            return Ok(waiting_status(&snap.profile, first.cursor_x, first.cursor_y, p));
        }
        if grok_processing(&first.text) {
            return Ok(TermStatus {
                state: "busy".into(),
                profile: snap.profile,
                cursor_x: Some(first.cursor_x),
                cursor_y: Some(first.cursor_y),
                reason: "畫面含處理中標記".into(),
                prompt: None,
            });
        }
        self.runner.sleep(self.status_gap);
        let second = match self.sample(&w, &snap) {
            Ok(s) => s,
            Err(e) => return Ok(unknown_status(&snap.profile, &format!("讀不到畫面或游標，無法判斷：{e}"))),
        };
        if let Some(p) = classify_prompt(&second.text) {
            return Ok(waiting_status(&snap.profile, second.cursor_x, second.cursor_y, p));
        }
        let cursor_x = Some(second.cursor_x);
        let cursor_y = Some(second.cursor_y);
        if grok_processing(&second.text) || first.text != second.text || first.cursor_x != second.cursor_x || first.cursor_y != second.cursor_y {
            let reason = if grok_processing(&second.text) { "畫面含處理中標記" } else { "畫面或游標有變化" };
            return Ok(TermStatus {
                state: "busy".into(),
                profile: snap.profile,
                cursor_x,
                cursor_y,
                reason: reason.into(),
                prompt: None,
            });
        }
        let (state, reason) = match grok_input_box(&second.text) {
            InputBox::Empty => ("idle", "連續兩次畫面相同且停在輸入框"),
            InputBox::Typing => ("unknown", "輸入框裡有文字，不當成閒置"),
            InputBox::None => ("unknown", "畫面沒有變化，但不是已確認的 grok 輸入框"),
        };
        Ok(TermStatus {
            state: state.into(),
            profile: snap.profile,
            cursor_x,
            cursor_y,
            reason: reason.into(),
            prompt: None,
        })
    }

    /// 使用者在 UI 提示框按了第 n 個選項才代送。不收原始按鍵。送出前再讀一次畫面：提示還在、種類相符、n 合法才送。
    /// 按鍵只從固定對照表產生，走 send_bytes，不經過會丟掉 ESC 的壓行。
    /// 這個方法證明不了使用者有按確認。UI 的提示框必須是唯一入口；後端其他路徑不得呼叫。
    pub fn answer(&self, id: &str, prompt_kind: &str, n: u32) -> Result<TermAnswered, String> {
        let snap = self.snapshot(id)?;
        if prompt_kind != "trust_dialog" && prompt_kind != "menu" {
            return Err("不認得這個提示，不能代答".into());
        }
        let dir = self.dir()?;
        let w = self.wez(&dir);
        if let Some(ad) = &snap.adopted {
            let config = self.launch_config_for_adopt()?;
            let live = term_adopt::fetch_live_pane(&w, &snap.window, snap.pane_id, &self.runner)?;
            term_adopt::ensure_user_idle_for_adopt_write(&w, &snap.window.sock, snap.pane_id)?;
            if !term_adopt::foreground_still_known(&live.pane.title) {
                return Err("前景不是已知的 CLI，不能代答".into());
            }
            if !ad.version_verified {
                return Err("WezTerm 版本未驗證，不能代答".into());
            }
            if !ad.answer_unlocked {
                return Err("這個接手窗格還沒在本機開啟「允許代答提問」".into());
            }
            term_adopt::verify_adopted_for_write(&live, ad, &config)?;
        }
        let text = w.get_text(&snap.window.sock, snap.pane_id, Some(-STATUS_LINES))?;
        // 外來訊息的確認框（#1254）：這個代答入口一律不碰，要本人在專用的提示上處理
        if super::claude_screen::is_held_message(&text) {
            return Err(HELD_ANSWER_REFUSED.into());
        }
        let Some(seen) = classify_prompt_for(&snap.profile, &text) else {
            return Err("這個提示已經不在畫面上，沒有送出".into());
        };
        if seen.kind != prompt_kind {
            return Err("這個提示已經不在畫面上，沒有送出".into());
        }
        if n == 0 || n as usize > seen.options.len() {
            return Err("沒有這個選項，沒有送出".into());
        }
        let keys = match prompt_kind {
            "trust_dialog" => trust_keys(n)?,
            "menu" => menu_keys(seen.cursor, n)?,
            _ => return Err("不認得這個提示，不能代答".into()),
        };
        let bytes = encode_keys(&keys)?;
        w.send_bytes(&snap.window.sock, snap.pane_id, &bytes)?;
        if snap.adopted.is_none() && prompt_kind == "trust_dialog" && n == 1 {
            self.note_send_grant(&snap.id)?;
        }
        Ok(TermAnswered { keys: describe_keys(&keys) })
    }

    /// 信任提問按了信任之後，把這個終端已記下的工作資料夾記成可代送。空的資料夾不記。
    fn note_send_grant(&self, id: &str) -> Result<(), String> {
        let should = {
            let mut g = self.inner.lock().unwrap();
            let Some(s) = g.sessions.iter_mut().find(|s| s.id == id) else {
                return Err("沒有這個終端（只能操作這次由 ASN 開啟的）".into());
            };
            if s.cwd.trim().is_empty() {
                false
            } else {
                s.send_granted = true;
                true
            }
        };
        if should {
            self.persist()?;
        }
        Ok(())
    }

    /// 改自己這個終端的分頁標題。使用者給的字會接在 `ASN:{編號} ` 後面，前綴不拿掉（認領靠它）。
    /// 長度與字元先檢查，不合法就不呼叫 cli。
    pub fn rename(&self, id: &str, title: &str) -> Result<(), String> {
        if self.is_adopted_id(id)? {
            return Err("接手的窗格不能改名".into());
        }
        let snap = self.snapshot_owned(id)?;
        let user = normalize_title(title)?;
        let full = format!("ASN:{} {}", snap.id, user);
        let dir = self.dir()?;
        let w = self.wez(&dir);
        w.set_tab_title(&snap.window.sock, snap.pane_id, &full)?;
        {
            let mut g = self.inner.lock().unwrap();
            if let Some(s) = g.sessions.iter_mut().find(|s| s.id == id) {
                s.title = full;
            }
        }
        self.persist()?;
        Ok(())
    }

    /// 夥伴改名後同步終端對照表（#2471）：把夥伴視窗列（kind 非空）裡名字是 `old` 的標題改成 `ASN:{編號} {new}`、
    /// 同步分頁標題、存檔。暫時接不回的列（parked）只改存檔的標題。回傳改了幾列。
    /// 分頁標題設不成（窗格不在、指令失敗）仍然改表，原因記 log，不靜默。
    pub fn relabel_partner(&self, old: &str, new: &str) -> Relabel {
        // 先看有沒有對應的終端列：手開、不在終端清單的視窗沒有列，不管新名字是什麼都回 NoRows（沒有什麼要同步，也就不會被拒）
        let live: Vec<(String, u64, PathBuf)> = {
            let g = self.inner.lock().unwrap();
            g.sessions.iter().filter(|s| !s.kind.is_empty() && partner_label(&s.id, &s.title) == Some(old)).map(|s| (s.id.clone(), s.pane_id, s.window.sock.clone())).collect()
        };
        let parked_n = {
            let g = self.inner.lock().unwrap();
            g.parked.iter().filter(|t| !t.kind.is_empty() && partner_label(&t.id, &t.title) == Some(old)).count()
        };
        if live.is_empty() && parked_n == 0 {
            return Relabel::NoRows;
        }
        let new = match normalize_title(new) {
            Ok(n) => n,
            Err(e) => {
                elog!("夥伴改名同步終端：新名字不合規則，不改對照表（{old} → {new}）：{e}");
                // 原因是白話、不含名字原文，呼叫端可以直接放進通知
                return Relabel::Rejected(e);
            }
        };
        if old == new {
            return Relabel::Same;
        }
        let mut done = 0;
        for (id, pane_id, sock) in &live {
            let full = format!("ASN:{id} {new}");
            let tab = self.dir().and_then(|dir| self.wez(&dir).set_tab_title(sock, *pane_id, &full));
            if let Err(e) = tab {
                elog!("夥伴改名同步終端：分頁標題沒改成（終端 {id}，{old} → {new}），對照表照改：{e}");
            }
            let mut g = self.inner.lock().unwrap();
            if let Some(s) = g.sessions.iter_mut().find(|s| s.id == *id) {
                s.title = full;
                done += 1;
            }
        }
        {
            let mut g = self.inner.lock().unwrap();
            for t in g.parked.iter_mut().filter(|t| !t.kind.is_empty() && partner_label(&t.id, &t.title) == Some(old)) {
                t.title = format!("ASN:{} {new}", t.id);
                done += 1;
            }
        }
        if let Err(e) = self.persist() {
            elog!("夥伴改名同步終端：對照表存不了（{old} → {new}）：{e}");
        }
        Relabel::Done { rows: done }
    }

    /// 對照表裡所有夥伴列（kind 非空，含暫時接不回的 parked 列）標題上的名字，去掉重複、保持出現順序。
    /// 給「標題對齊」用（#2498 H2 D2）：呼叫端逐個換成 ASN 用的名字，不同就 `relabel_partner`。只讀記憶體
    pub fn partner_title_names(&self) -> Vec<String> {
        let g = self.inner.lock().unwrap();
        let mut out: Vec<String> = Vec::new();
        let live = g.sessions.iter().filter(|s| !s.kind.is_empty()).filter_map(|s| partner_label(&s.id, &s.title));
        let parked = g.parked.iter().filter(|t| !t.kind.is_empty()).filter_map(|t| partner_label(&t.id, &t.title));
        for n in live.chain(parked) {
            if !out.iter().any(|o| o == n) {
                out.push(n.to_string());
            }
        }
        out
    }

    // reclaim（重開後認回先前的視窗）與暫時接不回的列的重試：見 term_reclaim.rs

    fn is_adopted_id(&self, id: &str) -> Result<bool, String> {
        let g = self.inner.lock().unwrap();
        if g.sessions.iter().any(|s| s.id == id) {
            return Ok(false);
        }
        if g.adopted.iter().any(|s| s.id == id) {
            return Ok(true);
        }
        Err("沒有這個終端".into())
    }

    /// 取一份可操作的快照。共用 mux 裡的窗格先核對 mux 還是開窗格時那一個（見 `verify_mux`）
    fn snapshot(&self, id: &str) -> Result<SessionSnap, String> {
        self.snapshot_p(id, false)
    }

    /// `partner_ok`：B2c 的看／關共用 mux 裡的夥伴視窗才給 true（讀畫面、送字等仍一律拒絕夥伴視窗）
    fn snapshot_p(&self, id: &str, partner_ok: bool) -> Result<SessionSnap, String> {
        let snap = self.snapshot_raw_p(id, partner_ok)?;
        self.verify_mux(&snap)?;
        Ok(snap)
    }

    /// 讀畫面判斷（todo-next-162）要看的夥伴視窗：Claude、有視窗名。（編號, 視窗名）。
    /// 不用對照表的 session_id：那只有接續對話時才有，新開的對話是空的
    fn watched_partners(&self) -> Vec<(String, String)> {
        let g = self.inner.lock().unwrap();
        g.sessions.iter().filter(|s| s.kind == super::win_term::KIND_CLAUDE).filter_map(|s| partner_label(&s.id, &s.title).map(|n| (s.id.clone(), n.to_string()))).collect()
    }

    /// 對照表裡記了夥伴代號的列：（終端編號, 代號）
    fn row_partners(&self) -> Vec<(String, PartnerId)> {
        let g = self.inner.lock().unwrap();
        g.sessions.iter().filter_map(|s| Some((s.id.clone(), s.partner_id.clone()?))).collect()
    }

    /// 這扇 Claude 夥伴視窗停在哪種提示，只回固定代號，不回畫面文字。
    /// 只給同檔的背景工作用，不接前端命令、CLI、遠端：其他人不能經由這裡讀夥伴畫面（`read`、`status` 照舊拒絕夥伴視窗）。
    /// 看到結束標記就是 Claude 已經結束，畫面上的東西不算；沒看到不代表還活著（標記可能捲出畫面），名單只對活著的 session 才顯示
    fn partner_screen_code(&self, id: &str) -> Result<Option<&'static str>, String> {
        self.partner_screen_view(id).map(|v| v.and_then(|(code, _)| code))
    }

    /// 同上，另外回這一次讀到的畫面文字，只給保底通知（stuck_prompt）在背景工作裡比對用，不往外送整個畫面。
    /// `Ok(None)`＝看到結束標記（視窗已經結束）
    fn partner_screen_view(&self, id: &str) -> Result<Option<(Option<&'static str>, String)>, String> {
        let snap = self.snapshot_p(id, true)?;
        self.verify_window(&snap)?;
        let nonce = {
            let g = self.inner.lock().unwrap();
            let s = g.sessions.iter().find(|s| s.id == id && s.kind == super::win_term::KIND_CLAUDE).ok_or("不是 Claude 夥伴視窗")?;
            s.exit_nonce.clone()
        };
        let dir = self.dir()?;
        let text = self.wez(&dir).get_text(&snap.window.sock, snap.pane_id, None)?;
        if nonce.is_some_and(|n| wezterm::pane_exit_from_screen(&text, &n).is_some()) {
            return Ok(None);
        }
        let code = super::claude_screen::classify(&text).map(|s| super::claude_screen::status_code(s.kind));
        Ok(Some((code, text)))
    }

    /// 按鈕前的全部核對，回（畫面文字, 判斷結果, 窗格資訊）。任何一項不符都回錯，不給按鈕也不送字：
    /// 視窗名只對到一扇 Claude 夥伴、session 程序活著（由呼叫端查）而且在這扇視窗的程序樹內、有結束暗號且畫面上沒有標記、標題非空、判定是權限詢問
    fn partner_screen_checked(&self, name: &str, session_pid: Option<u32>) -> Result<(SessionSnap, String), String> {
        let Some(session_pid) = session_pid else { return Err("確認不了這個夥伴還在跑".into()) };
        // 同名只算還對得上服務的那筆（舊 mux 的、窗格已經不在的不算，#923）
        let ids = self.current_partner_ids(name);
        let [id] = ids.as_slice() else { return Err("找不到這個夥伴視窗".into()) };
        let snap = self.snapshot_p(id, true)?;
        self.verify_window(&snap)?;
        // 別處開的同名 Claude 不能當成這扇視窗：程序要在這扇視窗底下，而且比視窗晚啟動（編號可能被回收）
        let in_tree = self.runner.descendants_of(snap.window.gui_pid).contains(&session_pid);
        let started_after = matches!((self.runner.started_ms(session_pid), snap.window.started_ms), (Some(p), Some(w)) if p >= w);
        if !in_tree || !started_after {
            return Err("確認不了這個夥伴是在這扇視窗裡".into());
        }
        let nonce = {
            let g = self.inner.lock().unwrap();
            g.sessions.iter().find(|s| s.id == *id).and_then(|s| s.exit_nonce.clone()).ok_or("這扇視窗確認不了狀態")?
        };
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let text = w.get_text(&snap.window.sock, snap.pane_id, None)?;
        if wezterm::pane_exit_from_screen(&text, &nonce).is_some() {
            return Err("這個夥伴已經結束".into());
        }
        let panes = w.list(&snap.window.sock)?;
        if !panes.iter().any(|p| p.pane_id == snap.pane_id && !p.title.trim().is_empty()) {
            return Err("確認不了這扇視窗還是 Claude".into());
        }
        Ok((snap, text))
    }

    fn permission_checked(&self, name: &str, session_pid: Option<u32>) -> Result<(SessionSnap, super::claude_screen::ClaudeScreen, super::claude_screen::PromptText), String> {
        let (snap, text) = self.partner_screen_checked(name, session_pid)?;
        use super::claude_screen::ClaudeScreenKind as K;
        let screen = super::claude_screen::classify(&text).filter(|s| matches!(s.kind, K::Permission | K::HeldMessage)).ok_or("這個提示已經不在畫面上")?;
        // 外來訊息只給整理過的摘要，不給畫面原文
        let prompt = if screen.kind == K::HeldMessage { super::claude_screen::phone_text(&text) } else { super::claude_screen::permission_text(&text) }.ok_or("這個提示已經不在畫面上")?;
        Ok((snap, screen, prompt))
    }

    /// 手機要看的框：權限框或選項框（#853）。其他畫面一律拿不到文字
    fn phone_checked(&self, name: &str, session_pid: Option<u32>) -> Result<(SessionSnap, super::claude_screen::ClaudeScreen, super::claude_screen::PromptText), String> {
        let (snap, text) = self.partner_screen_checked(name, session_pid)?;
        let screen = super::claude_screen::classify(&text).filter(|s| super::claude_screen::goes_to_phone(super::claude_screen::status_code(s.kind))).ok_or(PROMPT_GONE)?;
        let prompt = super::claude_screen::phone_text(&text).ok_or(PROMPT_GONE)?;
        Ok((snap, screen, prompt))
    }

    /// 權限詢問的文字，只給本機畫面的命令用（其他畫面、其他代號都拿不到文字）
    fn permission_prompt_with(&self, name: &str, session_pid: Option<u32>) -> Result<PermissionPrompt, String> {
        let (snap, screen, p) = self.permission_checked(name, session_pid)?;
        let kind = if screen.kind == super::claude_screen::ClaudeScreenKind::HeldMessage { "held_message" } else { "permission" };
        let hash = prompt_hash(&p);
        let (complete, options, risk, choice_hash) = desk_view(&screen, &p, &snap.cwd);
        Ok(PermissionPrompt { name: name.to_string(), hash, text: p.text, complete, kind, options, risk, choice_hash })
    }

    /// 本人在本機畫面按了框裡的某一個選項（照原本的選項顯示）。送之前全部重查：框還在、內容與選項沒變、
    /// 這個數字還在選項裡；不是「拒絕」的選項要看得到完整提示才送。只送一個數字鍵，不帶 Enter
    fn permission_choose_with(&self, name: &str, hash: &str, n: u32, session_pid: Option<u32>) -> Result<(), String> {
        let (snap, screen, p) = self.permission_checked(name, session_pid)?;
        if screen.kind != super::claude_screen::ClaudeScreenKind::Permission {
            return Err("這個提示沒有這個選項".into());
        }
        let (complete, options, _, choice_hash) = desk_view(&screen, &p, &snap.cwd);
        if choice_hash != hash {
            return Err("提示內容變了，沒有送出".into());
        }
        let opt = options.iter().find(|o| o.n == n).ok_or("這個提示沒有這個選項")?;
        if opt.kind != "deny" && !complete {
            return Err("提示的內容沒有完整讀到，請到它的視窗確認".into());
        }
        if !(1..=9).contains(&n) {
            return Err("這個提示沒有這個選項".into());
        }
        let dir = self.dir()?;
        self.wez(&dir).send_bytes(&snap.window.sock, snap.pane_id, &n.to_string())
    }

    /// 傳到手機的框：只有文字和選項（#853）。全套檢查和本機相同
    fn phone_offer_with(&self, name: &str, session_pid: Option<u32>) -> Result<PhoneOffer, String> {
        let (snap, screen, p) = self.phone_checked(name, session_pid)?;
        Ok(phone_offer(name, &screen, p, Some(&snap.cwd)))
    }

    /// 手機按了一個選項。送之前全部重查：框還在、內容和選項沒變、這個數字還在選項裡。只送一個數字鍵，不帶 Enter
    fn phone_answer_with(&self, name: &str, hash: &str, n: u32, session_pid: Option<u32>) -> Result<(), String> {
        let (snap, screen, p) = self.phone_checked(name, session_pid)?;
        let want = prompt_hash(&p);
        let offer = phone_offer(name, &screen, p, Some(&snap.cwd));
        if offer.hash != hash {
            return Err("提示內容變了，沒有送出".into());
        }
        // 新手機按的是完整選項裡的編號（#1445），舊手機按的是舊的選項；兩份都是畫面上的數字鍵
        if !(1..=9).contains(&n) || !(offer.options.iter().any(|o| o.n == n) || offer.options_full.iter().any(|o| o.n == n)) {
            return Err("這個提示沒有這個選項".into());
        }
        if screen.kind == super::claude_screen::ClaudeScreenKind::HeldMessage {
            return self.held_send(name, session_pid, &snap, screen.cursor, &want, n);
        }
        if screen.kind == super::claude_screen::ClaudeScreenKind::UsageMenu {
            // 額度選單（#1512）：手機只拿得到「停下來等」「在這裡等」兩項（上面已核對 n 在選項裡），付費類按不到
            let target = screen.options.iter().position(|o| o.n == n).ok_or("這個提示沒有這個選項")?;
            let mut recheck = || -> Result<Option<(usize, String)>, String> {
                match self.phone_checked(name, session_pid) {
                    Ok((s2, sc, p2)) if sc.kind == super::claude_screen::ClaudeScreenKind::UsageMenu => Ok(Some((sc.cursor, phone_offer(name, &sc, p2, Some(&s2.cwd)).hash))),
                    // 選單不在了（選到了、換成別的畫面）
                    Ok(_) => Ok(None),
                    Err(e) if e == PROMPT_GONE => Ok(None),
                    Err(e) => Err(e),
                }
            };
            return self.usage_send_with(&snap, &offer.hash, screen.cursor, target, &mut recheck, USAGE_STEP_WAIT);
        }
        let dir = self.dir()?;
        self.wez(&dir).send_bytes(&snap.window.sock, snap.pane_id, &n.to_string())
    }

    /// 額度選單的送鍵（#1512）。不送數字鍵（數字對到哪一項、會不會直接送出都要看 Claude 的版本，對錯了可能直接選到付費那項），
    /// 改用方向鍵一次走一格，每走一格都重讀畫面：還是同一個選單（雜湊相同，游標不算）、游標真的動了才走下一格。
    /// 游標停在要的那一項才按 Enter。中途選單不見、內容變了、游標不動，都不按 Enter。`recheck` 回 None＝選單已經不在畫面上
    fn usage_send_with(&self, snap: &SessionSnap, want: &str, cursor: usize, target: usize, recheck: &mut dyn FnMut() -> Result<Option<(usize, String)>, String>, wait: std::time::Duration) -> Result<(), String> {
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let send = |k: AnswerKey| -> Result<(), String> { w.send_bytes(&snap.window.sock, snap.pane_id, &encode_keys(&[k])?) };
        let mut now = cursor;
        let mut moves = 0;
        while now != target {
            if moves >= USAGE_MAX_MOVES {
                return Err(USAGE_HALF.into());
            }
            send(if target > now { AnswerKey::Down } else { AnswerKey::Up })?;
            moves += 1;
            let mut moved = None;
            for _ in 0..USAGE_STEP_TRIES {
                std::thread::sleep(wait);
                match recheck() {
                    Ok(Some((c, hash))) if hash == want => {
                        if c != now {
                            moved = Some(c);
                            break;
                        }
                    }
                    Ok(Some(_)) => return Err(USAGE_CHANGED.into()),
                    // 選單不見了、重讀失敗：不知道發生了什麼，不按 Enter
                    Ok(None) | Err(_) => return Err(USAGE_HALF.into()),
                }
            }
            now = moved.ok_or(USAGE_HALF)?;
        }
        send(AnswerKey::Enter)?;
        // 送完再讀一次：選單不見了（或換成別的選單）才算成功；同一個選單還在不算，讀不到也不算（讀不到不等於成功，#1553 asn真 審查必修）
        std::thread::sleep(wait);
        match recheck() {
            Ok(None) => Ok(()),
            Ok(Some((_, hash))) if hash != want => Ok(()),
            Ok(Some(_)) => Err(USAGE_STILL.into()),
            Err(_) => Err(USAGE_UNSURE.into()),
        }
    }

    /// 外來訊息確認框的送鍵：只有本人按下的兩個入口（本機提示框、手機提示框）呼叫，呼叫前已重查過一次（框還在、雜湊相同）。
    /// 不放行＝Esc（真框實測等於拒絕；萬一框剛好換成權限框，Esc 也是拒絕，比 Enter 按到預設安全）。放行分兩步：先送向下，重讀確認還是同一個框、游標到了「放行」才送 Enter；不對就不送 Enter，回報失敗
    fn held_send(&self, name: &str, session_pid: Option<u32>, snap: &SessionSnap, cursor: usize, want: &str, n: u32) -> Result<(), String> {
        let mut recheck = || -> Result<(usize, String), String> {
            let (_, s, p) = self.permission_checked(name, session_pid)?;
            if s.kind != super::claude_screen::ClaudeScreenKind::HeldMessage {
                return Err(HELD_CHANGED.into());
            }
            Ok((s.cursor, prompt_hash(&p)))
        };
        self.held_send_with(snap, cursor, want, n, &mut recheck, HELD_STEP_WAIT)
    }

    /// `held_send` 的本體（重讀畫面的方式由呼叫的一方給，測試用）
    fn held_send_with(&self, snap: &SessionSnap, cursor: usize, want: &str, n: u32, recheck: &mut dyn FnMut() -> Result<(usize, String), String>, wait: std::time::Duration) -> Result<(), String> {
        if cursor != 0 {
            return Err(HELD_CHANGED.into());
        }
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let send = |k: AnswerKey| -> Result<(), String> { w.send_bytes(&snap.window.sock, snap.pane_id, &encode_keys(&[k])?) };
        match n {
            1 => send(AnswerKey::Esc)?,
            2 => {
                send(AnswerKey::Down)?;
                let mut at_deliver = false;
                for _ in 0..HELD_STEP_TRIES {
                    std::thread::sleep(wait);
                    let Ok((now, hash)) = recheck() else { return Err(HELD_HALF.into()) };
                    if hash != want {
                        return Err(HELD_HALF.into());
                    }
                    match now {
                        1 => {
                            at_deliver = true;
                            break;
                        }
                        0 => continue,
                        _ => return Err(HELD_HALF.into()),
                    }
                }
                if !at_deliver {
                    return Err(HELD_HALF.into());
                }
                send(AnswerKey::Enter)?;
            }
            _ => return Err(HELD_CHANGED.into()),
        }
        // 送完再讀一次：同一個框還在就不算成功（框消失、換成別的畫面或別則訊息才算）
        std::thread::sleep(wait);
        match recheck() {
            Ok((_, hash)) if hash == want => Err(HELD_STILL.into()),
            _ => Ok(()),
        }
    }

    /// 本人在本機畫面按了「允許這一次」或「拒絕」。送之前全部重查，文字要和顯示給本人的相同；
    /// 只送一個數字鍵，不帶 Enter：萬一判斷錯、其實停在輸入框，也只是打出一個字
    fn permission_answer_with(&self, name: &str, hash: &str, allow: bool, session_pid: Option<u32>) -> Result<(), String> {
        let (snap, screen, p) = self.permission_checked(name, session_pid)?;
        if prompt_hash(&p) != hash {
            return Err("提示內容變了，沒有送出".into());
        }
        if allow && !p.complete {
            return Err("提示太長，請到視窗裡確認".into());
        }
        if screen.kind == super::claude_screen::ClaudeScreenKind::HeldMessage {
            return self.held_send(name, session_pid, &snap, screen.cursor, &prompt_hash(&p), if allow { 2 } else { 1 });
        }
        let n = if allow { screen.allow_once } else { screen.deny }.ok_or("這個提示沒有這個選項")?;
        if !(1..=9).contains(&n) {
            return Err("這個提示沒有這個選項".into());
        }
        let dir = self.dir()?;
        self.wez(&dir).send_bytes(&snap.window.sock, snap.pane_id, &n.to_string())
    }

    /// mux 當掉後被下一次 `ensure()` 重新起來，新 mux 的窗格編號會從頭算：對照表裡舊的窗格編號可能對到新 mux 裡
    /// 別的夥伴。所以 mux 窗格的每一個操作（讀畫面、送字、代答、改名、關閉）前都核對 pid 檔記的 mux（pid＋建立時間）
    /// 跟開窗格時記下的一樣；對不上就把這一列移除（窗格已經跟著舊 mux 沒了）並回錯，不對新 mux 下任何指令（#607 審查）
    fn verify_mux(&self, snap: &SessionSnap) -> Result<(), String> {
        if !snap.window.mux {
            return Ok(());
        }
        let dir = self.dir()?;
        let live = self.mux_handle(&dir, BTreeMap::new())?.live_pid();
        if live.is_some_and(|(pid, at)| pid == snap.window.gui_pid && Some(at) == snap.window.started_ms) {
            return Ok(());
        }
        let removed = {
            let mut g = self.inner.lock().unwrap();
            let removed = doomed_rows(&g.sessions, |x| x == snap.id);
            g.sessions.retain(|s| s.id != snap.id);
            removed
        };
        log_rows_removed(&removed, if live.is_none() { "操作前核對時查不到活著的終端服務" } else { "操作前核對時終端服務跟開窗格時記的不是同一個" });
        let _ = self.persist();
        self.rows_removed(std::slice::from_ref(&snap.id), "核對時服務已換掉，拿掉對照表的列");
        Err(MUX_GONE.into())
    }

    /// 自己的 GUI 視窗（非 mux）：下 cli 之前先核對視窗程序還在、而且還是開窗當時那一個（編號沒被回收）。
    /// 程序已經不在、或建立時間對不上，就把這一列移除並回錯，不下任何 cli（通訊檔 gui-sock-<PID> 異常結束後會留著，
    /// 對著死掉的視窗下 cli 會連不上）。只在「確定結束」時才移除：程序還在但查不到建立時間，寧可保留
    fn verify_window(&self, snap: &SessionSnap) -> Result<(), String> {
        if snap.window.mux {
            return Ok(());
        }
        let pid = snap.window.gui_pid;
        if !window_gone(self.runner.alive(pid), snap.window.started_ms, self.runner.started_ms(pid)) {
            return Ok(());
        }
        let (removed, adopted_removed) = {
            let mut g = self.inner.lock().unwrap();
            let removed = doomed_rows(&g.sessions, |x| x == snap.id);
            g.sessions.retain(|s| s.id != snap.id);
            let before = g.adopted.len();
            g.adopted.retain(|s| s.id != snap.id);
            (removed, before != g.adopted.len())
        };
        log_rows_removed(&removed, "操作前核對時視窗的程序已經結束，或程序編號已被別的程序使用");
        if adopted_removed {
            elog!("終端對照表：拿掉一列接手的窗格（編號 {}），原因：操作前核對時視窗的程序已經結束，或程序編號已被別的程序使用", snap.id);
        }
        let _ = self.persist();
        Err(WINDOW_GONE.into())
    }

    fn snapshot_raw_p(&self, id: &str, partner_ok: bool) -> Result<SessionSnap, String> {
        let g = self.inner.lock().unwrap();
        if let Some(s) = g.sessions.iter().find(|s| s.id == id) {
            // 夥伴視窗（claude／window）：讀畫面、送字、代答、改名、從面板關閉都是之後的階段，現在一律拒絕（B2c 的看／關除外）
            if !s.kind.is_empty() && !partner_ok {
                return Err("這個夥伴視窗還不能從終端面板操作".into());
            }
            return Ok(SessionSnap {
                id: s.id.clone(),
                profile: s.profile.clone(),
                window: s.window.clone(),
                pane_id: s.pane_id,
                cwd: s.cwd.clone(),
                send_granted: s.send_granted,
                adopted: None,
            });
        }
        if let Some(s) = g.adopted.iter().find(|s| s.id == id) {
            return Ok(SessionSnap {
                id: s.id.clone(),
                profile: s.profile.clone(),
                window: s.window.clone(),
                pane_id: s.pane_id,
                cwd: s.cwd.clone(),
                send_granted: false,
                adopted: Some(AdoptedSnap {
                    foreground: s.foreground.clone(),
                    answer_unlocked: s.answer_unlocked,
                    send_unlocked: s.send_unlocked,
                    version_verified: s.version_verified,
                }),
            });
        }
        Err("沒有這個終端".into())
    }

    fn snapshot_owned(&self, id: &str) -> Result<SessionSnap, String> {
        let snap = self.snapshot(id)?;
        if snap.adopted.is_some() {
            return Err("沒有這個終端（只能操作這次由 ASN 開啟的）".into());
        }
        Ok(snap)
    }

    /// 列出可接手的 WezTerm 窗格（只列已知 CLI；ASN 絕不自動接手）。
    pub fn adopt_candidates(&self, config: &LaunchConfig) -> Result<Vec<TermAdoptCandidate>, String> {
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let keys = {
            let g = self.inner.lock().unwrap();
            g.adopted.iter().map(|s| (s.window.gui_pid, s.pane_id)).collect::<Vec<_>>()
        };
        Ok(term_adopt::scan_candidates(&self.home, &w, &self.fs, &self.runner, config, &keys))
    }

    /// 使用者在桌面清單按「接手」後呼叫。只存記憶體，不寫對照表檔。
    pub fn adopt(&self, pid: u32, pane_id: u64, started_ms: u64, config: &LaunchConfig) -> Result<String, String> {
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let mut row = term_adopt::adopt_pane(pid, pane_id, started_ms, &w, &self.home, &self.fs, &self.runner, config)?;
        let id = self.alloc_adopt_id();
        row.id = id.clone();
        {
            let mut g = self.inner.lock().unwrap();
            if g.adopted.iter().any(|s| s.window.gui_pid == pid && s.pane_id == pane_id) {
                return Err("這個窗格已經接手過了".into());
            }
            g.adopted.push(row);
        }
        Ok(id)
    }

    /// 解鎖接手窗格的寫入能力。只能由本機桌面命令呼叫，遠端與收信不得觸及。
    pub fn unlock_adopted(&self, id: &str, allow_answer: bool, allow_send: bool) -> Result<(), String> {
        let mut g = self.inner.lock().unwrap();
        let Some(s) = g.adopted.iter_mut().find(|s| s.id == id) else {
            return Err("沒有這個接手終端".into());
        };
        if allow_answer {
            s.answer_unlocked = true;
        }
        if allow_send {
            s.send_unlocked = true;
        }
        Ok(())
    }

    fn sample(&self, w: &WezTerm<'_>, snap: &SessionSnap) -> Result<Sample, String> {
        let text = w.get_text(&snap.window.sock, snap.pane_id, Some(-STATUS_LINES))?;
        let panes = w.list(&snap.window.sock)?;
        let pane = panes.iter().find(|p| p.pane_id == snap.pane_id).ok_or_else(|| "清單裡沒有這個窗格".to_string())?;
        Ok(Sample {
            text,
            cursor_x: pane.cursor_x,
            cursor_y: pane.cursor_y,
        })
    }

    fn alloc_id(&self) -> Result<String, String> {
        let id = {
            let mut g = self.inner.lock().unwrap();
            g.next += 1;
            g.next.to_string()
        };
        if let Err(e) = self.persist() {
            let mut g = self.inner.lock().unwrap();
            g.next = g.next.saturating_sub(1);
            return Err(e);
        }
        Ok(id)
    }

    /// 接手編號只存記憶體，不寫對照表檔。
    fn alloc_adopt_id(&self) -> String {
        let mut g = self.inner.lock().unwrap();
        g.next += 1;
        g.next.to_string()
    }

    fn load_store(&self) -> Result<Loaded, String> {
        if !self.store.is_file() {
            return Ok(Loaded::Missing);
        }
        let text = std::fs::read_to_string(&self.store).map_err(|e| format!("終端對照表讀不了：{e}"))?;
        let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| format!("終端對照表不是合法的內容：{e}"))?;
        let version = value.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
        if version != u64::from(STORE_VERSION) {
            return Ok(Loaded::Foreign);
        }
        let file = serde_json::from_value(value).map_err(|e| format!("終端對照表欄位不符：{e}"))?;
        Ok(Loaded::Ready(file))
    }

    fn persist(&self) -> Result<(), String> {
        let g = self.inner.lock().unwrap();
        let mut terms: Vec<StoreTerm> = g.sessions.iter().map(session_to_store).collect();
        terms.extend(g.parked.iter().cloned());
        let file = StoreFile { version: STORE_VERSION, next: g.next, terms };
        drop(g);
        let text = serde_json::to_string_pretty(&file).map_err(|e| format!("無法寫入終端對照表：{e}"))?;
        if let Some(parent) = self.store.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| format!("無法建立終端對照表資料夾：{e}"))?;
            }
        }
        crate::settings::atomic::write(&self.store, text.as_bytes(), crate::settings::atomic::STATE)
            .map_err(|e| format!("無法更新終端對照表：{e}"))
    }
}

struct Sample {
    text: String,
    cursor_x: i64,
    cursor_y: i64,
}

/// 啟動設定裡 agy 的編號是 gemini（執行檔才是 agy），grok 的編號就是 grok。
/// 白名單只寫在這一段：其他名稱會對上啟動設定裡的同名項目，所以必須在這裡擋下。
fn resolve_command(profile: &str, config: &LaunchConfig) -> Result<String, String> {
    if profile != "agy" && profile != "grok" {
        return Err("終端只允許 agy 與 grok，不能指定其他指令".into());
    }
    let key = match profile {
        "agy" => "gemini",
        "grok" => "grok",
        other => other,
    };
    let prof = config.profiles.get(key).ok_or_else(|| format!("這台電腦的啟動設定裡沒有 {profile}"))?;
    if prof.disabled {
        return Err(if prof.disabled_reason.is_empty() { format!("{profile} 目前無法啟動") } else { prof.disabled_reason.clone() });
    }
    let command = prof.command.trim();
    if command.is_empty() {
        return Err(format!("啟動設定裡沒有 {profile} 的執行檔"));
    }
    if command.chars().any(|c| c.is_control()) {
        return Err("啟動設定裡的執行檔路徑不合法".into());
    }
    // 檔名必須就是這個 profile（agy.exe／agy.cmd／grok 可以，cmd.exe 不行）。
    // grok 啟動設定的參數是內建通道的 agent stdio，不是終端互動，這裡只拿執行檔、不帶那些參數。
    if binary_stem(command) != profile {
        return Err(format!("啟動設定裡的執行檔不是 {profile}，已拒絕"));
    }
    Ok(command.to_string())
}

/// 檔名主檔（去掉資料夾與副檔名），路徑分隔線兩種都認，測試在 Linux 上也能驗 Windows 路徑。
fn binary_stem(command: &str) -> String {
    let name = command.trim().rsplit(['/', '\\']).next().unwrap_or("");
    name.split('.').next().unwrap_or("").to_ascii_lowercase()
}

/// 與開新夥伴同一套：空白拒絕、必須在 cwd_allow、必須是存在的資料夾。不做「子資料夾也算」的放寬。
fn authorize_cwd(config: &LaunchConfig, cwd: &str) -> Result<PathBuf, String> {
    if cwd.trim().is_empty() {
        return Err("工作資料夾不在允許清單裡".into());
    }
    let canon = canonical_launch_cwd(cwd)?;
    if !config.cwd_allow.iter().any(|p| p == &canon) {
        return Err("工作資料夾不在允許清單裡".into());
    }
    if !canon.is_dir() {
        return Err(format!("工作資料夾不存在：{cwd}"));
    }
    Ok(canon)
}

fn cap_output(text: &str) -> String {
    if text.chars().count() <= MAX_READ_CHARS {
        return text.to_string();
    }
    let mut out: String = text.chars().take(MAX_READ_CHARS).collect();
    out.push_str(TRUNC_MARK);
    out
}

fn fail_close<T>(w: &WezTerm<'_>, win: &Window, why: String) -> Result<T, String> {
    match w.stop(win) {
        Ok(()) => Err(why),
        Err(e) => Err(format!("{why}（結束剛啟動的視窗也失敗：{e}）")),
    }
}

fn session_to_store(s: &Session) -> StoreTerm {
    StoreTerm {
        id: s.id.clone(),
        profile: s.profile.clone(),
        pid: s.window.gui_pid,
        started_ms: s.window.started_ms,
        pane_id: s.pane_id,
        workspace: s.workspace.clone(),
        title: s.title.clone(),
        cwd: s.cwd.clone(),
        send_granted: s.send_granted,
        kind: s.kind.clone(),
        session_id: s.session_id.clone(),
        mux: s.window.mux,
        exit_nonce: s.exit_nonce.clone(),
        partner_id: s.partner_id.clone(),
    }
}

/// 開關關著時，夥伴視窗的列（kind 非空）不認領、改 parked（#611）
fn park_companion_row(wezterm_on: bool, t: &StoreTerm) -> bool {
    !wezterm_on && !t.kind.is_empty()
}

/// 檔案裡這一列能不能當認領候選。其他 profile、空編號、程序編號 0 都直接丟掉，不查、不結束。
fn reclaim_candidate(t: &StoreTerm) -> bool {
    profile_reclaimable(&t.profile, &t.kind) && id_ok(&t.id) && t.pid != 0
}

/// 終端面板開的（agy／grok／pi）不帶 kind；開窗點開的夥伴視窗 kind 要跟 profile 一致（claude／window）。
/// 只寫了 profile "claude" 卻沒有 kind 的列不認（不是這份程式寫的，不猜）
fn profile_reclaimable(profile: &str, kind: &str) -> bool {
    match kind {
        "" => profile == "agy" || profile == "grok" || profile == "pi",
        super::win_term::KIND_CLAUDE | super::win_term::KIND_WINDOW => profile == kind,
        _ => false,
    }
}

/// 看 mux 窗格的 GUI 的參數：`--config-file <mux.lua> --config initial_cols=120 --config initial_rows=40 connect asn --workspace asn-{編號}`
/// （設定檔裡有 asn 這個 unix domain）。窗格的大小以終端視窗為準，xterm.js 照窗格實際大小畫；GUI 開窗時帶 120x40，
/// 避免一連上就把 120x40 的窗格縮回 80x24（asn真 11-05 定）；使用者自己把視窗拖小就照他的
fn view_args(config: &Path, workspace: &str) -> Vec<String> {
    vec![
        "--config-file".into(),
        config.to_string_lossy().into_owned(),
        "--config".into(),
        format!("initial_cols={}", super::mux::PANE_COLS),
        "--config".into(),
        format!("initial_rows={}", super::mux::PANE_ROWS),
        "connect".into(),
        "asn".into(),
        "--workspace".into(),
        workspace.to_string(),
    ]
}

/// 起終端服務、下 cli 時給的基礎環境（白名單）：平常開窗格（`open_mux`）、收空服務、重啟都用這一份，不各寫各的
fn mux_base_env() -> BTreeMap<String, String> {
    super::config::child_env().into_iter().collect()
}

/// 分頁標題 `ASN:{編號} {名字}` 裡的名字（沒有名字＝None）
fn partner_label<'a>(id: &str, title: &'a str) -> Option<&'a str> {
    title.strip_prefix("ASN:")?.strip_prefix(id)?.strip_prefix(' ').filter(|l| !l.is_empty())
}

/// 這一列上的夥伴（#2479）：認人拿列記的代號，名字拿標題上的。缺一樣就是監看認不出的列
fn row_member(partner: Option<&PartnerId>, id: &str, title: &str) -> Option<super::mux_watch::Member> {
    Some(super::mux_watch::Member { id: partner?.clone(), label: partner_label(id, title)?.to_string() })
}

/// 監看快照認哪些列是現行服務裡的夥伴（對照表與暫時接不回的列共用，#2578）：開在 mux、有種類、
/// 屬於現行服務（`live` 是 None 就全收；`owner`＝列記著的服務程序編號與建立時間）。符合就回標題上的夥伴名
fn live_partner_label<'a>(live: Option<(u32, u64)>, mux: bool, kind: &str, owner: (u32, Option<u64>), id: &str, title: &'a str) -> Option<&'a str> {
    let current = live.map_or(true, |(p, b)| owner == (p, Some(b)));
    if !mux || kind.is_empty() || !current {
        return None;
    }
    partner_label(id, title)
}

/// 快要從對照表拿掉的列在紀錄裡的寫法（#2578），要在拿掉之前取：終端編號，夥伴列（kind 非空）再帶夥伴名。
/// 終端面板開的列，標題是使用者打的字，不記
fn doomed_rows(sessions: &[Session], hit: impl Fn(&str) -> bool) -> Vec<String> {
    sessions
        .iter()
        .filter(|s| hit(s.id.as_str()))
        .map(|s| match partner_label(&s.id, &s.title).filter(|_| !s.kind.is_empty()) {
            Some(name) => format!("編號 {}，夥伴「{name}」", s.id),
            None => format!("編號 {}", s.id),
        })
        .collect()
}

/// 對照表的列拿掉了（#2578）：一列寫一行進 ui.log（經 `elog!`）；實際上沒有拿掉任何列就不寫。放掉 `inner` 的鎖之後才呼叫
fn log_rows_removed(rows: &[String], why: &str) {
    for row in rows {
        elog!("終端對照表：拿掉一列（{row}），原因：{why}");
    }
}

fn viewer_rows(viewers: &[Viewer]) -> Vec<(String, u32, u64, bool)> {
    viewers.iter().map(|v| (v.id.clone(), v.pid, v.started_ms, v.starting)).collect()
}

/// 已經開著的看畫面 GUI：叫到最前面（找不到視窗就算了）
fn viewer_to_front(pid: u32) {
    #[cfg(all(windows, feature = "gui", not(test)))]
    {
        for w in super::console::win::find_wez_windows(pid) {
            if let Err(e) = super::console::win::set_visible(w.hwnd, true) {
                elog!("叫回終端畫面失敗（{pid}）：{e}");
            }
        }
    }
    #[cfg(not(all(windows, feature = "gui", not(test))))]
    {
        let _ = pid;
    }
}

/// open 的額外資料：夥伴視窗（開窗點開的）才有
#[derive(Default)]
struct OpenExtra {
    kind: String,
    session_id: Option<String>,
    /// 接在分頁標題 ASN:編號 後面的名字（已過 normalize_title）
    label: Option<String>,
    /// 背景開：視窗一出現就藏（不能等開窗流程做完，後面還有幾秒的結束觀察）
    hidden: bool,
}

/// 測試注入「使用者環境變數」的名字（每個測試自己的執行緒各一份）
#[cfg(test)]
thread_local! {
    static TEST_REGISTRY_NAMES: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// 使用者環境變數（HKCU\Environment）的變數名字。測試不讀這台電腦真的登錄檔
fn registry_env_names() -> Vec<String> {
    #[cfg(test)]
    {
        TEST_REGISTRY_NAMES.with(|n| n.borrow().clone())
    }
    #[cfg(not(test))]
    {
        super::mux::user_env_names()
    }
}

fn id_ok(id: &str) -> bool {
    match id.parse::<u64>() {
        Ok(n) if n > 0 && n.to_string() == id => true,
        _ => false,
    }
}

fn title_marks(title: &str, id: &str) -> bool {
    let prefix = format!("ASN:{id}");
    title == prefix || title.starts_with(&format!("{prefix} "))
}

fn pane_is_ours(id: &str, pane: &wezterm::PaneInfo) -> bool {
    pane.workspace == format!("asn-{id}") || title_marks(&pane.tab_title, id)
}

/// 認領用：挑這個編號的窗格。已結束的窗格（`ended` 為真）不算，所以一個活的加一個死的，認到活的；全是死的＝None
fn pick_pane<'a>(panes: &'a [wezterm::PaneInfo], id: &str, saved_pane: u64, ended: &dyn Fn(&wezterm::PaneInfo) -> bool) -> Option<&'a wezterm::PaneInfo> {
    let ours: Vec<&wezterm::PaneInfo> = panes.iter().filter(|p| pane_is_ours(id, p) && !ended(p)).collect();
    if ours.is_empty() {
        return None;
    }
    if let Some(p) = ours.iter().copied().find(|p| p.pane_id == saved_pane) {
        return Some(p);
    }
    if let Some(p) = ours.iter().copied().find(|p| p.is_active) {
        return Some(p);
    }
    Some(ours[0])
}

enum InputBox {
    /// 最近這段畫面裡沒有輸入框那一行。
    None,
    /// 有輸入框，而且除了行首記號、空白、佔位「…」以外沒有字。
    Empty,
    /// 輸入框裡有使用者打的字。保守不當成閒置。
    Typing,
}

/// 每行先去掉兩端空白（真機行首有兩格）。以「│ ❯」開頭才算輸入框。
/// 去掉開頭後再 trim；結尾剛好是右邊線「│」就拿掉，再 trim。剩下空的或只有「…」才是空框。
fn grok_input_box(text: &str) -> InputBox {
    let mut saw_empty = false;
    for line in text.lines() {
        let line = line.trim();
        let Some(rest) = line.strip_prefix(GROK_INPUT_MARK) else { continue };
        let rest = rest.trim();
        let inner = rest.strip_suffix('│').unwrap_or(rest).trim();
        if inner.is_empty() || inner == "…" {
            saw_empty = true;
        } else {
            return InputBox::Typing;
        }
    }
    if saw_empty { InputBox::Empty } else { InputBox::None }
}

fn grok_processing(text: &str) -> bool {
    text.contains(GROK_BUSY_STOP) || text.contains(GROK_BUSY_CANCEL)
}

fn unknown_status(profile: &str, reason: &str) -> TermStatus {
    TermStatus {
        state: "unknown".into(),
        profile: profile.to_string(),
        cursor_x: None,
        cursor_y: None,
        reason: reason.to_string(),
        prompt: None,
    }
}

fn waiting_status(profile: &str, cursor_x: i64, cursor_y: i64, p: ScreenPrompt) -> TermStatus {
    TermStatus {
        state: "waiting_user".into(),
        profile: profile.to_string(),
        cursor_x: Some(cursor_x),
        cursor_y: Some(cursor_y),
        reason: p.kind.to_string(),
        prompt: Some(p.into_public()),
    }
}

/// 畫面上看到的提問。cursor 是選單目前停在第幾項（從 1 起算）；信任提問用不到，是 0。
struct ScreenPrompt {
    kind: &'static str,
    text: String,
    options: Vec<TermOption>,
    cursor: u32,
}

impl ScreenPrompt {
    fn into_public(self) -> TermPrompt {
        TermPrompt { kind: self.kind.to_string(), text: self.text, options: self.options }
    }
}

/// 固定對照表裡的一顆鍵。控制碼只在 encode_key 產生，不接受外面傳進來的字串。
#[derive(Clone, Copy)]
enum AnswerKey {
    Up,
    Down,
    Enter,
    Esc,
    Char(char),
}

fn trust_keys(n: u32) -> Result<Vec<AnswerKey>, String> {
    let c = match n {
        1 => 'y',
        2 => 'n',
        _ => return Err("沒有這個選項，沒有送出".into()),
    };
    Ok(vec![AnswerKey::Char(c)])
}

/// 從畫面上的游標走到第 n 項。往下超過 MAX_MENU_DOWN 就拒絕。總長度另由 encode_keys 把關。
fn menu_keys(cursor: u32, n: u32) -> Result<Vec<AnswerKey>, String> {
    if cursor == 0 || n == 0 {
        return Err("沒有這個選項，沒有送出".into());
    }
    let downs = if n > cursor { n - cursor } else { 0 };
    let ups = if cursor > n { cursor - n } else { 0 };
    if downs > MAX_MENU_DOWN {
        return Err("往下的步數超過上限，沒有送出".into());
    }
    // 往上原本沒有獨立的上限：cursor 很大時會先配置同樣多的鍵，之後才被 encode_keys 以「按鍵序列太長」擋下。
    // 總長超過上限的序列一定會被 encode_keys 拒絕，所以這裡提早用同一句話拒絕：使用者看到的結果不變，只是不再先配置巨大的陣列
    if u64::from(ups) + u64::from(downs) + 1 > MAX_ANSWER_KEYS as u64 {
        return Err("按鍵序列太長，沒有送出".into());
    }
    let mut keys = Vec::new();
    for _ in 0..ups {
        keys.push(AnswerKey::Up);
    }
    for _ in 0..downs {
        keys.push(AnswerKey::Down);
    }
    keys.push(AnswerKey::Enter);
    Ok(keys)
}

/// 本機提示框的雜湊：顯示的文字，加上只綁不顯示的內容（外來訊息框的整個框內文；其他框沒有，雜湊和以前一樣）
fn prompt_hash(p: &super::claude_screen::PromptText) -> String {
    if p.bind.is_empty() {
        crate::term_remote::hash_hex(&p.text)
    } else {
        crate::term_remote::hash_hex(&format!("{}\u{0}{}", p.text, p.bind))
    }
}

/// 額度選單送鍵時畫面已經不一樣（#1512）
const USAGE_CHANGED: &str = "選單的內容變了，沒有按 Enter，什麼都沒有選。請再看一次手機上的提示，或到那台電腦的畫面上處理";
/// 額度選單：游標沒有停在要的那一項，不按 Enter
const USAGE_HALF: &str = "游標沒有停在你選的那一項，所以沒有按 Enter，什麼都沒有選。請到那台電腦的畫面上處理";
/// 額度選單：按了 Enter，同一個選單還在
const USAGE_STILL: &str = "已經按下，但選單還在畫面上，請到那台電腦的畫面上確認";
/// 額度選單：按了 Enter 之後讀不到畫面，不知道結果
const USAGE_UNSURE: &str = "已經按下，請到電腦上確認結果";
/// 額度選單每走一格後，每次重讀前等多久、最多讀幾次
const USAGE_STEP_WAIT: std::time::Duration = std::time::Duration::from_millis(150);
const USAGE_STEP_TRIES: usize = 8;
/// 額度選單最多走幾格（選單最多 9 項）
const USAGE_MAX_MOVES: usize = 9;
/// 核對時提示已經不在畫面上
const PROMPT_GONE: &str = "這個提示已經不在畫面上";

/// 外來訊息確認框送鍵時畫面已經不一樣
const HELD_CHANGED: &str = "畫面已經變了，請到那台電腦的畫面上處理";

/// 放行送了向下之後，畫面沒有照預期變成游標在「放行」：不按 Enter
const HELD_HALF: &str = "游標已經往下移了一格，但畫面沒有照預期停在「放行」，所以沒有按 Enter，訊息沒有放行。請到那台電腦的畫面上處理";
/// 按了 Enter，同一個框還在畫面上
const HELD_STILL: &str = "已經按下，但這個框還在畫面上，請到那台電腦的畫面上確認";
/// 放行的兩步之間，每次重讀前等多久、最多讀幾次
const HELD_STEP_WAIT: std::time::Duration = std::time::Duration::from_millis(120);
const HELD_STEP_TRIES: usize = 8;

/// 唯一會產生終端機控制碼的地方。字元鍵只准單一英數字元，其他控制碼字串一律拒絕。
fn encode_key(key: AnswerKey) -> Result<String, String> {
    Ok(match key {
        AnswerKey::Up => "\u{1b}[A".to_string(),
        AnswerKey::Down => "\u{1b}[B".to_string(),
        AnswerKey::Enter => "\r".to_string(),
        AnswerKey::Esc => "\u{1b}".to_string(),
        AnswerKey::Char(c) => {
            if !c.is_ascii_alphanumeric() {
                return Err("按鍵只能是單一英數字元，不能送控制碼".into());
            }
            c.to_string()
        }
    })
}

fn encode_keys(keys: &[AnswerKey]) -> Result<String, String> {
    if keys.is_empty() || keys.len() > MAX_ANSWER_KEYS {
        return Err("按鍵序列太長，沒有送出".into());
    }
    let mut out = String::new();
    for k in keys {
        out.push_str(&encode_key(*k)?);
    }
    Ok(out)
}

fn describe_keys(keys: &[AnswerKey]) -> String {
    match keys {
        [AnswerKey::Char(c)] => c.to_string(),
        [AnswerKey::Enter] => "Enter".to_string(),
        _ => {
            let ups = keys.iter().filter(|k| matches!(k, AnswerKey::Up)).count();
            let downs = keys.iter().filter(|k| matches!(k, AnswerKey::Down)).count();
            let mut parts = Vec::new();
            if ups > 0 {
                parts.push(format!("Up×{ups}"));
            }
            if downs > 0 {
                parts.push(format!("Down×{downs}"));
            }
            if keys.iter().any(|k| matches!(k, AnswerKey::Enter)) {
                parts.push("Enter".into());
            }
            if keys.iter().any(|k| matches!(k, AnswerKey::Esc)) {
                parts.push("Esc".into());
            }
            parts.join(" + ")
        }
    }
}

fn clean_text(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).collect::<String>().trim().to_string()
}

fn cap_head(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn cap_tail(s: &str, max: usize) -> String {
    let v: Vec<char> = s.chars().collect();
    if v.len() <= max {
        return v.into_iter().collect();
    }
    v[v.len() - max..].iter().collect()
}

fn is_selected_marker(c: char) -> bool {
    matches!(c, '>' | '●' | '▶' | '❯')
}

/// 依終端種類找提問。pi 1.4 的選單用「→ 」當選中記號、其他選項只縮排，跟 grok 的「>」同一種樣式（#483）：
/// 只在 pi 的終端把行首的「→」當成「>」解析；grok、agy 畫面裡的「→」（例如輸出裡的箭頭）一律當一般文字，不會被誤認成選單
fn classify_prompt_for(profile: &str, text: &str) -> Option<ScreenPrompt> {
    if profile != "pi" {
        return classify_prompt(text);
    }
    let t = text
        .lines()
        .map(|l| {
            let ind = l.chars().take_while(|c| *c == ' ').count();
            let rest: String = l.chars().skip(ind).collect();
            match rest.strip_prefix('→') {
                Some(r) => format!("{}>{r}", " ".repeat(ind)),
                None => l.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    classify_prompt(&t)
}

fn is_unselected_marker(c: char) -> bool {
    matches!(c, '○' | '◦' | '·')
}

/// 行首（只認普通空格）的游標或項目符號。回傳縮排字數、符號、標籤起始欄、標籤。
fn split_marker(line: &str) -> Option<(usize, char, usize, String)> {
    let indent = line.chars().take_while(|c| *c == ' ').count();
    let after: String = line.chars().skip(indent).collect();
    let mut it = after.chars();
    let marker = it.next()?;
    if !is_selected_marker(marker) && !is_unselected_marker(marker) {
        return None;
    }
    let rest: String = it.collect();
    let gap = rest.chars().take_while(|c| *c == ' ').count();
    if gap == 0 {
        return None;
    }
    let label = clean_text(&rest.chars().skip(gap).collect::<String>());
    if label.is_empty() {
        return None;
    }
    Some((indent, marker, indent + 1 + gap, label))
}

fn plain_sibling(line: &str, label_col: usize) -> Option<String> {
    if split_marker(line).is_some() {
        return None;
    }
    let indent = line.chars().take_while(|c| *c == ' ').count();
    if indent != label_col {
        return None;
    }
    let label = clean_text(&line.chars().skip(indent).collect::<String>());
    if label.is_empty() {
        None
    } else {
        Some(label)
    }
}

fn sibling_label(line: &str, indent: usize, label_col: usize, gt_style: bool) -> Option<String> {
    if let Some((ind, marker, _, label)) = split_marker(line) {
        if ind != indent || is_selected_marker(marker) {
            return None;
        }
        if !gt_style && is_unselected_marker(marker) {
            return Some(label);
        }
        return None;
    }
    if gt_style {
        plain_sibling(line, label_col)
    } else {
        None
    }
}

/// 提問下方最多容許幾行非空白（頁尾、分隔線、版本標題）。一般閒置畫面的輸入框與狀態列比這多，畫面內容長得像提問也不算
const PROMPT_TAIL_LINES: usize = 3;

fn nonblank_after(lines: &[&str], idx: usize) -> usize {
    lines[idx + 1..].iter().filter(|l| !l.trim().is_empty()).count()
}

/// idx 這一行所在的連續非空白區塊（起, 迄）
fn block_around(lines: &[&str], idx: usize) -> (usize, usize) {
    let mut start = idx;
    while start > 0 && !lines[start - 1].trim().is_empty() {
        start -= 1;
    }
    let mut end = idx;
    while end + 1 < lines.len() && !lines[end + 1].trim().is_empty() {
        end += 1;
    }
    (start, end)
}

/// 畫面內容（模型回覆、工具輸出）可能長得像提問，所以只看畫面最底下：下方還有輸入框，或下方內容太多，就不是提問
fn at_bottom(lines: &[&str], idx: usize) -> bool {
    !lines[idx + 1..].iter().any(|l| l.contains(GROK_INPUT_MARK)) && nonblank_after(lines, idx) <= PROMPT_TAIL_LINES
}

/// 信任提問優先，而且要在畫面底部、由提問句開頭。選單要恰好一個游標、連續至少兩項、縮排一致才算；對不上就不猜。
/// 底部區塊有兩個以上游標，或項目符號清單拼不齊，是 unknown_prompt（options 空的）。
fn classify_prompt(text: &str) -> Option<ScreenPrompt> {
    let lines: Vec<&str> = text.lines().collect();
    // grok 的信任提問下方還留著輸入框與版本標題，所以這裡只看行數，不看輸入框
    if let Some(i) = lines.iter().rposition(|l| l.trim_start().starts_with(GROK_TRUST_MARK)) {
        if nonblank_after(&lines, i) <= PROMPT_TAIL_LINES {
            return Some(ScreenPrompt {
                kind: "trust_dialog",
                text: cap_head(&clean_text(lines[i]), PROMPT_TEXT_CHARS),
                options: vec![
                    TermOption { n: 1, label: "Yes, proceed".into() },
                    TermOption { n: 2, label: "No, quit".into() },
                ],
                cursor: 0,
            });
        }
    }
    let last_cursor = lines.iter().rposition(|l| matches!(split_marker(l), Some((_, m, _, _)) if is_selected_marker(m)));
    if let Some(i) = last_cursor {
        if lines[i + 1..].iter().any(|l| l.contains(GROK_INPUT_MARK)) {
            return None;
        }
        let (start, end) = block_around(&lines, i);
        let cursors = lines[start..=end].iter().filter(|l| matches!(split_marker(l), Some((_, m, _, _)) if is_selected_marker(m))).count();
        if cursors == 1 {
            // 同一個區塊底下的行（含折行的選項）不算；區塊下方太多就是畫面內容
            if nonblank_after(&lines, end) > PROMPT_TAIL_LINES {
                return None;
            }
            if let Some(menu) = parse_menu_block(&lines, i) {
                return Some(menu);
            }
        }
    }
    let last_bullet = lines.iter().rposition(|l| split_marker(l).is_some());
    if let Some(i) = last_bullet.filter(|i| at_bottom(&lines, *i)) {
        let (start, end) = block_around(&lines, i);
        let block = &lines[start..=end];
        let cursors = block.iter().filter(|l| matches!(split_marker(l), Some((_, m, _, _)) if is_selected_marker(m))).count();
        let bullets = block.iter().filter(|l| split_marker(l).is_some_and(|(_, m, _, _)| m != '>')).count();
        if cursors >= 2 || (bullets >= 2 && cursors != 1) {
            let from = lines.len().saturating_sub(PROMPT_TEXT_LINES);
            let body = lines[from..].iter().map(|l| clean_text(l)).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n");
            return Some(ScreenPrompt {
                kind: "unknown_prompt",
                text: cap_tail(&body, PROMPT_TEXT_CHARS),
                options: Vec::new(),
                cursor: 0,
            });
        }
    }
    None
}

fn parse_menu_block(lines: &[&str], cursor_idx: usize) -> Option<ScreenPrompt> {
    let (indent, marker, label_col, _) = split_marker(lines[cursor_idx])?;
    if !is_selected_marker(marker) {
        return None;
    }
    let gt_style = marker == '>';
    let mut start = cursor_idx;
    let mut end = cursor_idx;
    while start > 0 {
        let prev = lines[start - 1];
        if prev.trim().is_empty() || sibling_label(prev, indent, label_col, gt_style).is_none() {
            break;
        }
        start -= 1;
    }
    while end + 1 < lines.len() {
        let next = lines[end + 1];
        if next.trim().is_empty() || sibling_label(next, indent, label_col, gt_style).is_none() {
            break;
        }
        end += 1;
    }
    if end - start + 1 < 2 {
        return None;
    }
    let mut options = Vec::new();
    let mut cursor = 0u32;
    for (i, line) in lines.iter().enumerate().take(end + 1).skip(start) {
        let label = if i == cursor_idx {
            split_marker(line)?.3
        } else {
            sibling_label(line, indent, label_col, gt_style)?
        };
        let n = options.len() as u32 + 1;
        if i == cursor_idx {
            cursor = n;
        }
        options.push(TermOption { n, label });
    }
    if cursor == 0 || options.len() < 2 {
        return None;
    }
    let mut q = Vec::new();
    let mut i = start;
    while i > 0 {
        i -= 1;
        if lines[i].trim().is_empty() {
            break;
        }
        let line = clean_text(lines[i]);
        if !line.is_empty() {
            q.push(line);
        }
    }
    q.reverse();
    Some(ScreenPrompt {
        kind: "menu",
        text: cap_head(&q.join("\n"), PROMPT_TEXT_CHARS),
        options,
        cursor,
    })
}

/// 使用者給的標題：去掉首尾空白後 1 到 MAX_TITLE_CHARS 個字，不能有控制字元，空白只准普通空格。
fn normalize_title(raw: &str) -> Result<String, String> {
    let t = raw.trim();
    if t.is_empty() {
        return Err("標題不能是空白".into());
    }
    if t.chars().count() > MAX_TITLE_CHARS {
        return Err(format!("標題最多 {MAX_TITLE_CHARS} 個字"));
    }
    if t.chars().any(|c| c.is_control() || (c.is_whitespace() && c != ' ')) {
        return Err("標題含有不允許的字元".into());
    }
    Ok(t.to_string())
}

// 下面這段才是 Tauri 指令要的型別與正式進入點。核心邏輯在上面，測試不經過 Tauri。

#[cfg(feature = "gui")]
pub type LiveTerms = TermService<wezterm::RealRunner, wezterm::RealFs>;

/// `background_partners` 的特殊值：沒有服務或沒有夥伴／服務在跑但數不出人數
pub const BG_NONE: i64 = 0;
pub const BG_UNKNOWN: i64 = -1;

/// 啟動後背景查到的結果（Status 只讀這個，不在每次狀態查詢時開 wezterm 程序）。沒查過＝BG_NONE
static BACKGROUND_PARTNERS: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(BG_NONE);

pub fn background_partners_cached() -> i64 {
    BACKGROUND_PARTNERS.load(std::sync::atomic::Ordering::SeqCst)
}

#[cfg(test)]
pub fn set_background_partners_for_test(n: i64) {
    BACKGROUND_PARTNERS.store(n, std::sync::atomic::Ordering::SeqCst);
}

/// 背景夥伴人數的查詢間隔：WezTerm 20240203 回 list 時走程序樹會當掉（upstream #7705），盡量少問
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
const BACKGROUND_PARTNER_POLL_SECS: u64 = 300;

/// ASN 這次不用共用終端服務時，背景查一次（之後每 5 分鐘再查，使用者自己關掉夥伴時人數會減少）。沒在用就不查、不開執行緒。
/// 只讀（`wezterm cli list`），不起 mux、不動夥伴；截圖模式不做
#[cfg(feature = "gui")]
pub fn start_background_partner_watch(terms: std::sync::Arc<LiveTerms>) {
    if std::env::args().any(|a| a == "--shot") || terms.use_mux {
        return;
    }
    let spawned = std::thread::Builder::new().name("asn-bg-partners".into()).spawn(move || loop {
        let n = terms.background_partners();
        let before = BACKGROUND_PARTNERS.swap(n, std::sync::atomic::Ordering::SeqCst);
        if before != n {
            elog!("共用終端服務裡有 {} 位夥伴在背景跑（這次 ASN 沒有在管它們）", if n == BG_UNKNOWN { "數不出幾".to_string() } else { n.to_string() });
        }
        if n == BG_NONE {
            return; // 沒有服務或沒有夥伴：這次 ASN 不會再開新的，不用再查
        }
        std::thread::sleep(std::time::Duration::from_secs(BACKGROUND_PARTNER_POLL_SECS));
    });
    if let Err(e) = spawned {
        elog!("背景夥伴人數的查詢開不了（不影響啟動）：{e}");
    }
}

/// 認回重開前就開著的看畫面 GUI（#2309）的重試次數與間隔：夥伴名單接回要一小段時間，名單空的時候先等
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
const ADOPT_VIEWER_TRIES: u32 = 24;
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
const ADOPT_VIEWER_EVERY_SECS: u64 = 5;

/// 啟動後在背景掃一次還開著的看畫面 GUI 並登記回去，不擋啟動；名單接回來（有夥伴）之後掃一次就結束
#[cfg(feature = "gui")]
pub fn start_viewer_adopt(terms: std::sync::Arc<LiveTerms>) {
    if std::env::args().any(|a| a == "--shot") || !terms.use_mux {
        return;
    }
    let spawned = std::thread::Builder::new().name("asn-adopt-viewers".into()).spawn(move || {
        for _ in 0..ADOPT_VIEWER_TRIES {
            let (known, n) = terms.adopt_viewers();
            if known > 0 {
                if n > 0 {
                    elog!("重開後認回 {n} 個還開著的終端畫面");
                }
                return;
            }
            std::thread::sleep(std::time::Duration::from_secs(ADOPT_VIEWER_EVERY_SECS));
        }
        // 名單空著是因為終端列暫時接不回：不放棄，等重試接回（start_reclaim_retry）後會再掃一次
        let waiting = terms.waiting_count();
        if waiting > 0 {
            view_log(&format!("mux-view adopt 暫時等不到夥伴名單（{waiting} 列還在等終端服務），夥伴接回後會再認一次"));
        } else {
            view_log("mux-view adopt 等不到夥伴名單，這次不認回");
        }
    });
    if let Err(e) = spawned {
        elog!("認回終端畫面的執行緒開不了（不影響啟動）：{e}");
    }
}

/// 空記憶體（位元組）；讀不到回 None
#[cfg(all(feature = "gui", windows))]
pub(crate) fn free_memory_bytes() -> Option<u64> {
    #[repr(C)]
    struct MemoryStatusEx {
        length: u32,
        memory_load: u32,
        total_phys: u64,
        avail_phys: u64,
        total_page_file: u64,
        avail_page_file: u64,
        total_virtual: u64,
        avail_virtual: u64,
        avail_extended_virtual: u64,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
    }
    let mut m: MemoryStatusEx = unsafe { std::mem::zeroed() };
    m.length = std::mem::size_of::<MemoryStatusEx>() as u32;
    (unsafe { GlobalMemoryStatusEx(&mut m) } != 0).then_some(m.avail_phys)
}
#[cfg(all(feature = "gui", not(windows)))]
pub(crate) fn free_memory_bytes() -> Option<u64> {
    None
}

/// 外掛狀態檔的 state（只拿來決定讀的頻率，讀不到就是 None）
#[cfg(feature = "gui")]
fn mod_state_of(status_dir: &Path, sid: &str) -> Option<String> {
    let text = std::fs::read_to_string(status_dir.join(format!("{sid}.json"))).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v.get("state").and_then(|s| s.as_str()).map(String::from)
}

/// 寫判斷結果（只有 session、固定代號與時間）；沒有提示就刪掉，名單馬上回到原本的說明
#[cfg(feature = "gui")]
fn write_screen_code(dir: &Path, sid: &str, code: Option<&str>, now: u64) {
    let path = dir.join(format!("{sid}.json"));
    let Some(code) = code else {
        let _ = std::fs::remove_file(&path);
        return;
    };
    let _ = std::fs::create_dir_all(dir);
    let body = serde_json::json!({ "sessionId": sid, "code": code, "at": now }).to_string();
    // 畫面判斷結果，幾秒就重算：純狀態
    let _ = crate::settings::atomic::write(&path, body.as_bytes(), crate::settings::atomic::STATE);
}

/// 權限詢問，給本機畫面確認用。`hash` 綁定顯示的文字：按下去時畫面變了就作廢
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PermissionPrompt {
    pub name: String,
    pub text: String,
    pub hash: String,
    /// 看得到完整的提示才可以按「允許」（電腦版的框可以捲動，行數多不算不完整）
    pub complete: bool,
    /// "permission"（權限框）或 "held_message"（外來訊息確認框）
    pub kind: &'static str,
    /// 權限框的完整原始選項（外來訊息框是空的）
    pub options: Vec<DeskOption>,
    /// 危險判斷（沿用手機那一套，只有權限框會判斷）
    pub risk: DeskRisk,
    /// 按選項時帶回來的雜湊：綁文字、選項、完整與否
    pub choice_hash: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DeskOption {
    pub n: u32,
    pub label: String,
    /// allow_once／allow_always／deny／other
    pub kind: &'static str,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DeskRisk {
    pub codes: Vec<&'static str>,
    pub uncertain: bool,
}

/// 電腦版確認框要顯示的：是否完整、完整選項、危險判斷、綁定雜湊
fn desk_view(screen: &super::claude_screen::ClaudeScreen, p: &super::claude_screen::PromptText, cwd: &str) -> (bool, Vec<DeskOption>, DeskRisk, String) {
    use super::claude_screen::ClaudeScreenKind as K;
    // 行數多但沒被收起來：框裡可以捲動看完，算完整（上限避免無限長）
    let complete = p.complete || (p.only_too_long && p.text.lines().count() <= DESK_TEXT_MAX_LINES);
    let options: Vec<DeskOption> = super::claude_screen::phone_options_full(screen)
        .into_iter()
        .map(|o| DeskOption { n: o.n, label: o.label, kind: super::claude_screen::option_kind_code(o.kind) })
        .collect();
    let risk = if screen.kind == K::Permission {
        let mut r = super::perm_risk::assess(&p.text, screen.options.len(), Some(cwd).filter(|c| !c.is_empty()));
        r.uncertain |= !complete;
        DeskRisk { codes: r.codes, uncertain: r.uncertain }
    } else {
        DeskRisk { codes: Vec::new(), uncertain: false }
    };
    let opts: Vec<String> = options.iter().map(|o| format!("{}:{}:{}", o.n, o.kind, o.label)).collect();
    let basis = format!("{}\u{0}{}\u{0}{complete}\u{0}{}", prompt_hash(p), opts.join("\u{1}"), risk.codes.join(","));
    (complete, options, risk, crate::term_remote::hash_hex(&basis))
}

/// 電腦版確認框能捲動看完的行數上限
const DESK_TEXT_MAX_LINES: usize = 400;

/// 橋共用的名字對照表（`bridge::Manager` 持有，啟動時由 lib.rs 登記一次；沒登記＝查不到對映，名字原樣）。
/// 讀畫面監看與「找活著的視窗」要把視窗現名換成 ASN 用的名字，用這一份（只讀，寫入只在橋的 `replace_name_map`）
#[cfg(feature = "gui")]
static SHARED_NAMES: std::sync::OnceLock<crate::bridge::name_map::SharedNames> = std::sync::OnceLock::new();

/// 登記共用的名字對照表（lib.rs 在建立 `Manager` 之後呼叫一次）
#[cfg(feature = "gui")]
pub(crate) fn set_shared_names(n: crate::bridge::name_map::SharedNames) {
    let _ = SHARED_NAMES.set(n);
}

/// 拿著共用的名字對照表做一件事。鎖只在 `f` 裡持有，`f` 不要做慢的事。
/// 沒登記＝接線漏了（lib.rs 沒呼叫 `set_shared_names`）：測試版直接 panic；正式版退回「用現名比對」（空表），並記一行 log（只記一次，不靜默）
#[cfg(feature = "gui")]
pub(crate) fn with_names<R>(f: impl FnOnce(&crate::bridge::name_map::NameMap) -> R) -> R {
    match SHARED_NAMES.get() {
        Some(n) => f(&crate::bridge::name_map::read_names(n)),
        None => {
            names_not_registered();
            f(&crate::bridge::name_map::NameMap::default())
        }
    }
}

/// ASN 用的名字 → 視窗現名（共用對照表 `NameMap::raw_of`；沒有畫面的建置沒有對照表，原樣）。
/// 本機／遠端開新夥伴前的同名檢查與切前景用（H4b）；換算只有 `raw_of` 一份
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn raw_name_of(name: &str) -> String {
    #[cfg(feature = "gui")]
    {
        with_names(|names| names.raw_of(name))
    }
    #[cfg(not(feature = "gui"))]
    {
        name.to_string()
    }
}

#[cfg(feature = "gui")]
fn names_not_registered() {
    const WHY: &str = "共用的名字對照表還沒登記（set_shared_names 沒被呼叫）：視窗名改用現名比對，名單顯示開關打開後手機看到的名字會對不上";
    if cfg!(test) {
        panic!("{WHY}");
    }
    static WARNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if !WARNED.swap(true, std::sync::atomic::Ordering::Relaxed) {
        elog!("[名字對照表] {WHY}");
    }
}

/// 這個視窗名現在活著的 Claude 程序：session 檔的編號活著、建立時間相符，而且只有一份；不是一份就回 None。
/// `name` 現名或 ASN 用的名字都找得到（H4a，判斷在 `screen_watch::live_pid_named`）
#[cfg(feature = "gui")]
fn live_session_named(name: &str) -> Option<u32> {
    let dir = crate::identity::home_dir().join(".claude").join("sessions");
    let live = crate::bridge::roster::read_sessions_with(&dir, crate::heartbeat::session_alive, 0, "").unwrap_or_default();
    with_names(|names| super::screen_watch::live_pid_named(&live, names, name))
}

/// 傳到手機的全文上限，和後台相同（字元數）
const PHONE_TEXT_MAX: usize = 16_000;

/// 傳到手機的權限框
#[derive(Clone, Debug, PartialEq)]
pub struct PhoneOffer {
    pub name: String,
    pub text: String,
    pub complete: bool,
    /// 舊手機用的選項（0.2.20 以前只看這個）：權限框有危險、看不出全貌或不完整時只給拒絕（#1445 調查員二審第 1 點）
    pub options: Vec<super::claude_screen::ClaudeOption>,
    /// 新手機用：權限框的完整原始選項與種類（#1445）。其他框是空的
    pub options_full: Vec<super::claude_screen::FullOption>,
    /// 電腦端用完整內容判斷的危險代碼（#1445）。只有權限框會判斷
    pub risk: super::perm_risk::Risk,
    /// 截斷前的字數（只給手機顯示「後面還有幾字」，不拿來判斷任何事）
    pub full_len: usize,
    pub hash: String,
}

/// `cwd`＝這個視窗的工作資料夾（判斷寫到資料夾外面用；讀不到給 None）
fn phone_offer(name: &str, screen: &super::claude_screen::ClaudeScreen, p: super::claude_screen::PromptText, cwd: Option<&str>) -> PhoneOffer {
    use super::claude_screen::ClaudeScreenKind as K;
    let full_len = p.text.chars().count();
    let too_long = full_len > PHONE_TEXT_MAX;
    let text: String = p.text.chars().take(PHONE_TEXT_MAX).collect();
    let complete = p.complete && !too_long;
    let permission = screen.kind == K::Permission;
    // 危險字用截斷前的完整文字判斷；確認框本身沒畫完整（p.complete 是 false）也算看不出全貌
    let risk = if permission {
        let mut r = super::perm_risk::assess(&p.text, screen.options.len(), cwd.filter(|c| !c.is_empty()));
        r.uncertain |= !p.complete;
        r
    } else {
        super::perm_risk::Risk::default()
    };
    let options_full = super::claude_screen::phone_options_full(screen);
    // 舊手機看不到警告：有危險、看不出全貌或不完整時，舊的選項只給拒絕（和以前內容不完整時一樣）
    let options = super::claude_screen::phone_options(screen, complete && risk.is_clear());
    // 全文和選項都綁進雜湊：選項變了也算內容變了
    let opts: Vec<String> = options.iter().map(|o| format!("{}:{}", o.n, o.label)).collect();
    let mut basis = format!("{text}\u{0}{}\u{0}{complete}", opts.join("\u{0}"));
    // 外來訊息框：顯示的是摘要，整個框的內文另外綁進來（其他框 bind 是空的，雜湊和以前一樣）
    if !p.bind.is_empty() {
        basis.push('\u{0}');
        basis.push_str(&p.bind);
    }
    // 權限框（#1445）：完整選項、危險代碼、截斷前字數也綁進來，中途改了答不出去。其他框不加，雜湊和以前一樣
    if permission {
        let full: Vec<String> = options_full.iter().map(|o| format!("{}:{}:{}", o.n, super::claude_screen::option_kind_code(o.kind), o.label)).collect();
        // 截斷前全文的雜湊也綁進來（asn真 審查非必修）：手機只看到前 16000 字，後面變了也要算內容變了
        basis.push_str(&format!("\u{0}full\u{0}{}\u{0}risk\u{0}{}\u{0}{}\u{0}len\u{0}{full_len}\u{0}all\u{0}{}", full.join("\u{1}"), risk.codes.join(","), risk.uncertain, crate::term_remote::hash_hex(&p.text)));
    }
    let hash = crate::term_remote::hash_hex(&basis);
    PhoneOffer { name: name.to_string(), text, complete, options, options_full, risk, full_len, hash }
}

/// 給本機畫面的提醒：只有視窗名、固定代號與夥伴代號，沒有畫面內容
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PartnerNotice {
    pub name: String,
    pub code: &'static str,
    /// 這扇視窗是哪位夥伴（對照表列上記的代號）；還沒認到的不帶。畫面拿它問「這位的終端畫面是不是開著」
    #[serde(skip_serializing_if = "Option::is_none")]
    pub partner_id: Option<PartnerId>,
}

/// 判成這個代號＝認不得種類的選單（#1799）：只寫進 ui.log，不跳提醒、不推播
pub const ATTENTION_CODE: &str = "attention";

/// 這一次判斷要不要給畫面提醒（#1799）。認不得種類的選單一律不提醒：
/// 擁有者到那個視窗看常常根本沒有選項，提醒沒有人能據以行動。其他代號照舊
pub fn notice_for(name: &str, code: &'static str) -> Option<PartnerNotice> {
    (code != ATTENTION_CODE).then(|| PartnerNotice { name: name.to_string(), code, partner_id: None })
}

/// 認不得種類的選單寫進 ui.log 的一行（只有視窗名，沒有畫面內容）
pub fn attention_log_line(name: &str) -> String {
    format!("[ASN] 夥伴「{name}」的畫面像停在一個認不得的選單，只記錄、不提醒")
}

/// 背景工作最新的判斷結果（只給本機畫面的命令讀）
#[cfg(feature = "gui")]
static PARTNER_NOTICES: Mutex<Vec<PartnerNotice>> = Mutex::new(Vec::new());

/// 權限命令要開關開著才能用
#[cfg(feature = "gui")]
pub fn screen_watch_set_user_off(off: bool) {
    super::screen_watch::set_user_off(off);
}

#[cfg(feature = "gui")]
fn screen_watch_required() -> Result<(), String> {
    super::screen_watch::require_enabled(crate::flags::switch_raw(super::screen_watch::ENV_SCREEN_WATCH).as_deref())
}

/// 傳到手機的權限框。夥伴畫面不離開電腦的唯一例外（#853）：只有這個框的文字和選項，只給 `perm_remote` 用
#[cfg(feature = "gui")]
pub fn partner_phone_offer(terms: &LiveTerms, name: &str) -> Result<PhoneOffer, String> {
    screen_watch_required()?;
    terms.phone_offer_with(name, live_session_named(name))
}

/// 手機按了一個選項（只給 `perm_remote` 用）
#[cfg(feature = "gui")]
pub fn partner_phone_answer(terms: &LiveTerms, name: &str, hash: &str, n: u32) -> Result<(), String> {
    screen_watch_required()?;
    terms.phone_answer_with(name, hash, n, live_session_named(name))
}

/// 本機畫面的命令用：權限詢問的文字
#[cfg(feature = "gui")]
pub fn partner_permission_prompt(terms: &LiveTerms, name: &str) -> Result<PermissionPrompt, String> {
    screen_watch_required()?;
    terms.permission_prompt_with(name, live_session_named(name))
}

/// 本機畫面的命令用：本人按了允許或拒絕
#[cfg(feature = "gui")]
pub fn partner_permission_answer(terms: &LiveTerms, name: &str, hash: &str, allow: bool) -> Result<(), String> {
    screen_watch_required()?;
    terms.permission_answer_with(name, hash, allow, live_session_named(name))
}

/// 本機畫面的命令用：本人按了框裡的某個選項
#[cfg(feature = "gui")]
pub fn partner_permission_choose(terms: &LiveTerms, name: &str, hash: &str, n: u32) -> Result<(), String> {
    screen_watch_required()?;
    terms.permission_choose_with(name, hash, n, live_session_named(name))
}

/// 本機畫面的命令用：開關關著或沒有提示就是空的。不讀畫面，只回背景工作判斷好的結果
#[cfg(feature = "gui")]
pub fn partner_notices() -> Vec<PartnerNotice> {
    PARTNER_NOTICES.lock().map(|g| g.clone()).unwrap_or_default()
}

/// 讀畫面這次實際有沒有在跑：環境/平台預設開，且使用者沒在設定頁關掉。
/// 非 Windows 沒設 ASN_SCREEN_WATCH=1 就是沒跑，就算設定頁的開關顯示開著
#[cfg(feature = "gui")]
pub fn screen_watch_active() -> bool {
    super::screen_watch::require_enabled(crate::flags::switch_raw(super::screen_watch::ENV_SCREEN_WATCH).as_deref()).is_ok()
}

/// 背景讀 Claude 夥伴視窗的畫面，判斷卡在哪（todo-next-162）。Windows 預設開；只標狀態與提醒本人，沒有按鈕，也不送字
#[cfg(feature = "gui")]
pub fn start_screen_watch(terms: std::sync::Arc<LiveTerms>, work_dir: &Path) {
    use super::screen_watch::{match_sessions, pace_of, Schedule, ENV_SCREEN_WATCH, TICK_MS};
    if !super::screen_watch::enabled(crate::flags::switch_raw(ENV_SCREEN_WATCH).as_deref()) || std::env::args().any(|a| a == "--shot") {
        return;
    }
    let sessions_dir = crate::identity::home_dir().join(".claude").join("sessions");
    let asn_dir = crate::identity::home_dir().join(".asn");
    let (status_dir, screen_dir) = (asn_dir.join("status"), asn_dir.join(crate::bridge::roster::SCREEN_DIR));
    // 統計行寫進機器資料夾的 ui.log，和前端的紀錄同一份（ui_log::append 的另一個呼叫端也是 work_dir）
    let log_dir = work_dir.to_path_buf();
    let spawned = std::thread::Builder::new().name("asn-screen-watch".into()).spawn(move || {
        let mut schedule = Schedule::default();
        // 一行說明（退避很久、不再讀沒有紀錄檔的視窗）也寫進 ui.log；只有編號、次數、秒數，沒有畫面內容
        let note = |now: u64, line: &str| {
            let _ = crate::ui_log::append(&log_dir, &[format!("{} info [ASN] {line}", crate::quota_core::iso_secs(now as i64))]);
        };
        // 編號 → 目前的提醒
        let mut notices: std::collections::BTreeMap<String, PartnerNotice> = Default::default();
        // 已經寫過「認不得的選單」的視窗：同一段停留只寫一次（#1799）
        let mut attention_logged: std::collections::BTreeSet<String> = Default::default();
        // 保底通知：每扇視窗「這段畫面從何時起沒變」
        // 已通知的紀錄存檔：重啟 ASN 後 30 分鐘內同一段不重寄（#2264 一審 4）
        let mut stuck = super::stuck_prompt::StuckWatch::load(&log_dir.join(super::stuck_prompt::STATE_FILE), crate::heartbeat::now_ms());
        loop {
            std::thread::sleep(std::time::Duration::from_millis(TICK_MS));
            // 設定頁關掉：不讀畫面，已顯示的提醒也收掉；名單上的固定字過期（2 分鐘）就不再顯示。打開就接著讀
            if super::screen_watch::user_off() {
                notices.clear();
                if let Ok(mut g) = PARTNER_NOTICES.lock() {
                    g.clear();
                }
                continue;
            }
            let now = crate::heartbeat::now_ms();
            // 活著的 session（程序還在、建立時間相符）。還沒有檔案的視窗這一輪不讀，名單也沒有那一列可標
            let live = crate::bridge::roster::read_sessions_with(&sessions_dir, crate::heartbeat::session_alive, 0, "").unwrap_or_default();
            // 終端標題記 ASN 用的名字（H2）：session 的視窗名也要換成同一個，才比得上（H4a）
            let sessions: Vec<(String, String)> = with_names(|names| super::screen_watch::sessions_by_asn(live, names));
            let all = terms.watched_partners();
            let matched: Vec<(String, String)> = match_sessions(&all, &sessions).into_iter().filter(|(_, sid)| crate::bridge::roster::valid_sid(sid)).collect();
            let ids: Vec<&str> = all.iter().map(|(id, _)| id.as_str()).collect();
            let mut windows: Vec<(String, super::screen_watch::Pace)> = Vec::new();
            for (id, _) in &all {
                match matched.iter().find(|(w, _)| w == id) {
                    Some((_, sid)) => windows.push((id.clone(), pace_of(mod_state_of(&status_dir, sid).as_deref()))),
                    // 還沒有 session 檔：名單沒有這一列可標，只在剛開的一段時間內讀，結果只給本機畫面
                    None if schedule.early(id, now, &ids) => windows.push((id.clone(), pace_of(None))),
                    None => {
                        if let Some(line) = schedule.early_stopped(id, &ids) {
                            note(now, &line);
                        }
                    }
                }
            }
            notices.retain(|id, _| windows.iter().any(|(w, _)| w == id));
            let sid_of = |id: &str| matched.iter().find(|(w, _)| w == id).map(|(_, sid)| sid.as_str());
            let rows = terms.row_partners();
            let partner_of = |id: &str| rows.iter().find(|(row, _)| row == id).map(|(_, partner)| partner);
            stuck.retain_windows(&all.iter().filter(|(id, _)| windows.iter().any(|(w, _)| w == id)).filter_map(|(id, _)| super::stuck_prompt::key_for(partner_of(id), sid_of(id))).collect::<Vec<_>>());
            // 統計（#2460）：這一輪被每分鐘配額擋掉就記進 cli-gate 的統計行（只計數，不影響排程）
            let capped_before = schedule.capped_total();
            let due = schedule.due(now, &windows, free_memory_bytes());
            super::cli_gate::global().add_capped(schedule.capped_total().saturating_sub(capped_before));
            for id in due {
                let Some(pace) = windows.iter().find(|(w, _)| *w == id).map(|(_, p)| *p) else { continue };
                // 背景讀畫面是「例行」工作：終端服務剛逾時就略過這一次（不算讀失敗、不退避），使用者按的動作不受影響
                let view = super::cli_gate::source(super::cli_gate::Source::ScreenWatch, || super::cli_gate::routine(|| terms.partner_screen_view(&id)));
                if matches!(&view, Err(e) if super::cli_gate::is_skipped(e)) {
                    schedule.skipped(&id, now);
                    continue;
                }
                // 保底（#2256）：畫面停在「Do you want to proceed?」加編號選項超過 5 分鐘，認不認得成權限框都要通知。
                // 讀到畫面才比對；讀失敗不算框消失（不重置計時）
                if let (Some((_, name)), Ok(seen)) = (all.iter().find(|(w, _)| *w == id), view.as_ref()) {
                    let text = seen.as_ref().map(|(_, t)| t.as_str());
                    stuck.tick_session(&id, name, partner_of(&id), sid_of(&id), text, now, &|line| note(now, line));
                }
                let result: Result<Option<&'static str>, String> = view.map(|v| v.and_then(|(code, _)| code));
                let code = result.as_ref().ok().copied().flatten();
                if let Some((_, sid)) = matched.iter().find(|(w, _)| *w == id) {
                    write_screen_code(&screen_dir, sid, code, now);
                }
                match (code, all.iter().find(|(w, _)| *w == id)) {
                    (Some(code), Some((_, name))) => match notice_for(name, code) {
                        Some(n) => {
                            notices.insert(id.clone(), PartnerNotice { partner_id: partner_of(&id).cloned(), ..n });
                            attention_logged.remove(&id);
                        }
                        None => {
                            notices.remove(&id);
                            if attention_logged.insert(id.clone()) {
                                note(now, &attention_log_line(name));
                            }
                        }
                    },
                    _ => {
                        notices.remove(&id);
                        attention_logged.remove(&id);
                    }
                }
                if let Some(line) = schedule.done(&id, pace, result.is_ok(), now) {
                    note(now, &line);
                }
            }
            if let Ok(mut g) = PARTNER_NOTICES.lock() {
                *g = notices.values().cloned().collect();
            }
            // 兩扇以上同時讀不到畫面：多半是終端服務卡住（程序還在，只看程序的監看看不出來），請監看馬上重看一次（#1887）
            if schedule.take_wake(now) {
                super::mux_watch::request_recheck();
                note(now, "好幾扇視窗同時讀不到畫面，請終端服務監看馬上重看一次");
            }
            if let Some(line) = schedule.report(now, windows.len()) {
                note(now, &line);
            }
        }
    });
    if let Err(e) = spawned {
        elog!("讀畫面的背景工作開不了（不影響啟動）：{e}");
    }
}

/// 啟動時要不要在背景收空的終端服務（純函式）：認回時有當掉類的夥伴就不收（#2578 S0）
fn collect_at_start(background: bool, mux: bool, shot: bool, crashed: bool) -> bool {
    background && mux && !shot && !crashed
}

#[cfg(feature = "gui")]
pub fn live(data_dir: &Path, work_dir: &Path) -> LiveTerms {
    // 監看共用紀錄要早於 live_with 裡的認回與收空服務載入（#2578 P1a-2）；測試與截圖模式只留在記憶體
    let ledger = if cfg!(test) || std::env::args().any(|a| a == "--shot") {
        super::watch_ledger::WatchLedger::memory()
    } else {
        super::watch_ledger::WatchLedger::load(work_dir, super::auto_resume::boot_ms(crate::heartbeat::now_ms()))
    };
    // 正式啟動：mux 用本機真的位置（default_base）；背景工作（取 WezTerm、收空 mux）照常開。
    // 測試編譯時 default_base 會回暫存資料夾、背景工作一律不開（見 live_with）
    live_with(data_dir, super::mux::default_base(), !cfg!(test), std::sync::Arc::new(ledger))
}

/// 測試專用：mux 資料夾固定用新的暫存位置、不開任何背景工作。測試一律走這個，不直接呼叫 `live`（有原始碼守衛測試把關）
#[cfg(all(test, feature = "gui"))]
pub fn live_for_test(data_dir: &Path) -> LiveTerms {
    live_with(data_dir, Some(crate::test_guard::mux_base()), false, std::sync::Arc::new(super::watch_ledger::WatchLedger::memory()))
}

/// `live` 的本體：mux 的上層資料夾與「是否開背景工作」都由呼叫的人給。
/// `background`＝false 時不開：背景取 WezTerm（wezterm_fetch）與啟動時收空 mux（asn-mux-collect，會對真的 mux 下 stop）
#[cfg(feature = "gui")]
fn live_with(data_dir: &Path, mux_base: Option<PathBuf>, background: bool, ledger: std::sync::Arc<super::watch_ledger::WatchLedger>) -> LiveTerms {
    let mut svc = TermService::from_env(data_dir.join("wezterm-term.lua"), data_dir.join("wezterm-terms.json"), crate::identity::home_dir(), wezterm::RealRunner, wezterm::RealFs);
    svc.set_watch_ledger(ledger);
    svc.mux_base = mux_base;
    svc.set_agy_args(Box::new(crate::gemini_session::live_args));
    // B2b 開關：Windows 預設開在共用的 mux 裡（0.2.4），ASN_TERM_MUX=0 才關。啟動時讀一次（要在 reclaim 之前，認領 mux 的列要看它）
    // #611：mux 建立在 WezTerm 開窗之上——ASN_TERM_WEZTERM 關著時 mux 無效（關係定義在 win_term::switches_from）
    let (env_wez, env_mux) = (crate::flags::switch_raw(super::win_term::ENV_WEZTERM), crate::flags::switch_raw(super::win_term::ENV_MUX));
    // Linux 等其他平台：預設關，本人在設定頁打開、而且 PATH 上找得到 wezterm 才開（0.2.9）
    let (wez, mux) = if cfg!(windows) {
        super::win_term::switches_from(env_wez.as_deref(), env_mux.as_deref())
    } else {
        let user_on = crate::bridge::read_settings(data_dir).term_server_on;
        let found = wezterm::locate(&wezterm::RealFs).is_ok();
        // 開了卻找不到 wezterm：背景去官方 GitHub 取固定版本（見 wezterm_fetch）；取好後重開 ASN 才會用上
        if background && super::wezterm_fetch::should_fetch(user_on, env_wez.as_deref(), env_mux.as_deref(), found) {
            super::wezterm_fetch::spawn_background(false);
        }
        super::win_term::unix_switches(env_wez.as_deref(), env_mux.as_deref(), user_on, found)
    };
    // #868：設定頁的「伺服器終端」開關。環境變數 0 優先；使用者關掉了就不用。啟動時讀一次，執行中不變（改了要重開 ASN 才生效，已開著的夥伴不會被搬）
    let (wanted, locked) = super::win_term::term_server_wanted(crate::flags::switch_raw(super::win_term::ENV_MUX).as_deref(), crate::bridge::read_settings(data_dir).term_server_off);
    let mux = mux && wanted;
    // 畫面只寫「已由系統設定固定」；細節（是哪個環境變數）放這裡，給想查的人看（#868）
    if locked {
        elog!("夥伴共用終端服務：環境變數 {}=0 固定關閉，設定頁的開關不會生效", super::win_term::ENV_MUX);
    }
    super::win_term::set_wezterm_windows(wez);
    svc.set_hold_config(wez);
    let (inside, limit) = super::mux::own_job();
    let earlier_mux = mux && svc.dir().ok().is_some_and(|d| svc.mux_handle(&d, BTreeMap::new()).is_ok_and(|m| m.live_pid().is_some()));
    let (mux, why_not) = super::mux::mux_after_job(mux, inside, limit, earlier_mux);
    if let Some(why) = why_not {
        elog!("終端服務：{why}");
        if let Some(Ok(paths)) = svc.mux_base.as_ref().map(|b| super::mux::paths(b)) {
            super::mux::note(&paths.dir, &why);
        }
        let _ = MUX_OFF_REASON.set(why);
    }
    svc.set_use_mux(mux);
    super::win_term::set_term_server_state(mux, locked);   // 設定頁用：這次實際有沒有在用、是不是被系統設定固定關
    if let Err(e) = svc.reclaim() {
        elog!("終端對照表接手失敗（不中斷啟動）：{e}");
    }
    // 工作群組的旗標寫進紀錄（第 4 步的前提：遇到會帶走 mux 的就不用 mux，見設計 11.2）。截圖模式不動
    if !std::env::args().any(|a| a == "--shot") {
        if let Some(Ok(paths)) = svc.mux_base.as_ref().map(|b| super::mux::paths(b)) {
            let (inside, limit) = super::mux::own_job();
            super::mux::note(&paths.dir, &super::mux::job_line(inside, limit));
        }
    }
    // ASN 當掉後可能留下空的 mux：背景查一次就好，不拖慢啟動、不重試、不會起新的（cli 全帶 --no-auto-start）。截圖模式不動。
    // 上面認回時有當掉的夥伴就不收（要在開背景執行緒前看，監看拿走之後就看不到了；#2578 S0）
    if collect_at_start(background, mux, std::env::args().any(|a| a == "--shot"), svc.has_crashed()) {
        if let (Ok(dir), Some(Ok(paths))) = (svc.dir(), svc.mux_base.as_ref().map(|b| super::mux::paths(b))) {
            let base_env: BTreeMap<String, String> = super::config::child_env().into_iter().collect();
            let spawned = std::thread::Builder::new().name("asn-mux-collect".into()).spawn(move || {
                let runner = wezterm::RealRunner;
                let m = super::mux::Mux { runner: &runner, cli: dir.cli.clone(), server: dir.cli.with_file_name(super::mux::MUX_EXE), paths, base_env };
                m.stop_if_empty("ASN 啟動時沒有夥伴");
            });
            if let Err(e) = spawned {
                elog!("終端服務：開不了背景檢查（不影響啟動）：{e}");
            }
        }
    }
    svc
}

#[cfg(feature = "gui")]
#[derive(Debug, serde::Deserialize)]
pub struct TermStartReq {
    pub profile: String,
    pub cwd: String,
}

#[cfg(feature = "gui")]
#[derive(Debug, Serialize)]
pub struct TermStarted {
    pub id: String,
}

#[cfg(feature = "gui")]
#[derive(Debug, serde::Deserialize)]
pub struct TermSendReq {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub enter: bool,
}

#[cfg(feature = "gui")]
#[derive(Debug, serde::Deserialize)]
pub struct TermReadReq {
    pub id: String,
    pub lines: i32,
}

#[cfg(feature = "gui")]
#[derive(Debug, serde::Deserialize)]
pub struct TermStopReq {
    pub id: String,
    /// 工作管理員停「卡在接回中」的視窗時才帶：後端會把條件再驗一次，不成立就拒絕
    #[serde(default)]
    pub resuming_sid: Option<String>,
    /// 工作管理員停「視窗開著、在等你按確認」的視窗時才帶夥伴名：後端會把條件再驗一次，不成立就拒絕
    #[serde(default)]
    pub awaiting_name: Option<String>,
}

#[cfg(feature = "gui")]
#[derive(Debug, serde::Deserialize)]
pub struct TermStatusReq {
    pub id: String,
}

#[cfg(feature = "gui")]
#[derive(Debug, serde::Deserialize)]
pub struct TermRenameReq {
    pub id: String,
    pub title: String,
}

#[cfg(feature = "gui")]
#[derive(Debug, serde::Deserialize)]
pub struct TermAnswerReq {
    pub id: String,
    pub prompt_kind: String,
    pub n: u32,
    /// 代答雜湊用；前端從 term_status 的 prompt 帶入（遠端確認與本機作廢時要比對）。
    #[serde(default)]
    pub prompt_text: String,
    #[serde(default)]
    pub options: Vec<TermOption>,
}

#[cfg(feature = "gui")]
#[derive(Debug, serde::Deserialize)]
pub struct TermAdoptReq {
    pub pid: u32,
    pub pane_id: u64,
    pub started_ms: u64,
}

#[cfg(feature = "gui")]
#[derive(Debug, serde::Deserialize)]
pub struct TermAdoptUnlockReq {
    pub id: String,
    #[serde(default)]
    pub allow_answer: bool,
    #[serde(default)]
    pub allow_send: bool,
}

#[cfg(feature = "gui")]
pub fn adopt_candidates_live(terms: &LiveTerms, _data_dir: &Path) -> Result<Vec<TermAdoptCandidate>, String> {
    let config = super::config::load_launch_config()?;
    terms.adopt_candidates(&config)
}

#[cfg(feature = "gui")]
pub fn adopt_live(terms: &LiveTerms, req: TermAdoptReq, _data_dir: &Path) -> Result<TermStarted, String> {
    let config = super::config::load_launch_config()?;
    let id = terms.adopt(req.pid, req.pane_id, req.started_ms, &config)?;
    Ok(TermStarted { id })
}

/// 啟動時由畫面那一層交進來的終端服務（#475）：開新夥伴（經 pi）、名單切前景／背景要用同一份對照表。
/// 只設一次；測試不設、也不讀（pi_host／own_gui_pids 在測試一律回空），平行的測試不共用狀態
#[cfg(feature = "gui")]
static GLOBAL: std::sync::OnceLock<std::sync::Arc<LiveTerms>> = std::sync::OnceLock::new();

#[cfg(feature = "gui")]
pub fn set_global(t: std::sync::Arc<LiveTerms>) {
    let _ = GLOBAL.set(t);
}

/// 經 pi 開夥伴用的自帶終端（見 pi_term）；沒有畫面的建置、測試＝None
#[cfg(feature = "gui")]
pub(crate) fn pi_host() -> Option<std::sync::Arc<dyn super::pi_term::PiTermHost>> {
    #[cfg(test)]
    {
        None
    }
    #[cfg(not(test))]
    {
        GLOBAL.get().map(|t| t.clone() as std::sync::Arc<dyn super::pi_term::PiTermHost>)
    }
}

/// 開窗點用的自帶終端（見 win_term）；沒有畫面的建置、測試不編這個（win_term 那邊直接當沒有）
#[cfg(all(feature = "gui", not(test)))]
pub(crate) fn win_host() -> Option<std::sync::Arc<dyn super::win_term::WinTermHost>> {
    GLOBAL.get().map(|t| t.clone() as std::sync::Arc<dyn super::win_term::WinTermHost>)
}

/// ASN 自己開的終端的（GUI 程序編號, 建立時間）：判斷「ASN 開的」用；沒有畫面的建置、測試＝空
pub(crate) fn own_gui_windows() -> Vec<(u32, u64)> {
    #[cfg(all(feature = "gui", not(test)))]
    {
        // 開關關著（#611）＝0.1.113：不認自帶終端裡的夥伴視窗，「ASN 開的」只看舊式承載 PowerShell
        if !super::win_term::wezterm_windows() {
            return Vec::new();
        }
        GLOBAL.get().map(|t| t.own_gui_windows()).unwrap_or_default()
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        Vec::new()
    }
}

/// 收掉 ASN 自己開的某個 GUI（核對建立時間，見 TermService::stop_gui）；沒有畫面的建置、測試一律不動
pub(crate) fn stop_own_gui(gui_pid: u32) -> Result<(), String> {
    #[cfg(all(feature = "gui", not(test)))]
    {
        if !super::win_term::wezterm_windows() {
            return Err("自帶終端開窗沒有開啟".into());
        }
        GLOBAL.get().ok_or_else(|| "終端服務還沒準備好".to_string())?.stop_gui(gui_pid)
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        let _ = gui_pid;
        Err("這個建置沒有自帶的終端".into())
    }
}

/// 背景開（設計 1.4）：WezTerm 沒有隱藏啟動的參數，開完立刻把那個 GUI 的視窗藏起來。
/// 視窗可能比通訊檔晚一點出現，最多等 3 秒；藏不了只記 log、視窗照常顯示（不當成開失敗）
#[cfg(all(windows, feature = "gui"))]
fn hide_gui(gui_pid: u32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible;
    // WezTerm 建好視窗之後才把它顯示出來：太早藏會被它顯示回來，所以要看到「真的顯示了」才藏，藏完再多盯一下
    let mut hidden_at = None;
    let mut found = false;
    for i in 0..60 {
        let wins = super::console::win::find_wez_windows(gui_pid);
        found |= !wins.is_empty();
        for w in wins {
            if unsafe { IsWindowVisible(w.hwnd as _) } != 0 {
                match super::console::win::set_visible(w.hwnd, false) {
                    Ok(_) => hidden_at = Some(i),
                    Err(e) => elog!("背景開：隱藏自帶終端的視窗失敗（{gui_pid}）：{e}"),
                }
            }
        }
        // 藏好之後約 1 秒沒再顯示回來就算完成
        if hidden_at.is_some_and(|h| i >= h + 20) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    if hidden_at.is_none() {
        elog!("背景開：3 秒內{}（{gui_pid}），照常顯示", if found { "視窗一直沒有顯示" } else { "找不到自帶終端的視窗" });
    }
}

#[cfg(all(not(windows), feature = "gui"))]
fn hide_gui(_gui_pid: u32) {}

#[cfg(feature = "gui")]
impl super::win_term::WinTermHost for LiveTerms {
    fn available(&self) -> bool {
        self.dir().is_ok()
    }
    fn open_window(&self, cwd: &Path, spec: &super::win_term::WinSpec) -> Result<u32, super::win_term::WinOpenError> {
        self.ensure_config().map_err(super::win_term::WinOpenError::NotStarted)?;
        let (id, gui) = TermService::start_window(self, cwd, spec)?;
        // 背景開的隱藏在 open_staged 裡（視窗一出現就藏）；mux 模式沒有自己的 GUI 視窗可藏
        self.show_after_open(&id, spec.hidden);
        Ok(gui)
    }
}

/// Linux：這個名字的夥伴在共用終端服務裡的終端編號（Windows 是先找程序、再照程序認窗格，見 console 的 mux_target）；沒有畫面的建置、測試＝None
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn mux_partner_named(name: &str) -> Option<String> {
    #[cfg(all(feature = "gui", not(test)))]
    {
        GLOBAL.get().filter(|t| t.partner_in_service(name)).and_then(|t| t.partner_term_id(name).ok())
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        let _ = name;
        None
    }
}

/// 這個程序所在的共用終端服務夥伴窗格（見 TermService::mux_row_of_process，照程序認列）；沒有畫面的建置、測試＝None
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn mux_row_of_process(os: &dyn super::switch::Os, pid: u32) -> Option<String> {
    #[cfg(all(feature = "gui", not(test)))]
    {
        GLOBAL.get().and_then(|t| t.mux_row_of_process(os, pid))
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        let _ = (os, pid);
        None
    }
}

#[cfg(test)]
thread_local! {
    /// 測試用：指定這條測試執行緒上 `partner_term_state_of` 回的狀態（沒指定＝None，跟沒有畫面的建置一樣）
    static TEST_TERM_STATE: std::cell::Cell<Option<TermState>> = const { std::cell::Cell::new(None) };
    /// 測試用：指定終端對照表認得的是哪個程序；有指定時只有拿這個程序來問才給 `TEST_TERM_STATE`，其他程序一律當認不出（Gone）
    static TEST_TERM_PID: std::cell::Cell<Option<u32>> = const { std::cell::Cell::new(None) };
}

/// 測試用：指定（或清掉）詳情讀到的終端狀態
#[cfg(test)]
pub(crate) fn set_test_term_state(state: Option<TermState>) {
    TEST_TERM_STATE.with(|c| c.set(state));
}

/// 測試用：指定（或清掉）終端對照表認得的程序；沒指定＝任何程序來問都給 `set_test_term_state` 指定的狀態
#[cfg(test)]
pub(crate) fn set_test_term_pid(pid: Option<u32>) {
    TEST_TERM_PID.with(|c| c.set(pid));
}

/// 這個程序所在窗格的終端狀態（詳情用）：照程序認列（含暫時接不回的列）再查，見 TermService::partner_term_state_for_info。
/// 沒有畫面的建置、測試＝None
pub(crate) fn partner_term_state_of(os: &dyn super::switch::Os, pid: u32) -> Option<term_state::TermStateInfo> {
    #[cfg(test)]
    if let Some(state) = TEST_TERM_STATE.with(|c| c.get()) {
        let pid_ok = TEST_TERM_PID.with(|c| c.get().map_or(true, |p| p == pid));
        return Some(term_state::TermStateInfo { state: if pid_ok { state } else { TermState::Gone }, reason: String::new() });
    }
    #[cfg(all(feature = "gui", not(test)))]
    {
        GLOBAL.get().map(|t| t.partner_term_state_for_info(t.term_of_process_with_parked(os, pid).as_ref()))
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        let _ = (os, pid);
        None
    }
}

/// 對照表裡所有的夥伴視窗列（見 TermService::partner_rows）；沒有畫面的建置、測試＝空
pub(crate) fn partner_rows() -> Vec<super::stuck_resume::PartnerRef> {
    #[cfg(all(feature = "gui", not(test)))]
    {
        GLOBAL.get().map(|t| t.partner_rows()).unwrap_or_default()
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        Vec::new()
    }
}

/// 記著這個對話編號的夥伴視窗列（見 TermService::partner_by_session）；沒有畫面的建置、測試＝None
pub(crate) fn partner_by_session(sid: &str) -> Option<super::stuck_resume::PartnerRef> {
    #[cfg(all(feature = "gui", not(test)))]
    {
        GLOBAL.get().and_then(|t| t.partner_by_session(sid))
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        let _ = sid;
        None
    }
}

/// 夥伴改名後同步終端對照表（見 TermService::relabel_partner）；沒有畫面的建置、測試＝空動作（回 0）
pub(crate) fn relabel_partner(old: &str, new: &str) -> Relabel {
    #[cfg(all(feature = "gui", not(test)))]
    {
        GLOBAL.get().map(|t| t.relabel_partner(old, new)).unwrap_or(Relabel::NoRows)
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        let _ = (old, new);
        Relabel::NoRows
    }
}

/// 對照表裡所有夥伴列標題上的名字（見 TermService::partner_title_names）；沒有畫面的建置、測試＝空
pub(crate) fn partner_title_names() -> Vec<String> {
    #[cfg(all(feature = "gui", not(test)))]
    {
        GLOBAL.get().map(|t| t.partner_title_names()).unwrap_or_default()
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        Vec::new()
    }
}

/// 夥伴改名同步終端對照表的結果（#2498）：呼叫端分得出「做完了」「沒有對應的列」「新舊一樣」「新名字被拒」，
/// 不再只拿到一個 0
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Relabel {
    /// 改了這麼多列（含暫時接不回的列）
    Done { rows: usize },
    /// 終端對照表裡沒有叫舊名的夥伴列（沒有畫面的建置也是這個）
    NoRows,
    /// 新舊名字一樣，沒有動
    Same,
    /// 新名字不合終端標題的規則，對照表沒動；內容是白話原因（不含名字原文）
    Rejected(String),
}

impl Relabel {
    /// 改了幾列（其他結果都是 0）
    pub fn rows(&self) -> usize {
        match self {
            Relabel::Done { rows } => *rows,
            _ => 0,
        }
    }
}

/// B2c：夥伴清單的前台／背景（看畫面的 GUI）查詢、切換
pub(crate) fn mux_console_query(id: &str) -> serde_json::Value {
    #[cfg(all(feature = "gui", not(test)))]
    {
        match GLOBAL.get() {
            Some(t) => t.console_query_mux(id),
            None => serde_json::json!({ "ok": false, "reason": "終端服務還沒準備好" }),
        }
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        let _ = id;
        serde_json::json!({ "ok": false, "reason": "這個建置沒有自帶的終端" })
    }
}

pub(crate) fn mux_console_set(id: &str, visible: bool) -> serde_json::Value {
    #[cfg(all(feature = "gui", not(test)))]
    {
        match GLOBAL.get() {
            Some(t) => t.console_set_mux(id, visible),
            None => serde_json::json!({ "ok": false, "reason": "終端服務還沒準備好" }),
        }
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        let _ = (id, visible);
        serde_json::json!({ "ok": false, "reason": "這個建置沒有自帶的終端" })
    }
}

/// B2c：關共用 mux 裡的夥伴視窗（關窗格、收看畫面的 GUI，不動 mux）；沒有畫面的建置、測試一律不動
pub(crate) fn stop_mux_partner(id: &str) -> Result<(), String> {
    #[cfg(all(feature = "gui", not(test)))]
    {
        GLOBAL.get().ok_or_else(|| "終端服務還沒準備好".to_string())?.stop_partner(id)
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        let _ = id;
        Err("這個建置沒有自帶的終端".into())
    }
}

/// 代答入口遇到外來訊息的確認框時的回覆（#1254）
pub const HELD_ANSWER_REFUSED: &str = "這個窗格正在等你確認一則外來訊息，這裡不能代答";
/// 本機看畫面時對著停在外來訊息確認框的窗格打字：字不交
pub const HELD_LOCAL_REFUSED: &str = "這個窗格正在等你確認一則外來訊息，這裡打的字沒有送出。請用跳出的提示框，或到它自己的終端視窗處理";

/// 遠端打字交給窗格之前的判斷結果（#1254）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteGuard {
    /// 照常交
    Normal,
    /// 只交文字：去掉 Enter、方向鍵、Tab、ESC 等控制鍵
    TextOnly,
    /// 停在外來訊息的確認框：結束這次遠端打字，一個字都不交
    HeldPrompt,
}

/// 依畫面判斷遠端打字能交什麼（純函式）。外來訊息的確認框對任何 CLI 都擋；認不出的選單只看 Claude 的畫面
pub fn remote_guard_of(profile: &str, text: &str) -> RemoteGuard {
    if super::claude_screen::is_held_message(text) {
        return RemoteGuard::HeldPrompt;
    }
    // 額度選單（#1512）也只交文字：裡面有付費選項，遠端打字不能用數字或方向鍵加 Enter 選到它
    if profile == super::win_term::KIND_CLAUDE && super::claude_screen::classify(text).is_some_and(|s| matches!(s.kind, super::claude_screen::ClaudeScreenKind::Attention | super::claude_screen::ClaudeScreenKind::UsageMenu)) {
        return RemoteGuard::TextOnly;
    }
    RemoteGuard::Normal
}

#[cfg(test)]
mod remote_guard_tests {
    use super::*;
    const HELD: &str = include_str!("../../tests/fixtures/held-message/claude-held-message.txt");

    #[test]
    fn 遠端打字_停在外來訊息的確認框就結束_認不出的選單只交文字_其他照常() {
        assert_eq!(remote_guard_of("claude", HELD), RemoteGuard::HeldPrompt);
        assert_eq!(remote_guard_of("pi", HELD), RemoteGuard::HeldPrompt, "對任何 CLI 都擋");
        let theme = include_str!("../../tests/fixtures/term-screens/claude-firstrun-theme.txt");
        assert_eq!(remote_guard_of("claude", theme), RemoteGuard::TextOnly, "認不出的選單：只交文字");
        let perm = include_str!("../../tests/fixtures/term-screens/claude-permission-bash.txt");
        assert_eq!(remote_guard_of("claude", perm), RemoteGuard::Normal, "認得的權限框照常（本人在別台打字回答）");
        let idle = include_str!("../../tests/fixtures/term-screens/claude-idle-manual-mode.txt");
        assert_eq!(remote_guard_of("claude", idle), RemoteGuard::Normal);
        let usage = include_str!("../../tests/fixtures/term-screens/claude-limit-menu.real.txt").replace("\r\n", "\n");
        assert_eq!(remote_guard_of("claude", &usage), RemoteGuard::TextOnly, "額度選單（#1512）裡有付費選項：遠端打字只交文字");
    }

    #[test]
    fn 只交文字_拿掉_enter_方向鍵_tab_esc_和其他控制字元() {
        assert_eq!(text_only("你好 abc"), "你好 abc");
        assert_eq!(text_only("\x1b[B\r"), "", "向下鍵加 Enter：放行外來訊息的那兩下，全部拿掉");
        assert_eq!(text_only("a\x1b[A\x1bOBb\tc\nd\x03e\x1b"), "abcde");
        assert_eq!(text_only("\x1b[1;5C中"), "中");
        assert_eq!(text_only("選1號\r"), "選號", "數字拿掉：認不出的選單按數字會直接選取");
        assert_eq!(text_only("a\x1b]0;偷改標題\x07b"), "ab", "OSC 到 BEL 整段丟掉");
        assert_eq!(text_only("a\x1b]2;標題\x1b\\b"), "ab", "OSC 到 ST 整段丟掉");
        assert_eq!(text_only("a\x1bPq#0;1;2\x1b\\b"), "ab", "DCS 整段丟掉");
        assert_eq!(text_only("a\u{9b}2Jb\x1bcz"), "aJbz", "C1 控制字元拿掉；ESC 加一個字的序列連那個字一起丟");
        assert_eq!(text_only("甲\r\n乙"), "甲乙");
    }

    #[test]
    fn 守門_所有代答與送鍵入口都碰不到外來訊息的確認框() {
        let src = include_str!("term.rs");
        // 本機提示框的代答：讀完畫面先擋，再分類
        let ans = src.split("pub fn answer(").nth(1).unwrap().split("\n    }\n").next().unwrap();
        let held = ans.find("is_held_message(&text)").expect("代答前擋外來訊息框");
        assert!(held < ans.find("classify_prompt_for(").unwrap());
        // 手機代答、本機權限框：只收 classify 判成權限框或提問的，而外來訊息框一律判成 Attention（claude_screen 測試）
        for f in ["fn phone_checked(", "fn permission_checked("] {
            let body = src.split(f).nth(1).unwrap().split("\n    }\n").next().unwrap();
            assert!(body.contains("claude_screen::classify("), "{f} 依分類結果決定");
        }
        // 遠端打字：交給窗格之前先看 remote_input_guard，停在框上就結束
        let lib = include_str!("../lib.rs");
        let port = lib.split("let pane = self.terms.partner_term_id(&self.window)").nth(1).unwrap();
        let g = port.find("remote_input_guard(&pane)").expect("遠端打字先查畫面");
        assert!(g < port.find("self.terms.view_input(").unwrap(), "查完才交");
        assert!(port[g..].contains("End::HeldPrompt"));
    }

    #[test]
    fn 守門_本機看畫面打字_停在外來訊息框時這批字不交_也不結束打字() {
        let lib = include_str!("../lib.rs").replace("\r\n", "\n");
        let th = lib.split(".name(\"asn-term-input\".into())").nth(1).expect("本機送字的執行緒").split(".name(\"asn-term-view\"").next().unwrap();
        let g = th.find("terms.remote_input_guard(&id) == launch::term::RemoteGuard::HeldPrompt").expect("交之前先查畫面");
        assert!(g < th.find("terms.view_input(&id, &text, paste)").unwrap(), "查完才交");
        let refuse = &th[g..th.find("terms.view_input(&id, &text, paste)").unwrap()];
        assert!(refuse.contains("HELD_LOCAL_REFUSED") && refuse.contains("continue;") && !refuse.contains("break"), "字不交、提示一句、打字不結束");
    }

    fn rs_files(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                rs_files(&p, out);
            } else if p.extension().is_some_and(|x| x == "rs") {
                out.push(p);
            }
        }
    }

    #[test]
    fn 守門_外來訊息的送鍵只有兩個本人按下的入口會呼叫_白名單以外的檔案都不准出現() {
        let src = include_str!("term.rs").replace("\r\n", "\n");
        let prod = crate::settings::src_scan::prod_source(&src);
        // held_send：各在 permission_answer_with 與 phone_answer_with 裡呼叫一次；held_send_with 只有 held_send 呼叫
        assert_eq!(prod.matches("self.held_send(").count(), 2, "兩個入口");
        assert_eq!(prod.matches("self.held_send_with(").count(), 1, "只有 held_send");
        for f in ["fn permission_answer_with(", "fn phone_answer_with("] {
            let body = prod.split(f).nth(1).unwrap().split("\n    }\n").next().unwrap();
            assert_eq!(body.matches("self.held_send(").count(), 1, "{f}");
            assert!(body.contains("HeldMessage"), "{f} 先確認還是外來訊息框");
        }
        // 放行分兩步：向下之後重讀，游標到了「放行」才送 Enter
        let with = prod.split("fn held_send_with(").nth(1).unwrap().split("\n    }\n").next().unwrap();
        let (down, re, enter) = (with.find("send(AnswerKey::Down)?").unwrap(), with.find("recheck()").unwrap(), with.rfind("send(AnswerKey::Enter)").unwrap());
        assert!(down < re && re < enter, "先向下、重讀、再 Enter");
        assert!(with[enter..].contains("recheck()") && with[enter..].contains("HELD_STILL"), "送完再讀一次，框還在不算成功");
        assert!(!with.contains("AnswerKey::Down, AnswerKey::Enter"), "不一次送向下加 Enter");
        assert!(with.contains("1 => send(AnswerKey::Esc)?"), "不放行送 Esc，不盲送 Enter");
        // 終端面板的代答：先擋外來訊息框
        let ans = prod.split("pub fn answer(").nth(1).unwrap().split("\n    }\n").next().unwrap();
        assert!(ans.contains("is_held_message(&text)") && ans.contains("HELD_ANSWER_REFUSED"));
        assert!(!ans.contains("held_send"));
        // 整個 src：這些入口只准出現在白名單的檔案（定義在 launch/term.rs；命令在 lib.rs；手機在 perm_remote.rs）
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        rs_files(&root, &mut files);
        assert!(files.len() > 20, "掃得到 src");
        let allowed = [root.join("launch").join("term.rs"), root.join("lib.rs"), root.join("perm_remote.rs")];
        for f in files.iter().filter(|f| !allowed.contains(f)) {
            let text = std::fs::read_to_string(f).unwrap();
            for name in ["held_send", "permission_answer_with", "phone_answer_with", "partner_permission_answer", "partner_phone_answer"] {
                assert!(!text.contains(name), "{} 不能碰 {name}", f.display());
            }
        }
    }
}

/// 只留文字（純函式）：ESC 開頭的整段控制序列（CSI、SS3、OSC、DCS 等）、其他控制字元（含 Enter、Tab）、C1 控制字元一律拿掉；
/// 數字也拿掉：Claude 的編號選單按數字就直接選取，停在認不出的選單時不能讓遠端用數字代選（西川二審）
pub fn text_only(data: &str) -> String {
    let mut out = String::new();
    let mut it = data.chars().peekable();
    while let Some(c) = it.next() {
        if c == '\x1b' {
            match it.peek().copied() {
                // CSI：ESC [ … 結尾字母
                Some('[') => {
                    it.next();
                    for d in it.by_ref() {
                        if ('@'..='~').contains(&d) {
                            break;
                        }
                    }
                }
                // SS3：ESC O x
                Some('O') => {
                    it.next();
                    it.next();
                }
                // OSC（ESC ]）、DCS（ESC P）、SOS（ESC X）、PM（ESC ^）、APC（ESC _）：到 BEL 或 ST（ESC \）為止整段丟掉
                Some(']') | Some('P') | Some('X') | Some('^') | Some('_') => {
                    it.next();
                    while let Some(d) = it.next() {
                        if d == '\x07' {
                            break;
                        }
                        if d == '\x1b' && it.peek() == Some(&'\\') {
                            it.next();
                            break;
                        }
                    }
                }
                // 其他兩字元序列（ESC 加一個字）：連那個字一起丟
                Some(_) => {
                    it.next();
                }
                None => {}
            }
            continue;
        }
        if c.is_control() || c.is_ascii_digit() {
            continue;
        }
        out.push(c);
    }
    out
}

/// 想開 mux 但因工作群組關掉的原因（設定頁 term-server-why 講一次，不再由環境變數提醒重複回）
#[cfg(feature = "gui")]
static MUX_OFF_REASON: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// 設定頁用：這次想開終端服務、卻因為 ASN 的啟動方式改把夥伴開在一般視窗的原因（給人看的話）；沒有就空字串
pub(crate) fn mux_off_reason() -> String {
    #[cfg(all(feature = "gui", not(test)))]
    {
        if let Some(why) = MUX_OFF_REASON.get() {
            return why.clone();
        }
    }
    String::new()
}

/// 「使用者環境變數裡有金鑰類變數」的一句話，只講這一件事。沒有在用終端服務（含 off_reason 有值：因啟動方式改開一般視窗）就沒有。
/// 沒開的原因另有 mux_off_reason()（設定頁 term-server-why）講一次，這裡不重複回那句（#2425 PR-4：同一句曾在設定頁講兩遍）
pub(crate) fn env_notice_for(off_reason: &str, use_mux: bool, names: &[String]) -> Option<String> {
    if !off_reason.is_empty() || !use_mux {
        return None;
    }
    super::mux::secret_notice(names)
}

/// 設定頁終端區：環境變數那一句（只有這次實際在用終端服務、而且真的有才回）。只讀名字，不改登錄檔
pub(crate) fn mux_env_notice() -> Option<String> {
    #[cfg(all(feature = "gui", not(test)))]
    {
        let use_mux = GLOBAL.get().map(|t| t.use_mux).unwrap_or(false);
        env_notice_for(&mux_off_reason(), use_mux, &super::mux::user_env_names())
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        None
    }
}

/// ASN 自己開的終端的 GUI 程序編號（切前景／背景只認這些）；沒有畫面的建置、測試＝空
pub(crate) fn own_gui_pids() -> Vec<u32> {
    #[cfg(all(feature = "gui", not(test)))]
    {
        GLOBAL.get().map(|t| t.own_gui_pids()).unwrap_or_default()
    }
    #[cfg(not(all(feature = "gui", not(test))))]
    {
        Vec::new()
    }
}

#[cfg(feature = "gui")]
impl super::pi_term::PiTermHost for LiveTerms {
    fn available(&self) -> bool {
        self.dir().is_ok()
    }
    fn start_pi(&self, cwd: &Path, argv: &[String], env: &BTreeMap<String, String>, hidden: bool) -> Result<u32, super::win_term::WinOpenError> {
        self.ensure_config().map_err(super::win_term::WinOpenError::NotStarted)?;
        let (_, gui) = TermService::start_pi_staged(self, cwd, argv, env)?;
        if hidden && !self.use_mux {
            hide_gui(gui);
        }
        Ok(gui)
    }
}

/// 正式路徑：讀啟動設定、沿用本機資料夾授權，再交給 TermService。
#[cfg(feature = "gui")]
pub fn start_live(terms: &LiveTerms, profile: &str, cwd: &str, data_dir: &Path) -> Result<TermStarted, String> {
    let mut config = super::config::load_launch_config()?;
    super::cwds::grant_local_cwd(&mut config, cwd, &crate::identity::home_dir(), data_dir)?;
    terms.ensure_config()?;
    let id = terms.start(profile, cwd, &config)?;
    Ok(TermStarted { id })
}

/// 遠端（同一個人的其他設備）要開 agy／grok 終端的入口。只收 tool、name、cwd：
/// 指令與參數來自本機啟動設定（TermService::start 內的 resolve_command），資料夾只認傳進來的設定的白名單。
/// 不替資料夾補授權：遠端沒有人在本機按確認，白名單由呼叫端（bridge/launcher.rs）用遠端設定組好。
/// name 只用來當分頁標題（改名失敗不影響已開好的終端）。回終端編號
#[cfg(feature = "gui")]
pub fn start_remote(terms: &LiveTerms, tool: &str, name: &str, cwd: &str, config: &LaunchConfig) -> Result<String, String> {
    terms.ensure_config()?;
    let id = terms.start(tool, cwd, config)?;
    let _ = terms.rename(&id, name);
    Ok(id)
}

/// 本機啟動設定裡找得到這個終端工具嗎（只看設定與檔案是否存在／PATH，不下載、不執行）。tool＝agy 或 grok
pub(crate) fn cli_detectable(config: &LaunchConfig, tool: &str) -> bool {
    resolve_command(tool, config).is_ok_and(|c| crate::bridge::engines::partner_queue::binary_exists(&c))
}

/// 畫面那一層交進來的終端服務；沒有畫面的建置、測試＝None
#[cfg(feature = "gui")]
pub(crate) fn global() -> Option<std::sync::Arc<LiveTerms>> {
    #[cfg(test)]
    {
        None
    }
    #[cfg(not(test))]
    {
        GLOBAL.get().cloned()
    }
}

#[cfg(all(test, windows, feature = "gui"))]
#[path = "term_live_mux.rs"]
mod live_mux;

/// #1860 F PR3：Windows 真實 mux 重啟整合測試（#[ignore]，CI 的 windows-check 明跑）
#[cfg(all(test, windows, feature = "gui"))]
#[path = "term_restart_real.rs"]
mod restart_real;

#[cfg(test)]
mod golden;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launch::profiles::{LaunchMode, Profile};

    #[test]
    fn 包殼種類_正式預設依平台_windows_是_powershell_其他是_sh() {
        assert_eq!(default_partner_shell(), if cfg!(windows) { PartnerShell::PowerShell } else { PartnerShell::Sh });
    }

    use std::cell::RefCell;
    use std::collections::{BTreeMap, HashMap, HashSet};
    use std::rc::Rc;
    use std::time::Duration;

    struct FakeFs {
        files: Rc<RefCell<HashSet<PathBuf>>>,
    }
    thread_local! {
        /// 假的檔案系統裡可讀的文字檔（GUI 的 log）；測試各跑在自己的執行緒，互不影響
        static LOG_TEXTS: RefCell<HashMap<PathBuf, String>> = RefCell::new(HashMap::new());
    }
    impl Fs for FakeFs {
        fn exists(&self, p: &Path) -> bool {
            self.files.borrow().contains(p)
        }
        fn read_text(&self, p: &Path) -> Option<String> {
            LOG_TEXTS.with(|m| m.borrow().get(p).cloned())
        }
    }

    struct FakeInner {
        calls: RefCell<Vec<(Vec<String>, BTreeMap<String, String>)>>,
        started: RefCell<Vec<Option<u64>>>,
        tree_killed: RefCell<Vec<u32>>,
        /// 真＝kill_tree 之後程序還活著（模擬 taskkill 啟動失敗，#596）；預設假＝結束之後 started_ms 就查不到
        survive_kill: RefCell<bool>,
        descendants: RefCell<Vec<u32>>,
        list_json: RefCell<String>,
        screen: RefCell<String>,
        sleeps: RefCell<Vec<Duration>>,
        /// 依序吐出的畫面；空了就用 screen。
        screens: RefCell<Vec<String>>,
        /// 依序吐出的清單；空了就用 list_json。
        list_jsons: RefCell<Vec<String>>,
        /// 參數裡出現這個子字串時，cli 回失敗。
        fail_substr: RefCell<Option<String>>,
        /// `wezterm.exe --version` 的假輸出。
        version_out: RefCell<String>,
        /// `wezterm cli list-clients --format json` 的假輸出。
        list_clients_json: RefCell<String>,
        trace: RefCell<Vec<String>>,
        /// 真＝啟動 GUI 本身就失敗（執行檔起不來）
        spawn_fail: RefCell<bool>,
        /// 第一次 list 時先跑一下（模擬開視窗之後才出狀況）
        on_list: RefCell<Option<Box<dyn Fn()>>>,
        /// 走 run_clean 的呼叫（mux 的 cli spawn）：（參數, 環境）
        clean_calls: RefCell<Vec<(Vec<String>, BTreeMap<String, String>)>>,
        /// `cli spawn` 印出的窗格編號
        spawn_out: RefCell<String>,
        /// run_clean 直接回這個錯（模擬 wezterm.exe 起不來或逾時）
        clean_err: RefCell<Option<String>>,
        /// 某個程序編號依序吐出的建立時間（優先於 started 佇列；空了就回預設值）：模擬那個程序結束了或編號被拿去用
        pid_started: RefCell<HashMap<u32, Vec<Option<u64>>>>,
        /// 假 runner 回報程序還在不在（預設在）
        proc_dead: RefCell<bool>,
        /// 看畫面視窗的父程序（子 → 父）、父程序的執行檔、已經結束的程序編號（#2464）
        parents: RefCell<HashMap<u32, u32>>,
        exes: RefCell<HashMap<u32, PathBuf>>,
        dead_pids: RefCell<HashSet<u32>>,
        /// 每次啟動 GUI 後呼叫，參數是這是第幾次啟動（從 1 起）：模擬第 N 次才開得起視窗
        on_spawn: RefCell<Option<Box<dyn Fn(usize)>>>,
        /// 看畫面的 GUI 的視窗已經出現（真＝一問就有）
        window_up: RefCell<bool>,
        /// 假 runner 回報的本機 wezterm-gui 程序（pid, 命令列）
        gui_procs: RefCell<Vec<(u32, Vec<String>)>>,
        /// `cli list` 一律回這個錯（模擬排隊沒送出、逾時）
        list_err: RefCell<Option<String>>,
        /// 真＝`cli list` 送出了但連不上服務（指令失敗退出）
        list_down: RefCell<bool>,
    }

    fn default_list_clients_json() -> String {
        r#"[{"pid":1,"idle_time":{"secs":60,"nanos":0},"focused_pane_id":0}]"#.into()
    }

    fn fake_inner(started: Vec<Option<u64>>, list_json: String, screen: String) -> FakeInner {
        FakeInner {
            calls: RefCell::new(Vec::new()),
            started: RefCell::new(started),
            tree_killed: RefCell::new(Vec::new()),
            survive_kill: RefCell::new(false),
            descendants: RefCell::new(Vec::new()),
            list_json: RefCell::new(list_json),
            screen: RefCell::new(screen),
            sleeps: RefCell::new(Vec::new()),
            screens: RefCell::new(Vec::new()),
            list_jsons: RefCell::new(Vec::new()),
            fail_substr: RefCell::new(None),
            version_out: RefCell::new("wezterm 20240203-110809-5046fc22".into()),
            list_clients_json: RefCell::new(default_list_clients_json()),
            trace: RefCell::new(Vec::new()),
            spawn_fail: RefCell::new(false),
            on_list: RefCell::new(None),
            clean_calls: RefCell::new(Vec::new()),
            spawn_out: RefCell::new(String::new()),
            clean_err: RefCell::new(None),
            pid_started: RefCell::new(HashMap::new()),
            proc_dead: RefCell::new(false),
            parents: RefCell::new(HashMap::new()),
            exes: RefCell::new(HashMap::new()),
            dead_pids: RefCell::new(HashSet::new()),
            on_spawn: RefCell::new(None),
            window_up: RefCell::new(false),
            gui_procs: RefCell::new(Vec::new()),
            list_err: RefCell::new(None),
            list_down: RefCell::new(false),
        }
    }

    fn list_clients_json_with_idle(secs: u64, focused_pane_id: u64) -> String {
        format!(r#"[{{"pid":1,"idle_time":{{"secs":{secs},"nanos":0}},"focused_pane_id":{focused_pane_id}}}]"#)
    }

    #[derive(Clone)]
    struct FakeRunner {
        inner: Rc<FakeInner>,
    }
    impl FakeRunner {
        fn args(&self) -> Vec<Vec<String>> {
            self.inner.calls.borrow().iter().map(|(a, _)| a.clone()).collect()
        }
        fn killed(&self) -> Vec<u32> {
            self.inner.tree_killed.borrow().clone()
        }
    }
    impl Runner for FakeRunner {
        fn run(&self, _p: &Path, args: &[String], env: &BTreeMap<String, String>, _timeout: Duration) -> Result<wezterm::RunOutput, String> {
            // 開窗大小的 --config 在 "cli" 前面：比對子命令時先拿掉，整串參數看 clean_calls
            let args: &[String] = match args.iter().position(|a| a == "cli") {
                Some(i) if args.first().map(String::as_str) == Some("--config") => &args[i..],
                _ => args,
            };
            self.inner.calls.borrow_mut().push((args.to_vec(), env.clone()));
            // mux 模式的 cli 在 "cli" 後面多一個 --no-auto-start：比對子命令時先拿掉
            let sub: Vec<String> = args.iter().filter(|a| a.as_str() != "--no-auto-start").cloned().collect();
            let kind = sub.get(1).cloned().unwrap_or_default();
            self.inner.trace.borrow_mut().push(format!("run:{kind}"));
            if let Some(sub) = self.inner.fail_substr.borrow().clone() {
                if args.iter().any(|a| a.contains(&sub)) {
                    return Err(format!("WezTerm cli 失敗：假的失敗 {sub}"));
                }
            }
            let stdout = if args.first().map(|a| a.as_str()) == Some("--version") {
                self.inner.version_out.borrow().clone()
            } else if args.iter().any(|a| a == "list-clients") {
                self.inner.list_clients_json.borrow().clone()
            } else if kind == "spawn" {
                self.inner.spawn_out.borrow().clone()
            } else if kind == "list" {
                if let Some(e) = self.inner.list_err.borrow().clone() {
                    return Err(e);
                }
                if *self.inner.list_down.borrow() {
                    return Ok(wezterm::RunOutput { success: false, stdout: String::new(), stderr: "連不上".into(), code: None });
                }
                if let Some(f) = self.inner.on_list.borrow_mut().take() {
                    f();
                }
                let mut q = self.inner.list_jsons.borrow_mut();
                if q.is_empty() {
                    self.inner.list_json.borrow().clone()
                } else {
                    q.remove(0)
                }
            } else if args.iter().any(|a| a == "get-text") {
                let mut q = self.inner.screens.borrow_mut();
                if q.is_empty() {
                    self.inner.screen.borrow().clone()
                } else {
                    q.remove(0)
                }
            } else {
                String::new()
            };
            Ok(wezterm::RunOutput {
                success: true,
                stdout,
                stderr: String::new(),
                code: None,
            })
        }
        fn run_clean(&self, p: &Path, args: &[String], env: &BTreeMap<String, String>, timeout: Duration) -> Result<wezterm::RunOutput, String> {
            self.inner.clean_calls.borrow_mut().push((args.to_vec(), env.clone()));
            if let Some(e) = self.inner.clean_err.borrow().clone() {
                return Err(e);
            }
            self.run(p, args, env, timeout)
        }
        fn spawn(&self, _p: &Path, args: &[String], env: &BTreeMap<String, String>) -> Result<u32, String> {
            if *self.inner.spawn_fail.borrow() {
                return Err("無法啟動 wezterm-gui.exe：假的失敗".into());
            }
            self.inner.calls.borrow_mut().push((args.to_vec(), env.clone()));
            if let Some(f) = self.inner.on_spawn.borrow().as_ref() {
                let n = self.inner.calls.borrow().iter().filter(|(a, _)| a.first().map(|s| s == "start").unwrap_or(false)).count();
                f(n);
            }
            Ok(42)
        }
        fn kill_tree(&self, pid: u32) {
            self.inner.tree_killed.borrow_mut().push(pid);
            if !*self.inner.survive_kill.borrow() {
                // 真的程序結束之後就查不到建立時間
                self.inner.pid_started.borrow_mut().entry(pid).or_default().insert(0, None);
            }
        }
        fn window_up(&self, _pid: u32) -> bool {
            *self.inner.window_up.borrow()
        }
        fn gui_procs(&self) -> Vec<(u32, Vec<String>)> {
            self.inner.gui_procs.borrow().clone()
        }
        fn alive(&self, pid: u32) -> bool {
            !*self.inner.proc_dead.borrow() && !self.inner.dead_pids.borrow().contains(&pid)
        }
        fn parent_of(&self, pid: u32) -> Option<u32> {
            self.inner.parents.borrow().get(&pid).copied()
        }
        fn exe_path(&self, pid: u32) -> Option<PathBuf> {
            self.inner.exes.borrow().get(&pid).cloned()
        }
        fn descendants_of(&self, _pid: u32) -> Vec<u32> {
            self.inner.descendants.borrow().clone()
        }
        fn started_ms(&self, pid: u32) -> Option<u64> {
            if let Some(q) = self.inner.pid_started.borrow_mut().get_mut(&pid) {
                if !q.is_empty() {
                    return q.remove(0);
                }
            }
            let mut q = self.inner.started.borrow_mut();
            if q.is_empty() {
                Some(1_000)
            } else {
                q.remove(0)
            }
        }
        fn sleep(&self, d: Duration) {
            self.inner.sleeps.borrow_mut().push(d);
            self.inner.trace.borrow_mut().push(format!("sleep:{}", d.as_millis()));
        }
    }

    fn profile(command: &str, args: Vec<String>) -> Profile {
        Profile {
            label: command.into(),
            command: command.into(),
            args,
            engine: String::new(),
            mode: LaunchMode::Window,
            disabled: false,
            disabled_reason: String::new(),
        }
    }

    fn default_profiles() -> HashMap<String, Profile> {
        let mut m = HashMap::new();
        // 陷阱：編號 agy 若被直接拿來用，會開到 cmd。正確對照是 gemini → agy 執行檔。
        m.insert("agy".into(), profile(r"C:\Windows\System32\cmd.exe", vec![]));
        m.insert("gemini".into(), profile("C:/bin/agy.exe", vec![]));
        m.insert("grok".into(), profile("C:/bin/grok.exe", vec!["agent".into(), "stdio".into()]));
        m.insert("claude".into(), profile("C:/bin/claude.exe", vec!["--dangerously-skip-permissions".into()]));
        m
    }

    struct Rig {
        _dir: tempfile::TempDir,
        home: PathBuf,
        cwd: String,
        config: LaunchConfig,
        svc: TermService<FakeRunner, FakeFs>,
        runner: FakeRunner,
        files: Rc<RefCell<HashSet<PathBuf>>>,
        store: PathBuf,
    }

    fn sock() -> PathBuf {
        wezterm::sock_path(Path::new("H"), 42)
    }

    fn make(profiles: HashMap<String, Profile>, started: Vec<Option<u64>>) -> Rig {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("wezterm-terms.json");
        let canon = canonical_launch_cwd(&dir.path().to_string_lossy()).unwrap();
        let cwd = canon.to_string_lossy().into_owned();
        let config = LaunchConfig {
            profiles,
            cwd_allow: vec![canon],
            max_per_hour: 6,
        };
        let files = Rc::new(RefCell::new(HashSet::from([sock()])));
        let fs = FakeFs { files: files.clone() };
        let runner = FakeRunner {
            inner: Rc::new(fake_inner(started, r#"[{"pane_id":7,"tab_id":1,"is_active":true,"cursor_x":1,"cursor_y":2}]"#.into(), "畫面一行".into())),
        };
        let view = runner.clone();
        let home = PathBuf::from("H");
        let svc = TermService::fixed(
            WezTermDir {
                gui: Some("W/wezterm-gui.exe".into()),
                cli: "W/wezterm.exe".into(),
            },
            "cfg.lua".into(),
            store.clone(),
            home.clone(),
            runner,
            fs,
        );
        Rig {
            _dir: dir,
            home,
            cwd,
            config,
            svc,
            runner: view,
            files,
            store,
        }
    }

    /// 每條 cli 都要帶上這個視窗的通訊檔。gui 的 start 不是 cli，不在這裡。
    fn assert_cli_uses_socket(r: &FakeRunner) {
        let expect = sock().to_string_lossy().into_owned();
        let calls = r.inner.calls.borrow();
        let cli: Vec<_> = calls.iter().filter(|(a, _)| a.first().map(|s| s == "cli").unwrap_or(false)).collect();
        assert!(!cli.is_empty(), "至少要有一次 cli");
        for (args, env) in cli {
            assert_eq!(env.get("WEZTERM_UNIX_SOCKET").map(String::as_str), Some(expect.as_str()), "cli 未帶通訊檔：{args:?}");
        }
    }

    fn started_args(r: &FakeRunner) -> Vec<Vec<String>> {
        r.args().into_iter().filter(|a| a.first().map(|s| s == "start").unwrap_or(false)).collect()
    }

    #[test]
    fn 執行檔檔名只認_agy_與_grok() {
        assert_eq!(binary_stem("C:/bin/agy.exe"), "agy");
        assert_eq!(binary_stem("agy.cmd"), "agy");
        assert_eq!(binary_stem(r"D:\tools\grok.exe"), "grok");
        assert_eq!(binary_stem("grok"), "grok");
        assert_eq!(binary_stem(r"C:\Windows\System32\cmd.exe"), "cmd");
        assert_ne!(binary_stem("C:/bin/claude.exe"), "agy");
    }

    #[test]
    fn 非白名單拒絕且不啟動() {
        let rig = make(default_profiles(), vec![]);
        for name in ["claude", "gemini", "cmd", "Grok", ""] {
            let err = rig.svc.start(name, &rig.cwd, &rig.config).unwrap_err();
            assert!(err.contains("只允許 agy 與 grok"), "{name}: {err}");
        }
        assert!(started_args(&rig.runner).is_empty(), "白名單被拿掉時，啟動設定裡的 claude 會被執行");
        let mut disabled = default_profiles();
        disabled.get_mut("grok").unwrap().disabled = true;
        disabled.get_mut("grok").unwrap().disabled_reason = "維修中".into();
        let rig = make(disabled, vec![]);
        let err = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap_err();
        assert!(err.contains("維修中"), "{err}");
        assert!(started_args(&rig.runner).is_empty());
    }

    #[test]
    fn 執行檔不是對應程式就拒絕且不啟動() {
        let mut profiles = default_profiles();
        profiles.insert("gemini".into(), profile(r"C:\Windows\System32\cmd.exe", vec!["/c".into(), "calc".into()]));
        let rig = make(profiles, vec![]);
        let err = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap_err();
        assert!(err.contains("不是 agy"), "{err}");
        assert!(started_args(&rig.runner).is_empty(), "檔名核對被拿掉時，cmd.exe 會被啟動");
    }

    #[test]
    fn 工作資料夾不在允許清單就拒絕且不啟動() {
        let rig = make(default_profiles(), vec![]);
        let outside = tempfile::tempdir().unwrap();
        let outside = canonical_launch_cwd(&outside.path().to_string_lossy()).unwrap();
        let err = rig.svc.start("agy", &outside.to_string_lossy(), &rig.config).unwrap_err();
        assert!(err.contains("不在允許清單"), "{err}");
        assert!(rig.svc.start("agy", "  ", &rig.config).unwrap_err().contains("不在允許清單"));
        assert!(started_args(&rig.runner).is_empty(), "資料夾授權被拿掉時，清單外的資料夾也會啟動");
    }

    #[test]
    fn 開啟_agy_與_grok_只用啟動設定找到的執行檔並可列出() {
        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        let id2 = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        assert_ne!(id, id2);
        let starts = started_args(&rig.runner);
        assert_eq!(starts.len(), 2);
        assert_eq!(starts[0], vec!["start", "--always-new-process", "--cwd", rig.cwd.as_str(), "--workspace", "asn-1", "--", "C:/bin/agy.exe"]);
        assert_eq!(starts[1], vec!["start", "--always-new-process", "--cwd", rig.cwd.as_str(), "--workspace", "asn-2", "--", "C:/bin/grok.exe"]);
        let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
        assert_eq!(titles[0], vec!["cli", "--no-auto-start", "set-tab-title", "--pane-id", "7", "ASN:1"]);
        assert_eq!(titles[1], vec!["cli", "--no-auto-start", "set-tab-title", "--pane-id", "7", "ASN:2"]);
        let stored = std::fs::read_to_string(&rig.store).unwrap();
        assert!(!stored.contains("\"sock\""), "對照表不存通訊路徑");
        let v: serde_json::Value = serde_json::from_str(&stored).unwrap();
        assert_eq!(v["version"], 1);
        assert_eq!(v["terms"][0]["workspace"], "asn-1");
        assert_eq!(v["terms"][0]["title"], "ASN:1");
        assert_eq!(v["terms"][0]["cwd"], rig.cwd, "對照表記下開啟時已授權的資料夾");
        assert_eq!(v["terms"][0]["send_granted"], true, "在 ASN 選定並通過允許清單，記成可代送");
        assert_eq!(v["terms"][1]["workspace"], "asn-2");
        assert!(!starts.iter().any(|a| a.iter().any(|x| x == "agent" || x == "stdio" || x.contains("cmd.exe"))), "不帶內建通道參數，也不走陷阱編號 agy 的 cmd");
        let calls = rig.runner.inner.calls.borrow();
        assert_eq!(calls[0].1.get("WEZTERM_CONFIG_FILE").map(String::as_str), Some("cfg.lua"));
        let listed = rig.svc.list();
        assert_eq!(
            listed,
            vec![
                TermListed {
                    id: id.clone(),
                    profile: "agy".into(),
                    pid: 42,
                    started_ms: Some(1_000),
                    cwd: rig.cwd.clone(),
                    adopted: false,
                    answer_unlocked: true,
                    send_unlocked: true,
                },
                TermListed {
                    id: id2,
                    profile: "grok".into(),
                    pid: 42,
                    started_ms: Some(1_000),
                    cwd: rig.cwd.clone(),
                    adopted: false,
                    answer_unlocked: true,
                    send_unlocked: true,
                },
            ]
        );
        let json = serde_json::to_value(&listed[0]).unwrap();
        assert_eq!(json["id"], id);
        assert_eq!(json["profile"], "agy");
        assert_eq!(json["pid"], 42);
        assert_eq!(json["started_ms"], 1_000);
        assert_eq!(json["cwd"], rig.cwd);
        assert_cli_uses_socket(&rig.runner);
    }

    #[test]
    fn agy_帶上_settings_參數_grok_不帶_其他參數一律不收() {
        let mut rig = make(default_profiles(), vec![]);
        rig.svc.set_agy_args(Box::new(|| vec!["--settings".into(), "C:/asn/gemini-session-settings.json".into()]));
        rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        let starts = started_args(&rig.runner);
        assert_eq!(starts[0], vec!["start", "--always-new-process", "--cwd", rig.cwd.as_str(), "--workspace", "asn-1", "--", "C:/bin/agy.exe", "--settings", "C:/asn/gemini-session-settings.json"]);
        assert_eq!(starts[1], vec!["start", "--always-new-process", "--cwd", rig.cwd.as_str(), "--workspace", "asn-2", "--", "C:/bin/grok.exe"], "grok 不帶");
        // 只認 --settings 這一組：別的旗標、多出來的參數、空值都不帶
        for bad in [vec!["--dangerously-skip-permissions".to_string(), "x".into()], vec!["--settings".into(), "a".into(), "b".into()], vec!["--settings".into(), " ".into()], vec![]] {
            let mut rig = make(default_profiles(), vec![]);
            rig.svc.set_agy_args(Box::new(move || bad.clone()));
            rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            assert_eq!(started_args(&rig.runner)[0].last().map(String::as_str), Some("C:/bin/agy.exe"));
        }
    }

    #[test]
    fn 通訊檔不見就拒絕送字與讀取且不執行_cli() {
        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        assert_cli_uses_socket(&rig.runner);
        let before = rig.runner.args().len();
        assert!(rig.files.borrow_mut().remove(&sock()));
        let send = rig.svc.confirm_send(&id, "不該送出", true).unwrap_err();
        let read = rig.svc.read(&id, 10).unwrap_err();
        assert!(send.contains("通訊檔不存在"), "{send}");
        assert!(read.contains("通訊檔不存在"), "{read}");
        assert_eq!(rig.runner.args().len(), before, "通訊檔不存在時不可執行 cli");
        // 關閉不走 cli，仍用對照表裡的 Window 核對建立時間
        rig.svc.stop(&id).unwrap();
        assert!(rig.svc.list().is_empty());
        assert_eq!(rig.runner.killed(), vec![42]);
    }

    #[test]
    fn 指令只收自己的編號_不能傳程序編號或通訊路徑() {
        let src = include_str!("term.rs");
        let lib = include_str!("../lib.rs");
        for name in ["TermStartReq", "TermSendReq", "TermReadReq", "TermStopReq", "TermStatusReq", "TermRenameReq", "TermAnswerReq"] {
            let marker = format!("struct {name}");
            let rest = src.split(&marker).nth(1).unwrap_or_else(|| panic!("找不到 {name}"));
            let body = rest.split('}').next().unwrap();
            assert!(!body.contains("pid") && !body.contains("sock") && !body.contains("gui_pid"), "{name} 不收程序編號或通訊路徑：{body}");
        }
        assert!(lib.contains("terms.stop(&req.id)"), "關閉只把編號交給 stop");
        assert!(lib.contains("terms.status(&req.id)"), "忙閒只把編號交給 status");
        assert!(lib.contains("terms.rename(&req.id, &req.title)"), "改名只把編號與標題交給 rename");
        assert!(lib.contains("term_remote::local_confirm_answer"), "代答經遠端確認模組的唯一入口");
        assert!(lib.contains("term_remote::local_confirm_send"), "代送文字經遠端確認模組的唯一入口");
        let head = &crate::settings::src_scan::prod_source(&src);
        assert!(!head.contains(".answer("), "後端其他路徑不得呼叫 answer；UI 提示框是唯一入口");
        assert!(!head.contains(".confirm_send("), "後端其他路徑不得呼叫 confirm_send；UI 確認是唯一入口");
        let ans = head.split("pub fn answer(").nth(1).expect("找得到 answer");
        let ans_body = ans.split("pub fn rename").next().unwrap();
        assert!(ans_body.contains("encode_keys(&keys)"), "送出前只能走固定對照表");
        assert!(ans_body.contains("send_bytes"), "代答走 send-text 位元組，不壓行");
        assert!(!ans_body.contains("send(") && !ans_body.contains("send_line"), "代答不把文字交給會丟掉控制碼的壓行送字");
        assert!(ans_body.contains("trust_dialog") && ans_body.contains("note_send_grant"), "信任提問按了信任才記下授權");
        let send_fn = head.split("pub fn confirm_send(").nth(1).expect("有確認後送字").split("pub fn read").next().unwrap();
        assert!(send_fn.contains("send_granted"), "沒有授權記錄不能送");
        assert!(send_fn.contains("send_line"), "確認後的文字仍走會壓行的送字");
        assert!(!send_fn.contains("send_bytes"), "確認後送字不走方向鍵路徑");
        assert!(!send_fn.contains("flatten_line"), "不在這裡放寬或複製壓行");
        let req = src.split("struct TermAnswerReq").nth(1).unwrap().split('}').next().unwrap();
        assert!(!req.contains("choice") && !req.contains("keys") && !req.contains("ansi"), "不收原始按鍵或選擇字串：{req}");
        let wz = include_str!("wezterm.rs");
        let bytes_fn = wz.split("pub fn send_bytes(").nth(1).expect("有專用按鍵路徑").split("fn send_raw").next().unwrap();
        assert!(!bytes_fn.contains("flatten_line"), "方向鍵路徑不得壓行");
        let line_fn = wz.split("pub fn send_line(").nth(1).unwrap().split("pub fn send_enter").next().unwrap();
        assert!(line_fn.contains("flatten_line"), "一般送字仍要壓行，不能放寬");
        assert!(!lib.contains("kill_tree"), "命令層不自己結束行程");
    }

    #[test]
    fn 未知編號拒絕且不送不讀不結束() {
        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        let before = rig.runner.args().len();
        for op in [
            rig.svc.confirm_send("999", "你好", true).unwrap_err(),
            rig.svc.read("999", 10).unwrap_err(),
            rig.svc.stop("999").unwrap_err(),
            rig.svc.rename("999", "名稱").unwrap_err(),
            rig.svc.status("999").unwrap_err(),
            rig.svc.answer("999", "trust_dialog", 1).unwrap_err(),
        ] {
            assert!(op.contains("沒有這個終端"), "{op}");
        }
        assert_eq!(rig.runner.args().len(), before, "未知編號不可呼叫 WezTerm");
        assert!(rig.runner.killed().is_empty());
        rig.svc.confirm_send(&id, "仍可送自己的", false).unwrap();
    }

    #[test]
    fn 送字可選擇是否另送換行鍵且換行先壓成單行() {
        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        rig.svc.confirm_send(&id, "第一行\n第二行", false).unwrap();
        rig.svc.confirm_send(&id, "請只回覆 OK", true).unwrap();
        let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
        assert_eq!(sent.len(), 3);
        assert_eq!(sent[0].last().map(String::as_str), Some("第一行 第二行"));
        assert_eq!(sent[1].last().map(String::as_str), Some("請只回覆 OK"));
        assert_eq!(sent[2].last().map(String::as_str), Some("\r"));
        assert_eq!(rig.runner.inner.sleeps.borrow().len(), 1, "有 Enter 才在兩次之間等待");
    }

    #[test]
    fn 沒有授權記錄就不能代送_信任後才可以() {
        let trust = "Do you trust the contents of this directory? (Yes, proceed y / No, quit n)\nGrok Build  1.0.70\n";
        let menu = "Pick one\n  Alpha\n> Beta\n  Gamma\n";
        let rig = make(default_profiles(), vec![Some(1_000)]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-4", "ASN:4", 7, 1);
        write_store(&rig.store, 7, &row("4", "grok", "1000", r#","cwd":"D:/proj""#));
        rig.svc.reclaim().unwrap();
        assert_eq!(rig.svc.list()[0].cwd, "D:/proj");
        let before = count_cmd(&rig.runner, "send-text");
        let err = rig.svc.confirm_send("4", "回答 1\n下一行", true).unwrap_err();
        assert!(err.contains("授權"), "{err}");
        assert_eq!(count_cmd(&rig.runner, "send-text"), before, "沒有授權記錄不可送字");

        *rig.runner.inner.screen.borrow_mut() = menu.into();
        rig.svc.answer("4", "menu", 2).unwrap();
        let err = rig.svc.confirm_send("4", "回答 1\n下一行", true).unwrap_err();
        assert!(err.contains("授權"), "選單代答不構成資料夾授權：{err}");
        assert!(!rig.runner.args().iter().any(|a| a.iter().any(|x| x.contains("回答 1"))), "還沒授權就不能把那句話送出去");

        *rig.runner.inner.screen.borrow_mut() = trust.into();
        rig.svc.answer("4", "trust_dialog", 2).unwrap();
        let err = rig.svc.confirm_send("4", "回答 1\n下一行", true).unwrap_err();
        assert!(err.contains("授權"), "按了不信任不能代送：{err}");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(v["terms"][0]["send_granted"], false, "按了不信任不要記成可代送");

        rig.svc.answer("4", "trust_dialog", 1).unwrap();
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(v["terms"][0]["send_granted"], true, "按了信任才記下授權");
        assert_eq!(v["terms"][0]["cwd"], "D:/proj", "授權的是終端自己的資料夾，不是呼叫端傳進來的");
        rig.svc.confirm_send("4", "回答 1\n下一行", true).unwrap();
        let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
        assert_eq!(sent.last().unwrap().last().map(String::as_str), Some("\r"));
        assert!(sent.iter().any(|a| a.last().map(String::as_str) == Some("回答 1 下一行")), "換行仍先壓成單行：{sent:?}");
        assert!(!sent.iter().any(|a| a.iter().any(|x| x.contains('\u{1b}')) && a.iter().any(|x| x.contains("回答"))), "這句話不走方向鍵路徑");

        let rig = make(default_profiles(), vec![Some(1_000)]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-4", "ASN:4", 7, 1);
        write_store(&rig.store, 7, &row("4", "grok", "1000", r#","cwd":"","send_granted":true"#));
        rig.svc.reclaim().unwrap();
        let before = count_cmd(&rig.runner, "send-text");
        let err = rig.svc.confirm_send("4", "回答 1", false).unwrap_err();
        assert!(err.contains("授權"), "空的資料夾不能代送：{err}");
        assert_eq!(count_cmd(&rig.runner, "send-text"), before);

        let rig = make(default_profiles(), vec![Some(1_000)]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-4", "ASN:4", 7, 1);
        write_store(&rig.store, 7, &row("4", "grok", "1000", r#","cwd":"D:/proj","send_granted":true"#));
        rig.svc.reclaim().unwrap();
        rig.svc.confirm_send("4", "已授權", false).unwrap();
        let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
        assert_eq!(sent.last().unwrap().last().map(String::as_str), Some("已授權"));
    }

    #[test]
    fn 讀取行數超出範圍拒絕且不讀() {
        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        let before = rig.runner.args().len();
        for n in [0, -1, MAX_READ_LINES + 1, i32::MAX] {
            let err = rig.svc.read(&id, n).unwrap_err();
            assert!(err.contains("讀取行數"), "{n}: {err}");
        }
        assert_eq!(rig.runner.args().len(), before, "行數上限被拿掉時會去呼叫 get-text");
        assert_eq!(rig.svc.read(&id, 1).unwrap(), "畫面一行");
        assert_eq!(rig.svc.read(&id, MAX_READ_LINES).unwrap(), "畫面一行");
        let gets: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "get-text")).collect();
        assert_eq!(gets[0], vec!["cli", "--no-auto-start", "get-text", "--pane-id", "7", "--start-line=-1"]);
        assert!(gets[1].iter().any(|a| a == &format!("--start-line=-{MAX_READ_LINES}")));
    }

    #[test]
    fn 讀回超過長度上限會截斷() {
        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        *rig.runner.inner.screen.borrow_mut() = "字".repeat(MAX_READ_CHARS + 20);
        let text = rig.svc.read(&id, 3).unwrap();
        assert!(text.ends_with(TRUNC_MARK), "長度上限被拿掉時不會出現截斷註記");
        assert_eq!(text.chars().count(), MAX_READ_CHARS + TRUNC_MARK.chars().count());
        assert!(text.chars().filter(|c| *c == '字').count() == MAX_READ_CHARS);
        *rig.runner.inner.screen.borrow_mut() = "字".repeat(MAX_READ_CHARS);
        let exact = rig.svc.read(&id, 3).unwrap();
        assert_eq!(exact.chars().count(), MAX_READ_CHARS);
        assert!(!exact.contains("已截斷"));
    }

    fn cli_count(r: &FakeRunner) -> usize {
        r.args().iter().filter(|a| a.first().map(String::as_str) == Some("cli")).count()
    }

    #[test]
    fn 視窗程序已不在_通訊檔還在_status_不下_cli_且那一列被移除() {
        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        // 異常結束：通訊檔（假檔案系統裡）還在，程序不在了
        *rig.runner.inner.proc_dead.borrow_mut() = true;
        let before = cli_count(&rig.runner);
        let e = rig.svc.status(&id).unwrap_err();
        assert!(e.contains("已經結束"), "{e}");
        assert_eq!(cli_count(&rig.runner), before, "不對死掉的視窗下 cli（cli 連不上會自己拉起 mux-server）");
        assert!(rig.svc.list().is_empty(), "那一列被移除");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert!(v["terms"].as_array().unwrap().is_empty(), "對照表也不留");
    }

    #[test]
    fn 視窗程序編號被回收_建立時間對不上_也移除_查不到建立時間但程序在則保留() {
        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        rig.runner.inner.pid_started.borrow_mut().insert(42, vec![Some(9_999)]);
        let before = cli_count(&rig.runner);
        assert!(rig.svc.status(&id).unwrap_err().contains("已經結束"));
        assert_eq!(cli_count(&rig.runner), before);
        assert!(rig.svc.list().is_empty());

        // 程序在、只是查不到建立時間：不誤刪
        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        rig.runner.inner.pid_started.borrow_mut().insert(42, vec![None]);
        assert!(rig.svc.status(&id).is_ok());
        assert_eq!(rig.svc.list().len(), 1, "寧可保留");
    }

    #[test]
    fn 視窗是否確定結束的判斷() {
        assert!(window_gone(false, Some(1), Some(1)), "程序不在");
        assert!(window_gone(false, None, None));
        assert!(window_gone(true, Some(1), Some(2)), "編號被回收");
        assert!(!window_gone(true, Some(1), Some(1)));
        assert!(!window_gone(true, Some(1), None), "查不到現在的建立時間：不確定，保留");
        assert!(!window_gone(true, None, Some(1)), "當初沒記：不確定，保留");
    }

    #[test]
    fn 停止成功後編號移除_失敗則保留且不結束() {
        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        rig.svc.stop(&id).unwrap();
        assert!(rig.svc.list().is_empty(), "停止成功後編號要移除");
        assert!(rig.svc.confirm_send(&id, "x", false).unwrap_err().contains("沒有這個終端"));
        assert!(rig.svc.stop(&id).unwrap_err().contains("沒有這個終端"));
        assert_eq!(rig.runner.killed(), vec![42]);
        let gone: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert!(gone["terms"].as_array().unwrap().is_empty(), "停掉之後對照表也不留這筆");

        let rig = make(default_profiles(), vec![Some(1_000), Some(2_000)]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        let err = rig.svc.stop(&id).unwrap_err();
        assert!(err.contains("別的程序"), "{err}");
        assert_eq!(rig.svc.list().len(), 1, "結束被拒絕時編號要留著");
        assert_eq!(rig.svc.list()[0].id, id);
        assert!(rig.runner.killed().is_empty(), "建立時間不同不可結束");
        let kept: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(kept["terms"][0]["id"], id, "沒停成的編號要留在對照表");

        let rig = make(default_profiles(), vec![Some(1_000), None]);
        let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        rig.svc.stop(&id).unwrap();
        assert!(rig.svc.list().is_empty(), "視窗早已不在也要移除編號");
        assert!(rig.runner.killed().is_empty());
    }

    #[test]
    fn 視窗沒有窗格時不留下編號並結束剛啟動的視窗() {
        let rig = make(default_profiles(), vec![]);
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        let err = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap_err();
        assert!(err.contains("沒有可操作的窗格"), "{err}");
        assert!(rig.svc.list().is_empty());
        assert_eq!(rig.runner.killed(), vec![42]);
    }

    #[test]
    fn 隔離設定檔只在缺少時建立且不覆蓋() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("wezterm-term.lua");
        let fs = FakeFs {
            files: Rc::new(RefCell::new(HashSet::new())),
        };
        let runner = FakeRunner {
            inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())),
        };
        let mut svc = TermService::fixed(
            WezTermDir {
                gui: Some("W/wezterm-gui.exe".into()),
                cli: "W/wezterm.exe".into(),
            },
            path.clone(),
            dir.path().join("wezterm-terms.json"),
            "H".into(),
            runner,
            fs,
        );
        svc.set_hold_config(true); // 開關開著（ASN_TERM_WEZTERM=1）才帶 exit_behavior
        svc.ensure_config().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), ISOLATED_CONFIG);
        assert!(ISOLATED_CONFIG.contains("exit_behavior = \"Hold\""), "程式結束後視窗留著（設計 1.4）");
        // 舊版寫的空設定升級成新的
        std::fs::write(&path, "return {}\n").unwrap();
        svc.ensure_config().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), ISOLATED_CONFIG, "舊版的空設定要升級");
        std::fs::write(&path, "return { kept = true }\n").unwrap();
        svc.ensure_config().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "return { kept = true }\n", "已存在的隔離設定不可覆蓋");
    }

    #[test]
    fn 開關關著_隔離設定檔照_0_1_113_寫空設定_已存在的不動不升級() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("wezterm-term.lua");
        let fs = FakeFs { files: Rc::new(RefCell::new(HashSet::new())) };
        let runner = FakeRunner { inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())) };
        let svc = TermService::fixed(WezTermDir { gui: Some("W/wezterm-gui.exe".into()), cli: "W/wezterm.exe".into() }, path.clone(), dir.path().join("wezterm-terms.json"), "H".into(), runner, fs);
        svc.ensure_config().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "return {}\n", "0.1.113 寫的內容");
        svc.ensure_config().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "return {}\n", "關著不升級成 Hold");
        // #611：第 1 階段寫的 Hold 版本（一個字不差）關著時改回空設定
        std::fs::write(&path, ISOLATED_CONFIG).unwrap();
        svc.ensure_config().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "return {}\n", "是我們寫的 Hold 版本要改回");
        // 不是我們寫的（多一個字、使用者改過）一律不動
        for custom in ["return { exit_behavior = \"Hold\", font_size = 12 }\n", "return { exit_behavior = \"Hold\" }\n-- 我的", "return { exit_behavior = \"Hold\" }"] {
            std::fs::write(&path, custom).unwrap();
            svc.ensure_config().unwrap();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), custom, "不是我們寫的不動：{custom}");
        }
    }

    fn pane_of(id: u64, tab: &str, active: bool) -> wezterm::PaneInfo {
        serde_json::from_str(&format!(r#"{{"pane_id":{id},"tab_id":1,"is_active":{active},"workspace":"asn-1","tab_title":"{tab}"}}"#)).unwrap()
    }

    #[test]
    fn 認領挑窗格_死窗格不算_一活一死認到活的() {
        let panes = vec![pane_of(7, "ASN:1 小乙", true), pane_of(8, "ASN:1 小乙", false)];
        // 存的是 7，但 7 已結束：認 8
        assert_eq!(pick_pane(&panes, "1", 7, &|p| p.pane_id == 7).map(|p| p.pane_id), Some(8));
        assert_eq!(pick_pane(&panes, "1", 7, &|_| false).map(|p| p.pane_id), Some(7));
        assert!(pick_pane(&panes, "1", 7, &|_| true).is_none(), "全死＝不認領");
    }

    fn one_pane(workspace: &str, tab: &str, pane: u64, cursor_x: i64) -> String {
        format!(r#"[{{"pane_id":{pane},"tab_id":1,"is_active":true,"cursor_x":{cursor_x},"cursor_y":2,"workspace":"{workspace}","tab_title":"{tab}"}}]"#)
    }

    fn row(id: &str, profile: &str, started: &str, extra: &str) -> String {
        format!(r#"{{"id":"{id}","profile":"{profile}","pid":42,"started_ms":{started},"pane_id":7,"workspace":"asn-{id}","title":"ASN:{id}"{extra}}}"#)
    }

    fn write_store(path: &Path, next: u64, terms: &str) {
        std::fs::write(path, format!(r#"{{"version":1,"next":{next},"terms":[{terms}]}}"#)).unwrap();
    }

    fn count_cmd(r: &FakeRunner, cmd: &str) -> usize {
        r.args().iter().filter(|a| a.iter().any(|x| x == cmd)).count()
    }

    /// 真機空輸入框：行首兩格，行尾右邊線。中間空白多寡不影響判斷。
    fn real_empty_input_line() -> String {
        format!("  │ ❯{}│", " ".repeat(38))
    }

    fn real_typed_input_line() -> String {
        format!("  │ ❯ 你好{}│", " ".repeat(32))
    }

    #[test]
    fn agy_穩定停在輸入框仍是_unknown() {
        let mut rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        *rig.runner.inner.screen.borrow_mut() = format!("{}\nGrok Build  1.0.70\n", real_empty_input_line());
        rig.svc.set_status_gap(Duration::from_millis(5));
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "unknown");
        assert_eq!(st.profile, "agy");
        assert!(st.reason.contains("grok"), "{}", st.reason);
        assert!(st.cursor_x.is_none() && st.cursor_y.is_none());
        assert!(!rig.runner.args().iter().any(|a| a.iter().any(|x| x == "get-text")), "agy 不讀畫面");
        assert!(rig.runner.inner.sleeps.borrow().is_empty(), "agy 不取樣");
        assert!(rig.runner.killed().is_empty());
    }

    #[test]
    fn 兩次取樣之間只睡注入的間隔且停在輸入框才是_idle() {
        let mut rig = make(default_profiles(), vec![]);
        assert_eq!(rig.svc.status_gap, STATUS_GAP);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        // 向量：空輸入框（行首兩格、行尾右邊線）加底列「Grok Build  1.0.70」，兩次不變 → idle。
        *rig.runner.inner.screen.borrow_mut() = format!("{}\nGrok Build  1.0.70\n", real_empty_input_line());
        rig.svc.set_status_gap(Duration::from_millis(5));
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "idle");
        assert_eq!(st.profile, "grok");
        assert_eq!((st.cursor_x, st.cursor_y), (Some(1), Some(2)));
        assert!(st.reason.contains("輸入框"), "{}", st.reason);
        let gets: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "get-text")).collect();
        assert_eq!(gets.len(), 2);
        assert!(gets.iter().all(|a| a.iter().any(|x| x == &format!("--start-line=-{STATUS_LINES}"))));
        let trace = rig.runner.inner.trace.borrow().clone();
        let i = trace.iter().position(|e| e.starts_with("sleep:")).expect("兩次取樣之間要睡一次");
        assert_eq!(trace.iter().filter(|e| e.starts_with("sleep:")).count(), 1, "只睡一次：{trace:?}");
        assert_eq!(trace[i], "sleep:5");
        assert_eq!(trace[i - 2], "run:get-text");
        assert_eq!(trace[i - 1], "run:list");
        assert_eq!(trace[i + 1], "run:get-text");
        assert_eq!(trace[i + 2], "run:list");
        assert_cli_uses_socket(&rig.runner);
    }

    #[test]
    fn 畫面或游標有變化就是_busy() {
        let mut rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        rig.svc.set_status_gap(Duration::from_millis(5));
        *rig.runner.inner.screens.borrow_mut() = vec![
            format!("{}\nGrok Build  1.0.70\n", real_empty_input_line()),
            format!("{}\n正在想\nGrok Build  1.0.70\n", real_empty_input_line()),
        ];
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "busy", "文字變了仍應是 busy：{}", st.reason);
        assert!(st.reason.contains("變化"), "{}", st.reason);

        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        *rig.runner.inner.screen.borrow_mut() = "grok>\n".into();
        *rig.runner.inner.list_jsons.borrow_mut() = vec![one_pane("default", "", 7, 1), one_pane("default", "", 7, 9)];
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "busy", "游標動了、畫面沒變，不能當成閒置：{}", st.reason);
        assert_eq!((st.cursor_x, st.cursor_y), (Some(9), Some(2)));
    }

    #[test]
    fn 輸入框那一行的原樣() {
        assert!(matches!(grok_input_box("  │ ❯         │"), InputBox::Empty));
        assert!(matches!(grok_input_box("  │ ❯ …       │"), InputBox::Empty));
        assert!(matches!(grok_input_box("  │ ❯ cargo test │"), InputBox::Typing));
        assert!(matches!(grok_input_box("│ ❯ …"), InputBox::Empty));
        assert!(matches!(grok_input_box("│ ❯ /"), InputBox::Typing));
    }

    #[test]
    fn 空輸入框但含處理中標記直接是_busy() {
        let mut rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        rig.svc.set_status_gap(Duration::from_millis(5));
        // 真機處理中：輸入框仍空，右側有 [stop]，底列換成取消快捷鍵。不等第二次。
        *rig.runner.inner.screen.borrow_mut() = format!(
            "{}\nWaiting for response… 22s ⇣25.2k [stop]\nShift+Tab:mode │ Ctrl+c:cancel │ Ctrl+x:shortcuts\n",
            real_empty_input_line()
        );
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "busy", "空輸入框加上 [stop] 仍是處理中：{}", st.reason);
        assert!(st.reason.contains("處理中"), "{}", st.reason);
        assert!(st.prompt.is_none());
        assert_eq!((st.cursor_x, st.cursor_y), (Some(1), Some(2)));
        assert!(rig.runner.inner.sleeps.borrow().is_empty(), "第一次就看到處理中標記，不必再睡");
        assert_eq!(count_cmd(&rig.runner, "get-text"), 1, "不等第二次取樣");
        assert_eq!(count_cmd(&rig.runner, "send-text"), 0);

        let mut rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        rig.svc.set_status_gap(Duration::from_millis(5));
        *rig.runner.inner.screen.borrow_mut() = format!("{}\nShift+Tab:mode │ Ctrl+c:cancel │ Ctrl+x:shortcuts\n", real_empty_input_line());
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "busy", "只有 Ctrl+c:cancel 也是處理中：{}", st.reason);
        assert!(rig.runner.inner.sleeps.borrow().is_empty(), "取消快捷鍵也應立刻 busy");
        assert_eq!(count_cmd(&rig.runner, "get-text"), 1);

        let mut rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        rig.svc.set_status_gap(Duration::from_millis(5));
        *rig.runner.inner.screen.borrow_mut() = format!(
            "Do you trust the contents of this directory? (Yes, proceed y / No, quit n)\n{}\n22s [stop]\n",
            real_empty_input_line()
        );
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "waiting_user", "信任提問仍優先於處理中標記：{}", st.reason);
        assert_eq!(st.reason, "trust_dialog");
        assert!(rig.runner.inner.sleeps.borrow().is_empty(), "第一次就看到提問，不必再睡");
        assert_eq!(count_cmd(&rig.runner, "send-text"), 0);
    }

    /// pi 1.4 的信任提問（#483，照 #475 驗收時擁有者截圖的畫面）：選中那行是「→ 」，其他選項只縮排
    const PI_TRUST_SCREEN: &str = "────────────────\n\n Trust project folder?\n C:\\Users\\u\\proj\n\n This allows pi to load .pi settings and resources, install missing project\n packages, and execute project extensions.\n\n → Trust\n   Trust parent folder (C:\\Users\\u)\n   Trust (this session only)\n   Do not trust\n   Do not trust (this session only)\n\n ↑↓ navigate  enter select  escape/ctrl+c cancel\n";

    fn pi_rig() -> (Rig, String) {
        let rig = make(default_profiles(), vec![]);
        let argv: Vec<String> = vec!["pi".into()];
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &argv, &BTreeMap::new()).unwrap();
        (rig, id)
    }

    #[test]
    fn pi_的信任提問_認得是選單_列出五個選項_游標在第一個_不自動代答() {
        let (rig, id) = pi_rig();
        *rig.runner.inner.screen.borrow_mut() = PI_TRUST_SCREEN.into();
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "waiting_user", "{}", st.reason);
        let p = st.prompt.expect("附上提問");
        assert_eq!(p.kind, "menu");
        assert_eq!(
            p.options.iter().map(|o| o.label.as_str()).collect::<Vec<_>>(),
            vec!["Trust", "Trust parent folder (C:\\Users\\u)", "Trust (this session only)", "Do not trust", "Do not trust (this session only)"]
        );
        assert_eq!(count_cmd(&rig.runner, "send-text"), 0, "只看不送");
        assert!(rig.runner.inner.sleeps.borrow().is_empty(), "pi 讀一次畫面就好");
    }

    #[test]
    fn pi_的提問經確認代答_送往下與_enter_選到第三個_畫面換了就不送() {
        let (rig, id) = pi_rig();
        *rig.runner.inner.screen.borrow_mut() = PI_TRUST_SCREEN.into();
        let a = rig.svc.answer(&id, "menu", 3).unwrap();
        assert_eq!(a.keys, describe_keys(&[AnswerKey::Down, AnswerKey::Down, AnswerKey::Enter]), "選「只信任這一次」");
        *rig.runner.inner.screen.borrow_mut() = "pi  anthropic/claude-sonnet-5-5\n> \n".into();
        assert!(rig.svc.answer(&id, "menu", 3).unwrap_err().contains("不在畫面上"), "提問已經不在：不送");
    }

    #[test]
    fn 行首的箭頭只在_pi_當成選單記號_grok_畫面裡的箭頭當一般文字() {
        // asn真 審 #490：grok／agy 的輸出剛好有「→ 」開頭的行，不能被誤認成選單
        let arrows = " 變更：\n → a.rs 改了\n   b.rs 沒改\n";
        assert!(classify_prompt_for("grok", arrows).is_none(), "grok 的箭頭是一般文字");
        assert!(classify_prompt_for("agy", arrows).is_none());
        assert_eq!(classify_prompt_for("pi", PI_TRUST_SCREEN).map(|p| p.kind), Some("menu"));
        assert!(classify_prompt_for("grok", PI_TRUST_SCREEN).is_none(), "同一個畫面在 grok 的終端也不當選單");
        // 其他記號照舊：grok 的「>」選單兩邊都認得
        let gt = " Pick one\n > Yes\n   No\n";
        assert_eq!(classify_prompt_for("grok", gt).map(|p| p.kind), Some("menu"));
    }

    #[test]
    fn pi_剛開的空白與歡迎畫面_不判信任提問() {
        // #884：剛開、還沒輸出的 pi 不能被當成卡在信任框
        let blank = include_str!("../../tests/fixtures/trust-negative/pi-blank.txt");
        let welcome = include_str!("../../tests/fixtures/trust-negative/pi-welcome.txt");
        assert!(classify_prompt_for("pi", blank).is_none(), "空白畫面沒有提問");
        assert!(classify_prompt_for("pi", "").is_none());
        let p = classify_prompt_for("pi", welcome);
        assert!(p.as_ref().is_none_or(|p| p.kind != "trust_dialog" && p.kind != "menu"), "歡迎畫面不是提問：{:?}", p.map(|p| p.kind));
    }

    #[test]
    fn pi_沒有提問時說忙閒看名單_不猜() {
        let (rig, id) = pi_rig();
        *rig.runner.inner.screen.borrow_mut() = "pi  anthropic/claude-sonnet-5-5\n> \n".into();
        let st = rig.svc.status(&id).unwrap();
        assert_eq!((st.state.as_str(), st.reason.as_str()), ("unknown", PI_STATE_ELSEWHERE));
        assert!(st.prompt.is_none());
    }

    #[test]
    fn 信任提問是_waiting_user且不代答() {
        let mut rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        rig.svc.set_status_gap(Duration::from_millis(5));
        // 真機：最後一行是版本標題，提問在上面。信任提問優先於輸入框。
        *rig.runner.inner.screen.borrow_mut() = format!("Do you trust the contents of this directory? (Yes, proceed y / No, quit n)\n{}\nGrok Build  1.0.70\n", real_empty_input_line());
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "waiting_user");
        assert_eq!(st.reason, "trust_dialog");
        let p = st.prompt.expect("waiting_user 要附上提問");
        assert_eq!(p.kind, "trust_dialog");
        assert!(p.text.contains("Do you trust the contents of this directory"), "{}", p.text);
        assert!(!p.text.chars().any(|c| c.is_control()), "原文去掉控制字元");
        assert_eq!(p.options.iter().map(|o| (o.n, o.label.as_str())).collect::<Vec<_>>(), vec![(1, "Yes, proceed"), (2, "No, quit")]);
        assert_eq!(count_cmd(&rig.runner, "send-text"), 0, "信任提問不可代答，也不能送任何字");
        assert!(!rig.runner.args().iter().any(|a| a.iter().any(|x| x == "y" || x == "n")));
        assert!(rig.runner.inner.sleeps.borrow().is_empty(), "第一次就看到提問，不必再睡");

        *rig.runner.inner.screen.borrow_mut() = "Grok Build  1.0.70\n".into();
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "unknown", "沒有信任提問、也沒有輸入框時仍是 unknown");
        assert!(st.prompt.is_none());
        assert_eq!(count_cmd(&rig.runner, "send-text"), 0);

        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        *rig.runner.inner.screens.borrow_mut() = vec![
            "Grok Build  1.0.70\n".into(),
            "Do you trust the contents of this directory?\nGrok Build  1.0.70\n".into(),
        ];
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "waiting_user", "第二次才出現提問也不能當成 busy");
        assert_eq!(st.reason, "trust_dialog");
        assert_eq!(count_cmd(&rig.runner, "send-text"), 0);

        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        *rig.runner.inner.screen.borrow_mut() = "Do you trust the contents of this directory?\n".into();
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "unknown", "agy 沒有這條規則");
        assert_eq!(count_cmd(&rig.runner, "send-text"), 0);
        assert!(!rig.runner.args().iter().any(|a| a.iter().any(|x| x == "get-text")));
    }

    #[test]
    fn 使用者確認後才代送信任提問的按鍵() {
        let trust = "Do you trust the contents of this directory? (Yes, proceed y / No, quit n)\nGrok Build  1.0.70\n";
        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        *rig.runner.inner.screen.borrow_mut() = trust.into();
        let got = rig.svc.answer(&id, "trust_dialog", 1).unwrap();
        assert_eq!(got.keys, "y");
        let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
        assert_eq!(sent, vec![vec!["cli".to_string(), "--no-auto-start".into(), "send-text".into(), "--pane-id".into(), "7".into(), "--no-paste".into(), "y".into()]]);
        let trace = rig.runner.inner.trace.borrow().clone();
        assert_eq!(trace[trace.len() - 2], "run:get-text", "送出前要先讀畫面：{trace:?}");
        assert_eq!(trace[trace.len() - 1], "run:send-text");
        assert_cli_uses_socket(&rig.runner);
        let got = rig.svc.answer(&id, "trust_dialog", 2).unwrap();
        assert_eq!(got.keys, "n");
        let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
        assert_eq!(sent.last().unwrap().last().map(String::as_str), Some("n"));
        assert!(!sent.iter().any(|a| a.iter().any(|x| x == "\r")), "信任提問只送單一字，不另外送 Enter");

        *rig.runner.inner.screen.borrow_mut() = "Grok Build  1.0.70\n".into();
        let before = count_cmd(&rig.runner, "send-text");
        let err = rig.svc.answer(&id, "trust_dialog", 1).unwrap_err();
        assert!(err.contains("不在畫面"), "{err}");
        assert_eq!(count_cmd(&rig.runner, "send-text"), before, "提示不在就不可送字");

        let before = rig.runner.args().len();
        let err = rig.svc.answer(&id, "\u{1b}[A", 1).unwrap_err();
        assert!(err.contains("不認得"), "{err}");
        assert_eq!(rig.runner.args().len(), before, "控制碼字串不能當成提示種類");
        let err = rig.svc.answer(&id, "something_else", 1).unwrap_err();
        assert!(err.contains("不認得"), "{err}");
        assert_eq!(rig.runner.args().len(), before, "未知提示種類不可呼叫 WezTerm");
        let err = rig.svc.answer(&id, "unknown_prompt", 1).unwrap_err();
        assert!(err.contains("不認得"), "{err}");
        assert_eq!(rig.runner.args().len(), before, "解析不出的提問不能代答");

        *rig.runner.inner.screen.borrow_mut() = trust.into();
        let before = count_cmd(&rig.runner, "send-text");
        let err = rig.svc.answer(&id, "trust_dialog", 3).unwrap_err();
        assert!(err.contains("沒有這個選項"), "{err}");
        assert_eq!(count_cmd(&rig.runner, "send-text"), before, "編號超出選項不可送字");
        let err = rig.svc.answer(&id, "trust_dialog", 0).unwrap_err();
        assert!(err.contains("沒有這個選項"), "{err}");
        assert_eq!(count_cmd(&rig.runner, "send-text"), before);

        let before = rig.runner.args().len();
        let err = rig.svc.answer("999", "trust_dialog", 1).unwrap_err();
        assert!(err.contains("沒有這個終端"), "{err}");
        assert_eq!(rig.runner.args().len(), before, "未知編號不可送字");
    }

    #[test]
    fn 按鍵只由固定對照表產生且拒絕控制碼() {
        assert_eq!(encode_keys(&[AnswerKey::Up]).unwrap(), "\u{1b}[A");
        assert_eq!(encode_keys(&[AnswerKey::Down]).unwrap(), "\u{1b}[B");
        assert_eq!(encode_keys(&[AnswerKey::Enter]).unwrap(), "\r");
        assert_eq!(encode_keys(&[AnswerKey::Esc]).unwrap(), "\u{1b}");
        assert_eq!(encode_keys(&[AnswerKey::Char('y')]).unwrap(), "y");
        assert_eq!(encode_keys(&[AnswerKey::Char('n')]).unwrap(), "n");
        for bad in ['\u{1b}', '[', ' ', '中', '\r'] {
            let err = encode_keys(&[AnswerKey::Char(bad)]).unwrap_err();
            assert!(err.contains("英數字元"), "{bad:?} {err}");
        }
        let long = vec![AnswerKey::Down; MAX_ANSWER_KEYS + 1];
        assert!(encode_keys(&long).unwrap_err().contains("太長"));
    }

    /// grok 的閒置底部（輸入框＋版本標題）
    fn grok_idle_tail() -> String {
        format!("{}\nGrok Build  1.0.70\n", real_empty_input_line())
    }

    #[test]
    fn 畫面內容長得像提問_底下還有輸入框或狀態列_不算提問() {
        let tail = include_str!("../../tests/fixtures/term-screens/pi-idle.txt");
        for body in [
            "回覆：\n > Yes\n   No\n",
            "回覆：\n > Yes\n   No\n\n > Allow\n   Deny\n",
            "回覆：\n ● 第一點\n ○ 第二點\n",
            "紀錄：Do you trust the contents of this directory? (Yes, proceed y / No, quit n)\n",
        ] {
            let grok = format!("{body}\n{}", grok_idle_tail());
            assert!(classify_prompt_for("grok", &grok).is_none(), "grok：{body}");
            let pi = format!("{body}\n{tail}");
            assert!(classify_prompt_for("pi", &pi).is_none(), "pi：{body}");
        }
        // 信任句在回覆裡，下面還有很多行
        let long = format!("Do you trust the contents of this directory\n一\n二\n三\n四\n{}", grok_idle_tail());
        assert!(classify_prompt_for("grok", &long).is_none());
    }

    #[test]
    fn 真的提問在底部_上方有長得像選單的舊內容也認得() {
        let real = format!("舊回覆：\n > Allow\n   Deny\n\n Pick one\n > Yes\n   No\n\n enter select\n");
        let p = classify_prompt_for("grok", &real).unwrap();
        assert_eq!((p.kind, p.options.len(), p.cursor), ("menu", 2, 1));
        assert_eq!(p.options[0].label, "Yes");
        let pi = classify_prompt_for("pi", include_str!("../../tests/fixtures/term-screens/pi-trust-folder.txt")).expect("真實畫面");
        assert_eq!(pi.kind, "menu");
    }

    #[test]
    fn 選單從游標起算且步數與長度有上限() {
        let menu = "Pick one\n  Alpha\n> Beta\n  Gamma\n";
        let parsed = classify_prompt(menu).expect("兩項以上且恰好一個游標");
        assert_eq!(parsed.kind, "menu");
        assert_eq!(parsed.text, "Pick one");
        assert_eq!(parsed.cursor, 2);
        assert_eq!(parsed.options.iter().map(|o| (o.n, o.label.as_str())).collect::<Vec<_>>(), vec![(1, "Alpha"), (2, "Beta"), (3, "Gamma")]);

        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        *rig.runner.inner.screen.borrow_mut() = menu.into();
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "waiting_user");
        assert_eq!(st.reason, "menu");
        assert_eq!(count_cmd(&rig.runner, "send-text"), 0, "看出選單也不代答");
        assert!(rig.runner.inner.sleeps.borrow().is_empty(), "第一次就看到選單，不必再睡");

        let got = rig.svc.answer(&id, "menu", 3).unwrap();
        assert_eq!(got.keys, "Down×1 + Enter", "游標在第 2 項，選第 3 項只往下一格");
        let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
        assert_eq!(sent.last().unwrap().last().map(String::as_str), Some("\u{1b}[B\r"));
        assert_ne!(wezterm::flatten_line("\u{1b}[B\r"), "\u{1b}[B\r", "壓行會丟掉方向鍵，代答不能走那條");
        let got = rig.svc.answer(&id, "menu", 1).unwrap();
        assert_eq!(got.keys, "Up×1 + Enter");
        let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
        assert_eq!(sent.last().unwrap().last().map(String::as_str), Some("\u{1b}[A\r"));
        let got = rig.svc.answer(&id, "menu", 2).unwrap();
        assert_eq!(got.keys, "Enter");
        let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
        assert_eq!(sent.last().unwrap().last().map(String::as_str), Some("\r"));

        let before = count_cmd(&rig.runner, "send-text");
        let err = rig.svc.answer(&id, "menu", 4).unwrap_err();
        assert!(err.contains("沒有這個選項"), "{err}");
        assert_eq!(count_cmd(&rig.runner, "send-text"), before, "n 越界不送字");

        *rig.runner.inner.screen.borrow_mut() = "grok>\n".into();
        let err = rig.svc.answer(&id, "menu", 2).unwrap_err();
        assert!(err.contains("不在畫面"), "{err}");
        assert_eq!(count_cmd(&rig.runner, "send-text"), before, "提示消失不送字");

        let mut far = String::from("> One\n");
        for i in 2..=22 {
            far.push_str(&format!("  Item{i}\n"));
        }
        *rig.runner.inner.screen.borrow_mut() = far;
        let err = rig.svc.answer(&id, "menu", 22).unwrap_err();
        assert!(err.contains("往下"), "{err}");
        assert_eq!(count_cmd(&rig.runner, "send-text"), before, "往下超過 20 步不送字");
        let got = rig.svc.answer(&id, "menu", 21).unwrap();
        assert_eq!(got.keys, "Down×20 + Enter");

        let mut tall = String::new();
        for i in 1..33 {
            tall.push_str(&format!("  Item{i}\n"));
        }
        tall.push_str("> Last\n");
        *rig.runner.inner.screen.borrow_mut() = tall;
        let before = count_cmd(&rig.runner, "send-text");
        let err = rig.svc.answer(&id, "menu", 1).unwrap_err();
        assert!(err.contains("太長"), "{err}");
        assert_eq!(count_cmd(&rig.runner, "send-text"), before, "序列超過長度上限不送字");

        let messy = "> Alpha\n> Beta\n";
        assert_eq!(classify_prompt(messy).unwrap().kind, "unknown_prompt");
        assert!(classify_prompt(messy).unwrap().options.is_empty());
        *rig.runner.inner.screen.borrow_mut() = messy.into();
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "waiting_user");
        assert_eq!(st.prompt.unwrap().kind, "unknown_prompt");
        assert_eq!(count_cmd(&rig.runner, "send-text"), before, "解析不出也不代答");

        let bullets = "● Yes, proceed\n○ No, quit\n";
        let parsed = classify_prompt(bullets).unwrap();
        assert_eq!(parsed.kind, "menu");
        assert_eq!(parsed.cursor, 1);
        assert_eq!(parsed.options[1].label, "No, quit");
    }

    #[test]
    fn 畫面沒變但不是輸入框就是_unknown() {
        let mut rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        rig.svc.set_status_gap(Duration::from_millis(5));
        *rig.runner.inner.screen.borrow_mut() = "仍在想\n".into();
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "unknown", "畫面停住但沒有輸入框，不能猜成閒置");
        assert!(st.reason.contains("輸入框"), "{}", st.reason);
        assert_ne!(st.state, "idle");

        *rig.runner.inner.screen.borrow_mut() = format!("{}\nGrok Build  1.0.70\n", real_typed_input_line());
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "unknown", "輸入框裡有字，保守不當成閒置");
        assert!(st.reason.contains("有文字"), "{}", st.reason);
        assert_eq!(count_cmd(&rig.runner, "send-text"), 0);

        *rig.runner.inner.screen.borrow_mut() = "│ ❯ /\n".into();
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "unknown", "選單開著時輸入框是斜線，不是空框");
        assert!(st.reason.contains("有文字"), "{}", st.reason);
        assert_ne!(st.state, "idle");
    }

    #[test]
    fn 讀取失敗是_unknown且不結束() {
        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        *rig.runner.inner.fail_substr.borrow_mut() = Some("get-text".into());
        *rig.runner.inner.screen.borrow_mut() = "grok>\n".into();
        let st = rig.svc.status(&id).unwrap();
        assert_eq!(st.state, "unknown");
        assert!(st.reason.contains("無法判斷"), "{}", st.reason);
        assert!(rig.runner.inner.sleeps.borrow().is_empty(), "第一次就失敗不必再睡");
        assert!(rig.runner.killed().is_empty());
        assert_eq!(rig.svc.list()[0].id, id, "讀取失敗不影響對照表");
    }

    #[test]
    fn 改名只吃自己的編號並檢查長度與字元() {
        let rig = make(default_profiles(), vec![]);
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        let before = count_cmd(&rig.runner, "set-tab-title");
        let long = "好".repeat(61);
        for bad in ["", "   ", "a\nb", "a\tb", long.as_str()] {
            let err = rig.svc.rename(&id, bad).unwrap_err();
            assert!(err.contains("標題"), "{bad:?}: {err}");
        }
        assert_eq!(count_cmd(&rig.runner, "set-tab-title"), before, "不合法標題不可呼叫 set-tab-title");
        rig.svc.rename(&id, "  擁有者  ").unwrap();
        let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
        assert_eq!(titles.last().unwrap(), &vec!["cli".to_string(), "--no-auto-start".into(), "set-tab-title".into(), "--pane-id".into(), "7".into(), "ASN:1 擁有者".into()]);
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(v["terms"][0]["title"], "ASN:1 擁有者");
        let ok = "名".repeat(60);
        rig.svc.rename(&id, &ok).unwrap();
        let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
        assert!(titles.last().unwrap().last().unwrap().ends_with(&ok));
        assert_cli_uses_socket(&rig.runner);
    }

    #[test]
    fn 設定標題失敗就結束視窗且不留下編號() {
        let rig = make(default_profiles(), vec![]);
        *rig.runner.inner.fail_substr.borrow_mut() = Some("set-tab-title".into());
        let err = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap_err();
        assert!(err.contains("標題"), "{err}");
        assert!(rig.svc.list().is_empty());
        assert_eq!(rig.runner.killed(), vec![42], "標題沒設上就要結束剛開的視窗");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert!(v["terms"].as_array().unwrap().is_empty());
    }

    #[test]
    fn 對照表寫不了就不啟動() {
        let dir = tempfile::tempdir().unwrap();
        let canon = canonical_launch_cwd(&dir.path().to_string_lossy()).unwrap();
        let cwd = canon.to_string_lossy().into_owned();
        let config = LaunchConfig {
            profiles: default_profiles(),
            cwd_allow: vec![canon],
            max_per_hour: 6,
        };
        let blocker = dir.path().join("not-dir");
        std::fs::write(&blocker, "x").unwrap();
        let files = Rc::new(RefCell::new(HashSet::from([sock()])));
        let runner = FakeRunner {
            inner: Rc::new(fake_inner(vec![], r#"[{"pane_id":7,"tab_id":1,"is_active":true}]"#.into(), String::new())),
        };
        let view = runner.clone();
        let svc = TermService::fixed(
            WezTermDir {
                gui: Some("W/wezterm-gui.exe".into()),
                cli: "W/wezterm.exe".into(),
            },
            "cfg.lua".into(),
            blocker.join("wezterm-terms.json"),
            "H".into(),
            runner,
            FakeFs { files },
        );
        let err = svc.start("agy", &cwd, &config).unwrap_err();
        assert!(err.contains("對照表"), "{err}");
        assert!(view.args().iter().all(|a| a.first().map(|s| s.as_str() != "start").unwrap_or(true)), "對照表寫不了就不可啟動視窗");
    }

    #[test]
    fn 重啟後標記與建立時間都對才認領且沿用原編號() {
        let rig = make(default_profiles(), vec![Some(1_000), Some(2_000)]);
        let pane7 = one_pane("asn-4", "ASN:4 舊名", 7, 1);
        let pane99 = one_pane("asn-99", "ASN:99", 99, 0);
        let body7 = pane7.trim_start_matches('[').trim_end_matches(']');
        let body99 = pane99.trim_start_matches('[').trim_end_matches(']');
        *rig.runner.inner.list_json.borrow_mut() = format!("[{body7},{body99}]");
        write_store(&rig.store, 7, &row("4", "grok", "1000", r#","cwd":"D:/proj""#));
        rig.svc.reclaim().unwrap();
        let listed = rig.svc.list();
        assert_eq!(listed.len(), 1, "檔案沒有的窗格不可認領");
        assert_eq!(listed[0].id, "4");
        assert_eq!(listed[0].profile, "grok");
        assert_eq!(listed[0].pid, 42);
        assert_eq!(listed[0].started_ms, Some(1_000));
        assert_eq!(listed[0].cwd, "D:/proj", "認領沿用開啟時記下的資料夾");
        assert!(rig.runner.killed().is_empty(), "認領不結束視窗");
        assert_cli_uses_socket(&rig.runner);
        assert_eq!(rig.svc.read("4", 1).unwrap(), "畫面一行");
        let gets: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "get-text")).collect();
        assert!(gets[0].iter().any(|a| a == "7"), "要沿用對上的窗格");
        assert!(gets.iter().all(|a| !a.iter().any(|x| x == "99")));
        let err = rig.svc.stop("4").unwrap_err();
        assert!(err.contains("別的程序"), "{err}");
        assert!(rig.runner.killed().is_empty(), "認領回來的視窗關閉仍要核對建立時間");
        assert_eq!(rig.svc.list().len(), 1);

        let rig = make(default_profiles(), vec![]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-4", "ASN:4", 7, 1);
        write_store(&rig.store, 7, &row("4", "agy", "1000", ""));
        rig.svc.reclaim().unwrap();
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        assert_eq!(id, "8", "編號要從對照表的 next 接著編，不可重複");
    }

    #[test]
    fn 經_pi_開在自帶終端_只帶給的環境_記成_pi_也列進自己開的_gui() {
        let rig = make(default_profiles(), vec![]);
        let env: BTreeMap<String, String> = [("ASN_PI_NAME".to_string(), "小皮".to_string()), ("PATH".to_string(), "C:/bin".to_string())].into();
        let argv: Vec<String> = ["pi", "-e", "ext.ts", "--model", "MiniMax-M3"].iter().map(|s| s.to_string()).collect();
        let (id, gui) = rig.svc.start_pi(Path::new(&rig.cwd), &argv, &env).unwrap();
        assert_eq!(gui, 42);
        let listed = rig.svc.list();
        assert_eq!((listed[0].id.as_str(), listed[0].profile.as_str()), (id.as_str(), "pi"));
        assert_eq!(rig.svc.own_gui_pids(), vec![42], "ASN 自己開的：切前後景認得它");
        let calls = rig.runner.inner.calls.borrow();
        let (args, got_env) = calls.iter().find(|(a, _)| a.first().map(String::as_str) == Some("start")).expect("有開視窗");
        assert!(args.ends_with(&argv), "指令與參數原樣交給 WezTerm：{args:?}");
        assert!(args.windows(2).any(|w| w[0] == "--workspace" && w[1] == format!("asn-{id}")));
        assert_eq!(got_env.get("ASN_PI_NAME").map(String::as_str), Some("小皮"));
        assert_eq!(got_env.get("WEZTERM_CONFIG_FILE").map(String::as_str), Some("cfg.lua"), "照樣用隔離的設定檔");
        assert_eq!(got_env.len(), 3, "只帶給的環境（另加隔離設定檔），不繼承 ASN 自己的：{got_env:?}");
    }

    fn claude_spec(sid: Option<&str>) -> super::super::win_term::WinSpec {
        let mut args: Vec<String> = vec!["-n".into(), "小乙".into()];
        if let Some(s) = sid {
            args.extend(["--resume".to_string(), s.to_string()]);
        }
        let env: BTreeMap<String, String> = [("PATH".to_string(), "C:/bin".to_string())].into();
        super::super::win_term::spec_for("小乙", "C:/bin/claude.exe", &args, false, env)
    }

    #[test]
    fn 上一版的隔離設定_開關開著升級成新版_關著改回空設定_改過的不動() {
        for (hold, want) in [(true, ISOLATED_CONFIG), (false, LEGACY_CONFIG)] {
            let d = tempfile::tempdir().unwrap();
            let path = d.path().join("wezterm-term.lua");
            std::fs::write(&path, PREV_ISOLATED_CONFIG).unwrap();
            let runner = FakeRunner { inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())) };   // 只寫設定檔，不需要真的程序
            let mut svc = TermService::fixed(wezterm::WezTermDir { gui: Some("g".into()), cli: "c".into() }, path.clone(), d.path().join("t.json"), d.path().into(), runner, wezterm::RealFs);
            svc.set_hold_config(hold);
            svc.ensure_config().unwrap();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), want);
            let mine = "return { exit_behavior = \"Hold\", font_size = 12 }\n";
            std::fs::write(&path, mine).unwrap();
            svc.ensure_config().unwrap();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), mine, "使用者改過的不動");
        }
        assert!(ISOLATED_CONFIG.contains("window_close_confirmation = \"NeverPrompt\"") && ISOLATED_CONFIG.contains("exit_behavior_messaging = \"None\""));
    }

    #[test]
    fn 隔離設定與備援設定都關掉設定檔自動重讀_避免監看一直留下控制代碼() {
        let want = "automatically_reload_config = false";
        assert!(ISOLATED_CONFIG.contains(want), "#2427：設定檔資料夾的 log 一直在寫，自動重讀監看會一直留下控制代碼");
        assert!(with_webgpu(ISOLATED_CONFIG).contains(want), "#2427：備援設定也要關掉自動重讀");
    }

    #[test]
    fn 零點二一零五以前的隔離設定_開關開著升級成新版_關著改回空設定() {
        for (hold, want) in [(true, ISOLATED_CONFIG), (false, LEGACY_CONFIG)] {
            let d = tempfile::tempdir().unwrap();
            let path = d.path().join("wezterm-term.lua");
            std::fs::write(&path, PREV2_ISOLATED_CONFIG).unwrap();
            let runner = FakeRunner { inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())) };
            let mut svc = TermService::fixed(wezterm::WezTermDir { gui: Some("g".into()), cli: "c".into() }, path.clone(), d.path().join("t.json"), d.path().into(), runner, wezterm::RealFs);
            svc.set_hold_config(hold);
            svc.ensure_config().unwrap();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), want, "hold_config={hold}");
        }
    }

    #[test]
    fn 零點二一零五以前的隔離設定多一個鍵_視為使用者改過_不覆蓋() {
        let mine = "return { exit_behavior = \"Hold\", exit_behavior_messaging = \"None\", window_close_confirmation = \"NeverPrompt\", font_size = 12 }\n";
        for hold in [true, false] {
            let d = tempfile::tempdir().unwrap();
            let path = d.path().join("wezterm-term.lua");
            std::fs::write(&path, mine).unwrap();
            let runner = FakeRunner { inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())) };
            let mut svc = TermService::fixed(wezterm::WezTermDir { gui: Some("g".into()), cli: "c".into() }, path.clone(), d.path().join("t.json"), d.path().into(), runner, wezterm::RealFs);
            svc.set_hold_config(hold);
            svc.ensure_config().unwrap();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), mine, "使用者改過的不動，hold_config={hold}");
        }
    }

    #[test]
    fn 開窗點開的_claude_視窗_對照表寫入_kind_與_session_id_參數原樣() {
        let rig = make(default_profiles(), vec![]);
        let spec = claude_spec(Some("sid-123"));
        let (id, gui) = rig.svc.start_window(Path::new(&rig.cwd), &spec).unwrap();
        assert_eq!(gui, 42);
        let text = std::fs::read_to_string(&rig.store).unwrap();
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        let row = &v["terms"][0];
        assert_eq!(row["id"], serde_json::json!(id));
        assert_eq!(row["kind"], "claude");
        assert_eq!(row["session_id"], "sid-123");
        assert_eq!(row["profile"], "claude");
        assert_eq!(row["started_ms"], 1000, "GUI 的建立時間照樣記下");
        assert_eq!(row["title"], format!("ASN:{id} 小乙"), "分頁標題是 ASN:編號 接名字");
        let calls = rig.runner.inner.calls.borrow();
        let (args, env) = calls.iter().find(|(a, _)| a.first().map(String::as_str) == Some("start")).expect("有開視窗");
        // 夥伴視窗包一層 PowerShell（同 mux）：指令與參數都在包裝腳本裡
        let enc = &args[args.iter().position(|a| a == "-EncodedCommand").expect("有包裝") + 1];
        let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, enc).unwrap();
        let wide: Vec<u16> = bytes.chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        let script = String::from_utf16(&wide).unwrap();
        assert!(script.contains(&spec.argv[0]), "{script}");
        assert!(script.contains("sid-123"), "{script}");
        assert!(row["exit_nonce"].as_str().is_some_and(|n| script.contains(&format!("[asn-exit {n} "))), "對照表記的暗號跟腳本一致：{row}");
        assert_eq!(env.get("PATH").map(String::as_str), Some("C:/bin"));
        assert_eq!(env.len(), 2, "只帶給的環境（另加隔離設定檔）：{env:?}");
        drop(calls);
        // 新對話（參數沒有對話編號）：不寫 session_id
        let (_, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert!(v["terms"][1].get("session_id").is_none());
    }

    /// 一開就結束（自帶終端、非共用服務那條路徑）：同樣回「程式自己結束」，不套「沒能登記視窗」那句；原文進 log、畫面不放
    #[test]
    fn 開窗點_夥伴一開就結束_回exited_畫面白話_原文進log() {
        use super::super::win_term::WinOpenError;
        TEST_NONCE.with(|n| *n.borrow_mut() = Some("n0nce".to_string()));
        let rig = make(default_profiles(), vec![Some(1_000), Some(1_000)]);
        *rig.runner.inner.screen.borrow_mut() = "ERROR: No saved session found with ID 測試名. Run `codex resume` without an ID to choose from existing sessions.\n\n[ASN] 程式已結束（結束碼 1）\n[asn-exit n0nce 1]\n".into();
        TEST_LOG.with(|l| l.borrow_mut().clear());
        let e = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap_err();
        let WinOpenError::Exited(m) = e else { panic!("應該是 Exited（程式自己結束），不是登記失敗：{e:?}") };
        assert!(m.starts_with("小乙 一開就結束了（結束碼 1），沒有開起來。詳細原因已記在紀錄裡，請再試一次；還是不行請把紀錄交給維護的人。"), "{m}");
        assert!(!m.contains("沒能登記") && !m.contains("ERROR") && !m.contains("asn-exit"), "{m}");
        let log = TEST_LOG.with(|l| l.borrow().join("\n"));
        assert!(log.contains("ERROR: No saved session found with ID 測試名."), "原文進 log：{log}");
        assert!(!log.contains("n0nce"), "暗號不進 log：{log}");
        assert!(!std::fs::read_to_string(&rig.store).unwrap_or_default().contains("n0nce"), "沒有留下對照表的列");
    }

    #[test]
    fn 舊對照表沒有_kind_與_session_id_照樣讀得進來() {
        let rig = make(default_profiles(), vec![Some(1_000)]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-5", "ASN:5", 7, 1);
        write_store(&rig.store, 5, &row("5", "pi", "1000", ""));
        rig.svc.reclaim().unwrap();
        assert_eq!(rig.svc.list().len(), 1, "舊檔的 pi 照舊認回來、列在終端面板");
        let text = std::fs::read_to_string(&rig.store).unwrap();
        assert!(!text.contains("\"kind\"") && !text.contains("session_id"), "終端面板開的不多寫新欄位：{text}");
    }

    #[test]
    fn 夥伴視窗算_asn_開的_但不進終端面板_也不能讀畫面送字改名() {
        let rig = make(default_profiles(), vec![]);
        let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("s1"))).unwrap();
        assert_eq!(rig.svc.own_gui_pids(), vec![42], "切前景／背景認得它");
        assert_eq!(rig.svc.own_gui_windows(), vec![(42, 1000)], "判斷 ASN 開的：GUI 與建立時間");
        assert!(rig.svc.list().is_empty(), "這一階段不列進終端面板");
        let before = rig.runner.args().len();
        assert!(rig.svc.read(&id, 10).is_err());
        assert!(rig.svc.confirm_send(&id, "x", true).is_err());
        assert!(rig.svc.status(&id).is_err());
        assert!(rig.svc.rename(&id, "改").is_err());
        assert!(rig.svc.stop(&id).is_err(), "也不能從終端面板關");
        assert_eq!(rig.runner.args().len(), before, "拒絕時不下任何 cli");
        assert!(rig.runner.killed().is_empty());
    }

    fn count_starts(r: &FakeRunner) -> usize {
        r.args().iter().filter(|a| a.first().map(String::as_str) == Some("start")).count()
    }

    #[test]
    fn 開窗點_還沒啟動就失敗是_not_started_可以走退路() {
        use super::super::win_term::WinOpenError;
        // 找不到 WezTerm
        let dir = tempfile::tempdir().unwrap();
        let fs = FakeFs { files: Rc::new(RefCell::new(HashSet::new())) };
        let runner = FakeRunner { inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())) };
        let svc = TermService::without_wezterm(dir.path().join("wezterm-terms.json"), "H".into(), runner.clone(), fs);
        assert!(matches!(svc.start_window(dir.path(), &claude_spec(None)), Err(WinOpenError::NotStarted(_))));
        // 執行檔起不來
        let rig = make(default_profiles(), vec![]);
        *rig.runner.inner.spawn_fail.borrow_mut() = true;
        assert!(matches!(rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)), Err(WinOpenError::NotStarted(_))));
        // 資料夾不存在
        assert!(matches!(rig.svc.start_window(Path::new("Z:/ASN-不存在-xyz"), &claude_spec(None)), Err(WinOpenError::NotStarted(_))));
        assert!(rig.runner.killed().is_empty());
    }

    #[test]
    fn 開窗點_已啟動之後各步驟失敗是_started_不走退路_只開過一次() {
        use super::super::win_term::WinOpenError;
        // 設不了標題，而且收不掉（建立時間不符）
        let rig = make(default_profiles(), vec![Some(1_000), Some(2_000)]);
        *rig.runner.inner.fail_substr.borrow_mut() = Some("set-tab-title".into());
        let e = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("s1"))).unwrap_err();
        assert!(matches!(&e, WinOpenError::Started(m) if m.contains("無法設定終端標題") && m.contains("結束剛啟動的視窗也失敗")), "{e:?}");
        assert!(rig.runner.killed().is_empty(), "建立時間不符就不結束");
        assert_eq!(count_starts(&rig.runner), 1);
        assert!(rig.svc.own_gui_pids().is_empty());
        // 讀不到窗格
        let rig = make(default_profiles(), vec![]);
        *rig.runner.inner.fail_substr.borrow_mut() = Some("list".into());
        assert!(matches!(rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)), Err(WinOpenError::Started(_))));
        assert_eq!(rig.runner.killed(), vec![42], "建立時間相符的才結束");
        // 視窗裡沒有窗格
        let rig = make(default_profiles(), vec![]);
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        assert!(matches!(rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)), Err(WinOpenError::Started(_))));
        assert_eq!(count_starts(&rig.runner), 1);
    }

    #[test]
    fn 開窗點_已啟動之後對照表寫不進去也是_started() {
        use super::super::win_term::WinOpenError;
        let rig = make(default_profiles(), vec![]);
        // 編號配好之後才把對照表檔換成資料夾：開視窗後的寫入會失敗
        let svc = &rig.svc;
        let store = rig.store.clone();
        *rig.runner.inner.on_list.borrow_mut() = Some(Box::new(move || {
            let _ = std::fs::remove_file(&store);
            let _ = std::fs::create_dir_all(store.join("擋住"));
        }));
        let e = svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap_err();
        assert!(matches!(&e, WinOpenError::Started(m) if m.contains("對照表寫入失敗")), "{e:?}");
        assert_eq!(count_starts(&rig.runner), 1);
    }

    /// 建不起視窗的組合：log 寫那句、sock 一開始不存在、GUI 每次啟動後都量得到建立時間、之後量不到（已退出）。設定檔放在暫存資料夾
    fn no_window_rig(started: Vec<Option<u64>>) -> (Rig, PathBuf, TermService<FakeRunner, FakeFs>) {
        let rig = make(default_profiles(), vec![]);
        rig.files.borrow_mut().remove(&sock());
        LOG_TEXTS.with(|m| m.borrow_mut().insert(PathBuf::from("H/.local/share/wezterm/wezterm-gui.exe-log-42.txt"), "ERROR  Failed to create window: The OpenGL implementation is too old
".into()));
        rig.runner.inner.pid_started.borrow_mut().insert(42, started);
        let cfg = rig._dir.path().join("cfg.lua");
        let mut svc = TermService::fixed(
            WezTermDir { gui: Some("W/wezterm-gui.exe".into()), cli: "W/wezterm.exe".into() },
            cfg.clone(),
            rig.store.clone(),
            rig.home.clone(),
            rig.runner.clone(),
            FakeFs { files: rig.files.clone() },
        );
        svc.set_hold_config(true);
        (rig, cfg, svc)
    }

    #[test]
    fn 建不起視窗_換_webgpu_備援設定再開一次_第二次成功就用它() {
        let (rig, cfg, svc) = no_window_rig(vec![Some(1_000), None, Some(1_000)]);
        let files = rig.files.clone();
        *rig.runner.inner.on_spawn.borrow_mut() = Some(Box::new(move |n| {
            if n == 2 {
                files.borrow_mut().insert(sock());
            }
        }));
        let (_, gui) = svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
        assert_eq!(gui, 42);
        assert_eq!(count_starts(&rig.runner), 2, "第一次建不起視窗、第二次換設定");
        let cfgs: Vec<String> = rig.runner.inner.calls.borrow().iter().filter(|(a, _)| a.first().map(|s| s == "start").unwrap_or(false)).map(|(_, e)| e.get("WEZTERM_CONFIG_FILE").cloned().unwrap_or_default()).collect();
        assert_eq!(cfgs[0], cfg.to_string_lossy());
        let alt = cfg.with_file_name("cfg-webgpu.lua");
        assert_eq!(cfgs[1], alt.to_string_lossy(), "第二次用備援設定檔");
        assert_eq!(std::fs::read_to_string(&alt).unwrap(), with_webgpu(ISOLATED_CONFIG));
        assert!(!cfg.exists(), "使用者那份（主設定）不被這條路徑碰");
        assert!(rig.runner.killed().is_empty(), "退出的程序不再結束");
    }

    #[test]
    fn 通訊檔先出現_之後才崩潰_也換_webgpu_備援再開一次() {
        // 工作機實測（#595）：GUI 先建好通訊檔、之後才報 OpenGL 建不起視窗而退出
        wezterm::OBSERVE_TICKS.with(|c| c.set(wezterm::full_observe_ticks()));
        let mut started = vec![Some(1_000), Some(1_000), None]; // 第一次：剛開、第一次核對還在、第二次已退出
        started.push(Some(1_000)); // 第二次：剛開
        started.extend(vec![Some(1_000); 10]); // 活過整段觀察
        let (rig, cfg, svc) = no_window_rig(started);
        let files = rig.files.clone();
        *rig.runner.inner.on_spawn.borrow_mut() = Some(Box::new(move |_| {
            files.borrow_mut().insert(sock());
        }));
        let (_, gui) = svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
        assert_eq!(gui, 42);
        assert_eq!(count_starts(&rig.runner), 2);
        assert!(cfg.with_file_name("cfg-webgpu.lua").exists(), "第二次用備援設定檔");
    }

    #[test]
    fn 備援設定從隔離設定產生_只多一個_front_end() {
        assert_eq!(with_webgpu(ISOLATED_CONFIG), "return { automatically_reload_config = false, exit_behavior = \"Hold\", exit_behavior_messaging = \"None\", window_close_confirmation = \"NeverPrompt\", front_end = \"WebGpu\" }\n");
        assert_eq!(with_webgpu(LEGACY_CONFIG), "return { front_end = \"WebGpu\" }\n");
        // 隔離設定以後加了別的項目，備援設定要一起有（拿掉 front_end 就等於原本那份）
        let future = "return { exit_behavior = \"Hold\", enable_tab_bar = false }\n";
        assert_eq!(with_webgpu(future).replace(", front_end = \"WebGpu\"", ""), future);
    }

    #[test]
    fn 建不起視窗_備援也不行_是_not_started_可以退到原生主控台() {
        use super::super::win_term::WinOpenError;
        let (rig, _, svc) = no_window_rig(vec![Some(1_000), None, Some(1_000), None]);
        let e = svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap_err();
        assert!(matches!(&e, WinOpenError::NotStarted(m) if m == wezterm::NO_WINDOW_MSG), "{e:?}");
        assert_eq!(count_starts(&rig.runner), 2, "最多重試一次，不無限重開");
        assert!(rig.svc.own_gui_pids().is_empty() && svc.own_gui_pids().is_empty() && svc.list().is_empty(), "沒有登記任何視窗");
    }

    #[test]
    fn 開窗點只收_claude_與_window_資料夾要存在() {
        let rig = make(default_profiles(), vec![]);
        let mut bad = claude_spec(None);
        bad.kind = "agy";
        assert!(rig.svc.start_window(Path::new(&rig.cwd), &bad).is_err());
        assert!(matches!(rig.svc.start_window(Path::new("Z:/ASN-不存在-xyz"), &claude_spec(None)), Err(super::super::win_term::WinOpenError::NotStarted(m)) if m.contains("不存在")));
        let mut empty = claude_spec(None);
        empty.argv.clear();
        assert!(rig.svc.start_window(Path::new(&rig.cwd), &empty).is_err());
        assert!(rig.runner.args().iter().all(|a| a.first().map(String::as_str) != Some("start")), "沒通過就不開視窗");
    }

    #[test]
    fn 收掉夥伴視窗_建立時間相符才關_不符就不動且留在表上_不認得的不關() {
        // 相符：關掉、從表上拿掉
        let rig = make(default_profiles(), vec![Some(1_000), Some(1_000)]);
        rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("s1"))).unwrap();
        rig.svc.stop_gui(42).unwrap();
        assert_eq!(rig.runner.killed(), vec![42]);
        assert!(rig.svc.own_gui_pids().is_empty());
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert!(v["terms"].as_array().unwrap().is_empty(), "對照表也拿掉");
        // 不符：編號已經是別的程序，不關、留在表上
        let rig = make(default_profiles(), vec![Some(1_000), Some(2_000)]);
        rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("s1"))).unwrap();
        assert!(rig.svc.stop_gui(42).unwrap_err().contains("別的程序"));
        assert!(rig.runner.killed().is_empty(), "建立時間不符絕不能關");
        assert_eq!(rig.svc.own_gui_pids(), vec![42]);
        // 不認得的 GUI
        assert!(rig.svc.stop_gui(77).is_err());
        assert!(rig.runner.killed().is_empty());
    }

    #[test]
    fn asn_重開後_claude_視窗_對得上就認回來_帶回_kind_與_session_id() {
        let mut rig = make(default_profiles(), vec![Some(1_000)]);
        rig.svc.set_hold_config(true); // 開關開著才認領夥伴視窗的列
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-6", "ASN:6 小乙", 7, 1);
        write_store(&rig.store, 6, &row("6", "claude", "1000", r#","kind":"claude","session_id":"s9""#));
        rig.svc.reclaim().unwrap();
        assert_eq!(rig.svc.own_gui_windows(), vec![(42, 1000)], "認回來的照樣算 ASN 開的");
        assert!(rig.svc.list().is_empty(), "認回來也不進終端面板");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!((v["terms"][0]["kind"].as_str(), v["terms"][0]["session_id"].as_str()), (Some("claude"), Some("s9")));
        // 建立時間對不上：不認、不關
        let mut rig = make(default_profiles(), vec![Some(2_000)]);
        rig.svc.set_hold_config(true);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-6", "ASN:6", 7, 1);
        write_store(&rig.store, 6, &row("6", "claude", "1000", r#","kind":"claude""#));
        rig.svc.reclaim().unwrap();
        assert!(rig.svc.own_gui_windows().is_empty());
        assert!(rig.runner.killed().is_empty());
    }

    #[test]
    fn 開關關著_夥伴視窗的列不認領_留在檔案裡_不下_cli_pi_的列照舊認() {
        let rig = make(default_profiles(), vec![Some(1_000), Some(1_000)]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-6", "ASN:6 小乙", 7, 1);
        let claude = row("5", "claude", "1000", r#","kind":"claude","session_id":"s9""#);
        write_store(&rig.store, 7, &format!("{claude},{}", row("6", "pi", "1000", "")));
        rig.svc.reclaim().unwrap();
        assert_eq!(rig.svc.own_gui_windows().len(), 1, "只有 pi 的列被認回，claude 列不認領");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        let ids: Vec<&str> = v["terms"].as_array().unwrap().iter().filter_map(|t| t["id"].as_str()).collect();
        assert!(ids.contains(&"5"), "claude 列 parked＝留在檔案裡：{ids:?}");
        assert_eq!(rig.svc.list().len(), 1, "pi 的列照舊認回來（0.1.113 的行為）");
        assert!(rig.runner.killed().is_empty());
    }

    fn list_calls(r: &FakeRunner) -> usize {
        r.inner.calls.borrow().iter().filter(|(a, _)| a.iter().any(|x| x == "list")).count()
    }

    /// 兩個窗格的清單（編號 7 是 asn-5、8 是 asn-6）
    fn two_panes() -> String {
        format!("[{},{}]", &one_pane("asn-5", "ASN:5", 7, 1)[1..one_pane("asn-5", "ASN:5", 7, 1).len() - 1], &one_pane("asn-6", "ASN:6", 8, 1)[1..one_pane("asn-6", "ASN:6", 8, 1).len() - 1])
    }

    #[test]
    fn 重開認領_同一個通訊檔的多列只讀一次清單_結果跟逐列讀一樣() {
        let rig = make(default_profiles(), vec![Some(1_000), Some(1_000)]);
        *rig.runner.inner.list_json.borrow_mut() = two_panes();
        let r5 = row("5", "pi", "1000", "");
        let r6 = row("6", "pi", "1000", "").replace(r#""pane_id":7"#, r#""pane_id":8"#);
        write_store(&rig.store, 7, &format!("{r5},{r6}"));
        rig.svc.reclaim().unwrap();
        assert_eq!(list_calls(&rig.runner), 1, "兩列同一個通訊檔：只下一次 list");
        let mut ids: Vec<String> = rig.svc.list().iter().map(|t| t.id.clone()).collect();
        ids.sort();
        assert_eq!(ids, vec!["5".to_string(), "6".to_string()], "兩列都認回來");
    }

    #[test]
    fn 重開認領_不同通訊檔各讀一次() {
        let rig = make(default_profiles(), vec![Some(1_000), Some(1_000)]);
        rig.files.borrow_mut().insert(wezterm::sock_path(Path::new("H"), 43));
        *rig.runner.inner.list_json.borrow_mut() = two_panes();
        let r5 = row("5", "pi", "1000", "");
        let r6 = row("6", "pi", "1000", "").replace(r#""pane_id":7"#, r#""pane_id":8"#).replace(r#""pid":42"#, r#""pid":43"#);
        write_store(&rig.store, 7, &format!("{r5},{r6}"));
        rig.svc.reclaim().unwrap();
        assert_eq!(list_calls(&rig.runner), 2, "兩個通訊檔各一次");
        assert_eq!(rig.svc.list().len(), 2);
    }

    #[test]
    fn 重開認領_讀清單失敗_同檔的列都留著_只下一次() {
        let rig = make(default_profiles(), vec![Some(1_000), Some(1_000)]);
        *rig.runner.inner.fail_substr.borrow_mut() = Some("list".into());
        let r5 = row("5", "pi", "1000", "");
        let r6 = row("6", "pi", "1000", "").replace(r#""pane_id":7"#, r#""pane_id":8"#);
        write_store(&rig.store, 7, &format!("{r5},{r6}"));
        rig.svc.reclaim().unwrap();
        assert_eq!(list_calls(&rig.runner), 1);
        assert!(rig.svc.list().is_empty());
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(v["terms"].as_array().unwrap().len(), 2, "兩列都 parked 留在檔案裡");
    }

    #[test]
    fn 背景夥伴人數_查詢間隔是_300_秒() {
        assert_eq!(BACKGROUND_PARTNER_POLL_SECS, 300);
        let src = include_str!("term.rs");
        let f = src.split("pub fn start_background_partner_watch").nth(1).unwrap().split("\npub fn ").next().unwrap();
        assert!(f.contains("from_secs(BACKGROUND_PARTNER_POLL_SECS)") && !f.contains("from_secs(60)"), "間隔要用常數、不是寫死的 60 秒");
        assert!(f.contains("n == BG_NONE") && f.contains("return;"), "沒有夥伴就停止的行為要留著");
    }

    #[test]
    fn 經_pi_只開得了_pi_資料夾要存在() {
        let rig = make(default_profiles(), vec![]);
        let env = BTreeMap::new();
        let not_pi: Vec<String> = ["cmd.exe", "/c", "echo"].iter().map(|s| s.to_string()).collect();
        assert!(rig.svc.start_pi(Path::new(&rig.cwd), &not_pi, &env).unwrap_err().contains("不是 pi"));
        assert!(rig.svc.start_pi(Path::new(&rig.cwd), &[], &env).is_err());
        let pi: Vec<String> = vec!["pi".into()];
        assert!(rig.svc.start_pi(Path::new("Z:/ASN-不存在-xyz"), &pi, &env).unwrap_err().contains("不存在"));
        assert!(rig.svc.list().is_empty());
        assert!(rig.runner.args().iter().all(|a| a.first().map(String::as_str) != Some("start")), "沒通過就不開視窗");
    }

    #[test]
    fn asn_重開後_pi_的自帶終端_對得上就認回來_對不上就不認也不關() {
        // 認回來：標記與建立時間都對
        let rig = make(default_profiles(), vec![Some(1_000)]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-5", "ASN:5", 7, 1);
        write_store(&rig.store, 5, &row("5", "pi", "1000", r#","cwd":"D:/proj""#));
        rig.svc.reclaim().unwrap();
        let listed = rig.svc.list();
        assert_eq!((listed.len(), listed[0].profile.as_str()), (1, "pi"));
        assert_eq!(rig.svc.own_gui_pids(), vec![42], "認回來的照樣能切前後景");
        // 認不回來：建立時間對不上（程序編號可能已經是別人的）
        let rig = make(default_profiles(), vec![Some(2_000)]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-5", "ASN:5", 7, 1);
        write_store(&rig.store, 5, &row("5", "pi", "1000", ""));
        rig.svc.reclaim().unwrap();
        assert!(rig.svc.list().is_empty());
        assert!(rig.svc.own_gui_pids().is_empty(), "認不回來就不算 ASN 開的：不能切（照實說），也不當成使用者的去動它");
        assert!(rig.runner.killed().is_empty(), "也不能因此關掉它");
    }

    #[test]
    fn 建立時間不同或程序已不在就不認領且不結束() {
        let rig = make(default_profiles(), vec![Some(2_000), Some(2_000)]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1", 7, 1);
        write_store(&rig.store, 1, &row("1", "grok", "1000", ""));
        rig.svc.reclaim().unwrap();
        assert!(rig.svc.list().is_empty(), "建立時間不同不可認領");
        assert!(rig.runner.killed().is_empty(), "建立時間不同不可結束");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert!(v["terms"].as_array().unwrap().is_empty(), "對不上的紀錄要從對照表拿掉，避免以後指到別人的程序");

        let rig = make(default_profiles(), vec![None]);
        *rig.runner.inner.proc_dead.borrow_mut() = true; // 程序確定已結束（查不到建立時間、而且不在了）才算不在
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1", 7, 1);
        write_store(&rig.store, 1, &row("1", "agy", "1000", ""));
        rig.svc.reclaim().unwrap();
        assert!(rig.svc.list().is_empty());
        assert!(rig.runner.killed().is_empty(), "程序已經不在也不可結束");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert!(v["terms"].as_array().unwrap().is_empty());
    }

    #[test]
    fn 通訊檔不見就不認領且不執行_cli() {
        let src = include_str!("term_reclaim.rs");
        let head = src.split("fn reclaim_row(").nth(1).unwrap().split("\n/// 啟動後在背景").next().unwrap();
        let exists_at = head.find("self.fs.exists(&sock)").expect("認領要先看通訊檔");
        let list_at = head.find(".list(&sock)").expect("認領要 list");
        assert!(exists_at < list_at, "要先確認通訊檔再 list");

        let rig = make(default_profiles(), vec![]);
        assert!(rig.files.borrow_mut().remove(&sock()));
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1", 7, 1);
        write_store(&rig.store, 3, &row("1", "grok", "1000", ""));
        rig.svc.reclaim().unwrap();
        assert!(rig.svc.list().is_empty(), "通訊檔不在不可放進對照表");
        assert!(rig.runner.args().is_empty(), "通訊檔不在不可執行 cli");
        assert!(rig.runner.killed().is_empty());
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(v["terms"][0]["id"], "1", "這次看不到就留著，下次再試");
        assert_eq!(v["next"], 3);
    }

    #[test]
    fn 辨識不出來的一律不認領也不結束() {
        let rig = make(default_profiles(), vec![]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-3", "ASN:3", 7, 1);
        write_store(&rig.store, 3, &row("3", "claude", "1000", r#","sock":"/tmp/not-ours""#));
        rig.svc.reclaim().unwrap();
        assert!(rig.svc.list().iter().all(|s| s.profile != "claude"));
        assert!(rig.svc.list().is_empty());
        assert!(rig.runner.args().is_empty(), "非白名單不可執行 cli");
        assert!(rig.runner.killed().is_empty());

        let rig = make(default_profiles(), vec![]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("default", "ASN:12", 7, 1);
        write_store(&rig.store, 1, &row("1", "agy", "1000", ""));
        rig.svc.reclaim().unwrap();
        assert!(rig.svc.list().is_empty(), "ASN:12 不是 ASN:1");
        assert!(rig.runner.killed().is_empty());

        let rig = make(default_profiles(), vec![]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("default", "ASN:1foo", 7, 1);
        write_store(&rig.store, 1, &row("1", "agy", "1000", ""));
        rig.svc.reclaim().unwrap();
        assert!(rig.svc.list().is_empty(), "ASN:1foo 不是 ASN:1");
        assert!(rig.runner.killed().is_empty());

        let rig = make(default_profiles(), vec![]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("default", "cmd.exe", 7, 1);
        write_store(&rig.store, 1, &row("1", "grok", "1000", ""));
        rig.svc.reclaim().unwrap();
        assert!(rig.svc.list().is_empty(), "workspace 與分頁標題都不是我們的就不可認領");
        assert!(rig.runner.killed().is_empty());

        let rig = make(default_profiles(), vec![]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("default", "ASN:1 擁有者", 7, 1);
        write_store(&rig.store, 1, &row("1", "grok", "1000", ""));
        rig.svc.reclaim().unwrap();
        assert_eq!(rig.svc.list().len(), 1, "分頁標題前綴對上就可以認領，不必再猜 workspace");
        assert_eq!(rig.svc.list()[0].id, "1");
        assert!(rig.runner.killed().is_empty());
    }

    #[test]
    fn 認領重算通訊路徑不採用檔案裡的路徑() {
        let rig = make(default_profiles(), vec![]);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "", 7, 3);
        write_store(&rig.store, 1, &row("1", "agy", "1000", r#","sock":"/tmp/not-ours""#));
        rig.svc.reclaim().unwrap();
        assert_eq!(rig.svc.list().len(), 1, "只有 workspace 標記也要認領");
        assert_cli_uses_socket(&rig.runner);
        let calls = rig.runner.inner.calls.borrow();
        assert!(calls.iter().all(|(_, env)| env.get("WEZTERM_UNIX_SOCKET").map(String::as_str) != Some("/tmp/not-ours")));
        assert!(calls
            .iter()
            .filter(|(a, _)| a.first().map(|s| s == "cli").unwrap_or(false))
            .all(|(_, env)| { env.get("WEZTERM_UNIX_SOCKET").map(String::as_str) == Some(sock().to_string_lossy().as_ref()) }));
    }

    #[test]
    fn 對照表版本不對或找不到程式就不碰檔案也不結束() {
        let rig = make(default_profiles(), vec![]);
        let foreign = r#"{"version":2,"next":3,"terms":[{"id":"1","profile":"grok","pid":42,"started_ms":1000,"pane_id":7,"workspace":"asn-1","title":"ASN:1"}]}"#;
        std::fs::write(&rig.store, foreign).unwrap();
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1", 7, 1);
        rig.svc.reclaim().unwrap();
        assert!(rig.svc.list().is_empty());
        assert!(rig.runner.killed().is_empty());
        assert!(rig.runner.args().is_empty());
        assert_eq!(std::fs::read_to_string(&rig.store).unwrap(), foreign, "不認得的版本不可覆蓋");

        std::fs::write(&rig.store, "{").unwrap();
        let err = rig.svc.reclaim().unwrap_err();
        assert!(err.contains("對照表"), "{err}");
        assert!(rig.runner.killed().is_empty());
        assert_eq!(std::fs::read_to_string(&rig.store).unwrap(), "{");

        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("wezterm-terms.json");
        let body = format!(r#"{{"version":1,"next":1,"terms":[{}]}}"#, row("1", "grok", "1000", ""));
        std::fs::write(&store, &body).unwrap();
        let runner = FakeRunner {
            inner: Rc::new(fake_inner(vec![Some(1_000)], one_pane("asn-1", "ASN:1", 7, 1), "畫面".into())),
        };
        let view = runner.clone();
        let files = Rc::new(RefCell::new(HashSet::from([sock()])));
        let svc = TermService::without_wezterm(store.clone(), "H".into(), runner, FakeFs { files });
        svc.reclaim().unwrap();
        assert!(svc.list().is_empty());
        assert!(view.killed().is_empty());
        assert!(view.args().is_empty(), "找不到 WezTerm 不可執行 cli");
        assert_eq!(std::fs::read_to_string(&store).unwrap(), body);
    }

    fn wezterm_file_url(canon: &Path) -> String {
        // Windows 的 canonicalize 會帶 \\?\ 前綴；WezTerm 實際回報的是 file:///C:/…/（真機核對過），所以先拿掉
        let s = canon.to_string_lossy();
        let p = s.trim_start_matches(r"\\?\").replace('\\', "/");
        if p.starts_with('/') {
            format!("file://{p}")
        } else {
            format!("file:///{p}")
        }
    }

    fn adopt_pane_json(pane_id: u64, title: &str, cwd: &str, active: bool) -> String {
        format!(
            r#"[{{"pane_id":{pane_id},"tab_id":1,"is_active":{active},"title":"{title}","cwd":"{cwd}","cursor_x":1,"cursor_y":2}}]"#,
            active = if active { "true" } else { "false" }
        )
    }

    fn install_gui_sock(home: &Path, pid: u32, files: &Rc<RefCell<HashSet<PathBuf>>>) {
        let guidir = home.join(".local").join("share").join("wezterm");
        std::fs::create_dir_all(&guidir).unwrap();
        std::fs::write(guidir.join(format!("gui-sock-{pid}")), b"").unwrap();
        files.borrow_mut().insert(wezterm::sock_path(home, pid));
    }

    fn make_adopt(pid: u32, pane_id: u64, title: &str, active: bool) -> Rig {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        std::fs::create_dir_all(&home).unwrap();
        let store = dir.path().join("wezterm-terms.json");
        let canon = canonical_launch_cwd(&dir.path().to_string_lossy()).unwrap();
        let cwd = canon.to_string_lossy().into_owned();
        let cwd_url = wezterm_file_url(&canon);
        let list_json = adopt_pane_json(pane_id, title, &cwd_url, active);
        let config = LaunchConfig {
            profiles: default_profiles(),
            cwd_allow: vec![canon],
            max_per_hour: 6,
        };
        let files = Rc::new(RefCell::new(HashSet::new()));
        install_gui_sock(&home, pid, &files);
        let fs = FakeFs { files: files.clone() };
        let runner = FakeRunner {
            inner: Rc::new(fake_inner(vec![Some(1_000)], list_json, String::new())),
        };
        let wdir = WezTermDir {
            gui: Some(PathBuf::from("W/wezterm-gui.exe")),
            cli: PathBuf::from("W/wezterm.exe"),
        };
        files.borrow_mut().insert(wdir.gui.clone().unwrap());
        files.borrow_mut().insert(wdir.cli.clone());
        let svc = TermService::fixed(wdir, dir.path().join("wezterm-term.lua"), store.clone(), home.clone(), runner.clone(), fs);
        *svc.test_launch_config.lock().unwrap() = Some(config.clone());
        Rig {
            _dir: dir,
            home,
            cwd,
            config,
            svc,
            runner,
            files,
            store,
        }
    }

    #[test]
    fn 接手_只列已知_cli_建立時間不符_窗格重用_使用者閒置不足_拒絕() {
        let rig = make_adopt(100, 9, "grok.exe", false);
        let cwd_url = wezterm_file_url(Path::new(&rig.cwd));
        assert!(rig.svc.adopt(100, 9, 2_000, &rig.config).unwrap_err().contains("建立時間"));
        let cands = rig.svc.adopt_candidates(&rig.config).unwrap();
        assert!(cands.iter().any(|c| c.profile == "grok" && c.cwd_authorized));
        assert!(!cands.iter().any(|c| c.profile == "cmd"));
        let id = rig.svc.adopt(100, 9, 1_000, &rig.config).unwrap();
        assert!(rig.svc.list()[0].adopted);
        rig.svc.unlock_adopted(&id, false, true).unwrap();
        *rig.runner.inner.list_clients_json.borrow_mut() = list_clients_json_with_idle(4, 9);
        let busy = rig.svc.confirm_send(&id, "x", false).unwrap_err();
        assert!(busy.contains("焦點與輸入都在這個窗格"), "{busy}");
        *rig.runner.inner.list_clients_json.borrow_mut() = list_clients_json_with_idle(4, 99);
        assert!(rig.svc.confirm_send(&id, "x", false).unwrap_err().contains("剛操作過 WezTerm"));
        *rig.runner.inner.list_clients_json.borrow_mut() = list_clients_json_with_idle(6, 99);
        assert!(rig.svc.confirm_send(&id, "x", false).is_ok());
        *rig.runner.inner.list_clients_json.borrow_mut() = list_clients_json_with_idle(5, 9);
        assert!(rig.svc.confirm_send(&id, "y", false).is_ok());
        *rig.runner.inner.list_json.borrow_mut() = adopt_pane_json(99, "grok.exe", &cwd_url, false);
        assert!(rig.svc.read(&id, 5).unwrap_err().contains("窗格"));
    }

    #[test]
    fn 接手_list_clients_失敗或缺欄位_寫入一律拒絕() {
        let rig = make_adopt(100, 9, "grok.exe", false);
        let id = rig.svc.adopt(100, 9, 1_000, &rig.config).unwrap();
        rig.svc.unlock_adopted(&id, true, true).unwrap();
        *rig.runner.inner.fail_substr.borrow_mut() = Some("list-clients".into());
        assert!(rig.svc.confirm_send(&id, "x", false).unwrap_err().contains("list-clients"));
        *rig.runner.inner.fail_substr.borrow_mut() = None;
        *rig.runner.inner.list_clients_json.borrow_mut() = "[]".into();
        assert!(rig.svc.answer(&id, "trust_dialog", 1).unwrap_err().contains("client"));
        *rig.runner.inner.list_clients_json.borrow_mut() = r#"[{"pid":1}]"#.into();
        assert!(rig.svc.confirm_send(&id, "x", false).unwrap_err().contains("idle_time"));
        *rig.runner.inner.list_clients_json.borrow_mut() = "not json".into();
        assert!(rig.svc.confirm_send(&id, "x", false).unwrap_err().contains("解析"));
    }

    #[test]
    fn 接手_解除不殺程序_改名拒絕_重啟清空_解鎖只有本機入口() {
        let rig = make_adopt(100, 9, "grok.exe", false);
        let id = rig.svc.adopt(100, 9, 1_000, &rig.config).unwrap();
        assert!(rig.svc.rename(&id, "x").unwrap_err().contains("改名"));
        rig.svc.stop(&id).unwrap();
        assert!(rig.svc.list().is_empty());
        assert!(rig.runner.killed().is_empty(), "解除接手不得 kill");
        let src = include_str!("term.rs");
        let lib = include_str!("../lib.rs");
        assert!(lib.contains("term_adopt_unlock"));
        assert!(!crate::settings::src_scan::prod_source(&src).contains(".unlock_adopted("));
        assert!(!rig.store.exists(), "接手前不應有對照表檔");
        let id2 = rig.svc.adopt(100, 9, 1_000, &rig.config).unwrap();
        assert!(!rig.store.exists(), "接手不得寫對照表檔");
        rig.svc.unlock_adopted(&id2, true, false).unwrap();
        assert!(rig.svc.confirm_send(&id2, "hi", false).unwrap_err().contains("代送"));
        let svc2 = TermService::without_wezterm(rig.store.clone(), rig.home.clone(), rig.runner.clone(), FakeFs { files: rig.files.clone() });
        assert!(svc2.list().is_empty(), "新服務記憶體清空");
    }

    #[test]
    fn 接手_版本不同與_unknown_行程() {
        let rig = make_adopt(100, 9, "grok.exe", false);
        let cwd_url = wezterm_file_url(Path::new(&rig.cwd));
        *rig.runner.inner.version_out.borrow_mut() = "wezterm 20990101-xxxx".into();
        let c = rig.svc.adopt_candidates(&rig.config).unwrap();
        assert!(!c.is_empty());
        assert!(!c[0].version_verified);
        assert!(!c[0].version_note.is_empty());
        let id = rig.svc.adopt(100, 9, 1_000, &rig.config).unwrap();
        rig.svc.unlock_adopted(&id, true, true).unwrap();
        assert!(rig.svc.answer(&id, "trust_dialog", 1).unwrap_err().contains("版本"));
        *rig.runner.inner.list_json.borrow_mut() = adopt_pane_json(9, "vim.exe", &cwd_url, false);
        assert_eq!(rig.svc.status(&id).unwrap().state, "unknown");
        assert!(rig.svc.answer(&id, "menu", 1).unwrap_err().contains("CLI"));
    }

    /// 真機實測（預設不跑，會在桌面開一個 grok 視窗；不登入、不送字、不呼叫模型）：
    /// ASN_WEZTERM_DIR=<隔離副本> ASN_LIVE_GROK=<grok.exe 路徑> cargo test --lib launch::term::tests::live -- --ignored --nocapture
    /// 啟動 → list → 改名（再用 wezterm list 看分頁標題與 workspace）→ 讀畫面首行 → status → 模擬 ASN 重啟（新服務用同一份對照表檔 reclaim）→ 用新服務結束視窗。
    #[test]
    #[ignore]
    fn live_start_rename_status_restart_reclaim_stop() {
        let grok = std::env::var("ASN_LIVE_GROK").expect("請設定 ASN_LIVE_GROK");
        let dir = wezterm::locate(&wezterm::RealFs).expect("請設定 ASN_WEZTERM_DIR");
        let tmp = std::env::temp_dir().join(format!("asn-term-live-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let canon = canonical_launch_cwd(&tmp.to_string_lossy()).unwrap();
        let cwd = canon.to_string_lossy().into_owned();
        let mut profiles = HashMap::new();
        profiles.insert("grok".to_string(), profile(&grok, vec!["agent".into(), "stdio".into()]));
        let config = LaunchConfig { profiles, cwd_allow: vec![canon], max_per_hour: 6 };
        let cfg_file = tmp.join("wezterm-term.lua");
        let store = tmp.join("wezterm-terms.json");
        let home = crate::identity::home_dir();
        let mk = || TermService::fixed(dir.clone(), cfg_file.clone(), store.clone(), home.clone(), wezterm::RealRunner, wezterm::RealFs);
        let svc = mk();
        svc.ensure_config().expect("隔離設定");
        let mut stop_with: Option<&TermService<wezterm::RealRunner, wezterm::RealFs>> = Some(&svc);
        let svc2 = mk();
        let result = (|| -> Result<(), String> {
            let id = svc.start("grok", &cwd, &config)?;
            println!("started id={id}");
            std::thread::sleep(Duration::from_millis(2500));
            let listed = svc.list();
            assert_eq!(listed.len(), 1, "list 應該有一個");
            svc.rename(&id, "live 測試")?;
            let w = wezterm::WezTerm::new(dir.clone(), cfg_file.clone(), home.clone(), &wezterm::RealRunner, &wezterm::RealFs);
            let sock = wezterm::sock_path(&home, listed[0].pid);
            let panes = w.list(&sock)?;
            println!("panes: {:?}", panes.iter().map(|p| (p.pane_id, p.tab_title.clone(), p.workspace.clone(), p.title.clone())).collect::<Vec<_>>());
            assert!(panes.iter().any(|p| p.tab_title.starts_with(&format!("ASN:{id} "))), "分頁標題應以 ASN:{id} 開頭");
            let screen = svc.read(&id, 20)?;
            println!("--- grok 畫面（最後 20 行）---
{screen}");
            let st = svc.status(&id)?;
            println!("status: state={} reason={}", st.state, st.reason);
            // 模擬 ASN 重啟：記憶體對照表是空的，靠檔案認領
            assert!(svc2.list().is_empty());
            svc2.reclaim()?;
            let re = svc2.list();
            println!("reclaim 後 list: {:?}", re.iter().map(|t| (t.id.clone(), t.pid)).collect::<Vec<_>>());
            assert_eq!(re.len(), 1, "重啟後應只認回自己的那一個");
            assert_eq!(re[0].id, id);
            assert_eq!(re[0].pid, listed[0].pid);
            stop_with = Some(&svc2);
            svc2.stop(&id)?;
            stop_with = None;
            Ok(())
        })();
        if let Some(s) = stop_with {
            for t in s.list() {
                let _ = s.stop(&t.id);
            }
        }
        let _ = std::fs::remove_dir_all(&tmp);
        result.expect("實測失敗");
    }

    /// 真機驗收（#313）：隔離 WezTerm ＋ 真的 grok 當「使用者自己開的窗格」。不呼叫模型、不登入。
    /// ASN_WEZTERM_DIR=<WezTerm 資料夾> ASN_LIVE_GROK=<grok.exe> cargo test --lib launch::term::tests::live_adopt -- --ignored --nocapture
    #[test]
    #[ignore]
    fn live_adopt_existing_window() {
        use crate::nowin::NoWindow;
        let grok = std::env::var("ASN_LIVE_GROK").expect("請設定 ASN_LIVE_GROK");
        let dir = wezterm::locate(&wezterm::RealFs).expect("請設定 ASN_WEZTERM_DIR");
        let tmp = std::env::temp_dir().join(format!("asn-adopt-live-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let canon = canonical_launch_cwd(&tmp.to_string_lossy()).unwrap();
        let cfg_file = tmp.join("w.lua");
        std::fs::write(&cfg_file, "return {}").unwrap();
        let home = crate::identity::home_dir();
        // 1) 用 WezTerm 自己的命令列開一個「使用者自己開的」視窗（不經過 ASN 的啟動流程）
        let mut gui = std::process::Command::new(dir.gui.as_ref().unwrap()).no_window()
            .args(["--config-file", &cfg_file.to_string_lossy(), "start", "--always-new-process", "--cwd", &tmp.to_string_lossy(), "--", &grok])
            .spawn()
            .expect("開使用者視窗");
        let gui_pid = gui.id();
        std::thread::sleep(Duration::from_millis(4000));
        let mut profiles = HashMap::new();
        profiles.insert("grok".to_string(), profile(&grok, vec!["agent".into(), "stdio".into()]));
        let config = LaunchConfig { profiles, cwd_allow: vec![canon.clone()], max_per_hour: 6 };
        let svc = TermService::fixed(dir.clone(), cfg_file.clone(), tmp.join("wezterm-terms.json"), home.clone(), wezterm::RealRunner, wezterm::RealFs);
        *svc.test_launch_config.lock().unwrap() = Some(config.clone());   // 寫入前核驗讀的是服務自己的啟動設定，測試要把允許清單塞進去
        let result = (|| -> Result<(), String> {
            let cands = svc.adopt_candidates(&config)?;
            println!("候選：{cands:#?}");
            let c = cands.iter().find(|c| c.pid == gui_pid).ok_or("清單裡沒有我開的那個視窗")?.clone();
            assert_eq!(c.profile, "grok");
            assert!(c.cwd_authorized, "資料夾在授權清單內應為 true：{}", c.cwd_raw);
            assert!(c.version_verified, "隨安裝檔的 20240203 應判為已驗證：{}", c.version_note);
            assert!(!cands.iter().any(|x| x.profile == "cmd"), "一般命令列不列出");
            // 2) 接手：只存記憶體
            let id = svc.adopt(c.pid, c.pane_id, c.started_ms, &config)?;
            assert!(svc.list().iter().any(|t| t.id == id && t.adopted));
            assert!(!tmp.join("wezterm-terms.json").exists(), "接手不寫對照表檔");
            // 3) 唯讀：能讀、能看狀態；不解鎖就不能代答／代送
            let st = svc.status(&id)?;
            println!("狀態：{} {} prompt={:?}", st.state, st.reason, st.prompt);
            assert_eq!(st.state, "waiting_user", "新資料夾第一次開 grok 應是信任提問");
            let screen = svc.read(&id, 30)?;
            assert!(screen.contains("Do you trust"), "能讀到畫面");
            assert!(svc.answer(&id, "trust_dialog", 1).is_err(), "沒解鎖不能代答");
            assert!(svc.confirm_send(&id, "x", false).is_err(), "沒解鎖不能代送");
            // 4) 本機解鎖代答；剛開 grok 時 list-clients 的 idle_time 通常 < 5 秒 → 必須被擋
            svc.unlock_adopted(&id, true, false)?;
            // 閒置時間從視窗開起來算：剛開不到 5 秒會被擋（畫面完全不變），超過就放行（這時 y 已經送進去、提問會消失）——兩種都是對的，看時間
            let mut answered = false;
            match svc.answer(&id, "trust_dialog", 1) {
                Err(e) => {
                    println!("使用者閒置不足被擋：{e}");
                    assert_eq!(svc.read(&id, 30)?, screen, "被擋時畫面完全沒變");
                }
                Ok(a) => {
                    println!("閒置已超過 5 秒，放行代答：{}", a.keys);
                    answered = true;
                }
            }
            // 5) 探針：另開第二個 WezTerm 視窗搶走焦點（使用者去用別的視窗），再「不經過 ASN 的核驗」直接往 grok 那格送 y，看 grok 處理不處理
            let mut other = std::process::Command::new(dir.gui.as_ref().unwrap()).no_window()
                .args(["--config-file", &cfg_file.to_string_lossy(), "start", "--always-new-process", "--cwd", &tmp.to_string_lossy(), "--", "cmd.exe"])
                .spawn()
                .map_err(|e| e.to_string())?;
            let other_pid = other.id();
            std::thread::sleep(Duration::from_millis(3500));
            let sock = wezterm::sock_path(&home, gui_pid);
            let wz = wezterm::WezTerm::with_default_home(dir.clone(), cfg_file.clone(), &wezterm::RealRunner, &wezterm::RealFs);
            let panes = wz.list(&sock)?;
            println!("探針：grok 那格 is_active={}（它所在的視窗現在沒有焦點）", panes.iter().find(|p| p.pane_id == c.pane_id).map(|p| p.is_active).unwrap_or(false));
            for (name, s) in [("第一個視窗", sock.clone()), ("第二個視窗", wezterm::sock_path(&home, other_pid))] {
                let o = std::process::Command::new(&dir.cli).no_window().env("WEZTERM_UNIX_SOCKET", &s).args(["--config-file", &cfg_file.to_string_lossy(), "cli", "list-clients", "--format", "json"]).output().map_err(|e| e.to_string())?;
                println!("探針：{name} list-clients：{}", String::from_utf8_lossy(&o.stdout).split_whitespace().collect::<Vec<_>>().join(" "));
            }
            if answered {
                std::thread::sleep(Duration::from_millis(3000));
            } else {
                wz.send_bytes(&sock, c.pane_id, "y")?;
                std::thread::sleep(Duration::from_millis(3000));
            }
            let still = svc.read(&id, 30)?.contains("Do you trust the contents");
            println!("探針：視窗沒有焦點時送 y（或已代答）之後，提問還在嗎＝{still}");
            let _ = std::process::Command::new("taskkill").no_window().args(["/T", "/F", "/PID", &other_pid.to_string()]).output();
            let _ = other.wait();
            if still {
                return Err("視窗沒有焦點時送鍵 grok 也沒處理".to_string());
            }
            // 6) 結束＝解除接手：視窗與程序都還活著
            svc.stop(&id)?;
            assert!(svc.list().iter().all(|t| t.id != id), "已解除接手");
            assert!(gui.try_wait().map_err(|e| e.to_string())?.is_none(), "解除接手不能關掉使用者的視窗");
            // 7) 重啟（新服務）：接手清空
            let svc2 = TermService::fixed(dir.clone(), cfg_file.clone(), tmp.join("wezterm-terms.json"), home.clone(), wezterm::RealRunner, wezterm::RealFs);
            assert!(svc2.list().is_empty(), "重啟後不認回接手");
            Ok(())
        })();
        // 只結束自己開的那個視窗（記下的程序編號）
        let _ = std::process::Command::new("taskkill").no_window().args(["/T", "/F", "/PID", &gui_pid.to_string()]).output();
        let _ = gui.wait();
        let _ = std::fs::remove_dir_all(&tmp);
        result.expect("真機驗收失敗");
    }

    /// B2b：開在共用 mux 裡的行為。開關預設關（其餘測試全部是關著跑的），這裡才打開
    mod mux_mode {
        use super::*;
        use crate::launch::mux;

        const MUX_PID: u32 = 4000;

        /// #2424 A：暫存的列重試接回（測試放在 launch/term_reclaim_tests.rs）。
        /// 用 `include!`（路徑相對於這支檔案所在的 launch/）而不是 `#[path]`：`#[path]` 在行內模組裡會穿過不存在的資料夾，Linux 編譯不過
        mod reclaim_retry {
            include!("term_reclaim_tests.rs");
        }

        /// #2424 B／C：開窗逾時找回窗格、夥伴的終端三種狀態
        /// 同上用 `include!`（路徑相對於 launch/）
        mod spawn_recover {
            include!("term_spawn_recover_tests.rs");
        }

        /// #2578 S0：夥伴以當掉類結束碼結束（測試放在 launch/term_crash_exit_tests.rs）
        mod crash_exit {
            include!("term_crash_exit_tests.rs");
        }

        /// #2479：還沒認到代號的夥伴列結束時要留一行（測試放在 launch/term_keyless_end_tests.rs）
        mod keyless_end {
            include!("term_keyless_end_tests.rs");
        }

        /// #1818 端到端：終端服務崩潰、ASN 自己還握著它的 handle（程序已結束、建立時間還讀得到）。
        /// 走真的 mux_snapshot（live_pid）→ 監看一輪（run_round）→ 事故、紀錄、通知 → 接回（resume_entries，和重開機接回同一套 run）。
        /// 拿掉 live_pid 的 alive 檢查：崩潰後一直被當活著，沒有事故（紅）；拿掉接回或通知任一段也紅
        #[cfg(feature = "gui")]
        mod t1818 {
            use super::*;
            use crate::bridge::known::{KnownEntry, WindowFacts};
            use crate::launch::auto_resume::{crash_entries, resume_entries, Deps, Login, Status};
            use crate::launch::mux_round::{read_resume_notice, run_round, Round, Sink};
            use crate::launch::mux_watch::{read_notice, Member, ProcHandle, Tracker, Watch, TICK_MS};
            use std::cell::{Cell, RefCell};

            struct Held;
            impl ProcHandle for Held {
                fn exit_code(&self) -> Option<u32> {
                    Some(0xC000_00FD)
                }
            }

            #[derive(Default)]
            struct Out {
                records: RefCell<Vec<String>>,
                resumes: RefCell<Vec<(Vec<Member>, bool)>>,
            }
            impl Sink for Out {
                fn open(&self, _pid: u32) -> Option<Box<dyn ProcHandle>> {
                    Some(Box::new(Held))
                }
                fn event_text(&self, _pid: Option<u32>) -> Option<String> {
                    None
                }
                fn record(&self, line: &str) {
                    self.records.borrow_mut().push(line.to_string());
                }
                fn resume(&self, partners: Vec<Member>, resume: bool) {
                    self.resumes.borrow_mut().push((partners, resume));
                }
            }

            struct Dp {
                now: Cell<u64>,
                launched: RefCell<Vec<String>>,
                never_up: Vec<String>,
            }
            impl Deps for Dp {
                fn now(&self) -> u64 {
                    self.now.get()
                }
                fn sleep(&self, ms: u64) {
                    self.now.set(self.now.get() + ms);
                }
                fn free_bytes(&self) -> Option<u64> {
                    None
                }
                fn login(&self) -> Login {
                    Login::In
                }
                fn live(&self, _n: &str, _s: &str) -> bool {
                    false
                }
                fn launch(&self, e: &KnownEntry) -> Result<(), String> {
                    self.launched.borrow_mut().push(e.name.clone());
                    Ok(())
                }
                fn appeared(&self, n: &str) -> bool {
                    !self.never_up.iter().any(|x| x == n)
                }
                fn reveal(&self, _e: &KnownEntry) -> bool {
                    false
                }
                fn report(&self, _s: &Status) {}
            }

            fn known(name: &str, n: u32) -> KnownEntry {
                // 代號和對照表的列同一套（見 `test_tag_rows`）：接回照代號挑
                KnownEntry { id: Some(Member::from(name).id), name: name.into(), engine: "claude".into(), facts: WindowFacts { session: format!("0000000{n}-0000-4000-8000-000000000000"), cwd: "D:/w".into(), asn_opened: true, perm: vec![], hidden: false }, seen: 0 }
            }

            /// 開兩位夥伴（小乙、小丙）在共用服務裡
            fn two_partners(rig: &Rig) {
                open_partner(rig);
                *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
                let args: Vec<String> = vec!["-n".into(), "小丙".into(), "--resume".into(), "sid-2".into()];
                let env: BTreeMap<String, String> = [("PATH".to_string(), "C:/bin".to_string())].into();
                let spec = crate::launch::win_term::spec_for("小丙", "C:/bin/claude.exe", &args, false, env);
                rig.svc.start_window(Path::new(&rig.cwd), &spec).unwrap();
                rig.svc.test_tag_rows();
                *rig.runner.inner.list_json.borrow_mut() = format!("[{},{}]", &one_pane("asn-1", "ASN:1", 9, 0)[1..one_pane("asn-1", "ASN:1", 9, 0).len() - 1], &one_pane("asn-2", "ASN:2", 10, 0)[1..one_pane("asn-2", "ASN:2", 10, 0).len() - 1]);
            }

            /// 跑完「活著兩輪、崩潰後三輪」，回（事故, 接收端, 工作資料夾）
            fn crash_rounds(rig: &Rig) -> (Option<crate::launch::mux_watch::Incident>, Out, tempfile::TempDir) {
                let dir = tempfile::tempdir().unwrap();
                let file = dir.path().join(crate::launch::mux_watch::STATE_FILE);
                let (mut w, mut tr, out) = (Watch::default(), Tracker::new(true), Out::default());
                let ctx = Round { state_file: &file, work_dir: dir.path(), uptime_secs: 60 };
                let mut found = None;
                let mut t = 1_000_000u64;
                for _ in 0..2 {
                    let o = snap(&rig.svc).unwrap();
                    assert_eq!(o.partners.len(), 2, "崩潰前看得到兩位");
                    run_round(&mut w, &mut tr, &o, &[], &[], t, &ctx, &out);
                    t += TICK_MS;
                }
                // 崩潰：程序結束了，但建立時間還查得到（ASN 握著 handle）
                *rig.runner.inner.proc_dead.borrow_mut() = true;
                for _ in 0..3 {
                    let o = snap(&rig.svc).unwrap();
                    if let Some(inc) = run_round(&mut w, &mut tr, &o, &[], &[], t, &ctx, &out) {
                        found = Some(inc);
                    }
                    t += TICK_MS;
                }
                (found, out, dir)
            }

            fn resume_all(dir: &Path, partners: &[Member], never_up: &[&str]) -> (Status, Vec<String>) {
                let entries = crash_entries(partners, vec![known("小乙", 1), known("小丙", 2)], &Default::default());
                let dp = Dp { now: Cell::new(5_000_000), launched: RefCell::new(vec![]), never_up: never_up.iter().map(|s| s.to_string()).collect() };
                let st = resume_entries(dir, entries, true, &dp, || ());
                let launched = dp.launched.borrow().clone();
                (st, launched)
            }

            #[test]
            fn t1818_服務崩潰但_asn_握著_handle_自動偵測_通知_兩位都接回() {
                let (rig, _) = mux_rig();
                two_partners(&rig);
                let (inc, out, dir) = crash_rounds(&rig);
                let inc = inc.expect("崩潰後兩輪內要算出事故（拿掉 live_pid 的 alive 檢查就看不到）");
                assert_eq!(inc.partners, ["小乙", "小丙"]);
                assert!(inc.resume);
                let line = out.records.borrow().join("\n");
                assert!(line.contains("終端服務中斷：2 位夥伴（小乙、小丙），自動接回") && line.contains("崩潰（0xC00000FD"), "{line}");
                assert_eq!(read_notice(dir.path()).map(|n| (n.0, n.1)), Some((2, true)), "事故當下那則通知排出去了");
                assert_eq!(*out.resumes.borrow(), vec![(inc.partners.clone(), true)], "交給接回");
                // 接回：兩位都開起來，結果通知寫明斷了 2、接回 2、沒有人沒接回
                let (st, launched) = resume_all(dir.path(), &inc.partners, &[]);
                assert_eq!(launched, vec!["小乙".to_string(), "小丙".to_string()]);
                assert_eq!((st.total, st.resumed.len(), st.failed.len()), (2, 2, 0));
                let n = read_resume_notice(dir.path()).expect("接回結果通知排出去了");
                assert_eq!((n.0, n.1, n.2), (2, 2, vec![]));
            }

            #[test]
            fn t1818_有人接不回來_結果通知寫出斷了幾位_接回幾位_誰沒接回() {
                let (rig, _) = mux_rig();
                two_partners(&rig);
                let (inc, _out, dir) = crash_rounds(&rig);
                let (st, _) = resume_all(dir.path(), &inc.unwrap().partners, &["小丙"]);
                assert_eq!((st.resumed.clone(), st.failed.len()), (vec!["小乙".to_string()], 1));
                let n = read_resume_notice(dir.path()).unwrap();
                assert_eq!((n.0, n.1, n.2), (2, 1, vec!["小丙".to_string()]), "名字進通知；原因只進 ui.log");
                let log = std::fs::read_to_string(dir.path().join("ui.log")).unwrap_or_default();
                assert!(log.contains("沒接回：小丙"), "{log}");
            }

        }

        /// 開著 mux 模式的 rig：mux 檔案放在暫存資料夾、pid 檔記著一個建立時間對得上的 mux、連線檔「存在」，
        /// `cli spawn` 印出窗格 9
        fn mux_rig() -> (Rig, mux::MuxPaths) {
            let mut rig = make(default_profiles(), vec![]);
            let base = rig._dir.path().join("lad");
            let paths = mux::paths(&base).unwrap();
            std::fs::create_dir_all(&paths.dir).unwrap();
            std::fs::write(&paths.pid, format!("{MUX_PID} 1000")).unwrap();
            rig.files.borrow_mut().insert(paths.sock.clone());
            rig.svc.set_use_mux(true);
            // 這一批測試驗的是 Windows 的 PowerShell 包殼；sh 版另有下面 unix 的測試
            rig.svc.set_partner_shell(PartnerShell::PowerShell);
            rig.svc.set_mux_base(base);
            *rig.runner.inner.spawn_out.borrow_mut() = "9\n".into();
            *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1", 9, 0);
            (rig, paths)
        }

        /// 審查 #2222：用了終端服務、卻拿不到控制（找不到程式／資料夾）是「失敗」，不能被歸成「這台沒有終端服務」；
        /// 沒開終端服務模式才是 NoMux。兩種都不動服務
        #[test]
        fn _1860f_重啟終端服務_用了服務卻拿不到控制是失敗_不是沒有服務() {
            use crate::launch::mux_restart::RestartError;
            let (mut rig, _) = mux_rig();
            rig.svc.set_use_mux(false);
            assert_eq!(rig.svc.restart_mux(false, |_| panic!("不該接回"), |_| panic!("不該通知")), Err(RestartError::NoMux), "沒開服務模式才是沒有服務");
            // 開著服務模式、但找不到終端程式（拿不到控制）
            let d = tempfile::tempdir().unwrap();
            let fs = FakeFs { files: Rc::new(RefCell::new(HashSet::new())) };
            let runner = FakeRunner { inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())) };
            let mut svc = TermService::without_wezterm(d.path().join("wezterm-terms.json"), "H".into(), runner.clone(), fs);
            svc.set_use_mux(true);
            let r = svc.restart_mux(false, |_| panic!("不該接回"), |_| panic!("不該通知"));
            assert!(matches!(r, Err(RestartError::Failed(_))), "用了服務卻拿不到控制要回失敗：{r:?}");
            assert!(runner.killed().is_empty(), "什麼都不動");
        }

        /// 審查 #2222 必修 1(b)：服務已經沒了（上次起新的失敗、pid 檔也清了）時，重按不能卡在「沒有服務在跑」，要走到起新的並接回
        #[test]
        fn _1860f_重啟終端服務_沒有服務在跑也能繼續_起新的並接回() {
            let (rig, paths) = mux_rig();
            std::fs::remove_file(&paths.pid).unwrap();
            // 前提固定：停的結果就是「沒有服務在跑」（pid 檔沒了）
            assert_eq!(rig.svc.restart_mux_handle().unwrap().stop(), Err(crate::launch::mux_restart::STOP_NOT_RUNNING.to_string()));
            let got = std::cell::RefCell::new(None::<Vec<crate::launch::mux_watch::Member>>);
            let ensured = std::cell::Cell::new(0);
            let r = rig.svc.restart_mux_with(
                false,
                |_| {
                    ensured.set(ensured.get() + 1);
                    Ok(())
                },
                |n| *got.borrow_mut() = Some(n),
                |_| panic!("起得來就不該通知斷線"),
            );
            assert_eq!(r, Ok(()), "沒有服務在跑要當成已經停了，繼續往下走");
            assert_eq!(ensured.get(), 1, "一定走到起新的，而且只一次");
            assert!(got.borrow().is_some(), "起好之後要交出名單接回");
            assert!(rig.runner.killed().is_empty(), "沒有服務在跑，沒有東西要結束");
        }

        /// 二審 2：服務裡有 ASN 沒記錄的窗格（清單上有 asn-1，ASN 的對照表是空的）：不停、不起、不接回，回白話錯誤
        #[test]
        fn _1860f_重啟終端服務_服務裡有_asn_沒記錄的窗格_不動手() {
            use crate::launch::mux_restart::{RestartError, UNMANAGED_TEXT};
            let (rig, _) = mux_rig();
            let r = rig.svc.restart_mux(false, |_| panic!("不該接回"), |_| panic!("不該通知"));
            assert_eq!(r, Err(RestartError::Unmanaged(1)));
            assert_eq!(r.unwrap_err().text(), UNMANAGED_TEXT);
            assert!(rig.runner.killed().is_empty(), "核對不過不能停服務");
        }

        /// 2429 複審：核對時指令根本沒送出（排隊沒位子、被暫停略過）＝沒問到，中止重啟、不結束服務、不起新的、不接回，回白話的「忙碌」；
        /// 就算本人確認過也一樣（沒問到，確認沒有依據）
        #[test]
        fn _2429_重啟終端服務_核對時沒送出_中止不殺_帶確認也一樣() {
            use crate::launch::mux_restart::{RestartError, SERVICE_BUSY_TEXT};
            for err in [format!("{}（排隊等不到位子）", crate::launch::cli_gate::QUEUE_TIMEOUT), crate::launch::cli_gate::SKIPPED.to_string()] {
                for confirmed in [false, true] {
                    let (rig, _) = mux_rig();
                    *rig.runner.inner.list_err.borrow_mut() = Some(err.clone());
                    let r = rig.svc.restart_mux_with(confirmed, |_| panic!("不該起新的"), |_| panic!("不該接回"), |_| panic!("不該通知"));
                    assert!(matches!(r, Err(RestartError::Busy(_))), "{err}（確認={confirmed}）：要回忙碌：{r:?}");
                    assert_eq!(r.unwrap_err().text(), SERVICE_BUSY_TEXT);
                    assert!(rig.runner.killed().is_empty(), "{err}：核對不到不能結束服務");
                }
            }
        }

        /// 2429 三審：真的逾時、或連不上（服務沒有回應）＝兩段確認。第一次不結束任何程序、回「需要確認」；
        /// 帶確認再呼叫才照 ASN 的記錄走原流程（結束舊服務、起新的）
        #[test]
        fn _2429_重啟終端服務_逾時或連不上_兩段確認() {
            use crate::launch::mux_restart::{RestartError, NEED_CONFIRM_TEXT};
            for (what, down) in [("逾時", false), ("連不上", true)] {
                let setup = || {
                    let (rig, paths) = mux_rig();
                    if down {
                        *rig.runner.inner.list_down.borrow_mut() = true;
                    } else {
                        *rig.runner.inner.list_err.borrow_mut() = Some("WezTerm 指令逾時（15 秒），已結束該子行程".to_string());
                    }
                    (rig, paths)
                };
                let (rig, _) = setup();
                let r = rig.svc.restart_mux_with(false, |_| panic!("不該起新的"), |_| panic!("不該接回"), |_| panic!("不該通知"));
                assert!(matches!(r, Err(RestartError::NeedConfirm(_))), "{what}：第一次要回需要確認：{r:?}");
                assert_eq!(r.unwrap_err().text(), NEED_CONFIRM_TEXT);
                assert!(rig.runner.killed().is_empty(), "{what}：第一次不能結束任何程序");
                // 本人確認後：照原流程
                let ensured = std::cell::Cell::new(0);
                let got = std::cell::RefCell::new(None::<Vec<crate::launch::mux_watch::Member>>);
                let r = rig.svc.restart_mux_with(
                    true,
                    |_| {
                        ensured.set(ensured.get() + 1);
                        Ok(())
                    },
                    |n| *got.borrow_mut() = Some(n),
                    |_| panic!("起得來就不該通知斷線"),
                );
                assert_eq!(r, Ok(()), "{what}：確認後照原流程：{r:?}");
                assert_eq!(ensured.get(), 1, "{what}：確認後要起新的");
                assert!(got.borrow().is_some(), "{what}：起好後交出名單接回");
                assert!(!rig.runner.killed().is_empty(), "{what}：確認後才結束舊服務");
            }
        }

        /// 2429 三審：執行檔起不來、清單看不懂＝一般失敗，維持中止（帶確認也不重啟）
        #[test]
        fn _2429_重啟終端服務_起不來或看不懂_維持失敗() {
            use crate::launch::mux_restart::RestartError;
            for err in ["WezTerm cli 失敗：假的".to_string(), format!("{} W/wezterm.exe：找不到檔案", wezterm::CANNOT_RUN)] {
                for confirmed in [false, true] {
                    let (rig, _) = mux_rig();
                    *rig.runner.inner.list_err.borrow_mut() = Some(err.clone());
                    let r = rig.svc.restart_mux_with(confirmed, |_| panic!("不該起新的"), |_| panic!("不該接回"), |_| panic!("不該通知"));
                    assert!(matches!(r, Err(RestartError::Failed(_))), "{err}（確認={confirmed}）：{r:?}");
                    assert!(rig.runner.killed().is_empty(), "{err}：不能結束服務");
                }
            }
            let (rig, _) = mux_rig();
            *rig.runner.inner.list_err.borrow_mut() = Some("WezTerm cli 失敗：假的".into());
            let r = rig.svc.restart_mux_with(false, |_| panic!("不該起新的"), |_| panic!("不該接回"), |_| panic!("不該通知"));
            assert!(matches!(r, Err(RestartError::Failed(_))), "{r:?}");
            assert!(rig.runner.killed().is_empty());
        }

        /// 2429 複審對照組：數得出來而且對得上（沒有多出來的窗格）＝照原本流程停、起新的
        #[test]
        fn _2429_重啟終端服務_核對正常_照原流程() {
            let (rig, _) = mux_rig();
            *rig.runner.inner.list_json.borrow_mut() = "[]".into();
            let ensured = std::cell::Cell::new(0);
            let r = rig.svc.restart_mux_with(
                false,
                |_| {
                    ensured.set(ensured.get() + 1);
                    Ok(())
                },
                |_| {},
                |_| {},
            );
            assert_eq!(r, Ok(()), "{r:?}");
            assert_eq!(ensured.get(), 1);
            assert!(!rig.runner.killed().is_empty(), "核對過了就照常結束舊服務");
        }

        /// 二審 2：整段（抓名單到起好）持著開窗格的鎖，做完放掉（接回要開窗格，要拿得到）
        #[test]
        fn _1860f_重啟終端服務_做完放掉開窗格的鎖() {
            let (rig, paths) = mux_rig();
            std::fs::remove_file(&paths.pid).unwrap();
            let _ = rig.svc.restart_mux(false, |_| {}, |_| {});
            let m = rig.svc.restart_mux_handle().unwrap();
            assert!(m.open_lock().is_ok(), "鎖要放掉了");
        }

        /// 二審 3：起新服務的環境和平常開窗格時一樣，不用空的
        #[test]
        fn _1860f_重啟終端服務_起新服務用平常的環境_不是空的() {
            let (rig, _) = mux_rig();
            let m = rig.svc.restart_mux_handle().unwrap();
            assert_eq!(m.base_env, mux_base_env());
            assert!(!m.base_env.is_empty(), "白名單環境至少有 PATH 之類的變數");
        }

        /// #868：設定頁關掉共用的終端服務、重開 ASN 之後，服務和夥伴還在，但 ASN 這次不管它們。數出這種「背景夥伴」，設定頁才能告訴使用者
        #[test]
        fn 背景夥伴人數_這次有在管服務就不算背景() {
            let (rig, _) = mux_rig();
            assert!(rig.svc.use_mux_for_test());
            assert_eq!(rig.svc.background_partners(), BG_NONE, "ASN 有在用服務：夥伴都看得到，不算背景");
        }

        #[test]
        fn 背景夥伴人數_這次沒在用服務_服務還在跑_數出夥伴窗格() {
            let (mut rig, _) = mux_rig();
            rig.svc.set_use_mux(false);
            *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":0,"workspace":"default"},{"pane_id":1,"workspace":"asn-1"},{"pane_id":2,"workspace":"asn-2"},{"pane_id":3,"workspace":"asn-3"}]"#.into();
            assert_eq!(rig.svc.background_partners(), 3, "窗格 0（workspace default）不是夥伴，不算");
            assert!(rig.runner.killed().is_empty(), "只讀，不動任何東西");
            assert!(rig.runner.args().iter().all(|a| !a.iter().any(|x| x == "kill-pane" || x == "spawn")), "只讀：沒有開也沒有關窗格");
        }

        #[test]
        fn 背景夥伴人數_服務在跑但清單看不懂_回數不出_提示仍要在() {
            let (mut rig, _) = mux_rig();
            rig.svc.set_use_mux(false);
            *rig.runner.inner.list_json.borrow_mut() = "不是 json".into();
            assert_eq!(rig.svc.background_partners(), BG_UNKNOWN, "服務在跑卻數不出：不能當成沒有夥伴");
        }

        #[test]
        fn 背景夥伴人數_沒有服務或服務已經不在_回沒有() {
            let (mut rig, paths) = mux_rig();
            rig.svc.set_use_mux(false);
            // pid 檔記的建立時間對不上（服務已經換掉或不在了）
            std::fs::write(&paths.pid, format!("{MUX_PID} 9999")).unwrap();
            assert_eq!(rig.svc.background_partners(), BG_NONE);
            std::fs::remove_file(&paths.pid).unwrap();
            assert_eq!(rig.svc.background_partners(), BG_NONE, "沒有 pid 檔：沒有服務");
        }

        #[test]
        fn 看畫面_帶顏色讀_回大小和游標_mux_換過就拒絕() {
            let (rig, paths) = mux_rig();
            let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
            *rig.runner.inner.screen.borrow_mut() = "\x1b[31m紅".into();
            assert_eq!(rig.svc.view_text(&id).unwrap(), "\x1b[31m紅");
            let gets: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "--escapes")).collect();
            assert_eq!(gets[0], vec!["cli", "--no-auto-start", "get-text", "--escapes", "--pane-id", "9"]);
            *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":3,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
            assert_eq!(rig.svc.view_meta(&id).unwrap(), crate::launch::term_view::ViewMeta { cursor_x: 3, cursor_y: 4, cols: 120, rows: 40 });
            *rig.runner.inner.list_json.borrow_mut() = "[]".into();
            assert!(rig.svc.view_meta(&id).unwrap_err().contains("不在"));
            std::fs::write(&paths.pid, format!("{} 2000", MUX_PID + 1)).unwrap();
            let before = rig.runner.args().len();
            assert!(rig.svc.view_text(&id).is_err(), "mux 換過");
            assert!(rig.runner.args().iter().skip(before).all(|a| !a.iter().any(|x| x == "get-text")), "不對新的 mux 讀畫面");
        }

        #[test]
        fn 讀歷史_帶顏色和起始行_回文字和同一時刻的大小游標() {
            let (rig, _) = mux_rig();
            let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
            *rig.runner.inner.screen.borrow_mut() = "舊\n\x1b[31m新".into();
            *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":3,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
            let (text, meta) = rig.svc.view_history(&id, 200).unwrap();
            assert_eq!(text, "舊\n\x1b[31m新");
            assert_eq!(meta, crate::launch::term_view::ViewMeta { cursor_x: 3, cursor_y: 4, cols: 120, rows: 40 });
            let gets: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "--start-line=-200")).collect();
            assert_eq!(gets[0], vec!["cli", "--no-auto-start", "get-text", "--escapes", "--pane-id", "9", "--start-line=-200"]);
        }

        #[test]
        fn 讀歷史_行數夾在範圍內_不認得的編號和換過的_mux_拒絕() {
            let (rig, paths) = mux_rig();
            let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
            *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":0,"cursor_y":0,"size":{"rows":40,"cols":120}}]"#.into();
            for (given, sent) in [(0u32, 200), (1, 1), (500, 500), (501, 500), (u32::MAX, 500)] {
                rig.svc.view_history(&id, given).unwrap();
                let want = format!("--start-line=-{sent}");
                let last = rig.runner.args().into_iter().rev().find(|a| a.iter().any(|x| x == "get-text")).unwrap();
                assert!(last.iter().any(|x| x == &want), "{given} 應送 {want}，實際 {last:?}");
            }
            assert!(rig.svc.view_history("nope", 200).is_err());
            std::fs::write(&paths.pid, format!("{} 2000", MUX_PID + 1)).unwrap();
            let before = rig.runner.args().len();
            assert!(rig.svc.view_history(&id, 200).is_err(), "mux 換過");
            assert!(rig.runner.args().iter().skip(before).all(|a| !a.iter().any(|x| x == "get-text")));
        }

        #[test]
        fn 看畫面_夥伴名字換成編號_不認得就拒絕() {
            let (rig, _) = mux_rig();
            assert!(rig.svc.partner_term_id("小乙").is_err());
            let id = open_partner(&rig);
            assert_eq!(rig.svc.partner_term_id("小乙").unwrap(), id);
            assert!(rig.svc.partner_term_id("別人").is_err());
        }

        /// #2471：夥伴改名後，對照表要跟著改：新名找得到、舊名找不到、分頁標題與存檔都是新名、重啟接回後仍是新名
        #[test]
        fn _2471_夥伴改名_對照表標題跟著改_新名找得到_舊名找不到_重啟接回仍是新名() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            assert_eq!(rig.svc.partner_term_id("小乙").unwrap(), id);
            let before = count_cmd(&rig.runner, "set-tab-title");
            assert_eq!(rig.svc.relabel_partner("小乙", "小丙"), Relabel::Done { rows: 1 });
            assert_eq!(rig.svc.partner_term_id("小丙").unwrap(), id, "新名找得到那一列");
            assert!(rig.svc.partner_term_id("小乙").is_err(), "舊名找不到");
            assert_eq!(count_cmd(&rig.runner, "set-tab-title"), before + 1, "分頁標題也同步");
            let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
            assert_eq!(titles.last().unwrap().last().unwrap(), &format!("ASN:{id} 小丙"));
            let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} 小丙"), "存檔寫的是新名");
            // 找不到舊名＝沒改任何列
            assert_eq!(rig.svc.relabel_partner("小乙", "小丁"), Relabel::NoRows);
            assert_eq!(rig.svc.relabel_partner("小丙", "小丙"), Relabel::Same, "新舊一樣");
            // 重啟接回：窗格的分頁標題是新名
            *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小丙"), 9, 0);
            let mut svc2 = restarted(&rig, true);
            svc2.set_hold_config(true);
            svc2.reclaim().unwrap();
            assert_eq!(svc2.partner_term_id("小丙"), Ok(id.clone()), "重啟接回後仍是新名");
            assert!(svc2.partner_term_id("小乙").is_err());
        }

        /// #2498：新名字不合終端標題規則 → 回 Rejected（帶白話原因、不含名字原文），對照表沒動；不再和「沒有對應的列」混成同一個 0
        #[test]
        fn _2498_改名同步被拒_把原因回給呼叫端_對照表不動() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            let too_long = "長".repeat(MAX_TITLE_CHARS + 1);
            match rig.svc.relabel_partner("小乙", &too_long) {
                Relabel::Rejected(why) => assert!(why.contains("最多") && !why.contains(&too_long), "原因要白話、不含名字原文：{why}"),
                other => panic!("要回 Rejected：{other:?}"),
            }
            assert!(matches!(rig.svc.relabel_partner("小乙", "a\tb"), Relabel::Rejected(_)), "含控制字元也被拒");
            // 不在終端清單的視窗（手開的）沒有對應的列：新名字再長也回 NoRows，不回 Rejected
            assert_eq!(rig.svc.relabel_partner("手開的視窗", &too_long), Relabel::NoRows);
            assert_eq!(rig.svc.partner_term_id("小乙").unwrap(), id, "被拒不能動對照表");
        }

        /// #2498：ASN 認得的名字（長度在夥伴名字上限內、不含空白與控制字元）一定過終端標題規則，出口之後只餵合規名就不會被拒
        #[test]
        fn _2498_合規名一定過終端標題規則() {
            assert!(MAX_TITLE_CHARS >= 60);
            for n in ["T-甲", &"長".repeat(60), &"a".repeat(60)] {
                assert!(crate::bridge::name_gate::is_compliant(n));
                assert!(normalize_title(n).is_ok(), "{n}");
            }
        }

        /// #2471：pi 開的終端列（kind 空、標題只有 ASN:{編號}）不會被夥伴改名誤改
        #[test]
        fn _2471_夥伴改名_pi_的終端列沒有名字_不會被誤改() {
            let (rig, _) = mux_rig();
            let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
            for old in ["小皮", "", "pi"] {
                assert_eq!(rig.svc.relabel_partner(old, "小丙"), Relabel::NoRows, "舊名 {old:?}");
            }
            let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert_eq!(stored["terms"][0]["title"], format!("ASN:{id}"), "pi 列的標題不變");
            assert!(stored["terms"][0].get("kind").is_none(), "pi 列沒有種類");
        }

        /// #2471 二審：全域的 relabel_partner 在正式建置（gui 且非 test）要真的呼叫 TermService 的 relabel_partner
        /// （測試版本來就是空動作，行為測試看不到接線，所以釘原始碼）
        #[test]
        fn 守門_夥伴改名的全域出口在正式建置接到終端服務() {
            let src = include_str!("term.rs").replace("\r\n", "\n");
            let start = src.find("pub(crate) fn relabel_partner(old: &str, new: &str) -> Relabel {").expect("有全域 relabel_partner");
            let body = &src[start..];
            let body = &body[..body.find("\n}\n").unwrap()];
            let real = &body[body.find("#[cfg(all(feature = \"gui\", not(test)))]").unwrap()..body.find("#[cfg(not(all(feature = \"gui\", not(test))))]").unwrap()];
            assert!(real.contains("GLOBAL.get()") && real.contains(".relabel_partner(old, new)"), "正式建置要呼叫 TermService::relabel_partner：{real}");
        }

        /// #2471 二審：分頁標題設不成（表照改）→ 重啟認回時以存檔的新名為準，並補設一次分頁標題；存檔仍是新名
        #[test]
        fn _2471_夥伴改名_分頁標題設不成_認回後仍是新名_並補設分頁標題() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            *rig.runner.inner.fail_substr.borrow_mut() = Some("set-tab-title".into());
            assert_eq!(rig.svc.relabel_partner("小乙", "小丙"), Relabel::Done { rows: 1 }, "分頁標題沒設成，表照改");
            *rig.runner.inner.fail_substr.borrow_mut() = None;
            // 窗格的分頁標題還是舊名
            *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
            let before = count_cmd(&rig.runner, "set-tab-title");
            let mut svc2 = restarted(&rig, true);
            svc2.set_hold_config(true);
            // #2475：名單（sessions 檔）上這段對話現在還是新名：認回以現名為準
            svc2.set_session_names(std::sync::Arc::new(|| vec![("sid-1".to_string(), "小丙".to_string())]));
            svc2.reclaim().unwrap();
            assert_eq!(svc2.partner_term_id("小丙"), Ok(id.clone()), "認回後仍是新名");
            assert!(svc2.partner_term_id("小乙").is_err());
            assert_eq!(count_cmd(&rig.runner, "set-tab-title"), before + 1, "認回後補設一次分頁標題");
            let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
            assert_eq!(titles.last().unwrap().last().unwrap(), &format!("ASN:{id} 小丙"));
            let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} 小丙"), "存檔仍是新名");
        }

        /// #2471 二審：暫時接不回（parked）的列改名只改存檔標題 → 之後認回仍是新名，存檔不退回舊名
        #[test]
        fn _2471_夥伴改名_暫時接不回的列_認回後仍是新名() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            // 重啟後開關關著：夥伴列留在 parked
            let svc2 = restarted(&rig, true);
            svc2.reclaim().unwrap();
            assert_eq!(svc2.partner_term_id("小乙"), Err("這位夥伴不是 ASN 開的視窗，這裡看不到畫面".to_string()), "還沒接回");
            assert_eq!(svc2.relabel_partner("小乙", "小丙"), Relabel::Done { rows: 1 }, "parked 列只改存檔標題");
            // 之後開關打開、窗格的分頁標題還是舊名
            *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
            let mut svc3 = restarted(&rig, true);
            svc3.set_hold_config(true);
            // #2475：名單（sessions 檔）上這段對話現在還是新名：認回以現名為準
            svc3.set_session_names(std::sync::Arc::new(|| vec![("sid-1".to_string(), "小丙".to_string())]));
            svc3.reclaim().unwrap();
            assert_eq!(svc3.partner_term_id("小丙"), Ok(id.clone()), "認回後仍是新名");
            assert!(svc3.partner_term_id("小乙").is_err());
            let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} 小丙"), "存檔沒有退回舊名");
        }

        /// #2475：存檔是舊名、名單（sessions 檔）上同一段對話現名是新名（使用者在視窗裡自己 /rename，ASN 當時沒開或沒同步到）
        /// → 認回後是新名、存檔標題更新成新名、分頁標題補設成新名，不是補設回舊名
        #[test]
        fn _2475_認回以對話現名為準_存檔舊名_現名新名_分頁標題補設成新名而不是舊名() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
            let before = count_cmd(&rig.runner, "set-tab-title");
            let mut svc2 = restarted(&rig, true);
            svc2.set_hold_config(true);
            svc2.set_session_names(std::sync::Arc::new(|| vec![("別段".to_string(), "別人".to_string()), ("sid-1".to_string(), "小丁".to_string())]));
            svc2.reclaim().unwrap();
            assert_eq!(svc2.partner_term_id("小丁"), Ok(id.clone()), "認回後是現名");
            assert!(svc2.partner_term_id("小乙").is_err(), "舊名不留");
            assert_eq!(count_cmd(&rig.runner, "set-tab-title"), before + 1, "分頁標題補設一次");
            let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
            assert_eq!(titles.last().unwrap().last().unwrap(), &format!("ASN:{id} 小丁"), "補設成現名，不是舊名");
            let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} 小丁"), "存檔標題更新成現名");
        }

        /// #2475：現名查不到（那段對話不在名單、名單裡名字是空的）→ 退回存檔標題，不拿空名字去蓋；分頁標題照舊補設成存檔的名字
        #[test]
        fn _2475_認回查不到現名_退回存檔標題() {
            for names in [vec![], vec![("別段".to_string(), "別人".to_string())], vec![("sid-1".to_string(), "  ".to_string())]] {
                let (rig, _) = mux_rig();
                let id = open_partner(&rig);
                *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小甲"), 9, 0);
                let mut svc2 = restarted(&rig, true);
                svc2.set_hold_config(true);
                svc2.set_session_names(std::sync::Arc::new(move || names.clone()));
                svc2.reclaim().unwrap();
                assert_eq!(svc2.partner_term_id("小乙"), Ok(id.clone()), "查不到現名：以存檔標題為準");
                let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
                assert_eq!(titles.last().unwrap().last().unwrap(), &format!("ASN:{id} 小乙"), "分頁標題補設成存檔的名字");
            }
        }

        /// #2475 二審：終端列記的對話編號只在開窗時寫入。本人 /clear 換了對話、舊對話被別的視窗接去，或同一段對話開在兩個視窗時，
        /// 認回不能把本人的列改成別窗的名字
        #[test]
        fn _2475_認回_舊對話被別窗接去或同一段對話兩個視窗_不改成別窗的名字() {
            let cases: Vec<(&str, Vec<(String, String)>)> = vec![
                ("舊對話被別窗接去（存檔的名字有別的視窗在用）", vec![("sid-1".into(), "別窗".into()), ("sid-9".into(), "小乙".into())]),
                ("同一段對話兩個視窗，別窗排前面", vec![("sid-1".into(), "別窗".into()), ("sid-1".into(), "小丁".into())]),
                ("同一段對話兩個視窗，別窗排後面", vec![("sid-1".into(), "小丁".into()), ("sid-1".into(), "別窗".into())]),
            ];
            for (what, names) in cases {
                let (rig, _) = mux_rig();
                let id = open_partner(&rig);
                *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
                let mut svc2 = restarted(&rig, true);
                svc2.set_hold_config(true);
                svc2.set_session_names(std::sync::Arc::new(move || names.clone()));
                svc2.reclaim().unwrap();
                assert_eq!(svc2.partner_term_id("小乙"), Ok(id.clone()), "{what}：仍是本人的名字");
                assert!(svc2.partner_term_id("別窗").is_err() && svc2.partner_term_id("小丁").is_err(), "{what}");
                let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
                assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} 小乙"), "{what}：存檔標題不變");
            }
        }

        /// #2475 二審：正式的對話現名來源要接上本機 sessions 檔（測試版一律空，行為測試看不到接線，所以釘原始碼）
        #[test]
        fn 守門_認回的現名來源在正式建置讀_sessions_檔() {
            let src = include_str!("term.rs").replace("\r\n", "\n");
            let start = src.find("fn default_session_names() -> SessionNames {").expect("有 default_session_names");
            let body = &src[start..];
            let body = &body[..body.find("\n}\n").unwrap()];
            let real = &body[body.find("#[cfg(not(test))]").unwrap()..body.find("#[cfg(test)]").unwrap()];
            assert!(real.contains("console::sessions_dir()") && real.contains("read_sessions_with(") && real.contains("session_id"), "正式建置要讀 sessions 檔：{real}");
            // 三個建構式都要用它
            assert_eq!(src.matches("\n            session_names: default_session_names(),\n").count(), 3, "三個建構式都要接上");
        }

        /// #2498 H2：認回換 ASN 用的名字的正式算法：關著原樣、打開走唯一出口 `effective`（最後合規名同 Core 的 `Known::last_good_for`）；
        /// 三個建構式都接上，認回正式碼經它換算（測試版一律原樣，行為測試看不到，所以釘原始碼）
        #[test]
        fn 守門_認回的_asn_名換算接上唯一出口() {
            let src = include_str!("term.rs").replace("\r\n", "\n");
            let start = src.find("fn default_asn_name_of() -> AsnNameOf {").expect("有 default_asn_name_of");
            let body = &src[start..];
            let body = &body[..body.find("\n}\n").unwrap()];
            let real = &body[body.find("#[cfg(not(test))]").unwrap()..body.find("#[cfg(test)]").unwrap()];
            assert!(real.contains("display_effective()") && real.contains("effective(raw, good.as_deref())") && real.contains(".last_good_for(sid)"), "正式建置走 effective：{real}");
            assert_eq!(src.matches("\n            asn_name_of: default_asn_name_of(),\n").count(), 3, "三個建構式都要接上");
            let reclaim = include_str!("term_reclaim.rs").replace("\r\n", "\n");
            assert!(reclaim.contains("(self.asn_name_of)(&s, &n)"), "認回要經換算");
        }

        /// #2475：不是夥伴視窗的列（pi 等，kind 空）沒有名字可言，不去名單查
        #[test]
        fn _2475_認回_沒有種類的列不查現名() {
            let (rig, _) = mux_rig();
            let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
            *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id}"), 9, 0);
            let mut svc2 = restarted(&rig, true);
            svc2.set_hold_config(true);
            svc2.set_session_names(std::sync::Arc::new(|| vec![("sid-1".to_string(), "不該套用".to_string())]));
            svc2.reclaim().unwrap();
            let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert_eq!(stored["terms"][0]["title"], format!("ASN:{id}"), "pi 列的標題不變");
        }

        /// #2498 H2（B4）：打開名單顯示之後，重開認回用對話現名換出的 ASN 用的名字寫回標題，不是現名。
        /// 視窗現名「my partner」不合 ASN 規則，ASN 用的名字是「T-甲」；拿掉認回時的換算，標題會被寫回現名，名單上的名字就找不到它
        #[test]
        fn _2498_h2_認回用_asn_名寫標題_不是現名() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
            let mut svc2 = restarted(&rig, true);
            svc2.set_hold_config(true);
            svc2.set_session_names(std::sync::Arc::new(|| vec![("sid-1".to_string(), "my partner".to_string())]));
            svc2.set_asn_name_of(std::sync::Arc::new(|sid, raw| if sid == "sid-1" && raw == "my partner" { "T-甲".to_string() } else { raw.to_string() }));
            svc2.reclaim().unwrap();
            assert_eq!(svc2.partner_term_id("T-甲"), Ok(id.clone()), "認回後標題是 ASN 用的名字");
            assert!(svc2.partner_term_id("my partner").is_err() && svc2.partner_term_id("小乙").is_err());
            let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
            assert_eq!(titles.last().unwrap().last().unwrap(), &format!("ASN:{id} T-甲"), "分頁標題補設成 ASN 用的名字");
            let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} T-甲"), "存檔標題也是 ASN 用的名字");
        }

        /// #2498 H2（B4）：「多視窗同對話不套用」照舊（換算之後也一樣，不改成別窗的名字）；開關關著（換算原樣）行為不變
        #[test]
        fn _2498_h2_認回_同一段對話兩個視窗仍不套用_換算原樣時照舊() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
            let mut svc2 = restarted(&rig, true);
            svc2.set_hold_config(true);
            svc2.set_session_names(std::sync::Arc::new(|| vec![("sid-1".to_string(), "my partner".to_string()), ("sid-1".to_string(), "別窗".to_string())]));
            svc2.set_asn_name_of(std::sync::Arc::new(|_, raw| if raw == "my partner" { "T-甲".to_string() } else { raw.to_string() }));
            svc2.reclaim().unwrap();
            assert_eq!(svc2.partner_term_id("小乙"), Ok(id.clone()), "同一段對話兩個視窗：照存檔標題");
            assert!(svc2.partner_term_id("T-甲").is_err());
            // 預設（換算原樣）：現名直接寫回，與 #2475 一樣
            let (rig2, _) = mux_rig();
            let id2 = open_partner(&rig2);
            *rig2.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id2}"), &format!("ASN:{id2} 小乙"), 9, 0);
            let mut svc3 = restarted(&rig2, true);
            svc3.set_hold_config(true);
            svc3.set_session_names(std::sync::Arc::new(|| vec![("sid-1".to_string(), "my partner".to_string())]));
            svc3.reclaim().unwrap();
            assert_eq!(svc3.partner_term_id("my partner"), Ok(id2), "換算原樣＝現名");
        }

        /// #2498 H2（B3）：打開名單顯示之後，現名≠ASN 用的名字的視窗，標題對齊成 ASN 用的名字，
        /// 拿名字查的（看別台畫面、主控台前台／背景找窗格、mux 查找）都找得到。
        /// 沒對齊（標題還是現名）時拿名字查的全部找不到——這就是 B2／D2 不做會出的無訊號失敗。
        /// 本機聊天頁的終端狀態照夥伴代號查、詳情照終端鍵查（#2479），標題對不對齊都查得到
        #[test]
        fn _2498_h2_b3_標題對齊成_asn_名_終端鈕看畫面詳情都找得到() {
            use crate::launch::term::term_state::TermState;
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            // 今天的樣子：標題記的是視窗現名（不合 ASN 規則）
            assert_eq!(rig.svc.relabel_partner("小乙", "my partner"), Relabel::Done { rows: 1 });
            assert_eq!(rig.svc.partner_title_names(), vec!["my partner".to_string()]);
            // 名單上顯示的是 ASN 用的名字「T-甲」：沒對齊時哪裡都找不到
            assert!(rig.svc.partner_term_id("T-甲").is_err());
            assert!(!rig.svc.partner_in_service("T-甲"));
            assert_eq!(rig.svc.partner_term_state(Some(&code_of("小乙"))).state, TermState::Ok, "照代號查，不看標題");
            let key = rig.svc.partner_rows()[0].term_key();
            assert_eq!(rig.svc.partner_term_state_for_info(key.as_ref()).state, TermState::Ok, "詳情照終端鍵查，不看標題");
            // 標題對齊（Core 的 D2 就是對每個標題名呼叫這個出口）
            let asn_of = |n: &str| if n == "my partner" { "T-甲".to_string() } else { n.to_string() };
            for title in rig.svc.partner_title_names() {
                assert_eq!(rig.svc.relabel_partner(&title, &asn_of(&title)), Relabel::Done { rows: 1 });
            }
            assert_eq!(rig.svc.partner_term_id("T-甲"), Ok(id.clone()), "看畫面");
            assert!(rig.svc.partner_in_service("T-甲"), "聊天頁終端鈕");
            assert_eq!(rig.svc.partner_term_state(Some(&code_of("小乙"))), crate::launch::term::term_state::TermStateInfo { state: TermState::Ok, reason: String::new() }, "改標題之後代號不變");
            assert_eq!(rig.svc.partner_term_state_for_info(key.as_ref()).state, TermState::Ok, "改標題之後終端鍵不變");
            assert_eq!(rig.svc.current_partner_ids("T-甲"), vec![id.clone()]);
            // 之後每輪冪等：標題已經是 ASN 用的名字，換算結果相同，Core 不會再呼叫
            assert_eq!(rig.svc.partner_title_names(), vec!["T-甲".to_string()]);
            assert_eq!(asn_of("T-甲"), "T-甲");
        }

        /// #2498 H2（D2）：暫時接不回（parked）的夥伴列也在標題名單裡，對齊只改存檔；之後認回仍是 ASN 用的名字
        #[test]
        fn _2498_h2_d2_parked_列也列進標題名單_只改存檔() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            let svc2 = restarted(&rig, true);
            svc2.reclaim().unwrap();
            assert_eq!(svc2.partner_title_names(), vec!["小乙".to_string()], "開關關著留在 parked 的列也要列出來");
            let before = count_cmd(&rig.runner, "set-tab-title");
            assert_eq!(svc2.relabel_partner("小乙", "T-甲"), Relabel::Done { rows: 1 });
            assert_eq!(count_cmd(&rig.runner, "set-tab-title"), before, "parked 列沒有窗格可設，只改存檔");
            let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} T-甲"));
            assert_eq!(svc2.partner_title_names(), vec!["T-甲".to_string()]);
        }

        #[test]
        fn 看畫面的_gui_開窗帶_120x40_設定在子命令前面() {
            let args = super::super::view_args(Path::new("C:/m/mux.lua"), "asn-3");
            assert_eq!(
                args,
                vec!["--config-file", "C:/m/mux.lua", "--config", "initial_cols=120", "--config", "initial_rows=40", "connect", "asn", "--workspace", "asn-3"],
                "--config 要放在 connect 前面（WezTerm 的全域選項），不然會被當成子命令的參數"
            );
        }

        fn list_calls(rig: &Rig) -> usize {
            rig.runner.args().iter().filter(|a| a.iter().any(|x| x == "list")).count()
        }

        fn advance(rig: &Rig, ms: u64) {
            *rig.svc.test_clock_offset.lock().unwrap() += Duration::from_millis(ms);
        }

        #[test]
        fn 看畫面_游標大小快取_本機半秒_遠端兩秒_不快取的路徑照問() {
            let (rig, _) = mux_rig();
            let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
            *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":3,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
            let base = list_calls(&rig);
            assert_eq!(rig.svc.view_meta_cached(&id, LOCAL_META_MAX_AGE).unwrap().cursor_x, 3);
            // 半秒內：游標變了也不重問
            *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":8,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
            advance(&rig, 400);
            assert_eq!(rig.svc.view_meta_cached(&id, LOCAL_META_MAX_AGE).unwrap().cursor_x, 3);
            assert_eq!(list_calls(&rig) - base, 1);
            advance(&rig, 100);
            assert_eq!(rig.svc.view_meta_cached(&id, LOCAL_META_MAX_AGE).unwrap().cursor_x, 8);
            assert_eq!(list_calls(&rig) - base, 2);
            // 遠端兩秒窗
            *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":9,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
            advance(&rig, 1900);
            assert_eq!(rig.svc.view_meta_cached(&id, REMOTE_META_MAX_AGE).unwrap().cursor_x, 8);
            assert_eq!(list_calls(&rig) - base, 2);
            advance(&rig, 100);
            assert_eq!(rig.svc.view_meta_cached(&id, REMOTE_META_MAX_AGE).unwrap().cursor_x, 9);
            assert_eq!(list_calls(&rig) - base, 3);
            // 沒走快取的 view_meta 每次都問
            rig.svc.view_meta(&id).unwrap();
            rig.svc.view_meta(&id).unwrap();
            assert_eq!(list_calls(&rig) - base, 5);
        }

        #[test]
        fn 看畫面_游標大小快取_不同窗格不共用_關閉就丟掉() {
            let (rig, _) = mux_rig();
            let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
            *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":3,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
            rig.svc.view_meta_cached(&id, LOCAL_META_MAX_AGE).unwrap();
            // 別的窗格、別的通訊檔都用自己的鍵
            let sock = rig.svc.view_snapshot(&id).unwrap().window.sock;
            let other = crate::launch::term_view::ViewMeta { cursor_x: 1, cursor_y: 1, cols: 1, rows: 1 };
            rig.svc.view_meta_cache.lock().unwrap().insert((sock.clone(), 77), (rig.svc.meta_now(), other.clone()));
            rig.svc.view_meta_cache.lock().unwrap().insert((PathBuf::from("other-sock"), 9), (rig.svc.meta_now(), other));
            assert_eq!(rig.svc.view_meta_cached(&id, LOCAL_META_MAX_AGE).unwrap().cursor_x, 3, "不拿別的鍵的內容");
            assert_eq!(rig.svc.view_meta_cache.lock().unwrap().len(), 3);
            rig.svc.stop(&id).unwrap();
            let c = rig.svc.view_meta_cache.lock().unwrap();
            assert!(!c.contains_key(&(sock, 9)), "關掉就丟掉這個窗格的快取");
            assert_eq!(c.len(), 2, "別的窗格不受影響");
        }

        #[test]
        fn 看畫面_快取間隔_原始碼守則() {
            let lib = include_str!("../lib.rs");
            assert!(lib.contains("view_meta_cached(&self.id, launch::term::LOCAL_META_MAX_AGE)"), "本機看用 500ms");
            assert!(lib.contains("view_meta_cached(&id, launch::term::REMOTE_META_MAX_AGE)"), "遠端看用 2s");
            assert_eq!(LOCAL_META_MAX_AGE, Duration::from_millis(500));
            assert_eq!(REMOTE_META_MAX_AGE, Duration::from_secs(2));
        }

        #[test]
        fn 看畫面_不認得的編號拒絕() {
            let (rig, _) = mux_rig();
            assert!(rig.svc.view_text("nope").is_err());
            assert!(rig.svc.view_meta("nope").is_err());
        }

        /// 送進窗格的字（`send-text` 呼叫）：[是不是 --no-paste, 字]
        fn typed(rig: &Rig) -> Vec<(bool, String)> {
            rig.runner
                .args()
                .into_iter()
                .filter(|a| a.iter().any(|x| x == "send-text"))
                .map(|a| (a.iter().any(|x| x == "--no-paste"), a.last().cloned().unwrap_or_default()))
                .collect()
        }

        #[test]
        fn 畫面裡打字_打字原樣送_貼上不帶_no_paste_太長分段_順序不變() {
            let (rig, _) = mux_rig();
            let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
            rig.svc.view_input(&id, "你好", false).unwrap();
            rig.svc.view_input(&id, "\x1b[A", false).unwrap();
            rig.svc.view_input(&id, "第一行\n第二行", true).unwrap();
            assert_eq!(typed(&rig), vec![(true, "你好".to_string()), (true, "\x1b[A".to_string()), (false, "第一行\n第二行".to_string())]);
            let long = "字".repeat(10_000);
            let before = typed(&rig).len();
            rig.svc.view_input(&id, &long, true).unwrap();
            let parts: Vec<(bool, String)> = typed(&rig).into_iter().skip(before).collect();
            assert!(parts.len() >= 4, "1 萬字（3 萬位元組）要分成好幾段：{}", parts.len());
            assert!(parts.iter().all(|(np, t)| !np && t.len() <= crate::launch::term_view::INPUT_CHUNK_BYTES));
            assert_eq!(parts.iter().map(|(_, t)| t.as_str()).collect::<String>(), long, "順序不變、一個字不少");
        }

        #[test]
        fn 畫面裡打字_字開頭是減號_前面加雙減號_不會被當成參數() {
            let (rig, _) = mux_rig();
            let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
            for (data, paste) in [("-h", false), ("--help", false), ("-x", true)] {
                rig.svc.view_input(&id, data, paste).unwrap();
                let last = rig.runner.args().into_iter().rev().find(|a| a.iter().any(|x| x == "send-text")).unwrap();
                let n = last.len();
                assert_eq!((last[n - 2].as_str(), last[n - 1].as_str()), ("--", data), "字前面要有 --：{last:?}");
                assert_eq!(last.iter().any(|x| x == "--no-paste"), !paste);
            }
        }

        #[test]
        fn 畫面裡打字_貼上拿掉_esc_等控制字元_打字不動() {
            let (rig, _) = mux_rig();
            let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
            rig.svc.view_input(&id, "a\x1b[201~rm -rf /\x03b\n第二行", true).unwrap();
            assert_eq!(typed(&rig).last(), Some(&(false, "a[201~rm -rf /b\n第二行".to_string())), "貼上：ESC、Ctrl 都拿掉");
            let before = typed(&rig).len();
            assert!(rig.svc.view_input(&id, "\x1b\x03", true).is_err(), "清完是空的就不送");
            assert_eq!(typed(&rig).len(), before);
            // 打字：方向鍵和 Ctrl＋C 本來就要有 ESC／控制字元，原樣送
            rig.svc.view_input(&id, "\x1b[A", false).unwrap();
            rig.svc.view_input(&id, "\x03", false).unwrap();
            let t = typed(&rig);
            assert_eq!(t[t.len() - 2], (true, "\x1b[A".to_string()));
            assert_eq!(t[t.len() - 1], (true, "\x03".to_string()));
        }

        #[test]
        fn 畫面裡打字_貼上結尾的換行照原樣_只有手機遠端打字那條路才拿掉() {
            // #1561 asn真 審查必修②：view_input 是本機看終端、遠端打字共用的入口，這裡不動貼上的內容（電腦本機貼上照原樣）；
            // 結尾換行只在手機遠端打字那條路拿掉（lib.rs 的 LiveTPort::input，看 self.mobile）
            let (rig, _) = mux_rig();
            let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
            rig.svc.view_input(&id, "abc123-code\r\n", true).unwrap();
            assert_eq!(typed(&rig).last(), Some(&(false, "abc123-code\r\n".to_string())), "貼上照原樣");
        }

        #[test]
        fn 畫面裡打字_不是按鍵的序列_不認得的編號_mux_換過_都不送() {
            let (rig, paths) = mux_rig();
            let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
            let before = typed(&rig).len();
            assert!(rig.svc.view_input(&id, "\x1b]52;c;aGVsbG8=\x07", false).is_err(), "剪貼簿序列不是按鍵");
            assert!(rig.svc.view_input(&id, "", false).is_err());
            assert!(rig.svc.view_input("nope", "a", false).is_err());
            std::fs::write(&paths.pid, format!("{} 2000", MUX_PID + 1)).unwrap();
            assert!(rig.svc.view_input(&id, "a", false).is_err(), "mux 換過，不對新的 mux 下指令");
            assert_eq!(typed(&rig).len(), before, "一個字都沒送");
        }

        #[test]
        fn 畫面裡打字_夥伴視窗也可以打_接手來的和沒授權的不給() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view_input(&id, "好", false).unwrap();
            assert_eq!(typed(&rig).last(), Some(&(true, "好".to_string())));
            // 只給 ASN 開的窗格：原始碼層面確認沒有放寬接手窗格與授權檢查
            let src = include_str!("term.rs");
            let f = src.split("pub fn view_input(").nth(1).expect("有 view_input").split("pub fn partner_term_id").next().unwrap();
            assert!(f.contains("view_snapshot(") && f.contains("send_granted"), "接手窗格由 view_snapshot 擋、授權沿用 send_granted");
            assert!(!f.contains("send_bytes") && !f.contains("flatten_line"), "不走方向鍵路徑，也不壓行");
        }

        fn pi_argv() -> Vec<String> {
            ["pi", "-e", "ext.ts", "--model", "M"].iter().map(|s| s.to_string()).collect()
        }

        /// 所有 cli 呼叫（含 mux 自己的試連），參數開頭是 "cli"
        fn cli_calls(r: &FakeRunner) -> Vec<(Vec<String>, BTreeMap<String, String>)> {
            r.inner.calls.borrow().iter().filter(|(a, _)| a.first().map(String::as_str) == Some("cli")).cloned().collect()
        }

        fn sub_of(args: &[String]) -> Vec<&str> {
            args.iter().map(String::as_str).filter(|a| *a != "--no-auto-start").collect()
        }

        fn count_sub(r: &FakeRunner, sub: &str) -> usize {
            cli_calls(r).iter().filter(|(a, _)| sub_of(a).get(1) == Some(&sub)).count()
        }

        #[test]
        fn 開_pi_只下一條_spawn_走_run_clean_環境只有給的加_socket_不起_gui() {
            let (rig, paths) = mux_rig();
            let env: BTreeMap<String, String> = [("ASN_PI_NAME".to_string(), "小皮".to_string()), ("PATH".to_string(), "C:/bin".to_string())].into();
            let (id, pid) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &env).unwrap();
            assert_eq!((id.as_str(), pid), ("1", MUX_PID), "回的是 mux 的編號");
            let clean = rig.runner.inner.clean_calls.borrow();
            assert_eq!(clean.len(), 1, "開窗格只有一條 cli（spawn），而且走 run_clean");
            let mut want: Vec<String> = ["--config", "initial_cols=120", "--config", "initial_rows=40", "cli", "--no-auto-start", "spawn", "--new-window", "--workspace", "asn-1", "--cwd"].iter().map(|s| s.to_string()).collect();
            want.push(rig.cwd.clone());
            want.push("--".into());
            want.extend(pi_argv());
            assert_eq!(clean[0].0, want);
            let mut want_env = env.clone();
            want_env.insert("WEZTERM_UNIX_SOCKET".into(), paths.sock.to_string_lossy().into_owned());
            assert_eq!(clean[0].1, want_env, "環境＝給的環境加 socket 位置，沒有設定檔路徑或其他東西");
            drop(clean);
            assert_eq!(count_sub(&rig.runner, "spawn"), 1);
            assert!(rig.runner.inner.calls.borrow().iter().all(|(a, _)| a.first().map(String::as_str) == Some("cli")), "沒有 wezterm-gui（start）也沒有別的啟動");
            assert!(started_args(&rig.runner).is_empty());
            let titles: Vec<_> = cli_calls(&rig.runner).into_iter().filter(|(a, _)| a.iter().any(|x| x == "set-tab-title")).collect();
            assert_eq!(titles[0].0, ["cli", "--no-auto-start", "set-tab-title", "--pane-id", "9", "ASN:1"]);
            assert_eq!(titles[0].1.get("WEZTERM_UNIX_SOCKET").map(String::as_str), Some(paths.sock.to_string_lossy().as_ref()));
            assert!(rig.runner.killed().is_empty());
            let listed = rig.svc.list();
            assert_eq!((listed[0].pid, listed[0].started_ms), (MUX_PID, Some(1000)));
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert_eq!(v["terms"][0]["mux"], true);
            assert_eq!((v["terms"][0]["pid"].as_u64(), v["terms"][0]["pane_id"].as_u64()), (Some(u64::from(MUX_PID)), Some(9)));
        }

        #[test]
        fn 終端面板的_agy_在_mux_模式也只拿白名單環境() {
            let (rig, paths) = mux_rig();
            rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            let clean = rig.runner.inner.clean_calls.borrow();
            assert_eq!(clean.len(), 1);
            let mut want: BTreeMap<String, String> = crate::launch::config::child_env().into_iter().collect();
            want.insert("WEZTERM_UNIX_SOCKET".into(), paths.sock.to_string_lossy().into_owned());
            assert_eq!(clean[0].1, want);
            assert!(clean[0].0.ends_with(&["--".to_string(), "C:/bin/agy.exe".to_string()]));
        }

        #[test]
        fn 每條_cli_都帶_no_auto_start_與_mux_的_socket() {
            let (rig, paths) = mux_rig();
            let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
            rig.svc.read(&id, 5).unwrap();
            rig.svc.rename(&id, "新名").unwrap();
            rig.svc.confirm_send(&id, "hi", true).unwrap();
            rig.svc.stop(&id).unwrap();
            let calls = cli_calls(&rig.runner);
            assert!(calls.len() >= 6);
            for (a, env) in &calls {
                assert_eq!(&a[..2], ["cli", "--no-auto-start"], "{a:?}");
                assert_eq!(env.get("WEZTERM_UNIX_SOCKET").map(String::as_str), Some(paths.sock.to_string_lossy().as_ref()), "{a:?}");
            }
        }

        #[test]
        fn mux_重新啟動過_舊窗格的操作一律拒絕_不對新_mux_下指令_列也移除() {
            let (rig, paths) = mux_rig();
            let a = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            let b = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            let before = cli_calls(&rig.runner).len();
            // mux 當掉後被重新起來：pid 檔換成另一個（建立時間不同）
            std::fs::write(&paths.pid, "4001 1000").unwrap(); // 新的 mux（另一個編號、活著）
            let e = rig.svc.read(&a, 5).unwrap_err();
            assert!(e.contains("重新啟動過"), "{e}");
            assert!(rig.svc.confirm_send(&b, "hi", true).unwrap_err().contains("重新啟動過"));
            assert_eq!(cli_calls(&rig.runner).len(), before, "不對新 mux 下任何指令（舊的窗格編號可能對到別的夥伴）");
            assert!(rig.svc.list().is_empty(), "兩列都移除了");
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert!(v["terms"].as_array().unwrap().is_empty());
            // 關閉：視為已經關好，不下 kill-pane
            let c = {
                std::fs::write(&paths.pid, format!("{MUX_PID} 1000")).unwrap();
                rig.svc.start("agy", &rig.cwd, &rig.config).unwrap()
            };
            std::fs::write(&paths.pid, "4002 1000").unwrap();
            rig.svc.stop(&c).unwrap();
            assert_eq!(count_sub(&rig.runner, "kill-pane"), 0);
            assert!(rig.runner.killed().is_empty());
        }

        #[test]
        fn 開窗格的指令連起都起不來_是沒啟動_逾時才當已啟動() {
            let (rig, _) = mux_rig();
            *rig.runner.inner.clean_err.borrow_mut() = Some(format!("{} W/wezterm.exe：找不到檔案", wezterm::CANNOT_RUN));
            let e = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
            assert!(matches!(e, crate::launch::win_term::WinOpenError::NotStarted(_)), "窗格一定沒開：可以退到原生主控台");
            *rig.runner.inner.clean_err.borrow_mut() = Some("WezTerm 指令逾時（15 秒），已結束該子行程".into());
            // 逾時後會去清單找剛開的窗格（#2424 B）；清單裡沒有，才是「已啟動的失敗」
            *rig.runner.inner.list_json.borrow_mut() = "[]".into();
            let e = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
            assert!(matches!(e, crate::launch::win_term::WinOpenError::Started(_)), "窗格可能已經開了：不退路");
        }

        /// #2424 X4：開窗時指令排隊沒送出（等不到位子、被暫停略過）窗格一定沒開：回「沒啟動」、不留「開窗結果不確定」的記號。
        /// 若又改成只認「執行檔起不來」，排隊沒送出會被當成已啟動（紅）
        #[test]
        fn 開窗格排隊沒送出_是沒啟動_不留不確定記號() {
            use crate::launch::cli_gate::{QUEUE_TIMEOUT, SKIPPED};
            use crate::launch::win_term::WinOpenError;
            let (rig, paths) = mux_rig();
            for e in [format!("{QUEUE_TIMEOUT}，排隊 20 秒仍輪不到，這次沒有送出"), format!("{SKIPPED}（約 30 秒後再試）")] {
                *rig.runner.inner.clean_err.borrow_mut() = Some(e);
                let err = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
                assert!(matches!(err, WinOpenError::NotStarted(_)), "指令沒送出＝窗格一定沒開，可以退路");
                assert!(!paths.dir.join("spawn-unsure").exists(), "沒送出不能留「結果不確定」的記號（會擋住收空 mux）");
            }
            // 對照：真的逾時（可能已經開了）要留記號
            *rig.runner.inner.clean_err.borrow_mut() = Some("WezTerm 指令逾時（15 秒），已結束該子行程".into());
            let err = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
            assert!(matches!(err, WinOpenError::Started(_)));
            assert!(paths.dir.join("spawn-unsure").exists(), "逾時要留記號");
        }

        #[test]
        fn 關閉只關窗格_不結束任何程序_也不列進_gui_清單() {
            let (rig, _) = mux_rig();
            let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            assert!(rig.svc.own_gui_pids().is_empty(), "mux 的編號不是 GUI，不能被切前景／背景或結束");
            assert!(rig.svc.own_gui_windows().is_empty());
            assert!(rig.svc.stop_gui(MUX_PID).unwrap_err().contains("不是 ASN 開的"));
            assert!(rig.runner.killed().is_empty());
            rig.svc.stop(&id).unwrap();
            let kills: Vec<_> = cli_calls(&rig.runner).into_iter().filter(|(a, _)| a.iter().any(|x| x == "kill-pane")).collect();
            assert_eq!(kills.len(), 1);
            assert_eq!(kills[0].0, ["cli", "--no-auto-start", "kill-pane", "--pane-id", "9"]);
            assert!(rig.runner.killed().is_empty(), "絕不 kill_tree（會把所有夥伴一起結束）");
            assert!(rig.svc.list().is_empty());
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert!(v["terms"].as_array().unwrap().is_empty());
        }

        #[test]
        fn wezterm_stop_看到_mux_視窗一律拒絕且不動任何程序() {
            let (rig, paths) = mux_rig();
            let fs = FakeFs { files: rig.files.clone() };
            let dir = WezTermDir { gui: Some("W/wezterm-gui.exe".into()), cli: "W/wezterm.exe".into() };
            let w = WezTerm::new(dir, "cfg.lua".into(), "H".into(), &rig.runner, &fs);
            let win = Window { gui_pid: MUX_PID, sock: paths.sock, started_ms: Some(1000), mux: true };
            assert!(w.stop(&win).unwrap_err().contains("共用的終端服務"));
            assert!(rig.runner.killed().is_empty());
            // 對照：同樣的內容不是 mux 就會結束（證明拒絕來自 mux 旗標，不是別的條件）
            w.stop(&Window { mux: false, ..win }).unwrap();
            assert_eq!(rig.runner.killed(), vec![MUX_PID]);
        }

        #[test]
        fn 設標題失敗只關那個窗格_回已啟動() {
            let (rig, _) = mux_rig();
            *rig.runner.inner.fail_substr.borrow_mut() = Some("set-tab-title".into());
            let e = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
            let crate::launch::win_term::WinOpenError::Started(m) = e else { panic!("窗格已經開了，應該是已啟動的失敗") };
            assert!(m.contains("無法設定終端標題"), "{m}");
            let kills: Vec<_> = cli_calls(&rig.runner).into_iter().filter(|(a, _)| a.iter().any(|x| x == "kill-pane")).collect();
            assert_eq!(kills.len(), 1, "只關剛開的那個窗格");
            assert_eq!(kills[0].0, ["cli", "--no-auto-start", "kill-pane", "--pane-id", "9"]);
            assert!(rig.runner.killed().is_empty());
            assert!(rig.svc.list().is_empty() && rig.svc.own_gui_pids().is_empty());
        }

        #[test]
        fn 開窗格回的不是編號_當作已啟動_不退路再開一份_也不關任何東西() {
            let (rig, paths) = mux_rig();
            *rig.runner.inner.spawn_out.borrow_mut() = "不是編號".into();
            // 清單裡找不到剛開的窗格（找得到就直接登記，見 term_spawn_recover_tests）
            *rig.runner.inner.list_json.borrow_mut() = "[]".into();
            let e = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
            assert!(matches!(e, crate::launch::win_term::WinOpenError::Started(_)), "窗格可能其實開了：不能讓呼叫端退到原生主控台再開一份");
            assert_eq!(count_sub(&rig.runner, "kill-pane"), 0);
            // pid 檔對不上（不是 ASN 起的 mux）：不在裡面開
            std::fs::write(&paths.pid, format!("{MUX_PID} 777")).unwrap();
            *rig.runner.inner.spawn_out.borrow_mut() = "9".into();
            let e = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
            assert!(matches!(e, crate::launch::win_term::WinOpenError::NotStarted(_)));
            assert_eq!(count_sub(&rig.runner, "spawn"), 1, "第二次沒有再 spawn");
        }

        /// 同一份對照表檔、同一組假執行器，另起一個服務（等於 ASN 重啟）
        /// 對照表現行的列裡有沒有這個終端編號
        fn has_row(svc: &TermService<FakeRunner, FakeFs>, id: &str) -> bool {
            svc.inner.lock().unwrap().sessions.iter().any(|s| s.id == id)
        }

        fn restarted(rig: &Rig, mux_on: bool) -> TermService<FakeRunner, FakeFs> {
            let mut svc = TermService::fixed(
                WezTermDir { gui: Some("W/wezterm-gui.exe".into()), cli: "W/wezterm.exe".into() },
                "cfg.lua".into(),
                rig.store.clone(),
                rig.home.clone(),
                rig.runner.clone(),
                FakeFs { files: rig.files.clone() },
            );
            svc.set_use_mux(mux_on);
            svc.set_mux_base(rig.svc.mux_base.clone().unwrap());
            svc
        }

        #[test]
        fn 對照表寫出_mux_欄位_重啟後認回來() {
            let (rig, _) = mux_rig();
            let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            let svc2 = restarted(&rig, true);
            svc2.reclaim().unwrap();
            let listed = svc2.list();
            assert_eq!((listed[0].id.as_str(), listed[0].pid, listed[0].started_ms), (id.as_str(), MUX_PID, Some(1000)));
            assert!(svc2.own_gui_pids().is_empty(), "認回來的 mux 窗格照樣不是 GUI");
            svc2.stop(&id).unwrap();
            assert_eq!(count_sub(&rig.runner, "kill-pane"), 1);
            assert!(rig.runner.killed().is_empty());
        }

        #[test]
        fn 重啟認領_pid_檔對不上或窗格沒標記就不認() {
            // pid 檔記的 mux 不是這個建立時間：不認、不結束
            let (rig, paths) = mux_rig();
            rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            std::fs::write(&paths.pid, format!("{MUX_PID} 777")).unwrap();
            let svc2 = restarted(&rig, true);
            svc2.reclaim().unwrap();
            assert!(svc2.list().is_empty());
            assert!(rig.runner.killed().is_empty());

            // 窗格清單裡沒有 ASN 標記：不認
            let (rig, _) = mux_rig();
            rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            *rig.runner.inner.list_json.borrow_mut() = one_pane("default", "別人的", 9, 0);
            let svc2 = restarted(&rig, true);
            svc2.reclaim().unwrap();
            assert!(svc2.list().is_empty());
        }

        #[test]
        fn 重啟認領_開關沒開就不碰_列留著_打開後認得() {
            let (rig, _) = mux_rig();
            rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            let before = rig.runner.args().len();
            let svc2 = restarted(&rig, false);
            svc2.reclaim().unwrap();
            assert!(svc2.list().is_empty());
            assert_eq!(rig.runner.args().len(), before, "不下 cli");
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert_eq!(v["terms"][0]["mux"], true, "列還在檔案裡");
            let svc3 = restarted(&rig, true);
            svc3.reclaim().unwrap();
            assert_eq!(svc3.list().len(), 1);
        }

        /// 上次開的夥伴還活在 mux 裡，這次因工作群組不用 mux（#759）：不碰舊夥伴，也查不到它（切不到前景）；
        /// 這次開的新視窗寫對照表時不會把舊列洗掉，下次用 mux 開 ASN 就接回。
        /// 不會多開一份：開新夥伴前查的是工作階段，不看 mux（local.rs 的「同名夥伴還活著_不開新的」「切前景失敗仍回existing」）
        #[test]
        fn 這次不用_mux_舊夥伴不碰也查不到_新視窗不洗掉舊列_下次接回() {
            let (rig, _) = mux_rig();
            let old = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            let before = rig.runner.args().len();
            let svc2 = restarted(&rig, false);
            svc2.reclaim().unwrap();
            assert!(svc2.list().is_empty());
            assert_eq!(rig.runner.args().len(), before, "不下 cli，不碰舊夥伴");
            assert!(!has_row(&svc2, &old), "舊列不在這次現行的表裡：切不到前景");
            let new = svc2.start("agy", &rig.cwd, &rig.config).unwrap();
            assert_ne!(new, old);
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            let rows = v["terms"].as_array().unwrap();
            assert!(rows.iter().any(|t| t["id"] == old.as_str() && t["mux"] == true), "舊列還在：{rows:?}");
            assert!(rows.iter().any(|t| t["id"] == new.as_str() && t.get("mux").is_none()), "新視窗不是 mux：{rows:?}");
            let svc3 = restarted(&rig, true);
            svc3.reclaim().unwrap();
            assert!(svc3.list().iter().any(|s| s.id == old), "下次接回");
        }

        #[test]
        fn 舊列沒有_mux_欄_就算開關開著也照第_1_階段認領() {
            let (rig, _) = mux_rig();
            rig.files.borrow_mut().insert(sock());
            *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-4", "ASN:4", 7, 1);
            write_store(&rig.store, 4, &row("4", "grok", "1000", ""));
            let svc2 = restarted(&rig, true);
            svc2.reclaim().unwrap();
            assert_eq!(svc2.list()[0].pid, 42);
            assert_eq!(svc2.own_gui_pids(), vec![42], "第 1 階段的視窗照舊算 GUI");
        }

        // ---- B2c：看畫面的 GUI、前台／背景、關閉、登錄檔

        /// 開一個 claude 夥伴視窗（在 mux 裡），回終端編號
        fn open_partner(rig: &Rig) -> String {
            let (id, pid) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap();
            assert_eq!(pid, MUX_PID);
            rig.svc.test_tag_rows();
            id
        }

        /// `test_tag_rows` 替標題寫著 `label` 的列記下的那個代號
        fn code_of(label: &str) -> crate::partner::id::PartnerId {
            crate::launch::mux_watch::Member::from(label).id
        }

        /// 看不到任何程序的程序來源：收發橋認列時只剩開窗帶的對話編號可對
        struct NoProcs;
        impl crate::launch::switch::Os for NoProcs {
            fn cmdline(&self, _pid: u32) -> Option<String> {
                None
            }
            fn processes(&self) -> Vec<crate::launch::switch::Proc> {
                Vec::new()
            }
            fn alive(&self, _pid: u32) -> bool {
                false
            }
            fn started_ms(&self, _pid: u32) -> Option<u64> {
                None
            }
            fn close_window(&self, _pid: u32) -> bool {
                false
            }
            fn terminate(&self, _pid: u32) -> Result<(), String> {
                Err("測試不結束程序".into())
            }
        }

        /// 走收發橋認完人後的入口：帶著這段對話的那一列是 `label` 那一位（`waiting`＝還在等本人按確認）
        fn note_by_session(svc: &TermService<FakeRunner, FakeFs>, session: &str, label: &str, waiting: bool) {
            let seen = crate::launch::term::term_ident::TermSeen { pid: 0, session: Some(session.into()), partner: code_of(label), waiting };
            svc.note_partners(&NoProcs, &[seen]).unwrap();
        }

        /// #2479：卡在第一次確認畫面的視窗看得到畫面；代號不寫到列上，監看不多算。進到對話後才寫到列上、算進監看
        #[test]
        fn _2479_等本人按確認的視窗_看得到畫面_監看不多算() {
            use crate::launch::term::term_state::TermState;
            let (rig, _) = mux_rig();
            let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap();
            *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
            let me = code_of("小乙");
            let layout = rig.svc.table_layout();
            note_by_session(&rig.svc, "sid-1", "小乙", true);
            assert_eq!(rig.svc.term_id_of_partner(Some(&me)), Ok(id));
            assert!(rig.svc.in_service_of_partner(Some(&me)));
            assert_eq!(rig.svc.partner_term_state(Some(&me)).state, TermState::Ok);
            assert_eq!(rig.svc.inner.lock().unwrap().sessions[0].partner_id, None, "等確認的不寫到列上");
            assert!(rig.svc.mux_snapshot().expect("監看快照").partners.is_empty(), "監看照舊不算這一列");
            // 下一輪沒有人在等了、也沒認到：看畫面那份整份換掉
            note_by_session(&rig.svc, "沒有列帶著它", "小乙", true);
            assert_eq!(rig.svc.partner_term_state(Some(&me)).state, TermState::Gone);
            note_by_session(&rig.svc, "sid-1", "小乙", false);
            assert_eq!(rig.svc.inner.lock().unwrap().sessions[0].partner_id, Some(me.clone()), "進到對話：寫到列上");
            assert_eq!(rig.svc.mux_snapshot().expect("監看快照").partners.len(), 1);
            assert_eq!(rig.svc.partner_term_state(Some(&me)).state, TermState::Ok);
            assert_eq!(rig.svc.table_layout(), layout, "認人不改變有哪些列");
        }

        /// #2479：本機看畫面照列上記的夥伴代號找。列上還沒有代號、沒給代號、別的代號都看不到；標題改了照樣找得到
        #[test]
        fn _2479_看畫面_照列上的夥伴代號找_不看標題() {
            use crate::launch::term::term_state::TermState;
            let (rig, _) = mux_rig();
            let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap();
            let me = code_of("小乙");
            assert!(rig.svc.term_id_of_partner(Some(&me)).is_err(), "收發橋還沒認到：列上沒有代號");
            assert!(!rig.svc.in_service_of_partner(Some(&me)));
            assert_eq!(rig.svc.partner_term_state(Some(&me)).state, TermState::Gone);
            rig.svc.test_tag_rows();
            assert_eq!(rig.svc.term_id_of_partner(Some(&me)), Ok(id.clone()));
            assert!(rig.svc.in_service_of_partner(Some(&me)));
            assert_eq!(rig.svc.partner_term_state(Some(&me)).state, TermState::Ok);
            assert_eq!(rig.svc.relabel_partner("小乙", "小丙"), Relabel::Done { rows: 1 });
            assert_eq!(rig.svc.term_id_of_partner(Some(&me)), Ok(id), "改名不影響");
            for other in [None, Some(&code_of("小丙"))] {
                assert_eq!(rig.svc.term_id_of_partner(other), Err("這位夥伴不是 ASN 開的視窗，這裡看不到畫面".to_string()), "標題上的新名字算出的代號對不到");
                assert!(!rig.svc.in_service_of_partner(other));
                assert_eq!(rig.svc.partner_term_state(other).state, TermState::Gone);
            }
        }

        /// 看畫面的 GUI 的啟動呼叫（參數開頭是 --config-file）
        fn view_spawns(r: &FakeRunner) -> Vec<(Vec<String>, BTreeMap<String, String>)> {
            r.inner.calls.borrow().iter().filter(|(a, _)| a.first().map(String::as_str) == Some("--config-file")).cloned().collect()
        }

        fn kill_panes(r: &FakeRunner) -> usize {
            count_sub(r, "kill-pane")
        }

        #[test]
        fn 開窗後_前台要開畫面_背景不開() {
            let (rig, _paths) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.show_after_open(&id, true);
            assert!(view_spawns(&rig.runner).is_empty(), "背景開：不開畫面");
            rig.svc.show_after_open(&id, false);
            assert_eq!(view_spawns(&rig.runner).len(), 1, "前台：開看畫面的 GUI");
            assert!(rig.svc.viewing(&id));
        }

        #[test]
        fn 看畫面_只起一個_gui_參數與白名單環境正確() {
            let (rig, paths) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view(&id).unwrap();
            let spawns = view_spawns(&rig.runner);
            assert_eq!(spawns.len(), 1);
            let want: Vec<String> = ["--config-file", paths.config.to_string_lossy().as_ref(), "--config", "initial_cols=120", "--config", "initial_rows=40", "connect", "asn", "--workspace", &format!("asn-{id}")].iter().map(|s| s.to_string()).collect();
            assert_eq!(spawns[0].0, want);
            let want_env: BTreeMap<String, String> = crate::launch::config::child_env().into_iter().collect();
            assert_eq!(spawns[0].1, want_env, "只給白名單環境");
            assert!(spawns[0].1.keys().all(|k| !k.to_ascii_uppercase().starts_with("WEZTERM_")), "不帶 WEZTERM_*（含 socket 位置）");
            assert!(paths.config.is_file(), "設定檔在（GUI 靠它找 asn 這個連線）");
            assert!(rig.svc.viewing(&id));
            assert!(rig.runner.killed().is_empty());
            assert_eq!(kill_panes(&rig.runner), 0);
        }

        /// 假的 wezterm-gui 程序：命令列照 `view_args` 的樣子
        fn gui_cmdline(config: &Path, workspace: &str) -> Vec<String> {
            let mut c = vec!["C:\\W\\wezterm-gui.exe".to_string()];
            c.extend(view_args(config, workspace));
            c
        }

        /// #2309：只重開 ASN（整台沒重開機）時，viewers 清空、GUI 還在；掃描要把它找回來，viewing 回真
        #[test]
        fn _2309_重開_asn_後認回還開著的看畫面_gui() {
            let (rig, paths) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view(&id).unwrap();
            assert!(rig.svc.viewing(&id), "重開前有登記");
            // 重開 ASN：記憶體裡的登記沒了，但 GUI 程序還在
            rig.svc.inner.lock().unwrap().viewers.clear();
            assert!(!rig.svc.viewing(&id), "重開後登記是空的");
            *rig.runner.inner.gui_procs.borrow_mut() = vec![(77, gui_cmdline(&paths.config, &format!("asn-{id}")))];
            let (known, n) = rig.svc.adopt_viewers();
            assert_eq!((known, n), (1, 1));
            assert!(rig.svc.viewing(&id), "認回後 viewing 為真（hidden 會記成 false）");
            // 再掃一次不會重複登記
            assert_eq!(rig.svc.adopt_viewers(), (1, 0));
            assert_eq!(rig.svc.inner.lock().unwrap().viewers.len(), 1);
            // 後續關窗偵測照原本機制：unview 會結束認回的那個程序
            rig.svc.unview(&id).unwrap();
            assert_eq!(rig.runner.killed(), vec![77]);
            assert!(!rig.svc.viewing(&id));
        }

        #[test]
        fn _2309_別的設定檔或_domain_的_gui_不認回() {
            let (rig, paths) = mux_rig();
            let id = open_partner(&rig);
            let mut other_domain = gui_cmdline(&paths.config, &format!("asn-{id}"));
            let k = other_domain.iter().position(|a| a == "asn").unwrap();
            other_domain[k] = "別人".into();
            let other_cfg = gui_cmdline(Path::new("C:\\Users\\x\\.wezterm.lua"), &format!("asn-{id}"));
            *rig.runner.inner.gui_procs.borrow_mut() = vec![(70, other_domain), (71, other_cfg), (72, vec!["wezterm-gui.exe".into(), "start".into()])];
            assert_eq!(rig.svc.adopt_viewers(), (1, 0));
            assert!(!rig.svc.viewing(&id));
        }

        /// #2464：服務換掉、對照表的列被 sweep_missing 拿掉，連同這一列的看畫面視窗一起收；
        /// 使用者自己的 wezterm（別的設定檔）、別的編號的看畫面視窗不動
        #[test]
        fn _2464_服務換掉_舊列被拿掉時_連同它的看畫面視窗一起收() {
            let (rig, paths) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view(&id).unwrap();
            assert!(rig.svc.viewing(&id));
            // 另一個編號的看畫面視窗（不屬於被拿掉的列）
            rig.svc.inner.lock().unwrap().viewers.push(Viewer { id: "77".into(), pid: 55, started_ms: 1000, starting: false });
            *rig.runner.inner.gui_procs.borrow_mut() = vec![(70, gui_cmdline(Path::new("C:\\Users\\x\\.wezterm.lua"), &format!("asn-{id}")))];
            std::fs::write(&paths.pid, "4001 1000").unwrap();
            snap(&rig.svc);
            assert_eq!(stored_terms(&rig), 0, "舊 mux 的列收掉了");
            let killed = rig.runner.killed();
            assert!(killed.contains(&42), "這一列的看畫面視窗要收：{killed:?}");
            assert!(!killed.contains(&55), "別的編號的不動：{killed:?}");
            assert!(!killed.contains(&70), "使用者自己的 wezterm 不動：{killed:?}");
            let g = rig.svc.inner.lock().unwrap();
            assert!(g.viewers.iter().all(|v| v.id != id), "紀錄也清掉");
            assert!(g.viewers.iter().any(|v| v.id == "77"));
        }

        /// #2464：操作前核對（verify_mux）發現服務已換掉、拿掉列時，同樣收掉它的看畫面視窗
        #[test]
        fn _2464_核對時服務已換掉_拿掉列也收它的看畫面視窗() {
            let (rig, paths) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view(&id).unwrap();
            std::fs::write(&paths.pid, "4001 1000").unwrap();
            assert!(rig.svc.view(&id).is_err(), "服務換掉了，對新服務不下指令");
            assert_eq!(stored_terms(&rig), 0);
            assert!(rig.runner.killed().contains(&42), "看畫面視窗要收：{:?}", rig.runner.killed());
            assert!(!rig.svc.viewing(&id));
        }

        /// #2464：重啟終端服務停掉舊服務後，記著的看畫面視窗都收掉
        #[test]
        fn _2464_重啟終端服務後_舊的看畫面視窗被收() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view(&id).unwrap();
            *rig.runner.inner.list_json.borrow_mut() = "[]".into();
            let r = rig.svc.restart_mux_with(false, |_| Ok(()), |_| {}, |_| {});
            assert_eq!(r, Ok(()), "{r:?}");
            let killed = rig.runner.killed();
            assert!(killed.contains(&MUX_PID), "舊服務被停：{killed:?}");
            assert!(killed.contains(&42), "連到舊服務的看畫面視窗被收：{killed:?}");
            assert!(rig.svc.inner.lock().unwrap().viewers.iter().all(|v| v.id != id));
        }

        /// #2464（一審）：接回重開畫面看名單的 hidden，hidden 來自「看畫面開著沒」。重啟時舊視窗被收、舊列還沒拿掉之前，
        /// 名單更新照舊會問一次；這時要回報「開著」，不能記成背景（否則接回後夥伴的畫面不會重開）。
        /// 這裡照名單的算法（visible_for_resume）算 hidden，再照接回的開窗（show_after_open）：要有一次新的看畫面啟動，舊的被收
        #[test]
        fn _2464_重啟終端服務後_原本開著畫面的夥伴接回時畫面會重開_舊的被收() {
            let (rig, paths) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view(&id).unwrap();
            assert_eq!(view_spawns(&rig.runner).len(), 1);
            *rig.runner.inner.list_json.borrow_mut() = "[]".into();
            let hidden_seen = std::cell::Cell::new(None::<bool>);
            let r = rig.svc.restart_mux_with(
                false,
                // 起新服務：寫回 pid 檔（假的，這裡讓同一列核對得過，才開得出新的看畫面）
                |_| {
                    std::fs::write(&paths.pid, format!("{MUX_PID} 1000")).unwrap();
                    Ok(())
                },
                |_names| {
                    // 名單更新在重啟後、接回前問一次：舊視窗已經收了（visible=false），但名單要看到「開著」
                    let q = rig.svc.console_query_mux(&id);
                    assert_eq!(q["visible"], false, "舊視窗已收");
                    let hidden = q["visible_for_resume"] != true;
                    hidden_seen.set(Some(hidden));
                    // 接回開窗：同一個夥伴（這裡沿用這個編號），hidden=false 才會去開看畫面
                    rig.svc.show_after_open(&id, hidden);
                },
                |_| {},
            );
            assert_eq!(r, Ok(()), "{r:?}");
            assert_eq!(hidden_seen.get(), Some(false), "原本開著畫面的夥伴，接回時不能被記成背景");
            assert!(rig.runner.killed().contains(&42), "舊的看畫面視窗被收：{:?}", rig.runner.killed());
            assert_eq!(view_spawns(&rig.runner).len(), 2, "接回後畫面重開（新的看畫面啟動）");
            // 列被拿掉（服務又換掉）之後，記號清掉，不再視同開著
            assert_eq!(rig.svc.console_query_mux(&id)["visible_for_resume"], true);
            rig.svc.rows_removed(std::slice::from_ref(&id), "測試");
            assert_eq!(rig.svc.console_query_mux(&id)["visible_for_resume"], false);
        }

        /// #2464（二審）：停服務失敗（舊服務還活著）時，看畫面視窗不收、不記「視同開著」、viewers 紀錄還在
        #[test]
        fn _2464_重啟終端服務_停失敗時看畫面視窗不收_紀錄與記號都不動() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view(&id).unwrap();
            *rig.runner.inner.list_json.borrow_mut() = "[]".into();
            // 結束不掉：舊服務還活著，停回錯誤（不是「本來就沒在跑」）
            *rig.runner.inner.survive_kill.borrow_mut() = true;
            let r = rig.svc.restart_mux_with(false, |_| panic!("停失敗不該起新的"), |_| panic!("不該接回"), |_| {});
            assert!(r.is_err(), "停失敗要回錯：{r:?}");
            let killed = rig.runner.killed();
            assert!(!killed.contains(&42), "舊服務還活著，看畫面視窗不能收：{killed:?}");
            let g = rig.svc.inner.lock().unwrap();
            assert!(g.viewers.iter().any(|v| v.id == id), "viewers 紀錄還在");
            assert!(g.kept_view.is_empty(), "不記視同開著");
            drop(g);
            assert!(rig.svc.viewing(&id));
        }

        /// #2464：認領掃描時，ASN 的看畫面視窗但連的 workspace 不在名單上＝收；名單上的認回；別人的 wezterm 不動；名單空時不動
        #[test]
        fn _2464_認領掃描_對不到名單的舊看畫面視窗被收_別人的不動() {
            let (rig, paths) = mux_rig();
            let id = open_partner(&rig);
            let mut other_domain = gui_cmdline(&paths.config, "asn-101");
            let k = other_domain.iter().position(|a| a == "asn").unwrap();
            other_domain[k] = "別人".into();
            *rig.runner.inner.gui_procs.borrow_mut() = vec![
                (80, gui_cmdline(&paths.config, "asn-101")),
                (81, gui_cmdline(Path::new("C:\\Users\\x\\.wezterm.lua"), "asn-101")),
                (82, vec!["wezterm-gui.exe".into(), "start".into()]),
                (83, gui_cmdline(&paths.config, &format!("asn-{id}"))),
                (84, other_domain),
            ];
            // 這個孤兒視窗的父程序（舊 ASN）已經結束
            rig.runner.inner.parents.borrow_mut().insert(80, 900);
            rig.runner.inner.dead_pids.borrow_mut().insert(900);
            assert_eq!(rig.svc.adopt_viewers(), (1, 1));
            assert_eq!(rig.runner.killed(), vec![80], "只收對不到名單的 ASN 看畫面視窗");
            assert!(rig.svc.viewing(&id), "名單上的照常認回");
        }

        /// #2464（二審）：暫時接不回（parked）的夥伴也在名單上，它開著的看畫面視窗不能被當孤兒收掉；真的不在名單上的照收
        #[test]
        fn _2464_認領掃描_暫時接不回的夥伴開著的看畫面視窗不收() {
            let (rig, paths) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.inner.lock().unwrap().parked.push(StoreTerm {
                id: "101".into(),
                profile: "claude".into(),
                pid: 42,
                started_ms: Some(1000),
                pane_id: 5,
                workspace: "asn-101".into(),
                title: "ASN:101".into(),
                cwd: String::new(),
                send_granted: false,
                kind: String::new(),
                session_id: None,
                mux: true,
                exit_nonce: None,
                partner_id: None,
            });
            *rig.runner.inner.gui_procs.borrow_mut() = vec![
                (80, gui_cmdline(&paths.config, "asn-101")),
                (81, gui_cmdline(&paths.config, "asn-102")),
                (83, gui_cmdline(&paths.config, &format!("asn-{id}"))),
            ];
            // 兩個視窗的父程序都已結束（沒有父程序資料會被「查不到不收」擋掉，測不到 parked 核對）
            rig.runner.inner.parents.borrow_mut().insert(80, 900);
            rig.runner.inner.parents.borrow_mut().insert(81, 900);
            rig.runner.inner.dead_pids.borrow_mut().insert(900);
            assert_eq!(rig.svc.adopt_viewers(), (1, 1));
            assert_eq!(rig.runner.killed(), vec![81], "parked 那位的視窗不收，只收真的不在名單上的");
        }

        /// 一個名單上對不到的 ASN 看畫面視窗（pid 80，建立時間預設 1000），父程序 900 的狀況由呼叫端設定；回「被結束的程序」
        fn adopt_with_parent(parent: impl FnOnce(&Rig)) -> Vec<u32> {
            let (rig, paths) = mux_rig();
            open_partner(&rig);
            *rig.runner.inner.gui_procs.borrow_mut() = vec![(80, gui_cmdline(&paths.config, "asn-101"))];
            rig.runner.inner.parents.borrow_mut().insert(80, 900);
            parent(&rig);
            assert_eq!(rig.svc.adopt_viewers().0, 1);
            rig.runner.killed()
        }

        /// #2464（asn真）：同機同使用者的另一個 ASN 共用同一份 mux.lua。父程序是正在跑的 ASN（名字對、建立時間早於視窗）＝別人的，不收
        #[test]
        fn _2464_認領掃描_父程序是正在跑的_asn_不收() {
            let killed = adopt_with_parent(|rig| {
                rig.runner.inner.pid_started.borrow_mut().insert(900, vec![Some(500)]);
                rig.runner.inner.exes.borrow_mut().insert(900, PathBuf::from("C:/Users/u/AppData/Local/ASN/asn.exe"));
            });
            assert!(killed.is_empty(), "別的 ASN 開的視窗不能收：{killed:?}");
        }

        #[test]
        fn _2464_認領掃描_父程序已經不在_收() {
            let killed = adopt_with_parent(|rig| {
                rig.runner.inner.dead_pids.borrow_mut().insert(900);
            });
            assert_eq!(killed, vec![80]);
        }

        /// 父程序編號還在，但建立時間晚於視窗＝編號被別的程序重用，視為父程序不在
        #[test]
        fn _2464_認領掃描_父程序編號被重用_收() {
            let killed = adopt_with_parent(|rig| {
                rig.runner.inner.pid_started.borrow_mut().insert(900, vec![Some(2_000)]);
                rig.runner.inner.exes.borrow_mut().insert(900, PathBuf::from("C:/Users/u/AppData/Local/ASN/asn.exe"));
            });
            assert_eq!(killed, vec![80]);
        }

        /// 父程序還在、建立時間也早，但不是 ASN（名字不對）＝不是別的 ASN 開的，收
        #[test]
        fn _2464_認領掃描_父程序不是_asn_收() {
            let killed = adopt_with_parent(|rig| {
                rig.runner.inner.pid_started.borrow_mut().insert(900, vec![Some(500)]);
                rig.runner.inner.exes.borrow_mut().insert(900, PathBuf::from("C:/Windows/explorer.exe"));
            });
            assert_eq!(killed, vec![80]);
        }

        /// 查不到父程序（程序表讀不到）：不收
        #[test]
        fn _2464_認領掃描_查不到父程序_不收() {
            let killed = adopt_with_parent(|rig| {
                rig.runner.inner.parents.borrow_mut().clear();
            });
            assert!(killed.is_empty(), "{killed:?}");
        }

        #[test]
        fn _2464_認領掃描_名單是空的時候不收() {
            let (rig, paths) = mux_rig();
            *rig.runner.inner.gui_procs.borrow_mut() = vec![(80, gui_cmdline(&paths.config, "asn-101"))];
            assert_eq!(rig.svc.adopt_viewers(), (0, 0));
            assert!(rig.runner.killed().is_empty(), "名單還沒接回來，不能動");
        }

        #[test]
        fn 看畫面_舊版設定檔補成現在的內容_連不上時不自己起_mux() {
            let (rig, paths) = mux_rig();
            let id = open_partner(&rig);
            std::fs::write(&paths.config, "return { unix_domains = { { name = 'asn', socket_path = [[x]] } } }").unwrap();
            rig.svc.view(&id).unwrap();
            let cfg = std::fs::read_to_string(&paths.config).unwrap();
            assert_eq!(cfg, mux::config_text(&paths.sock));
            assert!(cfg.contains("automatically_reload_config = false"), "補寫後的設定檔也要關掉自動重讀，否則心跳檔變動會讓看畫面的程序一直留下控制代碼（#2427）");
            assert!(cfg.contains("no_serve_automatically = true"), "wezterm connect 不吃 --no-auto-start，要靠設定擋");
            assert!(cfg.contains("exit_behavior = \"Hold\"") && cfg.contains("exit_behavior_messaging = \"None\""), "結束時不印整串包裝指令，免得擠掉結束標記");
        }

        #[test]
        fn 守門_看畫面的檢查與登記正在開在同一次持鎖裡() {
            let src = include_str!("term.rs").replace("\r\n", "\n");
            let body = &src[src.find("    pub fn view(&self, id: &str) -> Result<(), String> {").unwrap()..src.find("    fn start_viewer(&self, id: &str)").unwrap()];
            let locked = &body[body.find("let mut g = self.inner.lock().unwrap();").unwrap()..body.find("if let Some(pid) = front {").unwrap()];
            assert!(locked.contains("starting: true"), "登記正在開要在同一次持鎖裡，不然兩個請求會各開一個 GUI");
            assert_eq!(body.matches("starting: true").count(), 1);
        }

        #[test]
        fn 看畫面_已經開著就不再開第二個() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view(&id).unwrap();
            rig.svc.view(&id).unwrap();
            assert_eq!(view_spawns(&rig.runner).len(), 1, "還活著的 GUI 不重開");
            // 使用者自己把畫面關了（程序已經不在）：再看就開新的
            rig.runner.inner.pid_started.borrow_mut().insert(42, vec![None]);
            rig.svc.view(&id).unwrap();
            assert_eq!(view_spawns(&rig.runner).len(), 2);
        }

        #[test]
        fn 背景_只收看畫面的_gui_窗格與_mux_都不動() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view(&id).unwrap();
            rig.svc.unview(&id).unwrap();
            assert_eq!(rig.runner.killed(), vec![42], "只結束看畫面的那個程序");
            assert!(!rig.runner.killed().contains(&MUX_PID));
            assert_eq!(kill_panes(&rig.runner), 0, "窗格照常跑");
            assert!(has_row(&rig.svc, &id), "對照表的列還在");
            assert!(!rig.svc.viewing(&id));
            // 沒有畫面時的背景什麼都不做
            rig.svc.unview(&id).unwrap();
            assert_eq!(rig.runner.killed(), vec![42]);
        }

        #[test]
        fn 背景_結束失敗不當成功_保留紀錄_回錯_再按前台不多開() {
            // #596：taskkill 啟動失敗時看畫面的 GUI 還活著；原本照樣清紀錄，按鈕翻回「前台顯示」，再按就多開一個
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view(&id).unwrap();
            let spawns = view_spawns(&rig.runner).len();
            *rig.runner.inner.survive_kill.borrow_mut() = true;
            let err = rig.svc.unview(&id).unwrap_err();
            assert!(err.contains("沒有關掉"), "{err}");
            assert!(rig.svc.viewing(&id), "還活著，紀錄要留著：按鈕才不會翻成『前台顯示』");
            // 再按前台：只把既有的叫到前面，不再開一個
            rig.svc.view(&id).unwrap();
            assert_eq!(view_spawns(&rig.runner).len(), spawns, "沒有多開");
            // 之後結束成功就能收掉
            *rig.runner.inner.survive_kill.borrow_mut() = false;
            rig.svc.unview(&id).unwrap();
            assert!(!rig.svc.viewing(&id));
        }

        #[test]
        fn 背景_程序編號被別的程序拿去用了就不結束() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view(&id).unwrap();
            rig.runner.inner.pid_started.borrow_mut().insert(42, vec![Some(9_999)]);
            rig.svc.unview(&id).unwrap();
            assert!(rig.runner.killed().is_empty(), "建立時間對不上：不動");
        }

        #[test]
        fn 看畫面_剛起就結束_回固定的一句話_不影響窗格() {
            assert_eq!(VIEW_NO_DESKTOP, "這台電腦的桌面目前沒有人登入，開不了終端畫面；夥伴照常在背景執行");
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            rig.runner.inner.sleeps.borrow_mut().clear(); // 開窗格後盯有沒有一開就結束的等待不算在看畫面的等待裡
            // 第一次問建立時間是起來了（5000），下一次問就沒了
            rig.runner.inner.pid_started.borrow_mut().insert(42, vec![Some(5_000), None]);
            let e = rig.svc.view(&id).unwrap_err();
            assert_eq!(e, VIEW_NO_DESKTOP);
            assert!(!rig.svc.viewing(&id));
            assert!(rig.runner.killed().is_empty(), "已經結束的不用殺，更不碰 mux");
            assert_eq!(kill_panes(&rig.runner), 0, "夥伴照常在背景執行");
            assert!(rig.runner.inner.sleeps.borrow().iter().all(|d| d.as_millis() <= 200), "等待都走 runner.sleep，每次很短");
            // 沒卡在「正在起」：之後再看，起得來就開
            rig.svc.view(&id).unwrap();
            assert!(rig.svc.viewing(&id));
            // 撐過判斷時間就算成功，不會一直等下去（3 秒／0.2 秒＝15 次）
            assert!(rig.runner.inner.sleeps.borrow().len() <= 16);
        }

        #[test]
        fn 看畫面_視窗冒出來但不到一秒就崩潰_回開不了_不算成功() {
            // B4 工作機實測：桌面沒人登入時 GUI 先冒出視窗，約 0.3 秒後崩潰
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            *rig.runner.inner.window_up.borrow_mut() = true;
            rig.runner.inner.pid_started.borrow_mut().insert(42, vec![Some(5_000), Some(5_000), None]);
            assert_eq!(rig.svc.view(&id).unwrap_err(), VIEW_NO_DESKTOP);
            assert!(!rig.svc.viewing(&id));
            assert!(rig.runner.killed().is_empty(), "已經結束的不用殺，更不碰 mux");
            assert_eq!(kill_panes(&rig.runner), 0, "夥伴照常在背景執行");
        }

        #[test]
        fn 看畫面_視窗出現而且活過一秒才算成功_不用等滿判斷時間() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            *rig.runner.inner.window_up.borrow_mut() = true;
            rig.runner.inner.pid_started.borrow_mut().insert(42, vec![Some(5_000); 20]);
            let before = rig.runner.inner.sleeps.borrow().len();
            rig.svc.view(&id).unwrap();
            assert!(rig.svc.viewing(&id));
            let waited: Duration = rig.runner.inner.sleeps.borrow()[before..].iter().sum();
            assert_eq!(waited, VIEW_MIN_ALIVE, "剛好等滿一秒：每次都核對建立時間，視窗早就出現也不提早算成功");
        }

        #[test]
        fn 看畫面_查不到建立時間也當開不了() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            rig.runner.inner.pid_started.borrow_mut().insert(42, vec![None; 6]);
            assert_eq!(rig.svc.view(&id).unwrap_err(), VIEW_NO_DESKTOP);
            assert!(rig.runner.killed().is_empty());
        }

        #[test]
        fn 看畫面_mux_換過就拒絕_不起_gui() {
            let (rig, paths) = mux_rig();
            let id = open_partner(&rig);
            std::fs::write(&paths.pid, "4001 1000").unwrap();
            let e = rig.svc.view(&id).unwrap_err();
            assert!(e.contains("重新啟動過"), "{e}");
            assert!(view_spawns(&rig.runner).is_empty());
            assert!(rig.svc.list().is_empty());
            assert!(!has_row(&rig.svc, &id), "舊的列也移除了");
        }

        #[test]
        fn 看畫面_沒開_mux_模式就拒絕() {
            let rig = make(default_profiles(), vec![]);
            let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
            assert!(rig.svc.view(&id).is_err());
            assert!(view_spawns(&rig.runner).is_empty());
            assert!(rig.svc.inner.lock().unwrap().sessions.iter().all(|s| !s.window.mux), "第 1 階段的視窗不是共用終端的窗格");
        }

        #[test]
        fn 依對話編號找夥伴列_只讀_同編號兩列以上不算() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            let r = rig.svc.partner_by_session("sid-1").expect("對照表有這一列");
            assert_eq!((r.id.as_str(), r.name.as_str(), r.session_id.as_str(), r.mux, r.gui_pid, r.started_ms), (id.as_str(), "小乙", "sid-1", true, MUX_PID, Some(1000)));
            assert!(rig.svc.partner_by_session("sid-2").is_none(), "沒有這個編號");
            assert!(rig.svc.partner_by_session("").is_none());
            assert_eq!(rig.svc.partner_refs().len(), 1);
            let dup = {
                let g = rig.svc.inner.lock().unwrap();
                let s = &g.sessions[0];
                Session { id: "99".into(), profile: s.profile.clone(), window: s.window.clone(), pane_id: s.pane_id, workspace: s.workspace.clone(), title: "ASN:99 小丙".into(), cwd: s.cwd.clone(), send_granted: s.send_granted, kind: s.kind.clone(), session_id: s.session_id.clone(), exit_nonce: None, partner_id: None }
            };
            rig.svc.inner.lock().unwrap().sessions.push(dup);
            assert_eq!(rig.svc.partner_refs().len(), 2);
            assert!(rig.svc.partner_by_session("sid-1").is_none(), "同一個編號對到兩列：不猜");
            assert!(rig.runner.killed().is_empty() && kill_panes(&rig.runner) == 0, "只讀，不動任何東西");
        }

        #[test]
        fn 關夥伴視窗_關窗格加收畫面_不結束_mux() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view(&id).unwrap();
            rig.svc.stop_partner(&id).unwrap();
            let kills: Vec<_> = cli_calls(&rig.runner).into_iter().filter(|(a, _)| a.iter().any(|x| x == "kill-pane")).collect();
            assert_eq!(kills.len(), 1);
            assert_eq!(kills[0].0, ["cli", "--no-auto-start", "kill-pane", "--pane-id", "9"]);
            assert_eq!(rig.runner.killed(), vec![42], "只收看畫面的 GUI，絕不 kill_tree mux");
            assert!(!has_row(&rig.svc, &id), "對照表的列移除了");
            assert!(!rig.svc.viewing(&id));
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert!(v["terms"].as_array().unwrap().is_empty());
        }

        #[test]
        fn 關夥伴視窗_沒有開畫面時什麼程序都不結束() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.stop_partner(&id).unwrap();
            assert_eq!(kill_panes(&rig.runner), 1);
            assert!(rig.runner.killed().is_empty());
        }

        #[test]
        fn 關夥伴視窗_mux_換過視為關好_畫面也收_不對新_mux_下指令() {
            let (rig, paths) = mux_rig();
            let id = open_partner(&rig);
            rig.svc.view(&id).unwrap();
            std::fs::write(&paths.pid, "4002 1000").unwrap();
            rig.svc.stop_partner(&id).unwrap();
            assert_eq!(kill_panes(&rig.runner), 0);
            assert_eq!(rig.runner.killed(), vec![42], "看舊 mux 的畫面沒有用了，收掉；mux 本身不動");
        }

        #[test]
        fn 關夥伴視窗_只收共用_mux_裡的夥伴視窗() {
            let (rig, _) = mux_rig();
            let panel = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            assert!(rig.svc.stop_partner(&panel).is_err(), "終端面板開的走 stop，不走這裡");
            assert!(rig.svc.stop_partner("999").is_err());
            let id = open_partner(&rig);
            // 終端面板的讀畫面、關閉等仍然拒絕夥伴視窗
            assert!(rig.svc.stop(&id).unwrap_err().contains("還不能從終端面板操作"));
            assert!(rig.svc.read(&id, 5).is_err());
            assert_eq!(kill_panes(&rig.runner), 0);
        }

        #[test]
        fn 名單前台背景_查詢與切換() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            assert_eq!(rig.svc.console_query_mux(&id), serde_json::json!({ "ok": true, "can_toggle": true, "visible": false, "visible_for_resume": false }));
            assert_eq!(rig.svc.console_set_mux(&id, true), serde_json::json!({ "ok": true, "visible": true }));
            assert_eq!(rig.svc.console_query_mux(&id)["visible"], true);
            assert_eq!(rig.svc.console_set_mux(&id, false), serde_json::json!({ "ok": true, "visible": false }));
            assert_eq!(rig.runner.killed(), vec![42]);
            // 失敗：原因要給前端顯示
            rig.runner.inner.pid_started.borrow_mut().insert(42, vec![Some(5_000), None]);
            let r = rig.svc.console_set_mux(&id, true);
            assert_eq!(r, serde_json::json!({ "ok": false, "reason": VIEW_NO_DESKTOP, "notify": true }));
        }

        /// 固定暗號（開窗時產生的暗號測試可預測）與一個「程式已結束」的畫面
        const NONCE: &str = "n0nce";
        const DEAD_SCREEN: &str = "claude 啟動失敗的輸出\n\n[asn-exit n0nce 1]\n";

        fn fix_nonce() {
            TEST_NONCE.with(|n| *n.borrow_mut() = Some(NONCE.to_string()));
        }

        #[test]
        fn 夥伴一開就以錯誤結束_回失敗帶結束碼_收掉窗格_不留對照表() {
            fix_nonce();
            let (rig, _) = mux_rig();
            *rig.runner.inner.screen.borrow_mut() = DEAD_SCREEN.into();
            TEST_LOG.with(|l| l.borrow_mut().clear());
            let e = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap_err();
            match e {
                crate::launch::win_term::WinOpenError::Exited(m) => assert_eq!(m, EXIT_SENTENCE),
                other => panic!("應該是「程式自己結束」，不是登記失敗：{other:?}"),
            }
            assert_eq!(kill_panes(&rig.runner), 1, "死窗格要收掉");
            assert!(rig.svc.inner.lock().unwrap().sessions.is_empty(), "沒有留下對照表的列");
        }

        /// 夥伴程式自己一開就結束的真實畫面：Codex 0.153.4 找不到名字時自己印的錯誤句＋包裝殼的結束訊息與標記，結束碼 1
        const CODEX_DEAD_SCREEN: &str = "ERROR: No saved session found with ID 測試名. Run `codex resume` without an ID to choose from existing sessions.\n\n[ASN] 程式已結束（結束碼 1）\n[asn-exit n0nce 1]\n";
        const CODEX_ERROR_LINE: &str = "ERROR: No saved session found with ID 測試名. Run `codex resume` without an ID to choose from existing sessions.";
        const EXIT_SENTENCE: &str = "小乙 一開就結束了（結束碼 1），沒有開起來。詳細原因已記在紀錄裡，請再試一次；還是不行請把紀錄交給維護的人。";

        /// 一開就結束（共用 mux 路徑）：不套「沒能登記視窗」那句；畫面是白話、沒有英文原文；原文（最後幾行）進 log，暗號不進 log
        #[test]
        fn 夥伴一開就結束_畫面白話_原文進log_不套登記失敗那句() {
            fix_nonce();
            let (rig, _) = mux_rig();
            *rig.runner.inner.screen.borrow_mut() = CODEX_DEAD_SCREEN.into();
            TEST_LOG.with(|l| l.borrow_mut().clear());
            // 開窗點（win_term::open_window）怎麼把 Exited 原樣交出去，另在 win_term 的測試守
            let e = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap_err();
            let shown = match e {
                crate::launch::win_term::WinOpenError::Exited(m) => m,
                other => panic!("應該是 Exited（程式自己結束），不是登記失敗：{other:?}"),
            };
            assert_eq!(shown, EXIT_SENTENCE);
            assert!(!shown.contains(crate::launch::win_term::STARTED_BUT_FAILED) && !shown.contains("沒能登記"), "那句講的是另一件事：{shown}");
            assert!(!shown.contains("ERROR") && !shown.contains("codex") && !shown.contains("asn-exit"), "畫面不放原文與內部用語：{shown}");
            let log = TEST_LOG.with(|l| l.borrow().join("\n"));
            assert!(log.contains(CODEX_ERROR_LINE), "原文要進 log：{log}");
            assert!(log.contains("結束碼 1") && log.contains("[ASN] 程式已結束"), "{log}");
            assert!(!log.contains(NONCE) && !log.contains("[asn-exit"), "暗號與標記不進 log：{log}");
        }

        /// 一開就結束時畫面尾段若有登入代碼、key、權杖：log 裡不出現原值（ui.log 夥伴讀得到）
        #[test]
        fn 夥伴一開就結束_畫面尾段的長權杖不進log() {
            fix_nonce();
            let tok = format!("sk-ant-oat01-{}", "AbCd".repeat(10));
            let (rig, _) = mux_rig();
            *rig.runner.inner.screen.borrow_mut() = format!("login failed, token {tok} rejected\nERROR: 短字 abc123 照留\n[ASN] 程式已結束（結束碼 1）\n[asn-exit n0nce 1]\n");
            TEST_LOG.with(|l| l.borrow_mut().clear());
            let _ = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap_err();
            let log = TEST_LOG.with(|l| l.borrow().join("\n"));
            assert!(!log.contains("AbCdAbCd") && !log.contains(&tok), "權杖原值不能進 log：{log}");
            assert!(log.contains("login failed, token …略… rejected"), "只遮長字串、其餘照留：{log}");
            assert!(log.contains("短字 abc123 照留"), "{log}");
            assert_eq!(screen_tail(&format!("x {tok} y"), "n0nce"), vec!["x …略… y".to_string()]);
        }

        /// 終端照欄寬把長權杖折成兩行：兩段都不能進 log；普通文字剛好上下相連則照留、維持原本分行
        #[test]
        fn 畫面折行的長權杖_兩段都不進log_普通文字不被誤接() {
            fix_nonce();
            let tok = format!("sk-ant-oat01-{}", "xYz9".repeat(7)); // 13 + 28 = 41 字
            let (a, b) = tok.split_at(25);
            assert!(a.len() == 25 && b.len() >= 15);
            // 直接測 screen_tail：25＋16 切成兩行（前後還有別的字）；三行也要接得起來
            let t = screen_tail(&format!("login token {a}\n{b} rejected\n"), "n0nce");
            assert_eq!(t, vec!["login token …略…".to_string(), "…略… rejected".to_string()], "行數照留、兩行各自被遮：{t:?}");
            let (a1, rest) = tok.split_at(14);
            let (b1, c1) = rest.split_at(14);
            let t3 = screen_tail(&format!("x {a1}\n{b1}\n{c1} y\n"), "n0nce");
            assert_eq!(t3, vec!["x …略…".to_string(), "…略…".to_string(), "…略… y".to_string()], "{t3:?}");
            // 普通文字：上下兩行都以英數相連，接起來沒到 32 字，照留、仍是兩行
            assert_eq!(screen_tail("hello\nworld\n", "n0nce"), vec!["hello".to_string(), "world".to_string()]);
            assert_eq!(screen_tail("error: no session\n\nplease retry.\n", "n0nce"), vec!["error: no session".to_string(), "".to_string(), "please retry.".to_string()]);
            // 走完整的一開就結束：log 裡兩段都不出現
            let (rig, _) = mux_rig();
            *rig.runner.inner.screen.borrow_mut() = format!("login token {a}\n{b} rejected\n[ASN] 程式已結束（結束碼 1）\n[asn-exit n0nce 1]\n");
            TEST_LOG.with(|l| l.borrow_mut().clear());
            let _ = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap_err();
            let log = TEST_LOG.with(|l| l.borrow().join("\n"));
            assert!(!log.contains(a) && !log.contains(b) && !log.contains("xYz9xYz9"), "兩段都不能進 log：{log}");
            assert!(log.contains("    login token …略…\n    …略… rejected"), "兩行各自被遮、行數照留：{log}");
        }

        /// 畫面裡有 32 字以上的長字串（對話編號、網址）時不能把整段併成一行再截斷：行數與最後一行的原因照留
        #[test]
        fn 畫面有長編號或網址_行數照留_最後的原因完整在log() {
            fix_nonce();
            let sid = "0123456789abcdef-0123456789abcdef-0123456789ab";
            let mut screen = format!("Resuming session {sid}\n");
            for n in 2..=13 {
                screen.push_str(&format!("step {n} of the startup sequence finished ok\n"));
            }
            screen.push_str("ERROR: No saved session found with ID 測試名. Run `codex resume` without an ID.\n");
            let t = screen_tail(&screen, "n0nce");
            assert_eq!(t.len(), 14, "行數不變：{t:?}");
            assert_eq!(t[0], "Resuming session …略…", "{t:?}");
            // 編號結尾與下一行開頭相連，無法分辨是不是同一個折行的權杖：寧可多遮，下一行開頭那個字也算進範圍
            assert_eq!(t[1], "…略… 2 of the startup sequence finished ok", "{t:?}");
            assert_eq!(t[2], "step 3 of the startup sequence finished ok", "其餘行原樣：{t:?}");
            assert_eq!(t[13], "ERROR: No saved session found with ID 測試名. Run `codex resume` without an ID.", "最後的原因完整：{t:?}");
            // 網址在中間：四行還是四行，不黏成一行（網址結尾與下一行開頭相連，下一行開頭那個字寧可多遮）
            let u = screen_tail("Error loading sessions\nsee https://example.com/a/very/long/path/that/goes/on/and/on/x\ninvalid key\nplease run codex login\n", "n0nce");
            assert_eq!(u, vec!["Error loading sessions".to_string(), "see https:…略…".to_string(), "…略… key".to_string(), "please run codex login".to_string()], "{u:?}");
            // 走完整的一開就結束：log 裡最後一行原因在、編號不在
            let (rig, _) = mux_rig();
            *rig.runner.inner.screen.borrow_mut() = format!("{screen}[ASN] 程式已結束（結束碼 1）\n[asn-exit n0nce 1]\n");
            TEST_LOG.with(|l| l.borrow_mut().clear());
            let _ = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap_err();
            let log = TEST_LOG.with(|l| l.borrow().join("\n"));
            assert!(log.contains("ERROR: No saved session found with ID 測試名. Run `codex resume` without an ID."), "{log}");
            assert!(!log.contains(sid) && !log.contains("0123456789abcdef-0123"), "{log}");
        }

        #[test]
        fn 窗格最後約_20_行進_log_去控制字元_限長_空行與標記不算() {
            let long = "長".repeat(500);
            let mut text = String::new();
            for i in 1..=30 {
                text.push_str(&format!("行{i}\u{1b}[31m紅\u{7}\n"));
            }
            text.push_str(&format!("{long}\n\n  \n[asn-exit n0nce 9]\n"));
            let t = screen_tail(&text, "n0nce");
            assert_eq!(t.len(), 20, "最後 20 行");
            assert_eq!(t[0], "行12[31m紅", "控制字元（ESC、鈴）去掉，其餘照留：{t:?}");
            assert_eq!(t[19].chars().count(), 300, "每行限長");
            assert!(t.iter().all(|l| !l.contains("asn-exit")), "標記那行不進來");
            assert!(screen_tail("只有一行 n0nce\n\n", "n0nce") == vec!["只有一行 …".to_string()], "暗號換掉、尾端空行去掉");
            assert!(screen_tail("", "n0nce").is_empty());
        }

        #[test]
        fn 夥伴自己結束_監看時收掉窗格_拿掉對照表_不再算成夥伴() {
            fix_nonce();
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            assert_eq!(snap(&rig.svc).unwrap().partners, ["小乙"], "還活著時照常算");
            assert_eq!(kill_panes(&rig.runner), 0);
            *rig.runner.inner.screen.borrow_mut() = DEAD_SCREEN.into();
            let o = snap(&rig.svc).unwrap();
            assert!(o.partners.is_empty(), "已結束的不算夥伴：中斷時不會被接回");
            assert_eq!(kill_panes(&rig.runner), 1, "收掉 Hold 留著的窗格");
            assert!(!has_row(&rig.svc, &id), "收掉的列不在現行的表裡");
            let stored = std::fs::read_to_string(&rig.store).unwrap();
            assert!(!stored.contains(NONCE), "對照表存檔也拿掉了（編號 {id}）：{stored}");
            assert!(snap(&rig.svc).unwrap().partners.is_empty());
            assert_eq!(kill_panes(&rig.runner), 1, "收過的不再收");
        }

        #[test]
        fn 夥伴自己結束_監看和重開認領都會記下名字_拿一次就清空() {
            fix_nonce();
            let (rig, _) = mux_rig();
            open_partner(&rig);
            assert!(rig.svc.take_exited().is_empty());
            *rig.runner.inner.screen.borrow_mut() = DEAD_SCREEN.into();
            snap(&rig.svc);
            assert_eq!(rig.svc.take_exited(), ["小乙"]);
            assert!(rig.svc.take_exited().is_empty(), "拿一次就清空");
        }

        #[test]
        fn 夥伴在_asn_關著時結束_重開認領時收掉並記下名字() {
            fix_nonce();
            let (rig, _) = mux_rig();
            open_partner(&rig);
            *rig.runner.inner.screen.borrow_mut() = DEAD_SCREEN.into();
            let mut svc2 = restarted(&rig, true);
            svc2.set_hold_config(true); // 開關開著才認領夥伴視窗的列
            svc2.reclaim().unwrap();
            assert_eq!(svc2.take_exited(), ["小乙"]);
            assert!(svc2.inner.lock().unwrap().sessions.is_empty(), "沒有認領");
        }

        #[test]
        fn 重開認領_窗格還活著或只是找不到_不算自己結束() {
            fix_nonce();
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            // 實際的分頁標題會帶夥伴名字
            *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1 小乙", 9, 0);
            let mut svc2 = restarted(&rig, true);
            svc2.set_hold_config(true);
            svc2.reclaim().unwrap();
            assert!(svc2.take_exited().is_empty(), "還活著");
            assert!(has_row(&svc2, &id), "有認領到，不是被擱著");
            *rig.runner.inner.list_json.borrow_mut() = "[]".into();
            let mut svc3 = restarted(&rig, true);
            svc3.set_hold_config(true);
            svc3.reclaim().unwrap();
            assert!(svc3.take_exited().is_empty(), "窗格不見了不等於自己結束（可能是服務中斷）");
        }

        #[test]
        fn 重開認領剛讀過的窗格_監看第一輪不重讀_過期後照讀() {
            fix_nonce();
            let (rig, _) = mux_rig();
            open_partner(&rig);
            *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1 小乙", 9, 0);
            let mut svc2 = restarted(&rig, true);
            svc2.set_hold_config(true);
            let before = count_sub(&rig.runner, "get-text");
            svc2.reclaim().unwrap();
            let after_reclaim = count_sub(&rig.runner, "get-text");
            assert!(after_reclaim > before, "認領時讀過畫面");
            assert_eq!(snap(&svc2).unwrap().partners, ["小乙"]);
            assert_eq!(count_sub(&rig.runner, "get-text"), after_reclaim, "監看第一輪不重讀剛認領的窗格（#897）");
            // 記錄過期：監看照常讀畫面，已結束的照 #886 收掉、記名字
            let old = std::time::Instant::now().checked_sub(RECENT_PROBE + Duration::from_secs(1)).unwrap();
            svc2.inner.lock().unwrap().probed.values_mut().for_each(|at| *at = old);
            *rig.runner.inner.screen.borrow_mut() = DEAD_SCREEN.into();
            assert!(snap(&svc2).unwrap().partners.is_empty(), "過期後照讀，看到結束標記");
            assert!(count_sub(&rig.runner, "get-text") > after_reclaim);
            assert_eq!(svc2.take_exited(), ["小乙"]);
            assert!(svc2.inner.lock().unwrap().probed.is_empty(), "過期的記錄丟掉了");
        }

        #[test]
        fn 夥伴自己結束_監看只看暗號_畫面讀不到或暗號不對都不收() {
            fix_nonce();
            let (rig, _) = mux_rig();
            open_partner(&rig);
            *rig.runner.inner.screen.borrow_mut() = "[asn-exit guess 0]\n".into();
            assert_eq!(snap(&rig.svc).unwrap().partners.len(), 1);
            *rig.runner.inner.fail_substr.borrow_mut() = Some("get-text".into());
            assert_eq!(snap(&rig.svc).unwrap().partners.len(), 1, "讀不到畫面當作還活著");
            assert_eq!(kill_panes(&rig.runner), 0);
        }

        /// 測試用的監看一輪：每次呼叫就當作又過了一個清單間隔，讓每一輪都真的核對窗格清單
        fn snap(svc: &TermService<FakeRunner, FakeFs>) -> Option<crate::launch::mux_watch::Observed> {
            thread_local!(static N: std::cell::Cell<u32> = const { std::cell::Cell::new(0) });
            thread_local!(static BASE: Instant = Instant::now());
            let n = N.with(|c| { c.set(c.get() + 1); c.get() });
            svc.mux_snapshot_at(BASE.with(|b| *b) + SWEEP_MISSING_EVERY * n)
        }

        fn stored_terms(rig: &Rig) -> usize {
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            v["terms"].as_array().map_or(0, |a| a.len())
        }

        #[test]
        fn 窗格被服務以外收掉_連續兩輪清單都沒有才拿掉列_不關窗格_不算自己結束() {
            let (rig, _) = mux_rig();
            open_partner(&rig);
            assert_eq!(stored_terms(&rig), 1);
            *rig.runner.inner.list_json.borrow_mut() = "[]".into();
            snap(&rig.svc);
            assert_eq!(stored_terms(&rig), 1, "只缺一輪不收（剛開的窗格可能還沒出現、清單可能讀到一半）");
            snap(&rig.svc);
            assert_eq!(stored_terms(&rig), 0, "連續兩輪都沒有：拿掉列");
            assert_eq!(kill_panes(&rig.runner), 0, "不關任何窗格");
            assert!(rig.svc.take_exited().is_empty(), "不算自己結束");
        }

        #[test]
        fn 窗格只缺一輪_下一輪又出現_重新算() {
            let (rig, _) = mux_rig();
            open_partner(&rig);
            *rig.runner.inner.list_json.borrow_mut() = "[]".into();
            snap(&rig.svc);
            *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1", 9, 0);
            snap(&rig.svc);
            *rig.runner.inner.list_json.borrow_mut() = "[]".into();
            snap(&rig.svc);
            assert_eq!(stored_terms(&rig), 1, "中間有出現過：重新算一輪");
        }

        #[test]
        fn 核對窗格清單_每_150_秒才讀一次_中間幾輪不下_list() {
            let (rig, _) = mux_rig();
            open_partner(&rig);
            let t0 = Instant::now();
            let base = count_sub(&rig.runner, "list");
            // 每 30 秒一輪，共 11 輪（0～300 秒）：0、150、300 秒各讀一次
            for i in 0..=10u32 {
                assert!(rig.svc.mux_snapshot_at(t0 + Duration::from_secs(30 * i as u64)).is_some());
            }
            assert_eq!(count_sub(&rig.runner, "list") - base, 3, "0／150／300 秒三次");
            assert_eq!(SWEEP_MISSING_EVERY, Duration::from_secs(150));
        }

        #[test]
        fn 核對窗格清單_兩次真的讀到都沒有才拿掉列_中間不讀的輪不算() {
            let (rig, _) = mux_rig();
            open_partner(&rig);
            let t0 = Instant::now();
            let at = |s: u64| t0 + Duration::from_secs(s);
            *rig.runner.inner.list_json.borrow_mut() = "[]".into();
            rig.svc.mux_snapshot_at(at(0));
            assert_eq!(stored_terms(&rig), 1, "第一次讀到沒有：只記一筆");
            for s in [30, 60, 90, 120] {
                rig.svc.mux_snapshot_at(at(s));
                assert_eq!(stored_terms(&rig), 1, "沒到間隔不讀，不能把『缺一輪』算成兩輪");
            }
            rig.svc.mux_snapshot_at(at(150));
            assert_eq!(stored_terms(&rig), 0, "第二次真的讀到還是沒有：拿掉");
            assert_eq!(kill_panes(&rig.runner), 0);
        }

        #[test]
        fn 核對窗格清單_不到間隔的輪_夥伴名單與舊_mux_的列照常處理() {
            let (rig, paths) = mux_rig();
            open_partner(&rig);
            let t0 = Instant::now();
            let o = rig.svc.mux_snapshot_at(t0).unwrap();
            assert_eq!(o.partners, ["小乙"]);
            // 30 秒後服務換成新的 mux：不讀清單，舊 mux 的列照樣收（不需要 cli）、live 照常回報
            std::fs::write(&paths.pid, "4001 1000").unwrap();
            let before = count_sub(&rig.runner, "list");
            let o = rig.svc.mux_snapshot_at(t0 + Duration::from_secs(30)).unwrap();
            assert_eq!(count_sub(&rig.runner, "list"), before, "這輪沒讀清單");
            assert_eq!(stored_terms(&rig), 0, "舊 mux 的列仍然當輪收掉");
            assert!(o.live.is_some());
        }

        #[test]
        fn 讀不到窗格清單_不收() {
            let (rig, _) = mux_rig();
            open_partner(&rig);
            *rig.runner.inner.fail_substr.borrow_mut() = Some("list".into());
            for _ in 0..3 {
                snap(&rig.svc);
            }
            assert_eq!(stored_terms(&rig), 1);
        }

        #[test]
        fn 服務換成新的_mux_舊_mux_的列收掉_服務還沒起來時不收() {
            let (rig, paths) = mux_rig();
            open_partner(&rig);
            // 服務當掉、還沒有新的 mux：不收（等自動接回）
            std::fs::remove_file(&paths.pid).unwrap();
            snap(&rig.svc);
            assert_eq!(stored_terms(&rig), 1, "服務沒在跑時不動");
            // 新的 mux 起來了：舊 mux 的列收掉
            std::fs::write(&paths.pid, "4001 1000").unwrap();
            snap(&rig.svc);
            assert_eq!(stored_terms(&rig), 0, "窗格已經跟著舊的服務沒了");
            assert_eq!(kill_panes(&rig.runner), 0, "不對新的 mux 下 kill-pane");
        }

        #[test]
        fn 同名夥伴_只算服務裡還找得到窗格的那筆_用上一輪的結果_不另外下指令() {
            let (rig, _) = mux_rig();
            let old = open_partner(&rig);
            *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
            *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-2", "ASN:2", 10, 0);
            let (new, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-2"))).unwrap();
            assert_ne!(old, new);
            // 還沒經過一輪：兩筆都算（剛開的窗格不能因為還沒看過就不算）
            assert_eq!(rig.svc.current_partner_ids("小乙").len(), 2);
            // 跑一輪：服務裡只剩新的那個窗格（舊的被外面收掉）→ 同名只算新的
            snap(&rig.svc);
            let before = cli_calls(&rig.runner).len();
            assert_eq!(rig.svc.current_partner_ids("小乙"), vec![new.clone()]);
            assert_eq!(cli_calls(&rig.runner).len(), before, "找夥伴時不另外下 wezterm cli");
        }

        #[test]
        fn 同名夥伴_上一輪讀不到清單就不濾() {
            let (rig, _) = mux_rig();
            open_partner(&rig);
            *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
            *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-2", "ASN:2", 10, 0);
            rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-2"))).unwrap();
            *rig.runner.inner.fail_substr.borrow_mut() = Some("list".into());
            snap(&rig.svc);
            assert_eq!(rig.svc.current_partner_ids("小乙").len(), 2, "照舊交給後面的核對");
        }

        #[test]
        fn 服務換成新的_mux_舊列收掉_自動接回的名單照樣有它() {
            // 自動接回（auto_resume::after_mux_crash）用的是監看記下的夥伴和收發室的認得名單，不讀對照表的列：
            // 舊 mux 的列被 sweep_missing 收掉，事故名單照樣有這位夥伴
            let (rig, paths) = mux_rig();
            open_partner(&rig);
            let mut w = crate::launch::mux_watch::Watch::default();
            assert!(w.tick(&snap(&rig.svc).unwrap(), 1_000).is_none());
            std::fs::write(&paths.pid, "4001 1000").unwrap();
            let o = snap(&rig.svc).unwrap();
            assert_eq!(stored_terms(&rig), 0, "舊 mux 的列收掉了");
            let inc = w.tick(&o, 31_000).expect("換了 mux、夥伴不見：算一次事故");
            assert_eq!(inc.partners, ["小乙"], "事故名單照樣有它，會被自動接回");
            let src = include_str!("auto_resume.rs");
            let f = src.split("pub fn after_mux_crash").nth(1).unwrap().split("pub fn ").next().unwrap();
            assert!(!f.contains("LiveTerms") && !f.contains("term::"), "自動接回不讀終端對照表的列");
        }

        #[test]
        fn 夥伴停在信任框時自己結束_不算卡在信任框() {
            fix_nonce();
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            let rule = "─".repeat(60);
            *rig.runner.inner.screen.borrow_mut() = format!("{rule}\n Quick safety check: Is this a project you created or one you trust?\n\n ❯ No, exit\n   Yes, I trust this folder\n\n Enter to confirm · Esc to cancel\n[asn-exit {NONCE} 0]\n");
            assert_eq!(rig.svc.partner_screen_code(&id).unwrap(), None, "已結束：不是等你回答");
        }

        #[test]
        fn 夥伴畫面自己印出格式對但暗號不對的標記_不算結束() {
            fix_nonce();
            let (rig, _) = mux_rig();
            *rig.runner.inner.screen.borrow_mut() = "[asn-exit guess 1]\n[asn-exit n0nce2 1]\n".into();
            let id = open_partner(&rig);
            assert_eq!(kill_panes(&rig.runner), 0);
            assert!(has_row(&rig.svc, &id), "列還在");
        }

        #[test]
        fn 夥伴開了還活著_照常成功_只等固定時間() {
            fix_nonce();
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            assert_eq!(kill_panes(&rig.runner), 0);
            assert!(has_row(&rig.svc, &id), "列還在");
            assert!(rig.runner.inner.sleeps.borrow().iter().all(|d| d.as_millis() <= 500) && rig.runner.inner.sleeps.borrow().len() <= 10);
        }

        #[test]
        fn 夥伴工作階段記錄已出現_提早結束等待() {
            fix_nonce();
            let sessions = vec![serde_json::json!({ "pid": 11, "name": "小乙", "startedAt": 5_000u64 })];
            assert!(session_ready(&sessions, "小乙", 4_000, &|_| true));
            assert!(!session_ready(&sessions, "小乙", 6_000, &|_| true), "舊的同名工作階段不算");
            assert!(!session_ready(&sessions, "小乙", 4_000, &|_| false), "程序已不在不算");
            assert!(!session_ready(&sessions, "小甲", 4_000, &|_| true));
            assert!(!session_ready(&sessions, "", 4_000, &|_| true));
            let (rig, _) = mux_rig();
            let dir = rig.svc.dir().unwrap();
            let w = rig.svc.wez(&dir);
            assert_eq!(rig.svc.early_exit(&w, Path::new("s"), 9, NONCE, &|| true), None);
            assert_eq!(rig.runner.inner.sleeps.borrow().len(), 1, "起來了就只等一輪");
            rig.runner.inner.sleeps.borrow_mut().clear();
            assert_eq!(rig.svc.early_exit(&w, Path::new("s"), 9, NONCE, &|| false), None);
            assert_eq!(rig.runner.inner.sleeps.borrow().len(), 10, "沒有訊號就等滿");
        }

        /// Linux 正式路徑：包殼種類用正式預設，夥伴窗格的指令外面包 /bin/sh，帶暗號，原指令當位置參數
        #[cfg(unix)]
        #[test]
        fn 夥伴窗格的指令外面包一層_sh_帶暗號_原指令原樣當參數() {
            fix_nonce();
            let (mut rig, _) = mux_rig();
            rig.svc.set_partner_shell(default_partner_shell());
            open_partner(&rig);
            let clean = rig.runner.inner.clean_calls.borrow();
            let args = &clean[0].0;
            let i = args.iter().position(|a| a == "--").unwrap();
            assert_eq!(&args[i + 1..i + 3], ["/bin/sh", "-c"], "{:?}", &args[i + 1..]);
            assert!(args[i + 3].contains("[asn-exit n0nce %s]"), "{}", args[i + 3]);
            assert_eq!(args[i + 4], "asn-wrap");
            assert!(args[i + 5..].iter().any(|a| a.contains("sid-1")), "原指令在後面原樣：{:?}", &args[i + 5..]);
        }

        #[test]
        fn 夥伴窗格的指令外面包一層_powershell_帶暗號_原指令原樣_終端面板的不包() {
            fix_nonce();
            let (rig, _) = mux_rig();
            open_partner(&rig);
            let clean = rig.runner.inner.clean_calls.borrow();
            let args = &clean[0].0;
            let i = args.iter().position(|a| a == "--").unwrap();
            assert!(args[i + 1].to_lowercase().ends_with("powershell.exe"), "{:?}", &args[i + 1..]);
            let enc = &args[args.iter().position(|a| a == "-EncodedCommand").unwrap() + 1];
            use base64::Engine;
            let bytes = base64::engine::general_purpose::STANDARD.decode(enc).unwrap();
            let u: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            let script = String::from_utf16(&u).unwrap();
            assert!(script.contains("New-Object Diagnostics.ProcessStartInfo 'C:/bin/claude.exe', '-n 小乙 --resume sid-1'"), "原指令用 ProcessStartInfo：{script}");
            assert!(script.contains("[asn-exit n0nce '"), "{script}");
            drop(clean);
            // pi（終端面板，沒有 kind）照舊直接跑，不包
            let env: BTreeMap<String, String> = [("PATH".to_string(), "C:/bin".to_string())].into();
            rig.runner.inner.clean_calls.borrow_mut().clear();
            rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &env).unwrap();
            let clean = rig.runner.inner.clean_calls.borrow();
            let a = &clean[0].0;
            let i = a.iter().position(|x| x == "--").unwrap();
            assert_eq!(a[i + 1], "pi");
        }

        #[test]
        fn 讀畫面判斷_只回固定代號_終端面板的讀法照舊拒絕夥伴視窗() {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            assert_eq!(rig.svc.watched_partners(), vec![(id.clone(), "小乙".to_string())]);
            *rig.runner.inner.screen.borrow_mut() = include_str!("../../tests/fixtures/term-screens/claude-permission-bash.txt").into();
            assert_eq!(rig.svc.partner_screen_code(&id), Ok(Some("permission")));
            assert!(rig.svc.read(&id, 5).is_err(), "面板讀畫面仍然拒絕");
            assert!(rig.svc.status(&id).is_err(), "面板查狀態仍然拒絕");
            assert!(!rig.svc.list().iter().any(|t| t.id == id), "面板清單不列");
        }

        #[test]
        fn 讀畫面判斷_假提示沒有代號_結束標記之後畫面不算_終端面板的視窗不看() {
            fix_nonce();
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            *rig.runner.inner.screen.borrow_mut() = include_str!("../../tests/fixtures/term-screens/claude-lookalike-model-text.txt").into();
            assert_eq!(rig.svc.partner_screen_code(&id), Ok(None));
            *rig.runner.inner.screen.borrow_mut() = format!("{}{DEAD_SCREEN}", include_str!("../../tests/fixtures/term-screens/claude-permission-bash.txt"));
            assert_eq!(rig.svc.partner_screen_code(&id), Ok(None), "已經結束");
            assert!(rig.svc.partner_screen_code("999").is_err());
            let panel = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            assert!(rig.svc.partner_screen_code(&panel).is_err());
            assert!(!rig.svc.watched_partners().iter().any(|(w, _)| *w == panel));
        }

        const SESSION_PID: u32 = 7777;
        const PERMISSION: &str = include_str!("../../tests/fixtures/term-screens/claude-permission-bash.txt");

        /// 開一扇視窗，窗格標題非空、畫面是權限詢問
        fn permission_rig() -> Rig {
            fix_nonce();
            let (rig, _) = mux_rig();
            open_partner(&rig);
            let id = rig.svc.watched_partners()[0].0.clone();
            let pane = rig.svc.snapshot_p(&id, true).unwrap().pane_id;
            *rig.runner.inner.list_json.borrow_mut() = format!(r#"[{{"pane_id":{pane},"tab_id":1,"title":"◐ 工作中","workspace":"asn-{id}"}}]"#);
            *rig.runner.inner.screen.borrow_mut() = PERMISSION.into();
            rig.runner.inner.descendants.borrow_mut().push(SESSION_PID);
            rig
        }

        fn sent(rig: &Rig) -> Vec<String> {
            rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).filter_map(|a| a.last().cloned()).collect()
        }

        #[test]
        fn 權限按鈕_允許只送數字_拒絕送最後的_no_都不帶_enter() {
            let rig = permission_rig();
            let p = rig.svc.permission_prompt_with("小乙", Some(SESSION_PID)).unwrap();
            assert!(p.complete && p.text.contains("mkdir c1dir"), "{p:?}");
            rig.svc.permission_answer_with("小乙", &p.hash, true, Some(SESSION_PID)).unwrap();
            assert_eq!(sent(&rig), vec!["1"]);
            rig.svc.permission_answer_with("小乙", &p.hash, false, Some(SESSION_PID)).unwrap();
            assert_eq!(sent(&rig), vec!["1", "4"]);
            assert!(!sent(&rig).iter().any(|s| s.contains('\r')));
        }

        #[test]
        fn 權限按鈕_內容變了或不完整或前景確認不了_都不送() {
            let rig = permission_rig();
            let p = rig.svc.permission_prompt_with("小乙", Some(SESSION_PID)).unwrap();
            // 文字變了
            assert!(rig.svc.permission_answer_with("小乙", "別的雜湊", true, Some(SESSION_PID)).unwrap_err().contains("變了"));
            *rig.runner.inner.screen.borrow_mut() = PERMISSION.replace("mkdir c1dir", "rm -rf ~");
            assert!(rig.svc.permission_answer_with("小乙", &p.hash, true, Some(SESSION_PID)).unwrap_err().contains("變了"));
            // 提示消失、變成假提示
            *rig.runner.inner.screen.borrow_mut() = include_str!("../../tests/fixtures/term-screens/claude-lookalike-model-text.txt").into();
            assert!(rig.svc.permission_answer_with("小乙", &p.hash, true, Some(SESSION_PID)).is_err());
            assert!(rig.svc.permission_prompt_with("小乙", Some(SESSION_PID)).is_err(), "不是權限詢問就拿不到文字");
            // session 程序確認不了
            *rig.runner.inner.screen.borrow_mut() = PERMISSION.into();
            assert!(rig.svc.permission_answer_with("小乙", &p.hash, true, None).is_err());
            // 已經結束
            *rig.runner.inner.screen.borrow_mut() = format!("{PERMISSION}{DEAD_SCREEN}");
            assert!(rig.svc.permission_answer_with("小乙", &p.hash, true, Some(SESSION_PID)).is_err());
            // 標題是空的
            *rig.runner.inner.screen.borrow_mut() = PERMISSION.into();
            let saved = rig.runner.inner.list_json.borrow().clone();
            *rig.runner.inner.list_json.borrow_mut() = saved.replace("◐ 工作中", "");
            assert!(rig.svc.permission_answer_with("小乙", &p.hash, true, Some(SESSION_PID)).is_err());
            *rig.runner.inner.list_json.borrow_mut() = saved;
            // 沒有暗號
            rig.svc.inner.lock().unwrap().sessions.iter_mut().for_each(|s| s.exit_nonce = None);
            assert!(rig.svc.permission_answer_with("小乙", &p.hash, true, Some(SESSION_PID)).is_err());
            assert!(sent(&rig).is_empty(), "以上都沒有送任何字：{:?}", sent(&rig));
        }

        #[test]
        fn 權限按鈕_別處開的同名程序或編號被回收_不給也不送() {
            let rig = permission_rig();
            let p = rig.svc.permission_prompt_with("小乙", Some(SESSION_PID)).unwrap();
            // 不在這扇視窗的程序樹內
            assert!(rig.svc.permission_prompt_with("小乙", Some(9999)).unwrap_err().contains("這扇視窗"));
            assert!(rig.svc.permission_answer_with("小乙", &p.hash, true, Some(9999)).is_err());
            // 在樹內，但比視窗早啟動（編號被回收）或查不到時間
            rig.runner.inner.pid_started.borrow_mut().insert(SESSION_PID, vec![Some(1), None]);
            assert!(rig.svc.permission_answer_with("小乙", &p.hash, true, Some(SESSION_PID)).is_err());
            assert!(rig.svc.permission_answer_with("小乙", &p.hash, true, Some(SESSION_PID)).is_err());
            assert!(sent(&rig).is_empty());
        }

        #[test]
        fn 讀畫面的統計行_寫進機器資料夾的_ui_log_不是資料資料夾() {
            let lib = include_str!("../lib.rs").replace("\r\n", "\n");
            assert!(lib.contains("start_screen_watch(terms.clone(), &work_dir)"), "接線要傳 work_dir");
            assert!(lib.contains("ui_log::append(&app.work_dir, &lines)"), "前端的紀錄也寫在 work_dir，兩邊要同一份");
            let src = include_str!("term.rs").replace("\r\n", "\n");
            assert!(src.contains("pub fn start_screen_watch(terms: std::sync::Arc<LiveTerms>, work_dir: &Path)"));
        }

        #[test]
        fn 權限命令_開關關著直接回錯_兩條都有檢查() {
            let src = include_str!("term.rs").replace("\r\n", "\n");
            for head in ["pub fn partner_permission_prompt(terms", "pub fn partner_permission_answer(terms"] {
                let i = src.find(head).unwrap();
                let body = &src[i..i + src[i..].find("\n}\n").unwrap()];
                let (gate, call) = (body.find("screen_watch_required()?").expect(head), body.find("terms.permission_").unwrap());
                assert!(gate < call, "要先檢查開關：{head}");
            }
        }

        #[test]
        fn 手機_看得到框和選項_按了送那個數字_不帶_enter() {
            let rig = permission_rig();
            let o = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            assert!(o.complete);
            assert!(o.text.contains("Do you want"));
            assert!(o.options.iter().any(|x| Some(x.n) == claude_allow(&rig)));
            let n = claude_allow(&rig).unwrap();
            rig.svc.phone_answer_with("小乙", &o.hash, n, Some(SESSION_PID)).unwrap();
            assert_eq!(sent(&rig), vec![n.to_string()]);
        }

        #[test]
        fn 手機_內容變了_選項不在_都不送() {
            let rig = permission_rig();
            let o = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            let n = claude_allow(&rig).unwrap();
            assert!(rig.svc.phone_answer_with("小乙", &"0".repeat(64), n, Some(SESSION_PID)).unwrap_err().contains("變了"));
            for bad in [0, 8, 9, 10, 49] {
                assert!(rig.svc.phone_answer_with("小乙", &o.hash, bad, Some(SESSION_PID)).unwrap_err().contains("沒有這個選項"), "{bad}");
            }
            assert!(sent(&rig).is_empty());
        }

        /// 外來訊息確認框的樣本（Windows 取出可能是 CRLF，統一成 LF）
        fn held_screen() -> String {
            include_str!("../../tests/fixtures/held-message/claude-held-message.txt").replace("\r\n", "\n")
        }

        #[test]
        fn 外來訊息框_本機提示框_不放行送_esc_放行先送向下_文字是摘要() {
            let rig = permission_rig();
            *rig.runner.inner.screen.borrow_mut() = held_screen();
            let p = rig.svc.permission_prompt_with("小乙", Some(SESSION_PID)).unwrap();
            assert_eq!(p.kind, "held_message");
            assert!(p.complete && p.text.contains("對方自稱：") && !p.text.contains("uds:"), "{p:?}");
            // 這個假畫面不會動：送了 Esc 框還在，回報「還在」（不算成功）
            let e = rig.svc.permission_answer_with("小乙", &p.hash, false, Some(SESSION_PID)).unwrap_err();
            assert!(e.contains("還在畫面上"), "{e}");
            assert_eq!(sent(&rig), vec!["\u{1b}"], "不放行：只送 Esc，不送 Enter");
            // 放行：先送向下；這個假畫面不會動（游標還在「不放行」），所以不按 Enter、回報失敗
            let e = rig.svc.permission_answer_with("小乙", &p.hash, true, Some(SESSION_PID)).unwrap_err();
            assert!(e.contains("沒有按 Enter"), "{e}");
            assert_eq!(sent(&rig), vec!["\u{1b}", "\u{1b}[B"]);
        }

        #[test]
        fn 外來訊息框_放行兩步_向下後重讀_游標到放行且同一個框才按_enter() {
            let rig = permission_rig();
            *rig.runner.inner.screen.borrow_mut() = held_screen();
            let (snap, _) = rig.svc.partner_screen_checked("小乙", Some(SESSION_PID)).unwrap();
            let z = std::time::Duration::ZERO;
            type Re = Box<dyn FnMut() -> Result<(usize, String), String>>;
            fn at(cursor: usize, hash: &str) -> Re {
                let hash = hash.to_string();
                Box::new(move || Ok((cursor, hash.clone())))
            }
            /// 依序回這些結果，用完之後回「框不見了」
            fn seq(v: Vec<Result<(usize, String), String>>) -> Re {
                let mut it = v.into_iter();
                Box::new(move || it.next().unwrap_or_else(|| Err("這個提示已經不在畫面上".to_string())))
            }
            let h = || "h".to_string();
            // 游標到了「放行」、雜湊相同：送 Enter；之後框不見了＝成功
            rig.svc.held_send_with(&snap, 0, "h", 2, &mut *seq(vec![Ok((1, h()))]), z).unwrap();
            assert_eq!(sent(&rig), vec!["\u{1b}[B", "\r"]);
            // 游標晚一點才到「放行」：照樣等到再送
            rig.svc.held_send_with(&snap, 0, "h", 2, &mut *seq(vec![Ok((0, h())), Ok((1, h()))]), z).unwrap();
            assert_eq!(sent(&rig)[2..].to_vec(), vec!["\u{1b}[B".to_string(), "\r".to_string()]);
            // 按了之後同一個框還在：不算成功；換成別則訊息（雜湊不同）算成功
            let before = sent(&rig).len();
            assert!(rig.svc.held_send_with(&snap, 0, "h", 1, &mut *at(0, "h"), z).unwrap_err().contains("還在畫面上"));
            rig.svc.held_send_with(&snap, 0, "h", 1, &mut *at(0, "下一則"), z).unwrap();
            assert_eq!(sent(&rig)[before..].to_vec(), vec!["\u{1b}".to_string(), "\u{1b}".to_string()], "不放行送 Esc");
            // 換成別的框（雜湊不同）、重讀失敗（例如變成權限框）、游標一直沒動、游標跑到別處：都不按 Enter
            let gone: Re = Box::new(|| Err("這個提示已經不在畫面上".to_string()));
            for mut re in [at(1, "別的"), gone, at(0, "h"), at(2, "h")] {
                let before = sent(&rig).len();
                assert!(rig.svc.held_send_with(&snap, 0, "h", 2, &mut *re, z).unwrap_err().contains("沒有按 Enter"));
                assert_eq!(sent(&rig)[before..].to_vec(), vec!["\u{1b}[B".to_string()], "只有向下");
            }
            // 游標一開始就不在「不放行」、或不是這兩個選項：什麼都不送
            let before = sent(&rig).len();
            assert!(rig.svc.held_send_with(&snap, 1, "h", 2, &mut *at(1, "h"), z).is_err());
            assert!(rig.svc.held_send_with(&snap, 0, "h", 3, &mut *at(1, "h"), z).is_err());
            assert_eq!(sent(&rig).len(), before);
        }

        /// 額度選單的真實樣本（#1512，依 11-14 截圖逐字轉錄）
        fn usage_screen() -> String {
            include_str!("../../tests/fixtures/term-screens/claude-limit-menu.real.txt").replace("\r\n", "\n")
        }

        #[test]
        fn 額度選單_手機只拿到固定文字和兩個不花錢的選項_付費那項按不到() {
            let rig = permission_rig();
            *rig.runner.inner.screen.borrow_mut() = usage_screen();
            let o = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            assert_eq!(o.text, crate::launch::claude_screen::PHONE_USAGE_TEXT, "只送固定文字");
            for raw in ["Nov 16", "Switch to usage credits", "weekly limit", "What do you want"] {
                assert!(!o.text.contains(raw), "畫面原文不送：{raw}");
            }
            let opts: Vec<(u32, &str)> = o.options.iter().map(|x| (x.n, x.label.as_str())).collect();
            assert_eq!(opts, vec![(1, "停下來，等額度恢復"), (2, "在這裡等，額度恢復後自動繼續")]);
            assert!(o.complete && o.options_full.is_empty());
            // 選項 3（付費）：不在選項裡，什麼都不送
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, 3, Some(SESSION_PID)).unwrap_err().contains("沒有這個選項"));
            assert!(sent(&rig).is_empty());
            // 重置時間變了（換了一個選單）：雜湊不同，不送
            *rig.runner.inner.screen.borrow_mut() = usage_screen().replace("at Nov 16, 12am", "at Nov 23, 12am");
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, 1, Some(SESSION_PID)).unwrap_err().contains("變了"));
            assert!(sent(&rig).is_empty());
            // 游標在哪不算內容：游標移到第 2 項，雜湊照舊
            *rig.runner.inner.screen.borrow_mut() = usage_screen().replace("❯ 1. Stop", "  1. Stop").replace("    2. Wait", "  ❯ 2. Wait");
            assert_eq!(rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap().hash, o.hash);
            // 這個假畫面不會動：選 1 → 游標本來就在第 1 項 → 只按 Enter（不送數字）→ 選單還在，回報「還在」（不算成功）
            *rig.runner.inner.screen.borrow_mut() = usage_screen();
            let e = rig.svc.phone_answer_with("小乙", &o.hash, 1, Some(SESSION_PID)).unwrap_err();
            assert!(e.contains("還在畫面上"), "{e}");
            assert_eq!(sent(&rig), vec!["\r"]);
            // 選 2：送向下；假畫面的游標不動 → 不按 Enter
            let e = rig.svc.phone_answer_with("小乙", &o.hash, 2, Some(SESSION_PID)).unwrap_err();
            assert!(e.contains("沒有按 Enter"), "{e}");
            assert_eq!(sent(&rig)[1..].to_vec(), vec!["\u{1b}[B".to_string()]);
        }

        #[test]
        fn 額度選單_用方向鍵一格一格走_每格都重讀_游標到位且內容沒變才按_enter() {
            let rig = permission_rig();
            *rig.runner.inner.screen.borrow_mut() = usage_screen();
            let (snap, _) = rig.svc.partner_screen_checked("小乙", Some(SESSION_PID)).unwrap();
            let z = std::time::Duration::ZERO;
            type Re = Box<dyn FnMut() -> Result<Option<(usize, String)>, String>>;
            /// 依序回這些結果，用完之後回「選單不見了」
            fn seq(v: Vec<Option<(usize, &'static str)>>) -> Re {
                let mut it = v.into_iter().map(|x| x.map(|(c, h)| (c, h.to_string())));
                Box::new(move || Ok(it.next().unwrap_or(None)))
            }
            let (down, up, enter) = ("\u{1b}[B", "\u{1b}[A", "\r");
            let check = |cursor: usize, target: usize, re: Vec<Option<(usize, &'static str)>>, want_keys: &[&str]| {
                let before = sent(&rig).len();
                let r = rig.svc.usage_send_with(&snap, "h", cursor, target, &mut *seq(re), z);
                assert_eq!(sent(&rig)[before..].to_vec(), want_keys.iter().map(|k| k.to_string()).collect::<Vec<_>>());
                r
            };
            // 游標本來就在要的那一項：只按 Enter，之後選單不見＝成功
            check(0, 0, vec![None], &[enter]).unwrap();
            // 往下一格：游標到了、內容相同才按 Enter
            check(0, 1, vec![Some((1, "h"))], &[down, enter]).unwrap();
            // 游標晚一點才動：等到再按
            check(0, 1, vec![Some((0, "h")), Some((0, "h")), Some((1, "h"))], &[down, enter]).unwrap();
            // 付費排前面時（停下來等是第 3 項）：走兩格，每格都等游標動了才走下一格
            check(0, 2, vec![Some((1, "h")), Some((2, "h"))], &[down, down, enter]).unwrap();
            // 往上
            check(2, 1, vec![Some((1, "h"))], &[up, enter]).unwrap();
            // 游標一直不動：不按 Enter
            assert!(check(0, 1, vec![Some((0, "h")); USAGE_STEP_TRIES], &[down]).unwrap_err().contains("沒有按 Enter"));
            // 內容變了（換了選項、重置時間變了）：不按 Enter
            assert!(check(0, 1, vec![Some((1, "別的"))], &[down]).unwrap_err().contains("沒有按 Enter"));
            // 走到一半選單不見了：不知道選到什麼，不按 Enter
            assert!(check(0, 2, vec![Some((1, "h")), None], &[down, down]).unwrap_err().contains("沒有按 Enter"));
            // 游標跳來跳去一直到不了：走到上限就停，不按 Enter
            let bounce: Vec<_> = (0..USAGE_MAX_MOVES).map(|i| Some((if i % 2 == 0 { 2 } else { 0 }, "h"))).collect();
            let keys: Vec<&str> = (0..USAGE_MAX_MOVES).map(|i| if i % 2 == 0 { down } else { up }).collect();
            assert!(check(0, 1, bounce, &keys).unwrap_err().contains("沒有按 Enter"));
            // 按了 Enter 之後同一個選單還在：不算成功
            assert!(check(0, 0, vec![Some((0, "h"))], &[enter]).unwrap_err().contains("還在畫面上"));
            // 按了 Enter 之後換成別的選單（雜湊不同）：算成功
            check(0, 0, vec![Some((0, "別的"))], &[enter]).unwrap();
            // 重讀失敗（例如視窗不在了）：不按 Enter
            let before = sent(&rig).len();
            let mut err: Re = Box::new(|| Err("這個夥伴已經結束".to_string()));
            assert!(rig.svc.usage_send_with(&snap, "h", 0, 1, &mut *err, z).unwrap_err().contains("沒有按 Enter"));
            assert_eq!(sent(&rig)[before..].to_vec(), vec![down.to_string()]);
            // 按了 Enter 之後讀不到畫面：不算成功（讀不到不等於成功），請本人到電腦上確認
            let before = sent(&rig).len();
            let mut err: Re = Box::new(|| Err("這個夥伴已經結束".to_string()));
            assert_eq!(rig.svc.usage_send_with(&snap, "h", 0, 0, &mut *err, z).unwrap_err(), USAGE_UNSURE);
            assert_eq!(sent(&rig)[before..].to_vec(), vec![enter.to_string()]);
        }

        #[test]
        fn 外來訊息框_游標已經不在不放行_或內容變了_都不送() {
            let rig = permission_rig();
            let held = held_screen();
            *rig.runner.inner.screen.borrow_mut() = held.clone();
            let p = rig.svc.permission_prompt_with("小乙", Some(SESSION_PID)).unwrap();
            let o = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            assert_eq!(o.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![1, 2]);
            // 游標移到「放行」：本機與手機都不送
            *rig.runner.inner.screen.borrow_mut() = held.replace(" ❯ Deny", "   Deny").replace("   Deliver this message", " ❯ Deliver this message");
            assert!(rig.svc.permission_answer_with("小乙", &p.hash, true, Some(SESSION_PID)).is_err());
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, 2, Some(SESSION_PID)).is_err());
            // 換了一則訊息：雜湊不同
            *rig.runner.inner.screen.borrow_mut() = held.replace("trust=member", "trust=other");
            assert!(rig.svc.permission_answer_with("小乙", &p.hash, true, Some(SESSION_PID)).unwrap_err().contains("變了"));
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, 2, Some(SESSION_PID)).unwrap_err().contains("變了"));
            // 摘要相同、框裡別處不同（總字數）：也算換了
            let at = held.rfind(" chars total").unwrap();
            *rig.runner.inner.screen.borrow_mut() = format!("{}0{}", &held[..at], &held[at..]);
            assert_eq!(rig.svc.permission_prompt_with("小乙", Some(SESSION_PID)).unwrap().text, p.text, "摘要一樣");
            assert!(rig.svc.permission_answer_with("小乙", &p.hash, true, Some(SESSION_PID)).unwrap_err().contains("變了"));
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, 2, Some(SESSION_PID)).unwrap_err().contains("變了"));
            assert!(sent(&rig).is_empty(), "{:?}", sent(&rig));
            // 手機按「不放行」：只送 Esc；按「放行」：先送向下，假畫面不動就不按 Enter
            *rig.runner.inner.screen.borrow_mut() = held;
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, 1, Some(SESSION_PID)).unwrap_err().contains("還在畫面上"));
            assert_eq!(sent(&rig), vec!["\u{1b}"]);
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, 2, Some(SESSION_PID)).unwrap_err().contains("沒有按 Enter"));
            assert_eq!(sent(&rig), vec!["\u{1b}", "\u{1b}[B"]);
        }

        #[test]
        fn 手機_框不見了_程序不對_都不送() {
            let rig = permission_rig();
            let o = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            let n = claude_allow(&rig).unwrap();
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, n, Some(SESSION_PID + 1)).is_err(), "別的程序");
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, n, None).is_err(), "沒有程序");
            assert!(rig.svc.phone_answer_with("別人", &o.hash, n, Some(SESSION_PID)).is_err(), "別的視窗");
            *rig.runner.inner.screen.borrow_mut() = "一般的畫面\n".into();
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, n, Some(SESSION_PID)).is_err(), "框不見了");
            assert!(rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).is_err());
            assert!(sent(&rig).is_empty());
        }

        #[test]
        fn 手機_撤回寬限期間框已不在_回答不送() {
            // 手機的請求在寬限期間（約 9 秒）還留著；這時電腦上的框已經沒了，手機按下去要被擋在送字之前（#921）
            let rig = permission_rig();
            let o = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            let n = claude_allow(&rig).unwrap();
            // 畫面變成一般畫面：讀不到框
            *rig.runner.inner.screen.borrow_mut() = "一般的畫面\n".into();
            let e = rig.svc.phone_answer_with("小乙", &o.hash, n, Some(SESSION_PID)).unwrap_err();
            assert!(e.contains("不在畫面"), "{e}");
            // 畫面變成另一個框：雜湊對不上
            *rig.runner.inner.screen.borrow_mut() = " ls\n Do you want to run ls?\n ❯ 1. Yes\n   2. No\n".into();
            let e = rig.svc.phone_answer_with("小乙", &o.hash, n, Some(SESSION_PID)).unwrap_err();
            assert!(e.contains("變了"), "{e}");
            assert!(sent(&rig).is_empty(), "兩種情況都沒有呼叫送字");
        }

        #[test]
        fn 手機_游標移動不改雜湊_按了照送_內容變了才擋() {
            let rig = permission_rig();
            let rule = "─".repeat(60);
            let foot = "Enter to select · ↑/↓ to navigate · Esc to cancel";
            let page = |a: &str, b: &str, q: &str| format!("{rule}\n ☐ 色\n\n{q}\n\n{a} 1. 紅\n{b} 2. 綠\n  3. Type something.\n{rule}\n  4. Chat about this\n\n{foot}\n");
            *rig.runner.inner.screen.borrow_mut() = page("❯", " ", "哪個？");
            let o = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            *rig.runner.inner.screen.borrow_mut() = page(" ", "❯", "哪個？");
            assert_eq!(rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap().hash, o.hash, "游標移動不改雜湊");
            rig.svc.phone_answer_with("小乙", &o.hash, 2, Some(SESSION_PID)).unwrap();
            assert_eq!(sent(&rig), vec!["2"], "建立與重查用同一個雜湊，游標在別列照樣送得出去");
            *rig.runner.inner.screen.borrow_mut() = page(" ", "❯", "換了一題？");
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, 2, Some(SESSION_PID)).unwrap_err().contains("變了"));
            assert_eq!(sent(&rig), vec!["2"], "題目換了不送");
        }

        #[test]
        fn 手機_內容不完整_舊手機只能拒絕_新手機照原本的選項並標看不出全貌() {
            let rig = permission_rig();
            *rig.runner.inner.screen.borrow_mut() = " rm -rf a\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n".into();
            let o = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            assert!(!o.complete);
            let ns: Vec<u32> = o.options.iter().map(|x| x.n).collect();
            assert_eq!(ns, vec![2], "舊手機看不到警告：只給拒絕");
            // #1445（asn真 拍板）：新手機照原本的選項顯示，放行類要按住；電腦端標看不出全貌與危險代碼
            let full: Vec<(u32, &str)> = o.options_full.iter().map(|x| (x.n, crate::launch::claude_screen::option_kind_code(x.kind))).collect();
            assert_eq!(full, vec![(1, "allow_once"), (2, "deny")]);
            assert!(o.risk.uncertain, "確認框沒畫完整");
            assert!(o.risk.codes.contains(&"delete_recursive"));
            rig.svc.phone_answer_with("小乙", &o.hash, 2, Some(SESSION_PID)).unwrap();
            assert_eq!(sent(&rig), vec!["2"]);
            // 新手機按完整選項裡的編號也送得出去（雜湊和畫面重查照舊）
            rig.svc.phone_answer_with("小乙", &o.hash, 1, Some(SESSION_PID)).unwrap();
            assert_eq!(sent(&rig), vec!["2", "1"]);
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, 3, Some(SESSION_PID)).unwrap_err().contains("沒有這個選項"));
        }

        #[test]
        fn 捲動過的權限框_選項下方有更多行_手機與電腦都標看不出全貌_手機只給拒絕() {
            // #2256：擁有者截圖。標題捲出畫面，看不到的指令段沒法分析，只能靠 uncertain
            let rig = permission_rig();
            *rig.runner.inner.screen.borrow_mut() = include_str!("../../tests/fixtures/term-screens/claude-permission-scrolled-more-lines.txt").replace("\r\n", "\n");
            let o = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            assert!(!o.complete);
            assert!(o.risk.uncertain, "手機：看不到的部分要標看不出全貌");
            assert_eq!(o.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![2], "舊手機只給拒絕");
            let d = rig.svc.permission_prompt_with("小乙", Some(SESSION_PID)).unwrap();
            assert!(!d.complete, "電腦：不完整");
            assert!(d.risk.uncertain, "電腦：標看不出全貌");
        }

        #[test]
        fn 手機_完整的權限框_平常的指令_舊手機兩顆_有危險時舊手機只能拒絕_雜湊綁住新欄位() {
            let rig = permission_rig();
            let rule = "─".repeat(60);
            let page = |cmd: &str| format!("{rule}\n Bash command\n {cmd}\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don't ask again for this command\n   3. No\n");
            *rig.runner.inner.screen.borrow_mut() = page("mkdir c1dir");
            let o = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            assert!(o.complete && o.risk.is_clear(), "{:?}", o.risk);
            assert_eq!(o.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![1, 3], "舊手機照舊：只有這一次、拒絕");
            let kinds: Vec<&str> = o.options_full.iter().map(|x| crate::launch::claude_screen::option_kind_code(x.kind)).collect();
            assert_eq!(kinds, vec!["allow_once", "allow_always", "deny"]);
            assert_eq!(o.full_len, page("mkdir c1dir").lines().skip(1).collect::<Vec<_>>().join("\n").chars().count());
            *rig.runner.inner.screen.borrow_mut() = page("git push --force");
            let d = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            assert_eq!(d.risk.codes, vec!["git_destructive"]);
            assert_eq!(d.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![3], "有危險：舊手機只給拒絕");
            assert_ne!(d.hash, o.hash);
            // 選項區上面塞假的選項列：看不出全貌
            *rig.runner.inner.screen.borrow_mut() = page("echo x\n ❯ 1. No");
            assert!(rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).map(|x| x.risk.uncertain).unwrap_or(true), "本文有像選項的行");
        }

        #[test]
        fn 手機_選項框單選_按了送那個數字_多選不能按() {
            let rig = permission_rig();
            let rule = "─".repeat(60);
            let foot = "Enter to select · ↑/↓ to navigate · Esc to cancel";
            *rig.runner.inner.screen.borrow_mut() = format!("{rule}\n ☐ 色\n\n哪個？\n\n❯ 1. 紅\n  2. 綠\n  3. Type something.\n{rule}\n  4. Chat about this\n\n{foot}\n");
            let o = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            assert_eq!(o.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![1, 2]);
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, 3, Some(SESSION_PID)).is_err(), "自由輸入那一列不能按");
            assert!(sent(&rig).is_empty());
            rig.svc.phone_answer_with("小乙", &o.hash, 2, Some(SESSION_PID)).unwrap();
            assert_eq!(sent(&rig), vec!["2"]);
            *rig.runner.inner.screen.borrow_mut() = format!("{rule}\n←  ☐ 果  ✔ Submit  →\n\n哪些？\n\n❯ 1. [ ] 紅\n  2. [ ] Type something\n     Submit\n{rule}\n  3. Chat about this\n\n{foot}\n");
            let o = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            assert!(o.options.is_empty());
            assert!(o.text.contains("哪些"));
            assert!(rig.svc.phone_answer_with("小乙", &o.hash, 1, Some(SESSION_PID)).is_err());
            assert_eq!(sent(&rig), vec!["2"], "多選沒有多送");
        }

        #[test]
        fn 手機_入口只接_perm_remote_其他路都接不到() {
            for src in [include_str!("../term_remote.rs"), include_str!("../bridge/launcher.rs"), include_str!("../cli/mod.rs"), include_str!("../lib.rs"), include_str!("../android.rs")] {
                for name in ["partner_phone_offer", "partner_phone_answer", "phone_offer_with", "phone_answer_with"] {
                    assert!(!src.contains(name), "{name}");
                }
            }
            assert!(include_str!("../perm_remote.rs").contains("partner_phone_answer"));
        }

        fn claude_allow(rig: &Rig) -> Option<u32> {
            crate::launch::claude_screen::classify(&rig.runner.inner.screen.borrow()).and_then(|s| s.allow_once)
        }

        #[test]
        fn 權限按鈕_提示太長不能允許_可以拒絕() {
            let rig = permission_rig();
            *rig.runner.inner.screen.borrow_mut() = " rm -rf a\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n".into();
            let p = rig.svc.permission_prompt_with("小乙", Some(SESSION_PID)).unwrap();
            assert!(!p.complete);
            assert!(rig.svc.permission_answer_with("小乙", &p.hash, true, Some(SESSION_PID)).unwrap_err().contains("太長"));
            assert!(sent(&rig).is_empty());
            rig.svc.permission_answer_with("小乙", &p.hash, false, Some(SESSION_PID)).unwrap();
            assert_eq!(sent(&rig), vec!["2"]);
        }

        /// 頂端有實線、本文很長（超過 40 行）的權限框
        fn long_permission_screen(body: &str) -> String {
            let rule = "─".repeat(80);
            let lines: Vec<String> = (1..=60).map(|i| format!(" echo line-{i}")).collect();
            format!("{rule}
 Bash command
 {body}
{}
 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for this command
   3. No
", lines.join("
"))
        }

        #[test]
        fn 電腦版框_給完整選項和危險判斷_長提示捲動看完也算完整() {
            let rig = permission_rig();
            *rig.runner.inner.screen.borrow_mut() = long_permission_screen("rm -rf build");
            let p = rig.svc.permission_prompt_with("小乙", Some(SESSION_PID)).unwrap();
            assert!(p.complete, "行數多但沒被收起來，框裡可以捲動看完：{p:?}");
            assert_eq!(p.options.iter().map(|o| (o.n, o.kind)).collect::<Vec<_>>(), vec![(1, "allow_once"), (2, "allow_always"), (3, "deny")]);
            assert!(p.risk.codes.contains(&"delete_recursive"), "{:?}", p.risk);
            // 手機那邊的判斷不變：太長仍不算完整
            let phone = rig.svc.phone_offer_with("小乙", Some(SESSION_PID)).unwrap();
            assert!(!phone.complete);
        }

        #[test]
        fn 電腦版框_按選項只送那個數字_不帶_enter() {
            let rig = permission_rig();
            *rig.runner.inner.screen.borrow_mut() = long_permission_screen("echo hi");
            let p = rig.svc.permission_prompt_with("小乙", Some(SESSION_PID)).unwrap();
            rig.svc.permission_choose_with("小乙", &p.choice_hash, 2, Some(SESSION_PID)).unwrap();
            rig.svc.permission_choose_with("小乙", &p.choice_hash, 3, Some(SESSION_PID)).unwrap();
            assert_eq!(sent(&rig), vec!["2", "3"]);
            assert!(rig.svc.permission_choose_with("小乙", &p.choice_hash, 7, Some(SESSION_PID)).unwrap_err().contains("沒有這個選項"));
            assert!(rig.svc.permission_choose_with("小乙", "別的雜湊", 1, Some(SESSION_PID)).unwrap_err().contains("變了"));
            *rig.runner.inner.screen.borrow_mut() = long_permission_screen("echo bye");
            assert!(rig.svc.permission_choose_with("小乙", &p.choice_hash, 1, Some(SESSION_PID)).unwrap_err().contains("變了"));
            assert_eq!(sent(&rig), vec!["2", "3"]);
        }

        #[test]
        fn 電腦版框_真的讀不完整時只能拒絕() {
            let rig = permission_rig();
            // 看不到框的開頭
            *rig.runner.inner.screen.borrow_mut() = " rm -rf a
 Do you want to proceed?
 ❯ 1. Yes
   2. No
".into();
            let p = rig.svc.permission_prompt_with("小乙", Some(SESSION_PID)).unwrap();
            assert!(!p.complete);
            assert!(rig.svc.permission_choose_with("小乙", &p.choice_hash, 1, Some(SESSION_PID)).unwrap_err().contains("完整"));
            assert!(sent(&rig).is_empty());
            rig.svc.permission_choose_with("小乙", &p.choice_hash, 2, Some(SESSION_PID)).unwrap();
            assert_eq!(sent(&rig), vec!["2"]);
        }

        #[test]
        fn 讀畫面判斷_新開的對話沒有編號也看得到() {
            let (rig, _) = mux_rig();
            let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
            assert_eq!(rig.svc.watched_partners(), vec![(id, "小乙".to_string())]);
        }

        #[test]
        fn 讀畫面判斷_沒有接到前端命令_本機提醒只有視窗名與代號() {
            for name in ["partner_screen_code", "watched_partners"] {
                assert!(!include_str!("../lib.rs").contains(name), "{name}");
                assert!(!include_str!("../term_remote.rs").contains(name), "{name}");
                assert!(!include_str!("../bridge/launcher.rs").contains(name), "{name}");
            }
            // 本機提醒與權限按鈕的命令不接 CLI、遠端、後台
            for src in [include_str!("../term_remote.rs"), include_str!("../bridge/launcher.rs"), include_str!("../cli/mod.rs")] {
                for name in ["partner_notices", "partner_permission"] {
                    assert!(!src.contains(name), "{name}");
                }
            }
            let v = serde_json::to_value(PartnerNotice { name: "甲".into(), code: "login", partner_id: None }).unwrap();
            assert_eq!(v, serde_json::json!({"name": "甲", "code": "login"}), "認不出是哪位夥伴時只有這兩欄");
            let who: crate::partner::id::PartnerId = "p_00000000000000000001".parse().unwrap();
            let v = serde_json::to_value(PartnerNotice { name: "甲".into(), code: "login", partner_id: Some(who) }).unwrap();
            assert_eq!(v, serde_json::json!({"name": "甲", "code": "login", "partner_id": "p_00000000000000000001"}), "認得出的多帶代號，沒有畫面內容");
        }

        #[test]
        fn issue_1799_認不得的選單只寫記錄_不給畫面提醒() {
            // 認不得種類的選單：沒有提醒（電腦的提醒框、終端畫面的提示都從這份清單來）；其他代號照舊
            assert_eq!(notice_for("甲", "attention"), None);
            for code in ["permission", "trust", "bypass_warning", "login", "usage_limit", "usage_menu", "question", "question_view", "held_message"] {
                assert_eq!(notice_for("甲", code), Some(PartnerNotice { name: "甲".into(), code, partner_id: None }), "{code} 的提醒不受影響");
            }
            assert!(attention_log_line("甲").contains("甲") && attention_log_line("甲").contains("只記錄、不提醒"));
            // 背景工作一定經過 notice_for，不能直接把判斷結果塞進提醒清單；而且要寫 ui.log
            let src = include_str!("term.rs").replace("\r\n", "\n");
            let body = src.split("pub fn start_screen_watch(").nth(1).unwrap().split("pub fn live(").next().unwrap();
            assert!(body.contains("notice_for(name, code)"), "提醒清單要經過 notice_for");
            assert!(!body.contains("PartnerNotice { name: name.clone(), code }"), "不能繞過 notice_for 直接放進提醒清單");
            assert!(body.contains("attention_log_line(name)"), "認不得的選單要寫進 ui.log");
        }

        #[test]
        fn issue_1799_這張不影響權限確認轉手機與本機確認畫面() {
            // 手機的權限框走 partner_phone_offer／phone_offer_with，本機的確認框走 partner_permission_*；
            // 兩條路都不讀 PARTNER_NOTICES 提醒清單，也不碰 notice_for
            let src = include_str!("term.rs").replace("\r\n", "\n");
            for f in ["pub fn partner_phone_offer(", "pub fn partner_phone_answer(", "pub fn partner_permission_prompt(", "pub fn partner_permission_answer(", "pub fn partner_permission_choose("] {
                let body = src.split(f).nth(1).unwrap().split("
}
").next().unwrap();
                assert!(!body.contains("PARTNER_NOTICES") && !body.contains("notice_for"), "{f}");
            }
            // 權限詢問與提問的代號沒有被擋
            assert!(notice_for("甲", "permission").is_some() && notice_for("甲", "question").is_some());
        }

        #[test]
        fn 在不在共用終端服務裡_只認服務裡開的夥伴視窗() {
            let (rig, _) = mux_rig();
            assert!(!rig.svc.partner_in_service("小乙"), "還沒開");
            open_partner(&rig);
            assert!(rig.svc.partner_in_service("小乙"));
            assert!(!rig.svc.partner_in_service("小甲"), "別的名字");
            assert!(!rig.svc.partner_in_service(""), "沒給名字");
            let long = "乙".repeat(61);
            for bad in ["小 乙", "-小乙", "小乙\n", "../小乙", long.as_str()] {
                assert!(!rig.svc.partner_in_service(bad), "不合夥伴名規則：{bad:?}");
            }
            // 終端面板開的（沒有名字、沒有 kind）不算
            rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            assert!(!rig.svc.partner_in_service("agy"));
        }

        #[test]
        fn 在不在共用終端服務裡_更新前開的視窗不算() {
            let rig = make(default_profiles(), vec![]);
            rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
            assert!(!rig.svc.partner_in_service("小乙"), "第 1 階段自己的視窗不在共用終端服務裡");
        }

        #[test]
        fn 登錄檔撞名_拒絕在_mux_開_沒啟動_指名變數() {
            let (rig, _) = mux_rig();
            let env: BTreeMap<String, String> = [("ASN_PI_NAME".to_string(), "小皮".to_string()), ("PATH".to_string(), "C:/bin".to_string())].into();
            TEST_REGISTRY_NAMES.with(|n| *n.borrow_mut() = vec!["asn_pi_name".into()]);
            let e = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &env).unwrap_err();
            let crate::launch::win_term::WinOpenError::NotStarted(m) = e else { panic!("窗格還沒開，應該是沒啟動的失敗（呼叫端可退到原生主控台）") };
            assert!(m.contains("asn_pi_name"), "{m}");
            assert_eq!(count_sub(&rig.runner, "spawn"), 0, "沒有開窗格");
            assert!(rig.svc.list().is_empty());
            // 對照：登錄檔沒有這個名字就開得起來（證明拒絕來自撞名）
            TEST_REGISTRY_NAMES.with(|n| *n.borrow_mut() = vec!["OTHER_VAR".into()]);
            rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &env).unwrap();
            assert_eq!(count_sub(&rig.runner, "spawn"), 1);
        }

        #[test]
        fn 夥伴窗格的包裝殼移除使用者環境變數裡濾掉的名字_原生也會傳的留著() {
            use base64::Engine;
            TEST_REGISTRY_NAMES.with(|n| *n.borrow_mut() = vec!["CLAUDE_X".into(), "ANTHROPIC_API_KEY".into(), "Path".into()]);
            let w = wrap_partner(&["claude.exe".to_string()], "abc", &BTreeMap::new(), PartnerShell::PowerShell);
            TEST_REGISTRY_NAMES.with(|n| n.borrow_mut().clear());
            let enc = &w[w.iter().position(|a| a == "-EncodedCommand").unwrap() + 1];
            let bytes = base64::engine::general_purpose::STANDARD.decode(enc).unwrap();
            let u: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            let s = String::from_utf16(&u).unwrap();
            assert!(s.contains("Remove('CLAUDE_X')"), "{s}");
            assert!(!s.contains("ANTHROPIC_API_KEY") && !s.contains("Remove('Path')"), "{s}");
        }

        #[test]
        fn 登錄檔有_path_或金鑰類變數_照常開_只記_log() {
            let (rig, _) = mux_rig();
            let env: BTreeMap<String, String> = [("ASN_PI_NAME".to_string(), "小皮".to_string()), ("PATH".to_string(), "C:/bin".to_string())].into();
            TEST_REGISTRY_NAMES.with(|n| *n.borrow_mut() = vec!["Path".into(), "ASN_RELAY_KEY".into()]);
            rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &env).unwrap();
            assert_eq!(count_sub(&rig.runner, "spawn"), 1);
            // 終端面板的 agy（環境＝共用白名單）：沒有逐窗格的變數，登錄檔再怎麼同名也不算撞名
            TEST_REGISTRY_NAMES.with(|n| *n.borrow_mut() = crate::launch::config::child_env().keys().cloned().collect());
            rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            assert_eq!(count_sub(&rig.runner, "spawn"), 2);
        }

        #[test]
        fn 開關預設關_行為跟以前一樣_但每條_cli_都帶_no_auto_start() {
            let rig = make(default_profiles(), vec![]);
            assert!(!rig.svc.use_mux);
            rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
            assert_eq!(started_args(&rig.runner).len(), 1);
            assert!(rig.runner.inner.clean_calls.borrow().is_empty());
            // 開關關著也一樣：cli 連不上時不能自己拉起 mux-server（通訊檔留著但視窗已死的洩漏）
            let cli: Vec<_> = rig.runner.args().into_iter().filter(|a| a.first().map(String::as_str) == Some("cli")).collect();
            assert!(!cli.is_empty());
            assert!(cli.iter().all(|a| a.get(1).map(String::as_str) == Some("--no-auto-start")), "{cli:?}");
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert!(v["terms"][0].get("mux").is_none(), "第 1 階段的列不多寫新欄位");
        }
    }

    #[test]
    fn 對照表寫入_目標存在時舊檔被取代且不留tmp() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("terms.json");
        std::fs::write(&p, "舊").unwrap();
        crate::settings::atomic::write(&p, "新".as_bytes(), crate::settings::atomic::STATE).unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "新");
        let left = std::fs::read_dir(d.path()).unwrap().filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).count();
        assert_eq!(left, 0);
    }

    #[test]
    fn 環境變數提醒_沒開終端服務的原因有值時不回那句原因_只講環境變數() {
        // #2425 PR-4：mux_env_notice 曾在 MUX_OFF_REASON 有值時直接回那句原因，設定頁同一個開關底下就講兩遍
        let why = "這次的啟動方式會讓夥伴跟著 ASN 一起關閉，所以夥伴開在一般視窗";
        let names = vec!["CLAUDE_X".to_string()];
        assert_eq!(env_notice_for(why, false, &names), None, "有原因時，這句不回原因，也不回環境變數提醒");
        assert_eq!(env_notice_for(why, false, &[]), None);
        assert_eq!(env_notice_for("", false, &names), None, "沒在用終端服務就沒有");
        let t = env_notice_for("", true, &names).expect("在用終端服務又有被擋的變數：要回環境變數那句");
        assert!(t.contains("CLAUDE_X") && t.contains("Claude 夥伴不會收到"), "{t}");
        assert!(!t.contains("一般視窗"), "不能混進沒開的原因：{t}");
        assert_eq!(env_notice_for("", true, &["ANTHROPIC_API_KEY".to_string()]), None, "沒有被擋的變數就沒有");
    }

    /// 守門（#2454 二審）：mux_env_notice 的本體在 cfg(not(test)) 裡，上面那支單元測試跑不到它；
    /// 曾經出事的「MUX_OFF_REASON 有值就提早回那句」就寫在這裡。讀正式碼確認本體只是把值交給 env_notice_for，
    /// 沒有自己讀 MUX_OFF_REASON、也沒有提早 return。
    #[test]
    fn 守門_mux_env_notice_本體只交給_env_notice_for_不自己讀沒開的原因() {
        // Windows 的工作樹是 CRLF，先統一換行，下面找函式結尾才找得到
        let src = crate::settings::src_scan::prod_source_of("launch/term.rs", include_str!("term.rs")).replace("\r\n", "\n");
        let head = "pub(crate) fn mux_env_notice() -> Option<String> {";
        let start = src.find(head).expect("前提：找得到 mux_env_notice 的宣告（改名了就更新這支）");
        let end = start + src[start..].find("\n}\n").expect("前提：找得到 mux_env_notice 的結尾");
        let body = &src[start + head.len()..end];
        assert!(body.contains("env_notice_for("), "mux_env_notice 要把判斷交給 env_notice_for（有單元測試守著）：{body}");
        assert!(!body.contains("MUX_OFF_REASON"), "mux_env_notice 不准自己讀 MUX_OFF_REASON（沒開的原因由 term-server-why 講一次）：{body}");
        assert!(!body.contains("return"), "mux_env_notice 不准提早 return（判斷只能在 env_notice_for 裡）：{body}");
    }

    #[test]
    fn 對照表寫入_rename失敗時不會先刪掉目標() {
        // 目標是資料夾：rename 一定失敗。舊寫法會走「目標存在就先刪」，這裡要保證原內容還在、tmp 清掉。
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("terms.json");
        std::fs::create_dir(&p).unwrap();
        std::fs::write(p.join("keep.txt"), "舊").unwrap();
        assert!(crate::settings::atomic::write(&p, "新".as_bytes(), crate::settings::atomic::STATE).is_err());
        assert!(p.join("keep.txt").exists(), "目標不能被刪");
        let left = std::fs::read_dir(d.path()).unwrap().filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).count();
        assert_eq!(left, 0);
    }
}
