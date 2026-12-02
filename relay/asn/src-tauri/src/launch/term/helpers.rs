//! 不依附終端服務物件的小工具：指令與路徑檢查、列與窗格的認法、存檔列轉換。
use super::*;

pub(super) struct Sample {
    pub(super) text: String,
    pub(super) cursor_x: i64,
    pub(super) cursor_y: i64,
}

/// 啟動設定裡 agy 的編號是 gemini（執行檔才是 agy），grok 的編號就是 grok。
/// 白名單只寫在這一段：其他名稱會對上啟動設定裡的同名項目，所以必須在這裡擋下。
pub(super) fn resolve_command(profile: &str, config: &LaunchConfig) -> Result<String, String> {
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
pub(super) fn binary_stem(command: &str) -> String {
    let name = command.trim().rsplit(['/', '\\']).next().unwrap_or("");
    name.split('.').next().unwrap_or("").to_ascii_lowercase()
}

/// 與開新夥伴同一套：空白拒絕、必須在 cwd_allow、必須是存在的資料夾。不做「子資料夾也算」的放寬。
pub(super) fn authorize_cwd(config: &LaunchConfig, cwd: &str) -> Result<PathBuf, String> {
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

pub(super) fn cap_output(text: &str) -> String {
    if text.chars().count() <= MAX_READ_CHARS {
        return text.to_string();
    }
    let mut out: String = text.chars().take(MAX_READ_CHARS).collect();
    out.push_str(TRUNC_MARK);
    out
}

pub(super) fn fail_close<T>(w: &WezTerm<'_>, win: &Window, why: String) -> Result<T, String> {
    match w.stop(win) {
        Ok(()) => Err(why),
        Err(e) => Err(format!("{why}（結束剛啟動的視窗也失敗：{e}）")),
    }
}

pub(super) fn session_to_store(s: &Session) -> StoreTerm {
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
pub(super) fn park_companion_row(wezterm_on: bool, t: &StoreTerm) -> bool {
    !wezterm_on && !t.kind.is_empty()
}

/// 檔案裡這一列能不能當認領候選。其他 profile、空編號、程序編號 0 都直接丟掉，不查、不結束。
pub(super) fn reclaim_candidate(t: &StoreTerm) -> bool {
    profile_reclaimable(&t.profile, &t.kind) && id_ok(&t.id) && t.pid != 0
}

/// 終端面板開的（agy／grok／pi）不帶 kind；開窗點開的夥伴視窗 kind 要跟 profile 一致（claude／window）。
/// 只寫了 profile "claude" 卻沒有 kind 的列不認（不是這份程式寫的，不猜）
pub(super) fn profile_reclaimable(profile: &str, kind: &str) -> bool {
    match kind {
        "" => profile == "agy" || profile == "grok" || profile == "pi",
        super::super::win_term::KIND_CLAUDE | super::super::win_term::KIND_WINDOW => profile == kind,
        _ => false,
    }
}

/// 看 mux 窗格的 GUI 的參數：`--config-file <mux.lua> --config initial_cols=120 --config initial_rows=40 connect asn --workspace asn-{編號}`
/// （設定檔裡有 asn 這個 unix domain）。窗格的大小以終端視窗為準，xterm.js 照窗格實際大小畫；GUI 開窗時帶 120x40，
/// 避免一連上就把 120x40 的窗格縮回 80x24（asn真 11-05 定）；使用者自己把視窗拖小就照他的
pub(super) fn view_args(config: &Path, workspace: &str) -> Vec<String> {
    vec![
        "--config-file".into(),
        config.to_string_lossy().into_owned(),
        "--config".into(),
        format!("initial_cols={}", super::super::mux::PANE_COLS),
        "--config".into(),
        format!("initial_rows={}", super::super::mux::PANE_ROWS),
        "connect".into(),
        "asn".into(),
        "--workspace".into(),
        workspace.to_string(),
    ]
}

/// 起終端服務、下 cli 時給的基礎環境（白名單）：平常開窗格（`open_mux`）、收空服務、重啟都用這一份，不各寫各的
pub(super) fn mux_base_env() -> BTreeMap<String, String> {
    super::super::config::child_env().into_iter().collect()
}

/// 分頁標題 `ASN:{編號} {名字}` 裡的名字（沒有名字＝None）
pub(super) fn partner_label<'a>(id: &str, title: &'a str) -> Option<&'a str> {
    title.strip_prefix("ASN:")?.strip_prefix(id)?.strip_prefix(' ').filter(|l| !l.is_empty())
}

/// 這一列上的夥伴（#2479）：認人拿列記的代號，名字拿標題上的。缺一樣就是監看認不出的列
pub(super) fn row_member(partner: Option<&PartnerId>, id: &str, title: &str) -> Option<super::super::mux_watch::Member> {
    Some(super::super::mux_watch::Member { id: partner?.clone(), label: partner_label(id, title)?.to_string() })
}

/// 監看快照認哪些列是現行服務裡的夥伴（對照表與暫時接不回的列共用，#2578）：開在 mux、有種類、
/// 屬於現行服務（`live` 是 None 就全收；`owner`＝列記著的服務程序編號與建立時間）。符合就回標題上的夥伴名
pub(super) fn live_partner_label<'a>(live: Option<(u32, u64)>, mux: bool, kind: &str, owner: (u32, Option<u64>), id: &str, title: &'a str) -> Option<&'a str> {
    let current = live.map_or(true, |(p, b)| owner == (p, Some(b)));
    if !mux || kind.is_empty() || !current {
        return None;
    }
    partner_label(id, title)
}

/// 快要從對照表拿掉的列在紀錄裡的寫法（#2578），要在拿掉之前取：終端編號，夥伴列（kind 非空）再帶夥伴名。
/// 終端面板開的列，標題是使用者打的字，不記
pub(super) fn doomed_rows(sessions: &[Session], hit: impl Fn(&str) -> bool) -> Vec<String> {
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
pub(super) fn log_rows_removed(rows: &[String], why: &str) {
    for row in rows {
        elog!("終端對照表：拿掉一列（{row}），原因：{why}");
    }
}

pub(super) fn viewer_rows(viewers: &[Viewer]) -> Vec<(String, u32, u64, bool)> {
    viewers.iter().map(|v| (v.id.clone(), v.pid, v.started_ms, v.starting)).collect()
}

/// 已經開著的看畫面 GUI：叫到最前面（找不到視窗就算了）
pub(super) fn viewer_to_front(pid: u32) {
    #[cfg(all(windows, feature = "gui", not(test)))]
    {
        for w in super::super::console::win::find_wez_windows(pid) {
            if let Err(e) = super::super::console::win::set_visible(w.hwnd, true) {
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
pub(super) struct OpenExtra {
    pub(super) kind: String,
    pub(super) session_id: Option<String>,
    /// 接在分頁標題 ASN:編號 後面的名字（已過 normalize_title）
    pub(super) label: Option<String>,
    /// 背景開：視窗一出現就藏（不能等開窗流程做完，後面還有幾秒的結束觀察）
    pub(super) hidden: bool,
}

/// 使用者環境變數（HKCU\Environment）的變數名字。測試不讀這台電腦真的登錄檔
pub(super) fn registry_env_names() -> Vec<String> {
    #[cfg(test)]
    {
        TEST_REGISTRY_NAMES.with(|n| n.borrow().clone())
    }
    #[cfg(not(test))]
    {
        super::super::mux::user_env_names()
    }
}

pub(super) fn id_ok(id: &str) -> bool {
    match id.parse::<u64>() {
        Ok(n) if n > 0 && n.to_string() == id => true,
        _ => false,
    }
}

pub(super) fn title_marks(title: &str, id: &str) -> bool {
    let prefix = format!("ASN:{id}");
    title == prefix || title.starts_with(&format!("{prefix} "))
}

pub(super) fn pane_is_ours(id: &str, pane: &wezterm::PaneInfo) -> bool {
    pane.workspace == format!("asn-{id}") || title_marks(&pane.tab_title, id)
}

/// 認領用：挑這個編號的窗格。已結束的窗格（`ended` 為真）不算，所以一個活的加一個死的，認到活的；全是死的＝None
pub(super) fn pick_pane<'a>(panes: &'a [wezterm::PaneInfo], id: &str, saved_pane: u64, ended: &dyn Fn(&wezterm::PaneInfo) -> bool) -> Option<&'a wezterm::PaneInfo> {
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
