//! 對外的薄包裝：命令請求型別、全域那一份終端服務、各引擎要用的主機介面實作。
use super::*;
use crate::env_table::EnvVars;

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
#[cfg(term_host)]
pub(super) static GLOBAL: std::sync::OnceLock<std::sync::Arc<LiveTerms>> = std::sync::OnceLock::new();

#[cfg(term_host)]
pub fn set_global(t: std::sync::Arc<LiveTerms>) {
    if t.keeps_only_own() {
        let terms = t.clone();
        crate::bridge::own_windows::install(Box::new(move |pid, talk| terms.is_own_window(&crate::launch::switch::RealOs, pid, talk)));
    }
    let _ = GLOBAL.set(t);
}

/// 經 pi 開夥伴用的自帶終端（見 pi_term）；沒有畫面的建置、測試＝None
#[cfg(term_host)]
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
#[cfg(all(term_host, not(test)))]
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
#[cfg(all(windows, term_host))]
pub(super) fn hide_gui(gui_pid: u32) {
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

#[cfg(all(not(windows), term_host))]
pub(super) fn hide_gui(_gui_pid: u32) {}

#[cfg(term_host)]
impl super::win_term::WinTermHost for LiveTerms {
    fn available(&self) -> bool {
        self.dir().is_ok()
    }
    fn service(&self) -> super::win_term::Service {
        super::win_term::service_for(cfg!(windows), self.use_mux, MUX_OFF_REASON.get().is_some())
    }
    fn ensure_ready(&self) -> Result<(), String> {
        TermService::ensure_ready(self)
    }
    fn open_window(&self, cwd: &Path, spec: &super::win_term::WinSpec) -> Result<u32, super::win_term::WinOpenError> {
        self.ensure_config().map_err(super::win_term::WinOpenError::NotStarted)?;
        let (_, gui) = TermService::start_window(self, cwd, spec)?;
        Ok(gui)
    }
}

/// Linux：這個名字的夥伴在共用終端服務裡的終端編號（Windows 是先找程序、再照程序認窗格，見 console 的 mux_target）；沒有畫面的建置、測試＝None
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn mux_partner_named(name: &str) -> Option<String> {
    #[cfg(all(term_host, not(test)))]
    {
        GLOBAL.get().filter(|t| t.partner_in_service(name)).and_then(|t| t.partner_term_id(name).ok())
    }
    #[cfg(not(all(term_host, not(test))))]
    {
        let _ = name;
        None
    }
}

/// 這個程序所在的共用終端服務夥伴窗格（見 TermService::mux_row_of_process，照程序認列）；沒有畫面的建置、測試＝None
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn mux_row_of_process(os: &dyn super::switch::Os, pid: u32) -> Option<String> {
    #[cfg(all(term_host, not(test)))]
    {
        GLOBAL.get().and_then(|t| t.mux_row_of_process(os, pid))
    }
    #[cfg(not(all(term_host, not(test))))]
    {
        let _ = (os, pid);
        None
    }
}

pub(crate) fn note_closing(id: &str, on: bool) {
    #[cfg(all(term_host, not(test)))]
    if let Some(t) = GLOBAL.get() {
        t.set_closing(id, on);
    }
    #[cfg(not(all(term_host, not(test))))]
    let _ = (id, on);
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
    #[cfg(all(term_host, not(test)))]
    {
        GLOBAL.get().map(|t| t.partner_term_state_for_info(t.term_of_process_with_parked(os, pid).as_ref()))
    }
    #[cfg(not(all(term_host, not(test))))]
    {
        let _ = (os, pid);
        None
    }
}

fn rows_on_service(read: impl FnOnce(&LiveTerms) -> Vec<super::stuck_resume::PartnerRef>) -> Vec<super::stuck_resume::PartnerRef> {
    #[cfg(all(term_host, not(test)))]
    {
        GLOBAL.get().map(|t| read(t)).unwrap_or_default()
    }
    #[cfg(not(all(term_host, not(test))))]
    {
        let _ = read;
        Vec::new()
    }
}

pub(crate) fn every_partner_row() -> Vec<super::stuck_resume::PartnerRef> {
    rows_on_service(|t| t.every_partner_row())
}

pub(crate) fn partner_rows() -> Vec<super::stuck_resume::PartnerRef> {
    rows_on_service(|t| t.partner_rows())
}

pub(crate) fn other_ai_rows() -> Vec<super::stuck_resume::PartnerRef> {
    rows_on_service(|t| t.other_ai_rows())
}

pub(crate) fn partner_by_session(sid: &str) -> Option<super::stuck_resume::PartnerRef> {
    #[cfg(all(term_host, not(test)))]
    {
        GLOBAL.get().and_then(|t| t.partner_by_session(sid))
    }
    #[cfg(not(all(term_host, not(test))))]
    {
        let _ = sid;
        None
    }
}

/// 終端對照表已經沒有帶這段對話編號的列（見 TermService::has_session_row）；沒有終端服務、測試＝false（無從確認就當作還在）
pub(crate) fn session_row_gone(sid: &str) -> bool {
    #[cfg(all(term_host, not(test)))]
    {
        GLOBAL.get().is_some_and(|t| !t.has_session_row(sid))
    }
    #[cfg(not(all(term_host, not(test))))]
    {
        let _ = sid;
        false
    }
}

fn no_pane_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "term.not_ours")
}

pub(crate) fn press_esc_in(os: &dyn super::switch::Os, pid: u32) -> Result<(), String> {
    #[cfg(all(term_host, not(test)))]
    {
        let t = GLOBAL.get().ok_or(no_pane_text())?;
        let id = t.term_of_process_with_parked(os, pid).ok_or(no_pane_text())?;
        t.view_input(&id.0, "\u{1b}", false)
    }
    #[cfg(not(all(term_host, not(test))))]
    {
        let _ = (os, pid);
        Err(no_pane_text().into())
    }
}

pub(crate) fn type_line_when(os: &dyn super::switch::Os, pid: u32, empty: &str, line: &str) -> Result<bool, String> {
    #[cfg(all(term_host, not(test)))]
    {
        let t = GLOBAL.get().ok_or(no_pane_text())?;
        let id = t.term_of_process_with_parked(os, pid).ok_or(no_pane_text())?.0;
        if !input_is_empty(&t.read(&id, 60)?, empty) {
            return Ok(false);
        }
        t.view_input(&id, line, true)?;
        t.view_input(&id, "\r", false)?;
        Ok(true)
    }
    #[cfg(not(all(term_host, not(test))))]
    {
        let _ = (os, pid, empty, line);
        Err(no_pane_text().into())
    }
}

#[cfg(any(term_host, test))]
pub(crate) fn input_is_empty(screen: &str, empty: &str) -> bool {
    let mark = empty.chars().next().unwrap_or_default();
    screen.lines().rev().map(str::trim).find(|l| l.starts_with(mark)).is_some_and(|l| l == empty)
}

fn relabel_on_service(apply: impl FnOnce(&LiveTerms) -> Relabel) -> Relabel {
    #[cfg(all(term_host, not(test)))]
    {
        GLOBAL.get().map(|t| apply(t)).unwrap_or(Relabel::NoRows)
    }
    #[cfg(not(all(term_host, not(test))))]
    {
        let _ = apply;
        Relabel::NoRows
    }
}

pub(crate) fn inherit_talk(old: &str, new: &str) -> Result<(), String> {
    #[cfg(all(term_host, not(test)))]
    {
        GLOBAL.get().map_or(Ok(()), |t| t.inherit_talk(old, new))
    }
    #[cfg(not(all(term_host, not(test))))]
    {
        let _ = (old, new);
        Ok(())
    }
}

pub(crate) fn relabel_partner(old: &str, new: &str) -> Relabel {
    relabel_on_service(|t| t.relabel_partner(old, new))
}

pub(crate) fn relabel_pi(old: &str, new: &str) -> Relabel {
    relabel_on_service(|t| t.relabel_pi(old, new))
}

pub(crate) fn partner_title_names() -> Vec<String> {
    #[cfg(all(term_host, not(test)))]
    {
        GLOBAL.get().map(|t| t.partner_title_names()).unwrap_or_default()
    }
    #[cfg(not(all(term_host, not(test))))]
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

fn stop_on_service(stop: impl FnOnce(&LiveTerms) -> Result<(), String>) -> Result<(), String> {
    #[cfg(all(term_host, not(test)))]
    {
        stop(GLOBAL.get().ok_or_else(|| "終端服務還沒準備好".to_string())?)
    }
    #[cfg(not(all(term_host, not(test))))]
    {
        let _ = stop;
        Err("這個建置沒有自帶的終端".into())
    }
}

pub(crate) fn stop_mux_partner(id: &str) -> Result<(), String> {
    stop_on_service(|t| t.stop_partner(id))
}

pub(crate) fn stop_other_ai(id: &str) -> Result<(), String> {
    stop_on_service(|t| t.stop_other_ai(id))
}

pub const HELD_ANSWER_REFUSED: &str = "這個窗格正在等你確認一則外來訊息，這裡不能代答";

pub const HELD_LOCAL_REFUSED: &str = "這個窗格正在等你確認一則外來訊息，這裡打的字沒有送出。請用跳出的提示框，或到它自己的終端處理";

pub const SWITCH_ANSWER_REFUSED: &str = "這個窗格正在等你確認要不要切換模型，這裡不能代答。請用跳出的提示框，或到它自己的終端處理";

pub const SWITCH_LOCAL_REFUSED: &str = "這個窗格正在等你確認要不要切換模型，這裡打的字沒有送出。請用跳出的提示框，或到它自己的終端處理";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteGuard {
    Normal,
    HeldPrompt,
    SwitchModelPrompt,
}

pub fn remote_guard_of(text: &str) -> RemoteGuard {
    if super::claude_screen::is_held_message(text) {
        RemoteGuard::HeldPrompt
    } else if super::claude_screen::classify(text).is_some_and(|s| s.kind == super::claude_screen::ClaudeScreenKind::SwitchModel) {
        RemoteGuard::SwitchModelPrompt
    } else {
        RemoteGuard::Normal
    }
}

pub fn input_would_answer_switch_model(data: &str) -> bool {
    data.chars().any(|c| c == '\r' || c == '\n' || c.is_ascii_digit())
}

#[cfg(term_host)]
pub(super) static MUX_OFF_REASON: std::sync::OnceLock<String> = std::sync::OnceLock::new();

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

#[cfg(term_host)]
impl super::pi_term::PiTermHost for LiveTerms {
    fn available(&self) -> bool {
        self.dir().is_ok()
    }
    fn service(&self) -> super::win_term::Service {
        super::win_term::WinTermHost::service(self)
    }
    fn start_pi(&self, cwd: &Path, argv: &[String], env: &EnvVars, hidden: bool) -> Result<u32, super::win_term::WinOpenError> {
        self.ensure_config().map_err(super::win_term::WinOpenError::NotStarted)?;
        let (_, gui) = TermService::start_pi_with(self, cwd, argv, env, hidden)?;
        Ok(gui)
    }
}

#[cfg(any(term_host, test))]
pub fn start_remote<R: Runner, F: Fs>(terms: &TermService<R, F>, tool: &str, name: &str, cwd: &str, config: &LaunchConfig) -> Result<(String, bool), String> {
    terms.ensure_config()?;
    let id = terms.start(tool, cwd, config)?;
    let renamed = terms.rename(&id, name).inspect_err(|e| elog!("遠端開 asn終端：分頁名字沒有改成功（終端 {id}，名字 {name}）：{e}"));
    Ok((id, renamed.is_ok()))
}

#[cfg(term_host)]
fn terms_here() -> Result<&'static std::sync::Arc<LiveTerms>, String> {
    GLOBAL.get().ok_or_else(|| crate::i18n::text("zh-Hant", "partner.adopt_term_wait", &[]))
}

#[cfg(term_host)]
pub(crate) fn grok_ready(config: &LaunchConfig) -> Result<(), String> {
    let terms = terms_here()?;
    terms.grok_ready(config)?;
    if !cli_detectable(config, "grok") {
        return Err(crate::i18n::text("zh-Hant", "partner.adopt_no_program", &[]));
    }
    terms.ensure_ready()
}

#[cfg(term_host)]
pub(crate) fn resume_grok(cwd: &str, session_id: &str, mode: Option<&'static str>, titles: &[String], config: &LaunchConfig) -> Result<String, String> {
    let terms = terms_here()?;
    terms.ensure_config()?;
    terms.resume_grok(cwd, session_id, mode, titles, config)
}

pub(crate) fn cli_detectable(config: &LaunchConfig, tool: &str) -> bool {
    resolve_command(tool, config).is_ok_and(|c| crate::bridge::engines::partner_queue::binary_exists(&c))
}

/// 收發橋啟動時把夥伴目錄的唯讀把手交給全域終端服務、停橋時收回（`None`）（#2479 S1a）。
/// 沒有畫面的建置、測試沒有全域終端服務（見 [`global`]），什麼都不做
pub(crate) fn hand_directory(directory: Option<crate::partner::directory::PartnerDirectory>) {
    #[cfg(term_host)]
    if let Some(terms) = global() {
        terms.set_directory(directory);
    }
    #[cfg(not(term_host))]
    let _ = directory;
}

/// 畫面那一層交進來的終端服務；沒有畫面的建置、測試＝None
#[cfg(term_host)]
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
