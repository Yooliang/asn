//! 0.2.0 第 1 階段（docs/design/WEZTERM.md 1.1～1.5）：Windows 上 ASN 開的夥伴視窗一律先開在 ASN 自帶的 WezTerm。
//! 上層各條路（開新夥伴本機／遠端、接回對話、換模型重開、改名退路、接班換手）都經 `local::start_window`，
//! 那裡只換最底層、交給這裡；參數照舊由呼叫端組好（build_spawn_spec／rewrite_args_opts／resume_argv），這裡一個字都不改。
//! 自帶的終端找不到、或開不起來，就照舊開原生主控台（退路），並只提示使用者一次。
//! 自帶終端的服務由畫面那一層在啟動時交給 [`super::term::set_global`]；這裡只透過 [`WinTermHost`] 介面用它，測試注入假的。
use crate::env_table::{ChildEnv, EnvVars};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

/// 自帶的終端找不到或開不起來、改用原生主控台時，給使用者看的一句話（只講一次；技術細節只進 log）
pub(crate) const WIN_TERM_FALLBACK: &str = "內建終端開不起來，改用一般視窗";

/// 這次 ASN 執行期間有沒有講過「改用一般視窗」（只提示一次）
static FALLBACK_NOTED: AtomicBool = AtomicBool::new(false);

/// 0.2.0 第 1 階段的總開關（#611）：預設開（todo-next-15q）。關著＝Windows 開窗與 0.1.113 一樣（claude／codex 視窗開在原生主控台，
/// 經 pi 只有前景開在自帶終端、背景開走原生主控台，關閉看承載 PowerShell）；開了才走自帶 WezTerm（本檔其餘部分）。
/// 啟動時由 term::live() 讀一次環境變數後設定（同 ASN_TERM_MUX 的讀法），執行中不再變。
static WEZTERM_WINDOWS: AtomicBool = AtomicBool::new(false);

/// 開關環境變數名：預設走自帶 WezTerm，`ASN_TERM_WEZTERM=0` 才退回原生主控台
pub(crate) const ENV_WEZTERM: &str = "ASN_TERM_WEZTERM";
/// B2b 的開關環境變數名（#607）：預設開在共用 mux（伺服器終端，0.2.4），`ASN_TERM_MUX=0` 才關。它建立在 WezTerm 之上，見 [`switches_from`]
pub(crate) const ENV_MUX: &str = "ASN_TERM_MUX";

/// 兩個開關的關係（唯一定義處）：回（WezTerm 開窗, mux 模式）。
/// - WezTerm 開窗：Windows 預設開，ASN_TERM_WEZTERM=0 才關（其他值都算開，打錯字不會悄悄退回舊路）。
/// - mux 模式：Windows 預設開，ASN_TERM_MUX=0 才關；WezTerm 開窗關著時一定關（mux 只是 WezTerm 窗格的放法）。
/// 預設開只限 Windows（自帶終端目前只打包 Windows）；其他平台照舊，要明講 `=1` 才開
pub(crate) fn switches_from(wezterm: Option<&str>, mux: Option<&str>) -> (bool, bool) {
    switches_on(cfg!(windows), wezterm, mux)
}

pub(crate) fn switches_on(windows: bool, wezterm: Option<&str>, mux: Option<&str>) -> (bool, bool) {
    if !windows {
        let wez = wezterm == Some("1");
        return (wez, wez && mux == Some("1"));
    }
    let wez = wezterm != Some("0");
    (wez, wez && mux != Some("0"))
}

/// 其他平台（Linux）的兩個開關：回（WezTerm 開窗, mux 模式）。ASN 不附 WezTerm，而且前景觀看窗還沒做，所以**預設關**：
/// - 環境變數 `ASN_TERM_WEZTERM`／`ASN_TERM_MUX` 是 `0` 就關、`1` 就開（照舊，開發用）。
/// - 沒設時看本人有沒有在設定頁打開（user_on），而且找得到 wezterm（found）。找不到就算打開也不開
pub(crate) fn unix_switches(wezterm: Option<&str>, mux: Option<&str>, user_on: bool, found: bool) -> (bool, bool) {
    let wez = match wezterm {
        Some("0") => false,
        Some("1") => true,
        _ => user_on && found,
    };
    let mux = wez && match mux {
        Some("0") => false,
        Some("1") => true,
        _ => user_on && found,
    };
    // Linux 只支援 mux：不在 mux 裡的 WezTerm 開窗要等 gui-sock，路徑和 Windows 不同，那條路不開
    (mux, mux)
}

/// 伺服器終端（共用 mux）這次啟動的結果，給設定頁顯示（#868）：啟動時由 term::live() 設一次，執行中不再變
static TERM_SERVER_ACTIVE: AtomicBool = AtomicBool::new(false);
static TERM_SERVER_LOCKED: AtomicBool = AtomicBool::new(false);

/// 使用者在設定頁關掉伺服器終端，加上環境變數的結果：回（要不要用, 被環境變數固定關）。
/// - 環境變數 `ASN_TERM_MUX=0` 優先，設定頁打開也不會開（跟 #854 同一套）；畫面上顯示「已由系統設定固定」。
/// - 否則看設定頁：使用者關掉了就不用。
/// 只管「使用者想不想用」；WezTerm 開窗關著時 mux 一定關，由呼叫端（`switches_from` 的結果）決定，不在這裡
pub(crate) fn term_server_wanted(env_mux: Option<&str>, user_off: bool) -> (bool, bool) {
    let locked = env_mux == Some("0");
    (!locked && !user_off, locked)
}

/// 啟動時記下這次實際有沒有用伺服器終端（`active`）與是不是被環境變數固定關（`locked`）
pub(crate) fn set_term_server_state(active: bool, locked: bool) {
    TERM_SERVER_ACTIVE.store(active, Ordering::SeqCst);
    TERM_SERVER_LOCKED.store(locked, Ordering::SeqCst);
    // live() 裡這是最後一個設定（開關在前面就設好了）：到這裡終端設定才算載入完（#1698）
    TERM_CONFIG_LOADED.store(true, Ordering::SeqCst);
}

/// 終端設定（上面兩個開關與服務狀態）載入完了沒：啟動時 term::live() 載完才設 true（#1698）。
/// 載入之前 [`wezterm_windows`] 還是預設的 false，不能拿來當「使用者關掉了」。
static TERM_CONFIG_LOADED: AtomicBool = AtomicBool::new(false);

/// 重開（喚醒、接回）時最多等終端設定載入多久（毫秒，#1698）。每個喚醒在自己的背景執行緒各等各的
pub(crate) const RELAUNCH_WAIT_MS: u64 = 20_000;
const RELAUNCH_WAIT_STEP_MS: u64 = 100;

/// 這次改用原生主控台的原因（只進 log 與結果的選填欄位，不放畫面）
pub(crate) const NATIVE_OFF: &str = "設定關掉";
pub(crate) const NATIVE_NO_SERVICE: &str = "等不到服務";

thread_local! {
    /// 這個執行緒最近一次開窗是不是退到了原生主控台、為什麼。喚醒在同一個執行緒開完窗就讀（[`take_native_why`]）
    static NATIVE_WHY: std::cell::Cell<Option<&'static str>> = const { std::cell::Cell::new(None) };
}

fn mark_native(why: &'static str) {
    NATIVE_WHY.with(|c| c.set(Some(why)));
}

thread_local! {
    /// 這個執行緒最近一次開窗是不是「逾時、窗格已記成暫時接不回、背景會接」（[`WinOpenError::Parked`]）。
    /// 開窗回的是 Err（沒有程序編號可回），呼叫端用它分辨「真的失敗」與「還在等背景接回」，在同一個執行緒開完窗就讀（[`take_parked`]）
    static PARKED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn clear_parked() {
    PARKED.with(|c| c.set(false));
}

/// 立「暫時接不回、背景會接」旗標。pi 的開窗不經 [`open_window`]（見 pi_term），收到 [`WinOpenError::Parked`] 也從這裡立
pub(super) fn mark_parked() {
    PARKED.with(|c| c.set(true));
}

/// 開窗前清掉上一次的記錄（同一個執行緒會連續開好幾個）：退到原生主控台的原因，**也清「暫時接不回」旗標**（[`take_parked`]）。
/// 旗標另外在 [`open_window`]／[`open_window_gated`] 的入口自己歸零，不靠呼叫端記得先清
pub(crate) fn clear_native_why() {
    NATIVE_WHY.with(|c| c.set(None));
    clear_parked();
}

/// 讀出並清掉：這個執行緒最近一次開窗是不是記成了「暫時接不回、背景會接」；不是、或沒開過就是 false
pub(crate) fn take_parked() -> bool {
    PARKED.with(|c| c.take())
}

/// 讀出並清掉：這個執行緒最近一次開窗退到原生主控台的原因；開在自帶終端、或沒開過就是 None
pub(crate) fn take_native_why() -> Option<&'static str> {
    NATIVE_WHY.with(|c| c.take())
}

/// 這個建置啟動時會載入終端設定（有畫面的正式版）。無視窗橋與測試不會載，等也等不到，不用等
pub(crate) const fn config_expected() -> bool {
    cfg!(all(feature = "gui", not(test)))
}

/// 終端設定載入完了嗎
pub(crate) fn term_config_loaded() -> bool {
    TERM_CONFIG_LOADED.load(Ordering::SeqCst)
}

/// 等終端設定載入，最多 `limit_ms`：載好回 true；等到上限還沒好回 false。`loaded`、`sleep` 可注入（測試不真的睡）。
/// `expected`＝false（這個建置根本不會載）就不等，直接回目前的狀態。要等的時候留一行 log（等多久、結果）
pub(crate) fn wait_term_config(loaded: &dyn Fn() -> bool, sleep: &dyn Fn(u64), expected: bool, limit_ms: u64, log: &dyn Fn(&str)) -> bool {
    if loaded() {
        return true;
    }
    if !expected {
        return false;
    }
    log("終端服務設定還沒載入（ASN 剛啟動），先等一下再開視窗");
    let mut waited = 0;
    while waited < limit_ms {
        sleep(RELAUNCH_WAIT_STEP_MS);
        waited += RELAUNCH_WAIT_STEP_MS;
        if loaded() {
            log(&format!("終端服務設定載入完成（等了約 {} 毫秒）", waited));
            return true;
        }
    }
    log(&format!("等了 {} 毫秒終端服務設定還是沒載入，這次改用原生主控台", limit_ms));
    false
}

/// 正式：重開前等終端設定（在重開的背景執行緒裡睡，不卡畫面執行緒、不卡別的喚醒）
pub(crate) fn wait_term_config_real() -> bool {
    wait_term_config(&term_config_loaded, &|ms| std::thread::sleep(std::time::Duration::from_millis(ms)), config_expected(), RELAUNCH_WAIT_MS, &|s| elog!("{s}"))
}

/// 開關是關的時候，記下為什麼用原生主控台：設定還沒載入（等不到服務）還是使用者／系統把它關掉了。
/// 純函式，給 [`open_window_real`] 與測試用
pub(crate) fn native_reason_when_off(loaded: bool, expected: bool) -> &'static str {
    if expected && !loaded {
        NATIVE_NO_SERVICE
    } else {
        NATIVE_OFF
    }
}

/// 這次啟動有沒有在用伺服器終端（設定頁用來判斷「改了還沒生效」）
pub(crate) fn term_server_active() -> bool {
    TERM_SERVER_ACTIVE.load(Ordering::SeqCst)
}

/// 被環境變數固定關著（設定頁反灰、寫「已由系統設定固定」）
pub(crate) fn term_server_locked() -> bool {
    TERM_SERVER_LOCKED.load(Ordering::SeqCst)
}

/// 啟動時設定一次（term::live() 呼叫）
pub(crate) fn set_wezterm_windows(on: bool) {
    WEZTERM_WINDOWS.store(on, Ordering::SeqCst);
}

/// 現在開著嗎（程序剛啟動、live() 設定之前是 false）
pub(crate) fn wezterm_windows() -> bool {
    WEZTERM_WINDOWS.load(Ordering::SeqCst)
}

/// 對照表裡記的視窗種類：Claude Code 本體記 "claude"；其他經這裡開的程式（例如 Codex）記 "window"
pub(crate) const KIND_CLAUDE: &str = "claude";
pub(crate) const KIND_WINDOW: &str = "window";

/// 要開的一扇視窗。argv[0] 是程式本身；env＝已過 child_env 的環境（GUI 與裡面的程式只拿到這些）
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct WinSpec {
    pub kind: &'static str,
    /// 夥伴名字（放進分頁標題，認領仍靠前面的 ASN:編號）
    pub title: String,
    pub argv: Vec<String>,
    pub env: EnvVars,
    /// 參數裡帶的 --resume／--session-id（新開的對話還沒有，None）
    pub session_id: Option<String>,
    /// 背景開：開完立刻隱藏
    pub hidden: bool,
}

/// 自帶終端開不起來的兩種情況：決定能不能改用原生主控台（asn真 審 #573）
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum WinOpenError {
    /// GUI 還沒啟動就失敗（找不到 WezTerm、資料夾不存在、執行檔起不來）：沒有任何程式在跑，可以改用原生主控台
    NotStarted(String),
    /// GUI 已經啟動之後才失敗（等不到通訊檔、讀不到窗格、設不了標題、對照表寫不進去）：裡面的 claude 可能已經在跑，
    /// 不能再開第二份（同一個 --resume 兩個程序會一起寫同一段對話），直接回錯
    Started(String),
    /// GUI 與窗格都開好了，但夥伴程式自己一開就結束（指令不存在、參數被拒絕等），窗格已收掉：
    /// 沒有重複開同一段對話的風險，字串就是要給使用者看的白話，不能再套 [`STARTED_BUT_FAILED`]（那句講的是「記不下這扇視窗」）。同樣不走退路
    Exited(String),
    /// GUI 已經啟動、開窗格的指令逾時（或回的不是窗格編號），窗格多半其實已經開好：這一列已記成「暫時接不回」，背景會用同一個工作區自動接回（#2424、#2358）。
    /// 不算失敗：呼叫端（換班、喚醒、改名的重開）要照常等新視窗出現；同樣不走退路、不開第二份。字串是給使用者看的白話（不套 [`STARTED_BUT_FAILED`]）
    Parked(String),
}

pub(crate) const STARTED_BUT_FAILED: &str = "內建終端已開，但沒能記下這扇視窗，為了不重複開同一段對話，沒有改用一般視窗";

#[derive(Debug, Clone, Copy, PartialEq)]
#[cfg_attr(not(term_host), allow(dead_code))]
pub(crate) enum Service {
    On,
    TurnedOff,
    Unavailable,
}

#[cfg_attr(not(term_host), allow(dead_code))]
pub(crate) fn service_for(windows: bool, use_mux: bool, blocked: bool) -> Service {
    match (windows && !use_mux, blocked) {
        (false, _) => Service::On,
        (true, false) => Service::TurnedOff,
        (true, true) => Service::Unavailable,
    }
}

#[cfg_attr(not(term_host), allow(dead_code))]
pub(crate) fn panel_error(service: Service) -> Option<&'static str> {
    match service {
        Service::On => None,
        Service::TurnedOff => Some("終端服務沒有在使用，agy／grok 終端面板開不了。請在設定打開終端服務，重新啟動 ASN 後再試"),
        Service::Unavailable => Some("終端服務這次沒有在使用，agy／grok 終端面板開不了。請照設定頁的說明處理後，重新啟動 ASN 再試"),
    }
}

pub(crate) trait WinTermHost: Send + Sync {
    fn available(&self) -> bool;
    fn service(&self) -> Service {
        Service::On
    }
    fn open_window(&self, cwd: &Path, spec: &WinSpec) -> Result<u32, WinOpenError>;
    #[cfg_attr(not(headless_term), allow(dead_code))]
    fn ensure_ready(&self) -> Result<(), String> {
        Ok(())
    }
}

/// 開好了：pid＝自帶終端的 GUI，或退路主控台的承載 PowerShell；note＝第一次改用一般視窗時給使用者看的話
#[derive(Debug, PartialEq)]
pub(crate) struct Opened {
    pub pid: u32,
    pub note: Option<&'static str>,
}

/// 參數裡的對話編號：`--resume <id>`、`--resume=<id>`、`--session-id <id>`、`--session-id=<id>`（`--` 之後不算）
pub(crate) fn session_id_of(args: &[String]) -> Option<String> {
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "--" {
            break;
        }
        if a == "--resume" || a == "-r" || a == "--session-id" {
            if let Some(v) = args.get(i + 1).filter(|v| !v.is_empty() && !v.starts_with('-')) {
                return Some(v.clone());
            }
        } else if let Some(v) = a.strip_prefix("--resume=").or_else(|| a.strip_prefix("--session-id=")) {
            if !v.is_empty() {
                return Some(v.to_string());
            }
        }
        i += 1;
    }
    None
}

/// 給自帶終端的環境：base 已照 child_env 濾掉金鑰類變數（ASN_RELAY_KEY 等），再加上 extra（變數名只收大寫英數與底線、金鑰類不收）
pub(crate) fn term_env(base: ChildEnv, extra: &[(String, String)]) -> EnvVars {
    super::pi_term::pi_term_env(base, extra)
}

/// 重開／接回的視窗要不要放背景（#906）：回（開在自帶終端時, 退回原生主控台時）。
/// 在用共用終端服務＝背景，畫面從 ASN 裡看；沒有服務就沒辦法在 ASN 裡看，開前台。退回原生主控台一律前台
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn relaunch_hidden(service_active: bool) -> (bool, bool) {
    (service_active, false)
}

/// 遠端開新夥伴（手機、電腦版開到別台）要不要放背景（#931）：照這台的設定，不讓遠端選。
/// pref＝這台「開新夥伴的顯示方式」偏好（launch-prefs.json 的 launchDisplay）。只有 background 算數：
/// 電腦版存啟動設定時會順手寫入預設的 foreground，分不出「選了前台」和「從來沒選過」，所以 foreground、沒存過、看不懂都跟重開同一套（[`relaunch_hidden`]，服務在用就背景）。
/// 共用終端服務沒在用時一律前台：沒有窗格可以藏，開在背景就看不到也找不回來
pub(crate) fn remote_hidden(pref: Option<&str>, service_active: bool) -> bool {
    if !service_active {
        return false;
    }
    pref == Some("background") || relaunch_hidden(service_active).0
}

/// 組一扇視窗：Claude 本體記 kind "claude"，其餘記 "window"
pub(crate) fn spec_for(title: &str, command: &str, args: &[String], hidden: bool, env: EnvVars) -> WinSpec {
    let argv: Vec<String> = std::iter::once(command.to_string()).chain(args.iter().cloned()).collect();
    let kind = if super::switch::looks_like_claude(&argv) || super::switch::wraps_claude(&argv) { KIND_CLAUDE } else { KIND_WINDOW };
    WinSpec { kind, title: title.to_string(), session_id: if kind == KIND_CLAUDE { session_id_of(args) } else { None }, argv, env, hidden }
}

pub(crate) fn open_window(host: Option<&dyn WinTermHost>, cwd: &Path, spec: &WinSpec, noted: &AtomicBool, fallback: &dyn Fn() -> Result<u32, String>) -> Result<Opened, String> {
    clear_parked();
    match host.filter(|h| h.available()) {
        None => {
            mark_native(NATIVE_NO_SERVICE);
            super::term::view_log(&format!("開「{}」：這台沒有 ASN 自帶的終端，改用原生主控台", spec.title))
        }
        Some(h) if h.service() == Service::TurnedOff => {
            mark_native(NATIVE_OFF);
            super::term::view_log(&format!("開「{}」：終端服務設定成不使用，改用原生主控台", spec.title));
            return fallback().map(|pid| Opened { pid, note: None });
        }
        Some(h) if h.service() == Service::Unavailable => {
            mark_native(NATIVE_NO_SERVICE);
            super::term::view_log(&format!("開「{}」：這次啟動用不了終端服務，改用原生主控台", spec.title))
        }
        Some(h) => match h.open_window(cwd, spec) {
            Ok(pid) => return Ok(Opened { pid, note: None }),
            Err(WinOpenError::NotStarted(e)) => {
                mark_native(NATIVE_NO_SERVICE);
                super::term::view_log(&format!("開「{}」在 ASN 自帶的終端失敗（還沒啟動），改用原生主控台：{e}", spec.title))
            }
            Err(WinOpenError::Started(e)) => {
                elog!("開「{}」：自帶終端已啟動但後續失敗，不改用原生主控台：{e}", spec.title);
                return Err(format!("{STARTED_BUT_FAILED}：{e}"));
            }
            // 程式自己一開就結束：已是給使用者看的白話，原文在 term 那邊寫進 ui.log 了；不開第二份、不退回原生主控台
            Err(WinOpenError::Exited(e)) => {
                elog!("開「{}」：夥伴一開就結束，不改用原生主控台：{e}", spec.title);
                return Err(e);
            }
            // 逾時、窗格已記成暫時接不回、背景會自動接回：不是「沒能記下」，不套那句；立旗標讓呼叫端接著等新視窗出現，不當失敗
            Err(WinOpenError::Parked(e)) => {
                elog!("開「{}」：開窗格逾時，已記成暫時接不回、等背景接回，不改用原生主控台：{e}", spec.title);
                mark_parked();
                return Err(e);
            }
        },
    }
    let pid = fallback()?;
    let first = !noted.swap(true, Ordering::SeqCst);
    Ok(Opened { pid, note: first.then_some(WIN_TERM_FALLBACK) })
}

/// 無視窗版開窗（#2863）：只准開在內建終端服務，沒有任何退路。`blocked`＝開之前就知道開不成的白話原因
/// （環境變數關掉、缺 WezTerm…）。錯誤給人看的話不帶系統原文，原文寫 log
#[cfg_attr(not(headless_term), allow(dead_code))]
pub(crate) fn open_window_only(blocked: Option<String>, host: Option<&dyn WinTermHost>, cwd: &Path, spec: &WinSpec) -> Result<u32, String> {
    clear_parked();
    let log = |why: &str| super::term::view_log(&format!("開「{}」沒開成：{why}", spec.title));
    if let Some(why) = blocked {
        log(&why);
        return Err(why);
    }
    let Some(host) = host else {
        log("內建終端服務還沒啟動");
        return Err(HEADLESS_NOT_READY.into());
    };
    host.open_window(cwd, spec).map_err(|e| match e {
        WinOpenError::NotStarted(e) => {
            log(&e);
            HEADLESS_OPEN_FAILED.into()
        }
        WinOpenError::Started(e) => {
            log(&e);
            HEADLESS_STARTED_FAILED.into()
        }
        WinOpenError::Exited(e) => {
            log(&e);
            e
        }
        WinOpenError::Parked(e) => {
            log(&e);
            mark_parked();
            e
        }
    })
}

#[cfg_attr(not(headless_term), allow(dead_code))]
pub(crate) const HEADLESS_NOT_READY: &str = "內建終端服務沒有啟動，這次沒有開窗。請重新啟動 asn-bridge run（收件匣模式不能開窗）";
#[cfg_attr(not(headless_term), allow(dead_code))]
pub(crate) const HEADLESS_OPEN_FAILED: &str = "內建終端服務開不起來，這次沒有開窗。常見是那台磁碟滿了或資料夾權限不對，排除後再試；還是不行請告訴管理者";
#[cfg_attr(not(headless_term), allow(dead_code))]
pub(crate) const HEADLESS_STARTED_FAILED: &str = "視窗可能已經開了，但沒能記下來，為了不重複開同一段對話沒有再開一次。請看夥伴名單上有沒有出現，沒有請告訴管理者";

/// 開關的分岔點：關著＝直接用 fallback（0.1.113 的 start_window_windows：原生主控台、不提示、不碰自帶終端）；開著才走 [`open_window`]
pub(crate) fn open_window_gated(on: bool, host: Option<&dyn WinTermHost>, cwd: &Path, spec: &WinSpec, noted: &AtomicBool, fallback: &dyn Fn() -> Result<u32, String>) -> Result<Opened, String> {
    if !on {
        clear_parked();   // 關著不經 open_window：這條路的 fallback 回 Err 時，也不能讀到上一次沒讀走的旗標（#2358）
        return fallback().map(|pid| Opened { pid, note: None });
    }
    open_window(host, cwd, spec, noted, fallback)
}

/// 正式：自帶的終端從全域取（沒有畫面的建置、測試一律沒有）；開關見 [`wezterm_windows`]
pub(crate) fn open_window_real(cwd: &Path, spec: &WinSpec, fallback: &dyn Fn() -> Result<u32, String>) -> Result<Opened, String> {
    let host = host();
    if !wezterm_windows() {
        // 0.1.113 的舊行為（不提示、不碰自帶終端）照舊，但留一行 log 並記下原因，喚醒的結果欄位看得到（#1698）
        let why = native_reason_when_off(term_config_loaded(), config_expected());
        mark_native(why);
        super::term::view_log(&format!("開「{}」：用原生主控台（{why}）", spec.title));
    }
    open_window_gated(wezterm_windows(), host.as_deref(), cwd, spec, &FALLBACK_NOTED, fallback)
}

/// 「改用一般視窗」這次執行還沒講過就回 true 並記下（pi 的退路也照這一套只提示一次）
pub(crate) fn first_fallback_note() -> bool {
    !FALLBACK_NOTED.swap(true, Ordering::SeqCst)
}

term_host_fn!(WinTermHost, win_host);

#[cfg(test)]
mod tests;
