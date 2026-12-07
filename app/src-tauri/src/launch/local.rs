use super::config::{build_spawn_spec, check_launch, load_launch_config, LaunchReq};
use super::profiles::LaunchMode;
use crate::launch::LocalLaunchReq;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use crate::nowin::NoWindow;
use std::process::{Command, Stdio};

const NO_WORK_DIR: &str = "這台電腦還沒登入，不能開背景夥伴；請先登入";

pub fn partner_launch_local(_node: &str, work_dir: &Path, data_dir: &Path, req: LocalLaunchReq) -> Result<Value, String> {
    if req.profile.is_empty() || req.name.is_empty() || req.cwd.is_empty() {
        return Err("請填寫模型、名字與工作資料夾".into());
    }
    let mut config = load_launch_config()?;
    super::cwds::grant_local_cwd(&mut config, &req.cwd, &crate::identity::home_dir(), data_dir)?;
    let mut launch_req = LaunchReq {
        profile: &req.profile,
        name: &req.name,
        cwd: req.cwd.clone(),
    };
    check_launch(&config, &mut launch_req, &[], now_ms())?;
    let prof = config.profiles.get(&req.profile).ok_or_else(|| "沒有這個啟動設定".to_string())?;
    // 經 pi 指定提供者與模型：只有 pi 的 profile 收；名稱不合法或只給一個就直接報錯
    let pi_model_args = super::pi_models::model_args(&req.pi_provider, &req.pi_model)?;
    if !pi_model_args.is_empty() && prof.engine != "pi" {
        return Err("只有經 pi 開的夥伴能指定提供者與模型".into());
    }
    let model_plan = launch_model_plan(prof.engine.as_str(), prof.mode == LaunchMode::Background, &req.model)?;
    if model_plan != ModelPlan::None && !pi_model_args.is_empty() {
        return Err("經 pi 開的夥伴請用 pi 的模型，不能另外指定型號".into());
    }
    // 開窗之前先查這台電腦上有沒有同名而且還活著的夥伴：有就沿用、切到前景，不另開第二個（issue #596）
    if prof.mode != LaunchMode::Background {
        let live = super::console::live_partner_pid(prof.engine.as_str(), &req.name);
        // 同名夥伴視窗開著、還在等本人按確認（還沒有 sessions 檔，上面查不到）：也不另開第二個（#1636）
        if live.is_none() && super::awaiting::real_holds_name(&req.name, false) {
            return Err(super::awaiting::name_taken_msg(&req.name));
        }
        if let Some(mut out) = existing_partner_reply(live, || super::console::bring_partner_to_front(prof.engine.as_str(), &req.name)) {
            // 對話框填了開場訊息：夥伴已經在跑，不會再收到開場訊息，明說沒送出
            if !req.first_message.trim().is_empty() {
                out["initial_dropped"] = json!(true);
            }
            if matches!(model_plan, ModelPlan::Open(_)) {
                out["model_note"] = json!(super::codex_open::MODEL_NOT_APPLIED_NOTE);
            }
            return Ok(out);
        }
    }
    super::pretrust::ensure_claude_cwd_trusted(prof.engine.as_str(), &launch_req.cwd);

    if prof.mode == LaunchMode::Background {
        // 還沒有節點金鑰時工作資料夾是空路徑：佇列檔會寫到目前目錄，而且沒有橋會去讀（#859）
        if work_dir.as_os_str().is_empty() {
            return Err(NO_WORK_DIR.to_string());
        }
        // 選了型號：跟著佇列項目走，工作者建起來就用它，啟動成功才記下（重開 ASN 也照這個型號）；同遠端開窗
        let model = match &model_plan {
            ModelPlan::Record(m) => Some(m.as_str()),
            _ => None,
        };
        enqueue_background(work_dir, &req.profile, &req.name, &launch_req.cwd, model)?;
        return Ok(json!({ "ok": true, "mode": "background", "queued": true }));
    }

    let display_bg = req.display == "background";
    let (command, mut args, cwd) = build_spawn_spec(&config, &launch_req)?;
    // pi：互動式，一律前台；載入收信擴充、名字環境變數、第一句話都在 pi.rs 組好（找不到擴充就報錯，不開一個不會收信的 pi）
    if prof.engine == "pi" {
        args.extend(pi_model_args);
        let files = crate::identity::relay_home().join("pi-first");
        let plan = super::pi::plan(&req.name, &args, super::pi::resolve_ext_state(), &req.first_message, &files, now_ms())?;
        // 優先開在 ASN 自帶的終端（#475，能切前景／背景）；沒有或開不起來就用原生主控台，note 是給使用者看的說明
        let opened = super::pi_term::open_pi_real(&req.name, &command, &plan.args, &cwd, super::pi::hidden_for("pi", display_bg), &plan.env)?;
        let mut out = json!({ "ok": true, "mode": "window", "pid": opened.pid, "resumed": false, "display": "foreground", "first_message_sent": !req.first_message.trim().is_empty() });
        if let Some(n) = opened.note {
            out["note"] = json!(n);
        }
        return Ok(out);
    }
    if let ModelPlan::Arg(m) = &model_plan {
        args = with_model_arg(&args, m);
    }
    // 開新夥伴填的名字一律算新夥伴：不因為同名去接上一段對話（要延續舊對話只有本人從名單喚醒、或指定接班）
    // Codex 沒有「新名字就開新對話」的寫法：由唯一出口先建好新對話，再用代號接續（#2485）
    // 型號（只有 Codex 視窗會有）一起交給出口：新建對話時帶給 thread/start
    let codex_model = match &model_plan {
        ModelPlan::Open(m) => Some(m.as_str()),
        _ => None,
    };
    super::codex_open::apply_codex_open_real(&mut args, &command, prof.engine.as_str(), &req.name, &launch_req.cwd, codex_model)?;
    // 同一個手填的名字剛被別條路開了、視窗還沒上線：不開第二個（登記見 opening.rs；新夥伴還沒有代號，只能比手填的名字）
    let typed = super::opening::Opener::Typed(req.name.clone());
    if !super::opening::claim("", typed.clone()) {
        return Err(format!("{}，請稍候幾秒再看名單", super::opening::BUSY));
    }
    let opened = match start_window_noted(&req.name, &command, &args, &cwd, display_bg) {
        Ok(o) => o,
        Err(e) => {
            super::opening::release("", typed);
            return Err(e);
        }
    };
    // `resumed` 欄位保留給舊畫面：開新夥伴一律是新對話，永遠是 false
    let mut out = json!({
        "ok": true,
        "mode": "window",
        "pid": opened.pid,
        "resumed": false,
        "display": if display_bg { "background" } else { "foreground" }
    });
    // 自帶終端開不起來、改用一般視窗：只在第一次提示（見 win_term）
    if let Some(n) = opened.note {
        out["note"] = json!(n);
    }
    Ok(out)
}

/// 同名夥伴已在跑時的回覆；沒有（None）就照常開新的。
/// `live`＝同名而且還活著的夥伴 pid；`bring` 把它切到前景，回 `{ok, reason?}`。
/// 切前景失敗仍回 existing:true 並附原因，不另開一個。
pub(crate) fn existing_partner_reply(live: Option<u32>, bring: impl FnOnce() -> Value) -> Option<Value> {
    let pid = live?;
    let r = bring();
    let mut out = json!({ "ok": true, "existing": true, "mode": "window", "pid": pid });
    if r.get("ok").and_then(Value::as_bool) != Some(true) {
        let why = r.get("reason").and_then(Value::as_str).unwrap_or("無法切到前景");
        out["reason"] = json!(why);
    }
    Some(out)
}

/// 遠端開窗怎麼開（#931）：把「放不放背景」跟「接不接續真實的對話」拆開。
/// 以前一個 hidden 兩件事一起管（背景＝測試用＝不查對話檔），正式路徑要背景開又要接續對話，所以分成三個欄位。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RemoteShow {
    /// 開在共用終端服務（自帶終端）時放背景
    pub in_term: bool,
    /// 退回原生主控台時放背景
    pub in_console: bool,
    /// 要不要碰真實的 Codex app-server 建對話（開新夥伴一律是新對話，不依名字接舊的）；只有測試用的隱藏視窗是 false
    pub real_resume: bool,
}

impl RemoteShow {
    /// 正式：背景與否由呼叫端照這台的設定決定（[`super::win_term::remote_hidden`]）；退回原生主控台一律前台（免得開了看不到）
    pub fn real(background: bool) -> RemoteShow {
        RemoteShow { in_term: background, in_console: false, real_resume: true }
    }
    /// 測試用：整個藏起來、不碰真實的 Codex app-server
    #[allow(dead_code)]
    pub fn test_hidden() -> RemoteShow {
        RemoteShow { in_term: true, in_console: true, real_resume: false }
    }
}

/// 遠端開視窗（內建收發室橋）用：驗證（profile、名字、白名單、上限）都已在呼叫端做完，
/// 這裡只做「自動信任資料夾 → 依本機設定組命令 → 開視窗」。指令只來自本機的 profile，遠端只決定 profile 名、名字與資料夾。
/// show＝顯示方式與要不要接續對話（見 [`RemoteShow`]）。回傳視窗的 PID（自帶終端＝GUI；退路主控台＝承載的 PowerShell）。
/// pi_args＝經 pi 的 --provider／--model（呼叫端已驗過格式與這台 pi 列得出來；只有 pi 的 profile 收）
/// model＝遠端指定的型號（沒指定＝None）：只有 Claude 視窗收，組成單一參數 `--model=<值>`（見 [`remote_model_args`]）；與 pi 的參數不並存
pub fn start_remote_window(config: &super::config::LaunchConfig, profile: &str, name: &str, cwd: &str, show: RemoteShow, pi_args: &[String], model: Option<&str>, session: Option<&str>) -> Result<u32, String> {
    let prof = config.profiles.get(profile).ok_or_else(|| "沒有這個啟動設定".to_string())?;
    if !pi_args.is_empty() && prof.engine != "pi" {
        return Err("只有經 pi 開的夥伴能指定提供者與模型".into());
    }
    if let Some(m) = model {
        if prof.engine == "pi" || !pi_args.is_empty() {
            return Err("經 pi 開的夥伴請用 pi 的提供者與模型，不能另外指定型號".into());
        }
        // 先驗再開：型號用不上就整個不開（不先去信任資料夾）
        remote_model_args(&prof.engine, &[], m)?;
    }
    // 沒寫 engine 的自訂 profile 與 Node 橋相同，視為 Claude（空 engine 的判斷在 pretrust 裡）
    super::pretrust::ensure_claude_cwd_trusted(&prof.engine, cwd);
    let req = LaunchReq { profile, name, cwd: cwd.to_string() };
    let (command, mut args, cwd) = build_spawn_spec(config, &req)?;
    // pi：同本機開窗，載入收信擴充、帶名字環境變數（找不到擴充就報錯，不開一個不會收信的 pi）。第一句話由橋在視窗出現後經收發室送進去
    if prof.engine == "pi" {
        args.extend(pi_args.iter().cloned());
        let files = crate::identity::relay_home().join("pi-first");
        let plan = super::pi::plan(name, &args, super::pi::resolve_ext_state(), "", &files, now_ms())?;
        return super::pi_term::open_pi_real(name, &command, &plan.args, &cwd, false, &plan.env).map(|o| o.pid);
    }
    // #2903：session＝預先指定的新對話編號，只有 Claude 視窗收（命令列恰好一個 --session-id，開窗前呼叫端已登記「這段對話是哪一位」）
    if let Some(sid) = session {
        if !(prof.engine.is_empty() || prof.engine == "claude") {
            return Err("只有 Claude 視窗能預先指定對話編號".into());
        }
        args = fresh_session::with_fresh_session(&command, &args, sid, name);
    }
    args = final_remote_args(&prof.engine, &args, model)?;
    // 同本機開窗：開新夥伴一律算新夥伴，不因為同名去接上一段對話；只有測試用的隱藏視窗不碰真實的 Codex app-server
    if show.real_resume {
        // Codex：同本機開窗，由唯一出口先建好新對話再用代號接續（#2485）
        // 遠端這一版不開放 Codex 指定型號（remote_model_args 會先擋掉），這裡一律不帶
        super::codex_open::apply_codex_open_real(&mut args, &command, prof.engine.as_str(), name, &cwd.to_string_lossy(), None)?;
    }
    start_window_split(name, &command, &args, &cwd, show.in_term, show.in_console)
}

/// 重開機後自動接回一位 Claude 夥伴（#767）：用本機的 Claude 視窗 profile，換上它原本的權限旗標，指定對話編號接回。
/// 資料夾要在允許清單內；不走開新夥伴的每小時上限（這是本機的開機流程，不是遠端要求，一次要接回的可能超過上限）。回視窗 PID
///
/// 回 (視窗 PID, 實際用的名字)：名字問 `resume_name` 出口（對話現名優先，#2493），可能和 `name`（存檔名）不同；
/// 視窗標題與開窗前的撞名檢查用回的名字。「正在開」登記照夥伴代號（`id`，舊存檔的列沒有代號就只靠對話編號），
/// 不看名字，所以名字換了、或兩位同名的夥伴，都不影響登記與解除
#[allow(clippy::too_many_arguments)]
pub fn start_resumed_window(config: &super::config::LaunchConfig, work_dir: &Path, id: Option<&crate::partner::id::PartnerId>, name: &str, cwd: &str, session: &str, perm: &[String], hidden: bool) -> Result<(u32, String), String> {
    let plan = plan_resumed_window(config, None, name, cwd, session, perm)?;
    let used = plan.rn.name.clone();
    // 現名可能和存檔名不同：開之前用現名再查一次，被另一段對話的活視窗用著就不開第二個同名視窗。
    // 名單顯示開關打開之後，活視窗的 ASN 用的名字也算佔用（`live_seen_as`；存檔 `work_dir` 只在開關開著時才讀，關著只比現名）
    let show = crate::bridge::name_gate::display_effective();
    let known = show.then(|| crate::bridge::known::Known::load(&work_dir.join(crate::bridge::known::KNOWN_FILE), crate::heartbeat::now_ms()));
    let live = super::resume_name::live_seen_as(super::resume_name::live_windows_real(), &used, show, |sid| known.as_ref().and_then(|k| k.last_good_for(sid)));
    super::resume_name::ensure_name_free(&live, &used, session)?;
    let req = &plan;
    super::pretrust::ensure_claude_cwd_trusted("claude", &req.cwd);
    // 別條路（本人喚醒、開機接回、終端服務中斷接回）剛開了同一位、還沒上線：不開第二個。開失敗要解除，不然本人之後手動喚醒會被擋
    let opener = super::opening::Opener::of(id);
    if !super::opening::claim(session, opener.clone()) {
        return Err(super::opening::BUSY.to_string());
    }
    let opened = start_window(&used, &plan.command, &plan.args, &plan.spawn_cwd, hidden);
    if opened.is_err() {
        super::opening::release(session, opener);
    }
    opened.map(|pid| (pid, used))
}

/// 接回要開的視窗（還沒開）：指令、啟動參數、資料夾與名字結果
pub(crate) struct ResumedPlan {
    pub command: String,
    pub args: Vec<String>,
    pub spawn_cwd: PathBuf,
    /// 要信任的資料夾（去掉 \\?\ 前綴）；`spawn_cwd` 是開窗用的
    pub cwd: String,
    pub rn: super::resume_name::ResumeName,
}

/// 接回前的檢查與組參數（不開視窗，測試走到最後的啟動參數）。`projects_root`＝None 用真實的 Claude 設定資料夾
pub(crate) fn plan_resumed_window(config: &super::config::LaunchConfig, projects_root: Option<&Path>, name: &str, cwd: &str, session: &str, perm: &[String]) -> Result<ResumedPlan, String> {
    // canonical_launch_cwd 遇到不存在的路徑會原樣交回（不報錯），所以要另外確認資料夾還在
    let canon = super::config::canonical_launch_cwd(cwd).ok().filter(|p| p.is_dir()).ok_or_else(|| format!("原本的工作資料夾（{cwd}）已經不存在或不能用"))?;
    if !config.cwd_allow.contains(&canon) {
        return Err(format!("原本的工作資料夾（{cwd}）不在允許清單內"));
    }
    let profile = super::auto_resume::claude_profile(config).ok_or("這台電腦沒有可用的 Claude 啟動設定")?;
    let req = LaunchReq { profile: &profile, name, cwd: strip_verbatim_prefix(&canon.to_string_lossy()) };
    let (command, args, spawn_cwd) = build_spawn_spec(config, &req)?;
    // 名字與帶不帶 -n 由唯一出口決定（resumed_args 內問 resume_name），這裡不再用存檔名組 -n
    let (args, rn) = super::auto_resume::resumed_args(&command, &args, session, perm, projects_root, &req.cwd, name)?;
    Ok(ResumedPlan { command, args, spawn_cwd, cwd: req.cwd, rn })
}

/// 接手使用者自己開的 pi（0.2 A5）：用本機 pi 的啟動設定、載入收信擴充、帶名字，在原本的資料夾用 --session 接回同一段對話。
/// 驗證（名字、白名單、上限）由呼叫端做完；指令只來自本機的 pi profile。回外層視窗的 PID
pub fn start_pi_session(config: &super::config::LaunchConfig, name: &str, cwd: &str, session_file: &str) -> Result<u32, String> {
    let req = LaunchReq { profile: "pi", name, cwd: cwd.to_string() };
    let (command, mut args, cwd) = build_spawn_spec(config, &req)?;
    args.extend(["--session".to_string(), session_file.to_string()]);
    let files = crate::identity::relay_home().join("pi-first");
    let plan = super::pi::plan(name, &args, super::pi::resolve_ext_state(), "", &files, now_ms())?;
    super::pi_term::open_pi_real(name, &command, &plan.args, &cwd, false, &plan.env).map(|o| o.pid)
}

use crate::heartbeat::now_ms;

/// 排進背景夥伴的佇列。model＝遠端指定的型號（沒指定＝None，佇列項目就沒有這個鍵）：型號跟著項目走，工作者建立時優先採用
pub(crate) fn enqueue_background(work_dir: &Path, profile: &str, name: &str, cwd: &str, model: Option<&str>) -> Result<(), String> {
    let file = work_dir.join("partner-queue.jsonl");
    if let Some(p) = file.parent() {
        std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    let mut item = json!({ "profile": profile, "name": name, "cwd": cwd });
    if let Some(m) = model {
        item["model"] = json!(m);
    }
    let line = serde_json::to_string(&item).map_err(|e| e.to_string())?;
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&file)
        .map_err(|e| e.to_string())?;
    writeln!(f, "{line}").map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(not(headless_term))]
#[cfg_attr(windows, allow(dead_code))]
fn quote_arg(a: &str) -> String {
    if !a.is_empty() && !a.chars().any(|c| c.is_whitespace() || c == '"') {
        return a.to_string();
    }
    format!("\"{}\"", a.replace('\\', "\\\\").replace('"', "\\\""))
}

/// 開夥伴視窗的唯一入口（0.2.0 第 1 階段，設計 1.1）：開新夥伴（本機／遠端）、接回對話、換模型重開、改名退路、接班換手都經這裡。
/// Windows：先開在 ASN 自帶的 WezTerm（寫進對照表），找不到或開不起來才開原生主控台。參數照呼叫端給的，一個字都不改。
pub(super) fn start_window(title: &str, command: &str, args: &[String], cwd: &Path, hidden: bool) -> Result<u32, String> {
    start_window_noted(title, command, args, cwd, hidden).map(|o| o.pid)
}

/// 現在開不了新視窗的白話原因（#2863 3c）：只有沒有視窗版會有，和開窗本體用同一個判斷
pub(crate) fn relaunch_blocked() -> Option<String> {
    #[cfg(headless_term)]
    {
        headless_open::preflight()
    }
    #[cfg(not(headless_term))]
    {
        None
    }
}

/// 同 [`start_window`]，另外帶回「改用一般視窗」的提示（只有第一次有，給開新夥伴的畫面顯示）
pub(super) fn start_window_noted(title: &str, command: &str, args: &[String], cwd: &Path, hidden: bool) -> Result<super::win_term::Opened, String> {
    #[cfg(windows)]
    {
        start_window_windows(title, command, args, cwd, hidden, hidden)
    }
    #[cfg(not(windows))]
    {
        start_window_unix(title, command, args, cwd, &[]).map(|pid| super::win_term::Opened { pid, note: None })
    }
}

/// 同 [`start_window`]，但自帶終端與退路主控台的顯示方式分開給（遠端開新夥伴用，見 [`RemoteShow`]）
pub(super) fn start_window_split(title: &str, command: &str, args: &[String], cwd: &Path, in_term: bool, in_console: bool) -> Result<u32, String> {
    #[cfg(windows)]
    {
        start_window_windows(title, command, args, cwd, in_term, in_console).map(|o| o.pid)
    }
    #[cfg(not(windows))]
    {
        let _ = (in_term, in_console);
        start_window_unix(title, command, args, cwd, &[])
    }
}

/// 直接開原生主控台（不試自帶終端），另外在視窗裡先設好額外的環境變數（pi 的 ASN_PI_NAME）。
/// 只給經 pi 的退路用：pi_term 已經先試過自帶終端了（見 pi_term）
pub(super) fn start_console_window_env(title: &str, command: &str, args: &[String], cwd: &Path, hidden: bool, env: &[(String, String)]) -> Result<u32, String> {
    #[cfg(windows)]
    {
        start_console_window_windows(title, command, args, cwd, hidden, env)
    }
    // 無視窗版走到這裡只有 pi 的退路（內建終端沒開成）：沒有「一般視窗」可退，回白話錯誤
    #[cfg(headless_term)]
    {
        let _ = (title, command, args, cwd, hidden, env);
        Err(headless_open::no_console())
    }
    #[cfg(not(any(windows, headless_term)))]
    {
        let _ = hidden;
        start_window_unix(title, command, args, cwd, env)
    }
}

/// Windows 開窗點：環境先過 child_env（金鑰類變數、繼承來的 CLAUDE* 都不帶進視窗），交給自帶終端；退路開原生主控台（同樣 env_clear＋child_env）
#[cfg(windows)]
/// hidden＝開在自帶終端時要不要放背景；console_hidden＝退回原生主控台時要不要放背景（重開時兩者不同，見 [`start_window_relaunch`]）
fn start_window_windows(title: &str, command: &str, args: &[String], cwd: &Path, hidden: bool, console_hidden: bool) -> Result<super::win_term::Opened, String> {
    let env = super::win_term::term_env(super::config::child_env(), &[]);
    let spec = super::win_term::spec_for(title, command, args, hidden, env);
    let dir = std::path::PathBuf::from(strip_verbatim_prefix(&cwd.to_string_lossy()));
    super::win_term::open_window_real(&dir, &spec, &|| start_console_window_windows(title, command, args, cwd, console_hidden, &[]))
}

/// 收發室重開／接回的視窗（喚醒、換模型重開、改名的退路、換班接手都經 switch::real_launch 進來，#906）：
/// 這次執行在用共用終端服務，就開在背景（要看畫面從 ASN 的終端圖示看）；沒有服務、或退回原生主控台，一律前台，免得開了看不到
pub(super) fn start_window_relaunch(title: &str, command: &str, args: &[String], cwd: &Path) -> Result<u32, String> {
    // 重開的是原本那段對話的資料夾；Claude 才需要先標成已信任（codex 等其他引擎的指令不是 claude，會略過）
    super::pretrust::ensure_claude_command_cwd_trusted(command, cwd);
    #[cfg(windows)]
    {
        // ASN 剛啟動時終端設定還在載：先等它載好（有上限，在這個背景執行緒睡），不然會把「還沒載入」當成「關掉」直接開原生主控台（#1698）
        super::win_term::clear_native_why();
        super::win_term::wait_term_config_real();
        let (in_term, in_console) = super::win_term::relaunch_hidden(super::win_term::term_server_active());
        start_window_windows(title, command, args, cwd, in_term, in_console).map(|o| o.pid)
    }
    #[cfg(not(windows))]
    {
        start_window(title, command, args, cwd, false)
    }
}

/// 結束標記檔超過這麼久還在 temp 裡就清掉（開窗後 ASN 只盯 5 秒，之後使用者結束程式時包裝殼照樣會寫，ASN 已不在看）
#[cfg_attr(not(windows), allow(dead_code))]
const EXIT_MARKER_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(24 * 3600);

/// 是不是 ASN 自己留的標記檔名：`asn-exit-<32 位小寫十六進位暗號>.txt`，其他一律不是
#[cfg_attr(not(windows), allow(dead_code))]
fn is_exit_marker_name(file: &str) -> bool {
    file.strip_prefix("asn-exit-")
        .and_then(|r| r.strip_suffix(".txt"))
        .is_some_and(|n| n.len() == 32 && n.chars().all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c)))
}

/// 清掉 `dir` 裡檔名符合 [`is_exit_marker_name`]、修改時間比 `now` 早超過 `max_age` 的標記檔（純函式：目錄與現在時間由外面給）。
/// 只動符合檔名的一般檔案；刪不掉就略過。回（刪掉幾個, 失敗的說明各一行給 log）。不擋開窗
#[cfg_attr(not(windows), allow(dead_code))]
fn sweep_old_exit_markers(dir: &Path, now: std::time::SystemTime, max_age: std::time::Duration) -> (usize, Vec<String>) {
    let (mut removed, mut failed) = (0, Vec::new());
    let Ok(rd) = std::fs::read_dir(dir) else { return (0, failed) };
    for ent in rd.flatten() {
        let name = ent.file_name().to_string_lossy().into_owned();
        if !is_exit_marker_name(&name) {
            continue;
        }
        let Ok(meta) = ent.metadata() else { continue };
        let old = meta.is_file() && meta.modified().ok().and_then(|m| now.duration_since(m).ok()).is_some_and(|age| age > max_age);
        if !old {
            continue;
        }
        match std::fs::remove_file(ent.path()) {
            Ok(()) => removed += 1,
            Err(e) => failed.push(format!("清舊的結束標記檔 {name} 失敗：{e}")),
        }
    }
    (removed, failed)
}

/// 退路主控台開窗後盯結束標記檔：[`EARLY_EXIT_WATCH`](super::term::EARLY_EXIT_WATCH) 內讀到 `[asn-exit <暗號> <碼>]` 就回結束碼；
/// `started` 回 true（夥伴已寫工作階段記錄）就提早放行。等待與讀檔都由外面傳入（測試用假時鐘與假檔案）。
/// 包裝殼在程式結束後仍把視窗留著，所以「程序消失」不能當訊號，要看這個標記
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn watch_console_exit(nonce: &str, sleep: &dyn Fn(std::time::Duration), read: &dyn Fn() -> Option<String>, started: &dyn Fn() -> bool) -> Option<i32> {
    let polls = super::term::EARLY_EXIT_WATCH.as_millis() / super::term::EARLY_EXIT_POLL.as_millis();
    for _ in 0..polls {
        sleep(super::term::EARLY_EXIT_POLL);
        if let Some(code) = read().and_then(|t| super::wezterm::pane_exit_from_screen(&t, nonce)) {
            return Some(code);
        }
        if started() {
            return None;
        }
    }
    None
}

/// 解析啟動器的 stdout／stderr，得到外層視窗的 PID；失敗時把原文帶進錯誤。
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_launcher_output(stdout: &str, stderr: &str, success: bool) -> Result<u32, String> {
    if let Ok(pid) = stdout.trim().parse::<u32>() {
        if pid > 0 {
            return Ok(pid);
        }
    }
    let detail = [stderr.trim(), stdout.trim()]
        .iter()
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect::<Vec<_>>()
        .join("\n");
    let detail: String = detail.chars().take(600).collect();
    let head = if success { "Start-Process 沒有回傳 PID" } else { "開不起來" };
    if detail.is_empty() {
        Err(head.to_string())
    } else {
        Err(format!("{head}：{detail}"))
    }
}

/// 退路：原生主控台（#476 的開法；0.2.0 起只在自帶終端找不到或開不起來時用）。
/// 回傳的 PID 是「承載視窗的 PowerShell」，不是 claude 本身（claude 是它的子程序、共用同一個主控台）。
/// 主控台顯示／隱藏另外靠 ~/.claude/sessions 依名字找 claude 的 PID，不依賴這個值。
#[cfg(windows)]
fn start_console_window_windows(title: &str, command: &str, args: &[String], cwd: &Path, hidden: bool, env: &[(String, String)]) -> Result<u32, String> {
    // 退路一律用 Windows 原生主控台開（#476）：明確交給 conhost.exe，不管這台的預設終端機是什麼。
    // Windows Terminal 的所有視窗共用同一個程序，只要使用者開著別的 WT 視窗，ASN 開的夥伴就無法單獨切前景／背景；
    // 原生主控台一個程序一扇視窗，現有的切換本來就支援。
    // 失敗要大聲：舊版 Start-Process 出錯時 PowerShell 仍以結束碼 0 離開、stdout 空白、stderr 被丟掉，
    // 使用者只看到「沒有回傳 PID」。這裡 Stop + catch，錯誤原文走 stderr 並以結束碼 1 回報。
    let script = r#"
$ErrorActionPreference = 'Stop'
$a = $env:ASN_LAUNCH_ARGS; $d = $env:ASN_LAUNCH_DIR; $w = $env:ASN_LAUNCH_STYLE
Remove-Item env:ASN_LAUNCH_ARGS, env:ASN_LAUNCH_DIR, env:ASN_LAUNCH_STYLE, env:IRORI_LAUNCH_ARGS, env:IRORI_LAUNCH_DIR, env:IRORI_LAUNCH_STYLE -ErrorAction SilentlyContinue
if (-not $w) { $w = 'Normal' }
try {
  $c = $env:SystemRoot + '\System32\conhost.exe'
  $ps = $env:SystemRoot + '\System32\WindowsPowerShell\v1.0\powershell.exe'
  $p = Start-Process -FilePath $c -ArgumentList ('"' + $ps + '" ' + $a) -WorkingDirectory $d -WindowStyle $w -PassThru
  # 回傳承載視窗的 PowerShell（conhost 的子程序），跟以前一樣；等不到就回 conhost 自己
  $id = $p.Id
  for ($i = 0; $i -lt 30; $i++) {
    $k = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($p.Id) and Name='powershell.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($k) { $id = $k.ProcessId; break }
    Start-Sleep -Milliseconds 100
  }
  if ($id -eq $p.Id) { [Console]::Error.WriteLine('等不到 conhost 底下的 powershell，回傳 conhost 的 PID') }
  [Console]::Out.Write($id)
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
"#;
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    let ps = format!("{root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    let cwd_s = strip_verbatim_prefix(&cwd.to_string_lossy());
    let style = if hidden { "Hidden" } else { "Normal" };
    // 結束標記檔：視窗裡的包裝殼在程式結束時寫進去（暗號隨機、開窗當下才產生），開窗後 ASN 在短時間內看它有沒有出現
    // 先清掉以前留下的（正常開著的視窗日後結束時才會寫標記，ASN 那時已不在看）；刪不掉只記 log，不擋開窗
    for line in sweep_old_exit_markers(&std::env::temp_dir(), std::time::SystemTime::now(), EXIT_MARKER_MAX_AGE).1 {
        super::term::view_log(&line);
    }
    let nonce = super::term::new_nonce();
    let marker = std::env::temp_dir().join(format!("asn-exit-{nonce}.txt"));
    let launcher = window_launcher_args_marked(title, command, args, env, Some((&marker, &nonce)));
    let spawned_ms = crate::heartbeat::now_ms();
    let mut cmd = Command::new(&ps);
    cmd.no_window()
        .env_clear()
        .envs(super::config::child_env())
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
        .env("ASN_LAUNCH_ARGS", &launcher)
        .env("ASN_LAUNCH_DIR", &cwd_s)
        .env("ASN_LAUNCH_STYLE", style)
        .env("IRORI_LAUNCH_ARGS", &launcher)
        .env("IRORI_LAUNCH_DIR", &cwd_s)
        .env("IRORI_LAUNCH_STYLE", style)
        .current_dir(&cwd_s)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let out = cmd.output().map_err(|e| format!("開不起來：{e}"))?;
    let (stdout, stderr) = (String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    let r = parse_launcher_output(&stdout, &stderr, out.status.success());
    // 開起來了但有話要說（例如等不到 powershell、回傳的是 conhost 的 PID）：記一行，不當成失敗
    if r.is_ok() && !stderr.trim().is_empty() {
        elog!("開夥伴視窗：{}", stderr.trim());
    }
    if r.is_err() {
        return r;
    }
    // 包裝殼在程式結束後會把視窗留著，所以不能看程序還在不在；改看結束標記檔。
    // 短時間內就結束＝一開就結束：回白話的失敗，不當成開成功（視窗留著，使用者看得到原文；ASN 這邊拿不到原文，log 只記結束碼）
    let code = watch_console_exit(
        &nonce,
        &|d| std::thread::sleep(d),
        &|| std::fs::read_to_string(&marker).ok(),
        &|| super::term::partner_session_started(title, spawned_ms),
    );
    let _ = std::fs::remove_file(&marker);
    judge_console_open(r, code, title)
}

/// 退路主控台開窗的最後判斷（純函式）：視窗開起來了（`opened` 是 Ok）但短時間內就看到結束標記＝一開就結束，回白話的失敗，不回開成功。
/// 這條路徑沒有重導向，拿不到程式輸出的原文，log 只記結束碼；原文只在留著的視窗畫面上
#[cfg_attr(not(windows), allow(dead_code))]
fn judge_console_open(opened: Result<u32, String>, exit_code: Option<i32>, title: &str) -> Result<u32, String> {
    match (opened.is_ok(), exit_code) {
        (true, Some(code)) => {
            super::term::view_log(&format!("開「{title}」：原生主控台裡的程式一開就結束（結束碼 {code}）；這條路徑拿不到程式輸出的原文，原文只在視窗畫面上"));
            Err(super::term::early_exit_text(&crate::partner::id::DisplayName::new(title), code))
        }
        _ => opened,
    }
}

/// 視窗版的 Linux／macOS：找圖形終端，沒有就直接開。無視窗版是另一支（見 headless_open），不編這支
#[cfg(not(any(windows, headless_term)))]
fn start_window_unix(_title: &str, command: &str, args: &[String], cwd: &Path, env: &[(String, String)]) -> Result<u32, String> {
    let joined = std::iter::once(command)
        .chain(args.iter().map(String::as_str))
        .map(quote_arg)
        .collect::<Vec<_>>()
        .join(" ");
    if let Some(term) = pick_linux_terminal() {
        let mut cmd = Command::new(&term.binary);
        cmd.env_clear().envs(super::config::child_env()).envs(env.iter().map(|(k, v)| (k, v)));
        cmd.args(&term.args_prefix)
            .args(&term.args_suffix)
            .arg(&joined)
            .current_dir(cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let child = cmd.spawn().map_err(|e| format!("開不起來：{e}"))?;
        return Ok(child.id());
    }
    let mut cmd = Command::new(command);
    cmd.env_clear().envs(super::config::child_env()).envs(env.iter().map(|(k, v)| (k, v)));
    cmd.args(args).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let child = cmd.spawn().map_err(|e| format!("開不起來：{e}"))?;
    Ok(child.id())
}

#[cfg(not(any(windows, headless_term)))]
struct Term {
    binary: String,
    args_prefix: Vec<String>,
    args_suffix: Vec<String>,
}

#[cfg(not(any(windows, headless_term)))]
fn pick_linux_terminal() -> Option<Term> {
    let path = std::env::var("PATH").unwrap_or_default();
    let tries: &[(&str, &[&str], &[&str])] = &[
        ("gnome-terminal", &[] as &[&str], &["--", "bash", "-lc"]),
        ("konsole", &[], &["-e", "bash", "-lc"]),
        ("xfce4-terminal", &[], &["-e", "bash", "-lc"]),
        ("xterm", &[], &["-e", "bash", "-lc"]),
    ];
    for dir in path.split(':').filter(|d| !d.is_empty()) {
        for (name, pre, suf) in tries {
            let p = format!("{dir}/{name}");
            if std::path::Path::new(&p).is_file() {
                return Some(Term {
                    binary: p,
                    args_prefix: pre.iter().map(|s| s.to_string()).collect(),
                    args_suffix: suf.iter().map(|s| s.to_string()).collect(),
                });
            }
        }
    }
    None
}

#[cfg(test)]
mod tests;

mod fresh_session;
#[allow(unused_imports)]
pub(crate) use self::fresh_session::with_fresh_session;
mod model_args;
/// Linux 無視窗版的開窗：只走內建終端服務（#2863）
#[cfg(headless_term)]
pub(in crate::launch) mod headless_open;
#[cfg(headless_term)]
use headless_open::start_window_headless as start_window_unix;
mod script;
#[allow(unused_imports)]
use self::model_args::{strip_model_args};
#[allow(unused_imports)]
pub(crate) use self::model_args::{MODEL_BAD, MODEL_NO_ENGINE, MODEL_NO_VENDOR, ModelPlan, final_remote_args, launch_model_plan, remote_model_args, with_model_arg};
#[allow(unused_imports)]
use self::script::{is_cmd_switch};
#[allow(unused_imports)]
#[cfg_attr(not(windows), allow(dead_code))]
use self::script::{TERMINAL_RESET_PS, build_window_script, build_window_script_env, build_window_script_marked, encode_ps_command, env_lines};
#[allow(unused_imports)]
pub(crate) use self::script::{exit_marker, mux_cmdline, mux_wrapped_argv, mux_wrapped_argv_env, mux_wrapped_argv_sh, resolve_for_wrap, win_cmdline, win_cmdline_arg};
#[allow(unused_imports)]
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) use self::script::{strip_verbatim_prefix};
#[allow(unused_imports)]
#[cfg_attr(not(windows), allow(dead_code))]
pub(in crate::launch) use self::script::{ps_quote, window_launcher_args, window_launcher_args_env, window_launcher_args_marked};

#[cfg(all(test, unix))]
mod sh_wrap_tests;
