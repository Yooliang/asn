//! 對外的薄包裝：命令請求型別、全域那一份終端服務、各引擎要用的主機介面實作。
use super::*;
use crate::env_table::EnvVars;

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
#[cfg(term_host)]
pub(super) static GLOBAL: std::sync::OnceLock<std::sync::Arc<LiveTerms>> = std::sync::OnceLock::new();

#[cfg(term_host)]
pub fn set_global(t: std::sync::Arc<LiveTerms>) {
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
    fn ensure_ready(&self) -> Result<(), String> {
        TermService::ensure_ready(self)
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

/// 對照表裡所有的夥伴視窗列（見 TermService::partner_rows）；沒有畫面的建置、測試＝空
pub(crate) fn partner_rows() -> Vec<super::stuck_resume::PartnerRef> {
    #[cfg(all(term_host, not(test)))]
    {
        GLOBAL.get().map(|t| t.partner_rows()).unwrap_or_default()
    }
    #[cfg(not(all(term_host, not(test))))]
    {
        Vec::new()
    }
}

/// 記著這個對話編號的夥伴視窗列（見 TermService::partner_by_session）；沒有畫面的建置、測試＝None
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

/// 夥伴改名後同步終端對照表（見 TermService::relabel_partner）；沒有畫面的建置、測試＝空動作（回 0）
pub(crate) fn relabel_partner(old: &str, new: &str) -> Relabel {
    #[cfg(all(term_host, not(test)))]
    {
        GLOBAL.get().map(|t| t.relabel_partner(old, new)).unwrap_or(Relabel::NoRows)
    }
    #[cfg(not(all(term_host, not(test))))]
    {
        let _ = (old, new);
        Relabel::NoRows
    }
}

/// 對照表裡所有夥伴列標題上的名字（見 TermService::partner_title_names）；沒有畫面的建置、測試＝空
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

/// B2c：關共用 mux 裡的夥伴視窗（關窗格、收看畫面的 GUI，不動 mux）；沒有畫面的建置、測試一律不動
pub(crate) fn stop_mux_partner(id: &str) -> Result<(), String> {
    #[cfg(all(term_host, not(test)))]
    {
        GLOBAL.get().ok_or_else(|| "終端服務還沒準備好".to_string())?.stop_partner(id)
    }
    #[cfg(not(all(term_host, not(test))))]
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
    /// 只交 ↑ ↓ 與單獨按下的 Enter（「對話屬於另一個帳號」的兩層選單，#2725）
    MenuKeys,
}

/// 依畫面判斷遠端打字能交什麼（純函式）。外來訊息的確認框對任何 CLI 都擋；認不出的選單只看 Claude 的畫面
pub fn remote_guard_of(profile: &str, text: &str) -> RemoteGuard {
    if super::claude_screen::is_held_message(text) {
        return RemoteGuard::HeldPrompt;
    }
    // 換帳號後的兩層選單（#2725）：逐字認得才讓本人按 ↑ ↓、Enter 選；像但有一處不對照舊只交文字
    if profile == super::win_term::KIND_CLAUDE {
        match super::claude_screen::other_account_screen(text) {
            Some(super::claude_screen::OtherAccountScreen::Exact) => return RemoteGuard::MenuKeys,
            Some(super::claude_screen::OtherAccountScreen::Lookalike) => return RemoteGuard::TextOnly,
            None => {}
        }
    }
    // 額度選單（#1512）也只交文字：裡面有付費選項，遠端打字不能用數字或方向鍵加 Enter 選到它。
    // 計畫核准（#2439）同樣只交文字：同意要在看得到全文的框裡按
    use super::claude_screen::ClaudeScreenKind as K;
    if profile == super::win_term::KIND_CLAUDE && super::claude_screen::classify(text).is_some_and(|s| matches!(s.kind, K::Attention | K::UsageMenu | K::PlanApproval)) {
        return RemoteGuard::TextOnly;
    }
    RemoteGuard::Normal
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

/// 一批遠端按鍵照守門結果處理後的樣子
pub struct Guarded {
    /// 和傳進來的一一對應：要交出去的內容，None＝這一顆不交
    pub send: Vec<Option<String>>,
    /// 有沒有任何一顆被拿掉或改過（要告訴看的那一端）
    pub stripped: bool,
    /// 這批之後，上一個收到的是不是一段字（下一批要帶進來）
    pub after_text: bool,
}

/// 一批遠端按鍵（內容, 是不是貼上）照守門結果決定每一顆交什麼（純函式）。
/// MenuKeys 那個選單打任何字游標都會跳回「離開」，緊接的 Enter 就把視窗關掉：字不交、緊跟在字後面的那個 Enter 也不交；
/// 交出一個 Enter 後畫面就換了，守門一批只看一次畫面，同一批剩下的不交。
pub fn guard_batch(guard: RemoteGuard, keys: &[(&str, bool)], after_text: bool) -> Guarded {
    let (mut after_text, mut entered, mut stripped) = (after_text, false, false);
    let send = keys
        .iter()
        .map(|&(d, paste)| {
            let was_text = std::mem::replace(&mut after_text, paste || crate::launch::term_view::is_text_key(d));
            let out = match guard {
                RemoteGuard::Normal => Some(d.to_string()),
                RemoteGuard::TextOnly => Some(text_only(d)).filter(|s| !s.is_empty()),
                RemoteGuard::HeldPrompt => None,
                RemoteGuard::MenuKeys => {
                    let ok = !entered && !paste && (matches!(d, "\x1b[A" | "\x1b[B") || (d == "\r" && !was_text));
                    entered |= ok && d == "\r";
                    ok.then(|| d.to_string())
                }
            };
            stripped |= out.as_deref() != Some(d);
            out
        })
        .collect();
    Guarded { send, stripped, after_text }
}

/// 想開 mux 但因工作群組關掉的原因（設定頁 term-server-why 講一次，不再由環境變數提醒重複回）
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
    fn start_pi(&self, cwd: &Path, argv: &[String], env: &EnvVars, hidden: bool) -> Result<u32, super::win_term::WinOpenError> {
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
